// SPDX-License-Identifier: GPL-3.0-or-later
//! Keeps the computer awake (system required; display may still sleep) while long work such as setup,
//! shader packing, or an update runs. Reference-counted so overlapping jobs share one OS inhibitor, and
//! released on every exit path including a panic. Failures are logged and ignored so work is never blocked.

use std::sync::{LazyLock, Mutex};

trait Backend {
    type Token: Send;
    fn acquire(&self, reason: &str) -> Result<Self::Token, String>;
    fn release(&self, token: Self::Token);
}

struct Inner<T> {
    count: usize,
    token: Option<T>,
}

struct Controller<B: Backend> {
    backend: B,
    inner: Mutex<Inner<B::Token>>,
}

impl<B: Backend + Default> Default for Controller<B> {
    fn default() -> Self {
        Self::new(B::default())
    }
}

impl<B: Backend> Controller<B> {
    fn new(backend: B) -> Self {
        Self {
            backend,
            inner: Mutex::new(Inner { count: 0, token: None }),
        }
    }

    fn acquire(&self, reason: &str) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.count += 1;
        if g.count == 1 {
            match self.backend.acquire(reason) {
                Ok(tok) => g.token = Some(tok),
                Err(e) => diagnostic!("keep_awake: could not inhibit sleep ({reason}): {e}"),
            }
        }
    }

    fn release(&self) {
        let tok = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.count = g.count.saturating_sub(1);
            if g.count == 0 {
                g.token.take()
            } else {
                None
            }
        };
        if let Some(tok) = tok {
            self.backend.release(tok);
        }
    }

    #[cfg(test)]
    fn active_count(&self) -> usize {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).count
    }
}

// ---- OS backends ----------------------------------------------------------------------------------------------------------------

#[cfg(windows)]
mod os {
    use super::Backend;
    use std::sync::{Arc, Condvar, Mutex};
    use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};

    pub struct Token {
        stop: Arc<(Mutex<bool>, Condvar)>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    #[derive(Default)]
    pub struct OsBackend;

    impl Backend for OsBackend {
        type Token = Token;

        fn acquire(&self, _reason: &str) -> Result<Self::Token, String> {
            // SetThreadExecutionState is per-thread, so run it on a tiny dedicated thread that holds
            // ES_CONTINUOUS | ES_SYSTEM_REQUIRED (display may still sleep) until release() signals it.
            let stop = Arc::new((Mutex::new(false), Condvar::new()));
            let ready = Arc::new((Mutex::new(None::<Result<(), String>>), Condvar::new()));

            let stop_bg = stop.clone();
            let ready_bg = ready.clone();
            let handle = std::thread::Builder::new()
                .name("keep-awake".into())
                .spawn(move || {
                    // SAFETY: plain Win32 call for this thread's own execution state.
                    let prev = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
                    let init = if prev.0 == 0 {
                        Err("SetThreadExecutionState returned 0".into())
                    } else {
                        Ok(())
                    };
                    let ok = init.is_ok();
                    {
                        let (lock, cv) = &*ready_bg;
                        *lock.lock().unwrap_or_else(|e| e.into_inner()) = Some(init);
                        cv.notify_all();
                    }
                    if !ok {
                        return;
                    }
                    let (lock, cv) = &*stop_bg;
                    let mut done = lock.lock().unwrap_or_else(|e| e.into_inner());
                    while !*done {
                        done = cv.wait(done).unwrap_or_else(|e| e.into_inner());
                    }
                    // SAFETY: clears this thread's system-required requirement before exiting.
                    unsafe {
                        let _ = SetThreadExecutionState(ES_CONTINUOUS);
                    }
                })
                .map_err(|e| format!("failed to spawn keep-awake thread: {e}"))?;

            let (lock, cv) = &*ready;
            let mut init = lock.lock().unwrap_or_else(|e| e.into_inner());
            while init.is_none() {
                init = cv.wait(init).unwrap_or_else(|e| e.into_inner());
            }
            match init.take().unwrap() {
                Ok(()) => Ok(Token { stop, thread: Some(handle) }),
                Err(e) => {
                    let _ = handle.join();
                    Err(e)
                }
            }
        }

        fn release(&self, mut token: Self::Token) {
            {
                let (lock, cv) = &*token.stop;
                *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
                cv.notify_all();
            }
            if let Some(h) = token.thread.take() {
                let _ = h.join();
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::Backend;
    use std::process::{Child, Command, Stdio};

    #[derive(Default)]
    pub struct OsBackend;

    impl Backend for OsBackend {
        type Token = Child;

        fn acquire(&self, _reason: &str) -> Result<Self::Token, String> {
            // `-i` prevents idle system sleep while allowing the display to sleep; `-w <pid>` exits automatically if this process dies.
            Command::new("/usr/bin/caffeinate")
                .args(["-i", "-w", &std::process::id().to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("caffeinate failed: {e}"))
        }

        fn release(&self, mut child: Self::Token) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::Backend;
    use std::process::{Child, ChildStdin, Stdio};

    pub struct Token {
        stdin: Option<ChildStdin>,
        child: Child,
    }

    #[derive(Default)]
    pub struct OsBackend;

    impl Backend for OsBackend {
        type Token = Token;

        fn acquire(&self, reason: &str) -> Result<Self::Token, String> {
            // Piped `cat` exits immediately on EOF if the launcher releases the guard or dies abruptly,
            // so systemd-inhibit never leaks an inhibitor or orphan process.
            let mut child = crate::host::command("systemd-inhibit")
                .args([
                    "--what=idle:sleep",
                    "--who=Dittobyte",
                    &format!("--why={reason}"),
                    "--mode=block",
                    "cat",
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("systemd-inhibit failed: {e}"))?;
            let stdin = child.stdin.take();
            Ok(Token { stdin, child })
        }

        fn release(&self, mut token: Self::Token) {
            // Dropping stdin sends EOF to `cat` so systemd-inhibit exits cleanly.
            drop(token.stdin.take());
            let _ = token.child.kill();
            let _ = token.child.wait();
        }
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod os {
    use super::Backend;
    #[derive(Default)]
    pub struct OsBackend;
    impl Backend for OsBackend {
        type Token = ();
        fn acquire(&self, _reason: &str) -> Result<(), String> {
            Ok(())
        }
        fn release(&self, _token: ()) {}
    }
}

static MANAGER: LazyLock<Controller<os::OsBackend>> = LazyLock::new(Controller::default);

/// RAII guard that keeps the system awake until dropped (including on unwind/panic).
pub struct KeepAwake {
    _private: (),
}

/// Acquires a keep-awake hold for `reason`. Overlapping holds share one OS inhibitor; dropping the last guard releases it.
pub fn hold(reason: &str) -> KeepAwake {
    MANAGER.acquire(reason);
    KeepAwake { _private: () }
}

impl Drop for KeepAwake {
    fn drop(&mut self) {
        MANAGER.release();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    #[derive(Default)]
    struct FakeBackend {
        acquires: AtomicUsize,
        releases: AtomicUsize,
        fail: AtomicBool,
    }

    impl Backend for FakeBackend {
        type Token = usize;
        fn acquire(&self, _reason: &str) -> Result<usize, String> {
            if self.fail.load(Ordering::SeqCst) {
                return Err("inhibit unavailable".into());
            }
            Ok(self.acquires.fetch_add(1, Ordering::SeqCst) + 1)
        }
        fn release(&self, _token: usize) {
            self.releases.fetch_add(1, Ordering::SeqCst);
        }
    }

    struct FakeGuard<'a>(&'a Controller<FakeBackend>);
    impl<'a> FakeGuard<'a> {
        fn hold(ctrl: &'a Controller<FakeBackend>, reason: &str) -> Self {
            ctrl.acquire(reason);
            Self(ctrl)
        }
    }
    impl Drop for FakeGuard<'_> {
        fn drop(&mut self) {
            self.0.release();
        }
    }

    #[test]
    fn refcount_acquires_once_and_releases_on_last_drop() {
        let ctrl = Controller::<FakeBackend>::default();
        {
            let _g1 = FakeGuard::hold(&ctrl, "setup");
            assert_eq!(ctrl.active_count(), 1);
            assert_eq!(ctrl.backend.acquires.load(Ordering::SeqCst), 1);
            {
                let _g2 = FakeGuard::hold(&ctrl, "packing");
                assert_eq!(ctrl.active_count(), 2);
                assert_eq!(ctrl.backend.acquires.load(Ordering::SeqCst), 1, "overlapping hold reuses single OS token");
            }
            assert_eq!(ctrl.active_count(), 1);
            assert_eq!(ctrl.backend.releases.load(Ordering::SeqCst), 0, "still held by first guard");
        }
        assert_eq!(ctrl.active_count(), 0);
        assert_eq!(ctrl.backend.releases.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn guard_releases_on_panic() {
        let ctrl = Controller::<FakeBackend>::default();
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = FakeGuard::hold(&ctrl, "setup");
            assert_eq!(ctrl.active_count(), 1);
            panic!("simulated worker panic");
        }));
        assert!(res.is_err());
        assert_eq!(ctrl.active_count(), 0);
        assert_eq!(ctrl.backend.releases.load(Ordering::SeqCst), 1, "token released on panic unwind");
    }

    #[test]
    fn failure_to_acquire_is_ignored_and_subsequent_hold_recovers() {
        let ctrl = Controller::<FakeBackend>::default();
        ctrl.backend.fail.store(true, Ordering::SeqCst);
        {
            let _g = FakeGuard::hold(&ctrl, "update");
            assert_eq!(ctrl.active_count(), 1);
        }
        assert_eq!(ctrl.active_count(), 0);
        assert_eq!(ctrl.backend.releases.load(Ordering::SeqCst), 0);

        ctrl.backend.fail.store(false, Ordering::SeqCst);
        {
            let _g = FakeGuard::hold(&ctrl, "update");
            assert_eq!(ctrl.backend.acquires.load(Ordering::SeqCst), 1);
        }
        assert_eq!(ctrl.backend.releases.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn real_os_hold_and_release_including_panic() {
        {
            let _a = hold("test setup");
            let _b = hold("test shaders");
            assert!(MANAGER.active_count() >= 2);
        }
        let res = std::panic::catch_unwind(|| {
            let _c = hold("test panic");
            panic!("boom");
        });
        assert!(res.is_err());
        assert_eq!(MANAGER.active_count(), 0);
    }
}
