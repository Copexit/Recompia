// SPDX-License-Identifier: GPL-3.0-or-later
//! Single GUI launcher instance, focus handoff, detection of a newer binary on disk, and clean restart.
//!
//! - CLI / no-window modes (`--play`, `--set-up`, `--host`, `--help`) are dispatched before `acquire()` runs, so they always run
//!   freely beside an open launcher window.
//! - Uses an OS file lock (`instance.lock` in the launcher config folder, which respects `RECOMPLAUNCHER_DATA`) paired with a
//!   loopback wake socket (`127.0.0.1:0`, random token in `instance.json`).
//! - A second GUI start pings the primary window to bring it to the front and exits cleanly. If the running process is older than
//!   the caller or the binary on disk was replaced under it, the primary either restarts itself (when completely idle) or flags
//!   `disk_newer` so the UI offers "A newer version is installed. Restart the launcher".
//! - A `--updated` start waits briefly for the exiting updater to drop its lock.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

use crate::release_names::{self, Host};
use crate::releases::{self, Version};
use crate::states::States;

const LOCK_FILE: &str = "instance.lock";
const INFO_FILE: &str = "instance.json";
const UPDATED_WAIT_TRIES: usize = 50; // 50 * 100ms = 5s
const CONNECT_TIMEOUT: Duration = Duration::from_secs(1);
const IO_TIMEOUT: Duration = Duration::from_secs(2);
const EXIT_WATCHDOG: Duration = Duration::from_secs(5);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct InstanceInfo {
    pid: u32,
    port: u16,
    token: String,
    version: String,
    exe: String,
}

#[derive(Clone, Debug)]
struct DiskSnapshot {
    path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
    sha256: [u8; 32],
}

#[derive(Clone, Debug, PartialEq)]
pub struct WakeMessage {
    pub caller_version: String,
    pub caller_exe: String,
}

/// What `acquire` decided for this process.
pub enum Acquired {
    /// We hold the single-instance lock; call `attach_app` once Tauri's window is ready.
    Primary(PrimaryGuard),
    /// Another GUI launcher is already running and has been brought to the front; exit 0.
    Secondary,
}

/// Keeps the OS lock open for the lifetime of the primary process.
pub struct PrimaryGuard {
    _lock: File,
    listener: TcpListener,
    token: String,
    info_path: PathBuf,
}

static HELD_LOCK: LazyLock<Mutex<Option<(File, PathBuf)>>> = LazyLock::new(|| Mutex::new(None));
static DISK_SNAPSHOT: LazyLock<Mutex<Option<DiskSnapshot>>> = LazyLock::new(|| Mutex::new(None));

fn hash_file(path: &Path) -> Option<[u8; 32]> {
    let mut f = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let out = hasher.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    Some(arr)
}

fn snapshot_file(path: &Path) -> Option<DiskSnapshot> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let sha256 = hash_file(path)?;
    Some(DiskSnapshot {
        path: path.to_path_buf(),
        len: meta.len(),
        modified: meta.modified().ok(),
        sha256,
    })
}

/// True when the file at `snap.path` (or the new launcher name beside an old-name launcher) changed its content on disk since startup.
fn disk_changed_since(snap: &DiskSnapshot, host: Host) -> bool {
    // If we started under the old name (PokopiaLauncher) and the new launcher binary (Recompia) appeared beside it, we were updated.
    if release_names::is_new_name(&snap.path, host) == Some(false) {
        if let Some(new_path) = release_names::other_name(&snap.path, host) {
            if new_path.is_file() {
                return true;
            }
        }
    }
    let Ok(meta) = fs::metadata(&snap.path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    if meta.len() == snap.len && meta.modified().ok() == snap.modified {
        return false;
    }
    hash_file(&snap.path).is_some_and(|h| h != snap.sha256)
}

/// Records the running launcher binary's startup fingerprint on a background thread (skipped for dev builds).
pub fn record_startup_binary(version: &str) {
    if releases::is_dev_version(version) {
        return;
    }
    let Some(path) = crate::paths::launcher_path() else { return };
    std::thread::spawn(move || {
        if let Some(snap) = snapshot_file(&path) {
            *DISK_SNAPSHOT.lock().unwrap_or_else(|e| e.into_inner()) = Some(snap);
        }
    });
}

/// Checks whether the launcher executable on disk has changed since startup.
pub fn check_disk_newer() -> bool {
    let snap = DISK_SNAPSHOT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    snap.is_some_and(|s| disk_changed_since(&s, Host::HERE))
}

fn random_token() -> String {
    let mut b = [0u8; 16];
    if pokopia_relay::random::os_random(&mut b).is_err() {
        let t = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        b.copy_from_slice(&t.to_le_bytes());
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Acquires the single-instance lock in `dir`, or signals the running primary and returns `Secondary`.
pub fn acquire_in(dir: &Path, version: &str, exe: &Path, wait_for_updated: bool) -> Result<Acquired, String> {
    fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let lock_path = dir.join(LOCK_FILE);
    let info_path = dir.join(INFO_FILE);
    let tries = if wait_for_updated { UPDATED_WAIT_TRIES } else { 1 };

    for attempt in 0..tries {
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| format!("cannot open {}: {e}", lock_path.display()))?;
        match file.try_lock() {
            Ok(()) => {
                let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("single-instance listener failed: {e}"))?;
                let port = listener.local_addr().map_err(|e| e.to_string())?.port();
                let token = random_token();
                let info = InstanceInfo {
                    pid: std::process::id(),
                    port,
                    token: token.clone(),
                    version: version.to_string(),
                    exe: exe.to_string_lossy().into_owned(),
                };
                if let Ok(text) = serde_json::to_string(&info) {
                    let _ = crate::settings::write_atomic(&info_path, &text);
                }
                return Ok(Acquired::Primary(PrimaryGuard { _lock: file, listener, token, info_path }));
            }
            Err(TryLockError::WouldBlock) => {
                if attempt + 1 < tries {
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                }
                if signal_primary(&info_path, version, exe) {
                    return Ok(Acquired::Secondary);
                }
                // Primary may still be writing instance.json during early startup; retry briefly once.
                std::thread::sleep(Duration::from_millis(250));
                if signal_primary(&info_path, version, exe) {
                    return Ok(Acquired::Secondary);
                }
                // Lock held by an unresponsive process: do not silently swallow the user's launch.
                return Err("Existing launcher instance did not respond to wake ping.".into());
            }
            Err(TryLockError::Error(e)) => return Err(format!("single-instance lock error: {e}")),
        }
    }
    Err("Could not acquire single-instance lock.".into())
}

fn signal_primary(info_path: &Path, caller_version: &str, caller_exe: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(info_path) else { return false };
    let Ok(info) = serde_json::from_str::<InstanceInfo>(&raw) else { return false };
    let addr = SocketAddr::from(([127, 0, 0, 1], info.port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) else { return false };
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    let payload = format!(
        "{}\t{}\t{}\n",
        info.token,
        caller_version.replace(['\t', '\r', '\n'], ""),
        caller_exe.to_string_lossy().replace(['\t', '\r', '\n'], "")
    );
    if stream.write_all(payload.as_bytes()).is_err() {
        return false;
    }
    let mut reply = String::new();
    let mut reader = BufReader::new(stream);
    reader.read_line(&mut reply).is_ok() && reply.trim() == "OK"
}

/// Starts listening for secondary-instance pings and invokes `on_wake` for each verified ping.
pub fn spawn_listener(guard: PrimaryGuard, on_wake: impl Fn(WakeMessage) + Send + 'static) {
    let PrimaryGuard { _lock, listener, token, info_path } = guard;
    *HELD_LOCK.lock().unwrap_or_else(|e| e.into_inner()) = Some((_lock, info_path));
    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            let _ = conn.set_read_timeout(Some(IO_TIMEOUT));
            let _ = conn.set_write_timeout(Some(IO_TIMEOUT));
            let Ok(mut writer) = conn.try_clone() else { continue };
            let mut reader = BufReader::new(conn);
            let mut line = String::new();
            if reader.by_ref().take(2048).read_line(&mut line).is_ok() {
                let mut parts = line.trim_end_matches(['\r', '\n']).splitn(3, '\t');
                let tok = parts.next().unwrap_or("");
                let caller_version = parts.next().unwrap_or("").to_string();
                let caller_exe = parts.next().unwrap_or("").to_string();
                if tok == token {
                    let _ = writer.write_all(b"OK\n");
                    let _ = writer.flush();
                    on_wake(WakeMessage { caller_version, caller_exe });
                }
            }
        }
    });
}

/// Releases the single-instance lock right before spawning a replacement launcher (update restart or disk-newer restart).
pub fn release() {
    if let Some((lock, info_path)) = HELD_LOCK.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = fs::remove_file(info_path);
        drop(lock);
    }
}

/// Ensures an exiting launcher process after a restart/update cannot linger if WebView teardown hangs.
pub fn spawn_exit_watchdog() {
    std::thread::spawn(|| {
        std::thread::sleep(EXIT_WATCHDOG);
        std::process::exit(0);
    });
}

/// Entry point called from `main()` after `cli::dispatch`. Returns `Some(PrimaryGuard)` if we are the primary instance, or `None` if
/// we signaled an existing instance and should exit 0 immediately. On lock-dir error, falls through so startup is never blocked.
pub fn acquire(version: &str, updated_flag: bool) -> Option<PrimaryGuard> {
    let Ok(cfg_path) = crate::config::config_path_on_disk() else { return None };
    let dir = cfg_path.parent()?;
    let exe = crate::paths::launcher_path().unwrap_or_default();
    match acquire_in(dir, version, &exe, updated_flag) {
        Ok(Acquired::Primary(g)) => Some(g),
        Ok(Acquired::Secondary) => {
            std::process::exit(0);
        }
        Err(e) => {
            diagnostic!("single_instance: {e}");
            None
        }
    }
}

/// Why the launcher must not restart right now (game, setup, world server, update, download, shader repack).
pub fn busy_reason_for_restart(app: &AppHandle) -> Option<String> {
    if crate::window::editor_dirty() {
        return Some(crate::window::EDITOR_UNSAVED.into());
    }
    if crate::guard::game_running(&app.play()) {
        return Some("The game is running. Close it first, then restart the launcher.".into());
    }
    if app.setup().running() || app.setup().unpack_running.load(std::sync::atomic::Ordering::SeqCst) {
        return Some("Setup is running. Let it finish or pause it first.".into());
    }
    if app.updates().busy() {
        return Some("An update is already being installed.".into());
    }
    if app.storage().running.load(std::sync::atomic::Ordering::SeqCst) {
        return Some("Shader files are being repacked. Let it finish or stop it first.".into());
    }
    if app.dlss().running() {
        return Some("The DLSS download is running. Let it finish first.".into());
    }
    if crate::world_server::is_running(app.world_server().inner()) {
        return Some("A co-op world server is running. Stop it first, then restart the launcher.".into());
    }
    if let Some(why) = crate::zonith_cmds::busy_reason() {
        return Some(why.into());
    }
    if let Some(why) = crate::crest_cmds::busy_reason() {
        return Some(why.into());
    }
    None
}

/// Which executable to start on a disk-newer restart: prefers the new launcher name beside an old-name launcher if present.
pub fn resolve_restart_exe(current: &Path, caller_exe: Option<&Path>, host: Host) -> PathBuf {
    if let Some(c) = caller_exe.filter(|p| !p.as_os_str().is_empty() && p.is_file()) {
        return c.to_path_buf();
    }
    if release_names::is_new_name(current, host) == Some(false) {
        if let Some(new_path) = release_names::other_name(current, host).filter(|p| p.is_file()) {
            return new_path;
        }
    }
    current.to_path_buf()
}

fn spawn_replacement(path: &Path, dir: &Path) -> std::io::Result<()> {
    let mut cmd = crate::host::command(path);
    #[cfg(not(windows))]
    if std::env::var("APPDIR").is_ok_and(|d| !d.is_empty() && !d.contains(".mount_")) {
        cmd.env("APPIMAGE_EXTRACT_AND_RUN", "1");
    }
    cmd.current_dir(dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd.spawn().map(drop)
}

fn bring_to_front(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Connects the primary listener to the Tauri `AppHandle` once the main window exists.
pub fn attach_app(app: AppHandle, guard: PrimaryGuard) {
    let running_ver = app.package_info().version.to_string();
    spawn_listener(guard, move |msg| {
        let caller_newer = match (Version::parse(&msg.caller_version), Version::parse(&running_ver)) {
            (Some(c), Some(r)) => c > r,
            _ => false,
        };
        let disk_newer = caller_newer || check_disk_newer();
        if disk_newer {
            if busy_reason_for_restart(&app).is_none() {
                if let Some(cur) = crate::paths::launcher_path() {
                    let caller_path = (!msg.caller_exe.is_empty()).then(|| PathBuf::from(&msg.caller_exe));
                    let target = resolve_restart_exe(&cur, caller_path.as_deref(), Host::HERE);
                    let dir = target.parent().map(Path::to_path_buf).unwrap_or_else(crate::paths::exe_dir);
                    release();
                    if spawn_replacement(&target, &dir).is_ok() {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.hide();
                        }
                        spawn_exit_watchdog();
                        app.exit(0);
                        return;
                    }
                }
            }
            crate::update_schedule::set_disk_newer(&app);
        }
        bring_to_front(&app);
    });
}

/// Restarts into the newer launcher installed on disk (called when the player presses "Restart launcher").
#[tauri::command]
pub fn restart_launcher(app: AppHandle) -> Result<(), String> {
    if let Some(why) = busy_reason_for_restart(&app) {
        return Err(why);
    }
    let cur = crate::paths::launcher_path().ok_or("Could not find the launcher's file on disk.")?;
    let target = resolve_restart_exe(&cur, None, Host::HERE);
    if !target.is_file() {
        return Err("The launcher file on disk could not be found.".into());
    }
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_else(crate::paths::exe_dir);
    crate::relay_cmds::stop_relay(&app);
    release();
    spawn_replacement(&target, &dir).map_err(|e| format!("Could not restart the launcher: {e}"))?;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    spawn_exit_watchdog();
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("recompia-single-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn secondary_pings_primary_and_returns_secondary() {
        let d = tmp("handoff");
        let exe = d.join("Recompia.exe");
        let Acquired::Primary(guard) = acquire_in(&d, "0.26.0", &exe, false).unwrap() else {
            panic!("expected primary");
        };
        let (tx, rx) = mpsc::channel();
        // Keep the guard's lock inside the test scope so HELD_LOCK is not shared across parallel tests.
        let PrimaryGuard { _lock, listener, token, info_path: _ } = guard;
        std::thread::spawn(move || {
            if let Ok((conn, _)) = listener.accept() {
                let mut reader = BufReader::new(conn.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let mut parts = line.trim_end_matches(['\r', '\n']).splitn(3, '\t');
                let tok = parts.next().unwrap_or("");
                let ver = parts.next().unwrap_or("").to_string();
                let caller_exe = parts.next().unwrap_or("").to_string();
                assert_eq!(tok, token);
                let mut w = reader.into_inner();
                w.write_all(b"OK\n").unwrap();
                tx.send(WakeMessage { caller_version: ver, caller_exe }).unwrap();
            }
        });

        let second = acquire_in(&d, "0.27.0", &exe, false).unwrap();
        assert!(matches!(second, Acquired::Secondary));
        let msg = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(msg.caller_version, "0.27.0");
        drop(_lock);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn updated_start_waits_for_exiting_primary_to_drop_lock() {
        let d = tmp("updated-handoff");
        let exe = d.join("Recompia.exe");
        let Acquired::Primary(guard) = acquire_in(&d, "0.26.0", &exe, false).unwrap() else {
            panic!("expected primary");
        };
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            drop(guard);
        });
        let got = acquire_in(&d, "0.27.0", &exe, true).unwrap();
        assert!(matches!(got, Acquired::Primary(_)), "--updated should become primary once old launcher exits");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn disk_newer_detects_replaced_binary_without_false_positives() {
        let d = tmp("disk-newer");
        let exe = d.join("Recompia.exe");
        fs::write(&exe, b"old-binary-v1").unwrap();
        let snap = snapshot_file(&exe).unwrap();
        assert!(!disk_changed_since(&snap, Host::Windows));

        // Same content rewritten (e.g. mtime bump): no false positive
        fs::write(&exe, b"old-binary-v1").unwrap();
        assert!(!disk_changed_since(&snap, Host::Windows));

        // Replaced with newer binary content: detected!
        fs::write(&exe, b"new-binary-v2-larger").unwrap();
        assert!(disk_changed_since(&snap, Host::Windows));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn resolve_restart_prefers_new_name_after_rename() {
        let d = tmp("rename-restart");
        let old = d.join("PokopiaLauncher.exe");
        let new = d.join("Recompia.exe");
        fs::write(&old, b"old").unwrap();
        assert_eq!(resolve_restart_exe(&old, None, Host::Windows), old);
        fs::write(&new, b"new").unwrap();
        assert_eq!(resolve_restart_exe(&old, None, Host::Windows), new);
        let _ = fs::remove_dir_all(&d);
    }
}
