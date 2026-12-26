// SPDX-License-Identifier: GPL-3.0-or-later
//! First-run setup: the build and shader job on a worker thread, its progress and the preflight checks.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;
use tauri::AppHandle;

use crate::states::SetupArg;
use crate::config::{game_dir, load_config};
use crate::guard::{ensure_idle, Need};
use crate::paths::{exe_dir, game_dir_of};
use crate::readiness::setup_started;
use crate::shaders::RunState;
use crate::{gamebuild, play, preflight, proc_tree, setup_run, setuplog, shaders};

/// Minimum CPU-time increase (ms) to count the setup child tree as actively using the CPU.
const CPU_ACTIVE_DELTA_MS: u64 = 20;
/// How long (ms) CPU time must remain flat before reporting `cpu_active = Some(false)`.
const CPU_IDLE_WINDOW_MS: u64 = 30_000;

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Default)]
pub struct SetupActivity {
    last_key: (String, u64, u64, String),
    last_change_ms: Option<u64>,
    cpu_sample: Option<u64>,
    last_cpu_active_ms: Option<u64>,
}

impl SetupActivity {
    pub fn record(&mut self, p: &shaders::Progress, now_ms: u64, cpu_ms: Option<u64>) {
        if p.state != RunState::Running {
            *self = Self::default();
            return;
        }
        let key = (p.phase.clone(), p.done, p.total, p.message.clone());
        if self.last_change_ms.is_none() || self.last_key != key {
            self.last_key = key;
            self.last_change_ms = Some(now_ms);
        }
        if let Some(c) = cpu_ms {
            if self.cpu_sample.is_none() || self.cpu_sample.is_some_and(|prev| c >= prev.saturating_add(CPU_ACTIVE_DELTA_MS)) {
                self.cpu_sample = Some(c);
                self.last_cpu_active_ms = Some(now_ms);
            }
        }
    }

    pub fn sample_cpu(&mut self, running: bool, now_ms: u64, cpu_ms: Option<u64>) -> Option<bool> {
        if !running {
            return None;
        }
        let c = cpu_ms?;
        match self.cpu_sample {
            None => {
                self.cpu_sample = Some(c);
                self.last_cpu_active_ms = Some(now_ms);
                None
            }
            Some(prev) if c >= prev.saturating_add(CPU_ACTIVE_DELTA_MS) => {
                self.cpu_sample = Some(c);
                self.last_cpu_active_ms = Some(now_ms);
                Some(true)
            }
            Some(_) => {
                let last_active = self.last_cpu_active_ms.unwrap_or(now_ms);
                Some(now_ms.saturating_sub(last_active) < CPU_IDLE_WINDOW_MS)
            }
        }
    }
}

/// Shader setup: the running job's progress and its cancel flag.
#[derive(Default)]
pub struct SetupState {
    pub progress: Mutex<shaders::Progress>,
    pub activity: Mutex<SetupActivity>,
    pub cancel: AtomicBool,
    /// A game package (.nup / .nx / DLC .nsp) unpack is currently running.
    pub unpack_running: AtomicBool,
    /// Cancel flag of a running game package unpack.
    pub unpack_cancel: AtomicBool,
}

impl SetupState {
    pub fn running(&self) -> bool {
        self.progress.lock().unwrap().state == RunState::Running
    }
}

#[derive(Serialize)]
pub struct SetupStatus {
    pub progress: shaders::Progress,
    /// setup.json says finished and the cache is there
    pub complete: bool,
    /// an earlier setup started (Set up continues it)
    pub started: bool,
    /// pkp.exe is from an older release whose game code this one changes: Set up rebuilds it
    pub rebuild: bool,
    /// Unix epoch ms when running setup last reported a new phase/count/message (None when idle)
    pub last_change_ms: Option<u64>,
    /// Whether the setup child process tree is still using CPU (None when unavailable or idle)
    pub cpu_active: Option<bool>,
}

#[tauri::command]
pub fn setup_status(app: AppHandle, state: SetupArg) -> SetupStatus {
    let dir = game_dir(&app);
    let progress = state.progress.lock().unwrap().clone();
    let running = progress.state == RunState::Running;
    let (last_change_ms, cpu_active) = {
        let mut act = state.activity.lock().unwrap();
        let cpu = act.sample_cpu(running, now_epoch_ms(), if running { proc_tree::cpu_ms() } else { None });
        (if running { act.last_change_ms } else { None }, cpu)
    };
    let tools_dir = exe_dir().join("tools");
    let options = load_config(&app).build_options();
    let state = if gamebuild::is_package_b(&tools_dir) { gamebuild::built_state(&dir, &tools_dir, options) } else { gamebuild::Built::Current };
    let started = setup_started(&dir);
    SetupStatus {
        progress,
        complete: state == gamebuild::Built::Current && shaders::is_complete(&dir),
        started,
        rebuild: matches!(state, gamebuild::Built::Stale | gamebuild::Built::Relink),
        last_change_ms,
        cpu_active,
    }
}

/// The co-op programs, for the Co-op page. Asks the build script (a second), so it runs off the UI thread.
#[tauri::command]
pub async fn coop_setup(app: AppHandle) -> Result<gamebuild::Coop, String> {
    let dir = game_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let tools = exe_dir().join("tools");
        if !gamebuild::is_package_b(&tools) && crate::world_server::has_programs(&dir) {
            return gamebuild::Coop { state: "ready", error: String::new() }; // a development tree: CMake built them
        }
        gamebuild::coop_state(&dir, &tools)
    })
    .await
    .map_err(|e| e.to_string())
}

/// First-run setup: (a) the pkp.ini paths, (b) in a model (b) release, pkp.exe built from the player's dump
/// (gamebuild.rs), (c) the shader cache in shader_cache/spirv, (d) the co-op programs once the player asked for them (`coop`), on a worker thread with "setup-status" events.
#[tauri::command]
pub fn start_setup(app: AppHandle, state: SetupArg, gentle: Option<bool>, coop: Option<bool>) -> Result<(), String> {
    ensure_idle(&app, &[Need::Update, Need::Storage])?;
    let cfg = load_config(&app);
    if coop == Some(true) {
        gamebuild::want_coop(&game_dir_of(&cfg))?;
    }
    let st = state.inner().clone();
    {
        let mut p = st.progress.lock().unwrap();
        if p.state == RunState::Running {
            return Err("Setup is already running.".into());
        }
        st.cancel.store(false, Ordering::SeqCst);
        let init = setup_run::checking();
        st.activity.lock().unwrap().record(&init, now_epoch_ms(), proc_tree::cpu_ms());
        *p = init;
    }
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let _awake = crate::keep_awake::hold("Setting up Recompia");
        let dir = game_dir_of(&cfg);
        let mut taskbar = crate::window::TaskbarProgress::default();
        let mut guard = crate::window::TaskbarGuard::new(app.clone());
        let mut emit = |mut p: shaders::Progress| {
            let cpu = if p.state == RunState::Running { proc_tree::cpu_ms() } else { None };
            st.activity.lock().unwrap().record(&p, now_epoch_ms(), cpu);
            if let Some(action) = taskbar.update_setup(&p) {
                if action == crate::window::TaskbarAction::ClearAndNotify {
                    guard.mark_cleared();
                }
                crate::window::apply_taskbar(&app, action);
            }
            p.overall_pct = if p.state == RunState::Running { taskbar.overall_pct() } else { None };
            *st.progress.lock().unwrap() = p.clone();
            let _ = app.emit("setup-status", p);
        };
        let end = setup_run::run(&dir, &cfg, gentle.unwrap_or(cfg.gentle_build), &st.cancel, &mut emit);
        let elapsed = started.elapsed();
        let end_state = end.state;
        emit(end);
        match end_state {
            RunState::Done => crate::notify::task_ended(&app, "Recompia", "Setup finished. Ready to play.", "", elapsed, false, false),
            RunState::Error => crate::notify::task_ended(&app, "Recompia", "Setup stopped with an error.", "", elapsed, true, false),
            _ => {}
        }
    });
    Ok(())
}

/// The checks shown before Set up starts (preflight.rs). Reads the disk and loads Vulkan, so it runs off the UI thread.
#[tauri::command]
pub async fn preflight(app: AppHandle) -> Result<preflight::Report, String> {
    let cfg = load_config(&app);
    let dir = game_dir_of(&cfg);
    let compact = !cfg.loose_shaders;
    let tools_dir = exe_dir().join("tools");
    tauri::async_runtime::spawn_blocking(move || {
        let build_pending = gamebuild::is_package_b(&tools_dir) && !gamebuild::is_built(&dir, &tools_dir, cfg.build_options());
        let facts = preflight::probe(&dir, &preflight::remaining_of(&dir, build_pending, compact));
        let report = preflight::evaluate(&facts);
        // into the setup log too: a failed setup report then shows what the PC looked like
        let log = setuplog::SetupLog::open(&dir);
        for c in &report.checks {
            log.line(&format!("preflight {:?}: {}: {}", c.level, c.title, c.detail));
        }
        report
    })
    .await
    .map_err(|e| e.to_string())
}

/// Opens setup.log (next to pkp.exe) in the default editor.
#[tauri::command]
pub fn open_setup_log(app: AppHandle) -> Result<(), String> {
    let path = setuplog::path_of(&game_dir(&app));
    if !path.is_file() {
        return Err("There is no setup log yet: it is written when Set up starts.".into());
    }
    play::open_with_shell(&path)
}

#[tauri::command]
pub fn cancel_setup(state: SetupArg) {
    state.cancel.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prog(phase: &str, done: u64, total: u64, msg: &str) -> shaders::Progress {
        shaders::Progress { state: RunState::Running, phase: phase.into(), done, total, message: msg.into(), overall_pct: None }
    }

    #[test]
    fn activity_tracks_last_change_and_cpu_usage() {
        let mut act = SetupActivity::default();
        let p1 = prog("link", 0, 1, "Linking pkp.exe");
        act.record(&p1, 10_000, Some(1000));
        assert_eq!(act.last_change_ms, Some(10_000));

        // Identical progress does not advance last_change_ms
        act.record(&p1, 50_000, Some(1000));
        assert_eq!(act.last_change_ms, Some(10_000));

        // CPU flat beyond window reports Some(false)
        assert_eq!(act.sample_cpu(true, 50_000, Some(1000)), Some(false));

        // CPU advancing reports Some(true)
        assert_eq!(act.sample_cpu(true, 60_000, Some(1250)), Some(true));

        // New progress advances last_change_ms
        let p2 = prog("finish", 1, 1, "Done");
        act.record(&p2, 65_000, Some(1300));
        assert_eq!(act.last_change_ms, Some(65_000));

        // Ending setup clears activity
        let done = shaders::Progress { state: RunState::Done, ..Default::default() };
        act.record(&done, 70_000, None);
        assert_eq!(act.last_change_ms, None);
        assert_eq!(act.sample_cpu(false, 70_000, Some(1300)), None);
    }

    #[test]
    fn activity_handles_unavailable_cpu() {
        let mut act = SetupActivity::default();
        act.record(&prog("lift", 1, 4, "Lifting"), 1_000, None);
        assert_eq!(act.sample_cpu(true, 100_000, None), None);
    }
}
