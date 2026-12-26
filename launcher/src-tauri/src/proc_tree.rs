//! Ties the processes Set up starts (the game build, the shader tools) and the processes they start in turn to the
//! launcher's life, so they end when the launcher closes or crashes. A build left running kept writing into build/ under
//! the next Set up: two lifts of main share build/lift/main/.lean-flows, each clears it, and the newer one failed with
//! "No such file or directory: ...\.lean-flows\<n>.pkl".
//!
//! Windows: one job object for the launcher, KILL_ON_JOB_CLOSE. Its handle is never closed by us; the system closes it when
//! the launcher exits, however it exits, and that ends every process in the job. Processes a child starts join its job.
//! Linux: PR_SET_PDEATHSIG sends the child SIGTERM when the launcher thread that started it goes away (each caller waits for
//! its child on that thread); pkp_build.py answers SIGTERM by ending its whole process group. macOS has no such signal.
//!
//! Never used for the game itself: a player may close the launcher while playing.

use std::process::{Child, Command};

/// `cmd.spawn()`, with the child (and what it starts) ending when the launcher does.
pub fn spawn(cmd: &mut Command) -> std::io::Result<Child> {
    #[cfg(target_os = "linux")]
    end_with_launcher(cmd);
    let child = cmd.spawn()?;
    #[cfg(windows)]
    job::adopt(&child);
    #[cfg(target_os = "linux")]
    linux_cpu::track(child.id());
    Ok(child)
}

/// Cumulative CPU time (user + kernel, in milliseconds) used by setup child processes managed by this module,
/// when the host platform provides it. None on platforms without child-tree CPU accounting (or before any job exists).
#[allow(dead_code)] // standalone examples include proc_tree.rs directly without setup_job.rs
pub fn cpu_ms() -> Option<u64> {
    #[cfg(windows)]
    {
        job::cpu_ms()
    }
    #[cfg(target_os = "linux")]
    {
        linux_cpu::cpu_ms()
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        None
    }
}

#[cfg(target_os = "linux")]
fn end_with_launcher(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    let launcher = std::process::id() as libc::pid_t;
    // SAFETY: prctl, getppid and raise are async-signal-safe, which is all pre_exec asks of the closure
    unsafe {
        cmd.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM as libc::c_ulong) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            // the launcher went away between fork and prctl: the signal will never come
            if libc::getppid() != launcher {
                libc::raise(libc::SIGTERM);
            }
            Ok(())
        });
    }
}

#[cfg(target_os = "linux")]
mod linux_cpu {
    use std::collections::{HashMap, HashSet};
    use std::fs;
    use std::sync::Mutex;

    static ROOTS: Mutex<Vec<u32>> = Mutex::new(Vec::new());

    pub fn track(pid: u32) {
        if let Ok(mut list) = ROOTS.lock() {
            list.retain(|&p| fs::metadata(format!("/proc/{p}")).is_ok());
            list.push(pid);
        }
    }

    fn parse_stat(text: &str) -> Option<(u32, u64)> {
        let end_comm = text.rfind(')')?;
        let rest: Vec<&str> = text.get(end_comm + 2..)?.split_whitespace().collect();
        // After ") ": [0]=state, [1]=ppid, ..., [11]=utime, [12]=stime
        let ppid = rest.get(1)?.parse::<u32>().ok()?;
        let utime = rest.get(11)?.parse::<u64>().ok()?;
        let stime = rest.get(12)?.parse::<u64>().ok()?;
        Some((ppid, utime.saturating_add(stime)))
    }

    #[allow(dead_code)]
    pub fn cpu_ms() -> Option<u64> {
        let roots: Vec<u32> = {
            let mut list = ROOTS.lock().ok()?;
            list.retain(|&p| fs::metadata(format!("/proc/{p}")).is_ok());
            list.clone()
        };
        if roots.is_empty() {
            return None;
        }
        let ticks_per_sec = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        if ticks_per_sec <= 0 {
            return None;
        }
        let mut by_ppid: HashMap<u32, Vec<(u32, u64)>> = HashMap::new();
        let mut by_pid: HashMap<u32, u64> = HashMap::new();
        for entry in fs::read_dir("/proc").ok()?.flatten() {
            let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
                continue;
            };
            let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else {
                continue;
            };
            if let Some((ppid, ticks)) = parse_stat(&stat) {
                by_pid.insert(pid, ticks);
                by_ppid.entry(ppid).or_default().push((pid, ticks));
            }
        }
        let mut seen = HashSet::new();
        let mut stack = roots;
        let mut total_ticks = 0u64;
        while let Some(pid) = stack.pop() {
            if !seen.insert(pid) {
                continue;
            }
            if let Some(&ticks) = by_pid.get(&pid) {
                total_ticks = total_ticks.saturating_add(ticks);
            }
            if let Some(children) = by_ppid.get(&pid) {
                for &(child_pid, _) in children {
                    stack.push(child_pid);
                }
            }
        }
        Some(total_ticks.saturating_mul(1000) / (ticks_per_sec as u64))
    }
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use std::sync::OnceLock;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    struct Job(HANDLE);
    // SAFETY: a job object handle may be used from any thread
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    fn job() -> Option<&'static Job> {
        static JOB: OnceLock<Option<Job>> = OnceLock::new();
        JOB.get_or_init(|| unsafe {
            let h = CreateJobObjectW(None, windows::core::PCWSTR::null()).ok()?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
            if SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const _, size).is_err() {
                let _ = CloseHandle(h);
                return None;
            }
            Some(Job(h))
        })
        .as_ref()
    }

    /// Puts the child in the launcher's job. The child is assigned just after it starts; the scripts take far longer than
    /// that to start their own processes, which then join the job. Without a job (the call failed) the child runs as before.
    pub fn adopt(child: &Child) {
        if let Some(j) = job() {
            // SAFETY: both handles are open for the duration of the call
            let _ = unsafe { AssignProcessToJobObject(j.0, HANDLE(child.as_raw_handle())) };
        }
    }

    /// Total CPU time (user + kernel, ms) across all processes in the setup job object (including exited grandchildren).
    #[allow(dead_code)]
    pub fn cpu_ms() -> Option<u64> {
        let j = job()?;
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        let size = std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32;
        // SAFETY: `j.0` is an open job object handle and `info` has size `size`.
        unsafe {
            QueryInformationJobObject(
                Some(j.0),
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as *mut _,
                size,
                None,
            )
            .ok()?;
        }
        let ticks_100ns = info.TotalUserTime.saturating_add(info.TotalKernelTime).max(0) as u64;
        Some(ticks_100ns / 10_000)
    }
}
