// SPDX-License-Identifier: GPL-3.0-or-later
//! Where the window opens and where it was left, close confirmation when background work or a hosted world runs,
//! and taskbar progress / user attention for setup.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Emitter, Listener, Manager, UserAttentionType, WindowEvent};

use crate::config::{load_config, save_config, WindowPlace};
use crate::shaders::{self, RunState};
use crate::states::States;

/// How long Rust waits for the page to acknowledge `"close-requested"` before assuming the webview is dead/unloaded
/// and closing anyway so the window can never be locked open.
const CLOSE_ACK_TIMEOUT: Duration = Duration::from_secs(3);
/// How often an open close question looks whether its work has ended.
const CLOSE_RECHECK: Duration = Duration::from_millis(400);

/// Whether we requested user attention and should clear it once the window regains focus (Linux WMs may not clear it automatically).
static ATTENTION_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Whether the save editor page currently holds unsaved edits (reported by the page via `"editor-dirty"`).
static EDITOR_DIRTY: AtomicBool = AtomicBool::new(false);

/// Why a restart must wait while the save editor holds unsaved edits.
pub const EDITOR_UNSAVED: &str = "The save editor has unsaved changes. Write or discard them first.";

pub fn set_editor_dirty(dirty: bool) {
    EDITOR_DIRTY.store(dirty, Ordering::SeqCst);
}

pub fn editor_dirty() -> bool {
    EDITOR_DIRTY.load(Ordering::SeqCst)
}

/// A handheld's logical screen is smaller than the default window: there the window starts maximized, which also keeps it clear of the
/// taskbar. On a larger screen the window opens where the player left it (`saved`), else at the default size from tauri.conf.json.
pub fn fit_window(window: &tauri::WebviewWindow, saved: Option<WindowPlace>) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()? else { return Ok(()) };
    let scale = monitor.scale_factor();
    let screen = monitor.size().to_logical::<f64>(scale);
    if screen.width <= 1400.0 || screen.height < 800.0 {
        return window.maximize();
    }
    // the size the player left it at, if it still fits this screen (another monitor may be gone since)
    if let Some(p) = saved.filter(|p| p.width >= 900.0 && p.height >= 440.0 && p.width <= screen.width && p.height <= screen.height) {
        window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(p.width, p.height)))?;
        // placed only where a monitor still is; Wayland ignores the position and the compositor places it
        let on_screen = window.available_monitors()?.iter().any(|m| {
            let (o, sz) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
            p.x + 40.0 >= o.x && p.y + 20.0 >= o.y && p.x + 40.0 <= o.x + sz.width && p.y + 20.0 <= o.y + sz.height
        });
        if on_screen {
            window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(p.x, p.y)))?;
        }
    }
    Ok(())
}

/// The window's size and place as it closes, for the next start (fit_window). A maximized window keeps what was saved before.
pub fn place_of(window: &tauri::Window) -> Option<WindowPlace> {
    if window.is_maximized().unwrap_or(true) || window.is_minimized().unwrap_or(true) {
        return None;
    }
    let scale = window.scale_factor().ok()?;
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    let pos = window.outer_position().ok()?.to_logical::<f64>(scale);
    // a closing window can report a degenerate size: never let it replace a good saved place
    (size.width >= 900.0 && size.height >= 440.0).then_some(WindowPlace { x: pos.x, y: pos.y, width: size.width, height: size.height })
}

fn save_window_place(window: &tauri::Window) {
    if let Some(place) = place_of(window) {
        let app = window.app_handle();
        let mut cfg = load_config(app);
        if cfg.window != Some(place) {
            cfg.window = Some(place);
            let _ = save_config(app.clone(), cfg);
        }
    }
}

/// A game the launcher started (play.rs, zonith_cmds.rs, crest_cmds.rs) is up: the window gets out of its way when the player asked
/// for that (launcher.json minimize_on_play, passed as `on`). `restore_after_play` brings it back when the game ends.
pub fn minimize_for_play(app: &tauri::AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window("main").filter(|_| on) {
        let _ = w.minimize();
    }
}

/// The game ended: the window minimised for it comes back, in front.
pub fn restore_after_play(app: &tauri::AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window("main").filter(|_| on) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// ---- Close confirmation gate -------------------------------------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
struct CloseRequestPayload {
    id: u64,
    reasons: Vec<&'static str>,
}

#[derive(Deserialize)]
struct CloseAckPayload {
    id: u64,
}

#[derive(Deserialize)]
struct CloseAnswerPayload {
    id: u64,
    close: bool,
}

#[derive(Deserialize)]
struct EditorDirtyPayload {
    dirty: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CloseDecision {
    Ignore,
    KeepOpen,
    CloseNow,
}

#[derive(Default)]
struct CloseGate {
    next_id: u64,
    pending: Option<(u64, bool)>, // (id, acked)
    closing: bool,
}

impl CloseGate {
    fn is_closing(&self) -> bool {
        self.closing
    }

    /// Starts (or re-pings) a close prompt. Returns None if teardown is already in flight.
    fn request(&mut self) -> Option<u64> {
        if self.closing {
            return None;
        }
        self.next_id += 1;
        let id = self.next_id;
        self.pending = Some((id, false));
        Some(id)
    }

    /// Page acknowledged that it received `"close-requested"` and owns the dialog.
    fn ack(&mut self, id: u64) -> bool {
        if let Some((pid, acked)) = &mut self.pending {
            if *pid == id {
                *acked = true;
                return true;
            }
        }
        false
    }

    /// Watchdog check: returns true if `id` is still pending and unacknowledged, transitioning to `closing`.
    fn expire(&mut self, id: u64) -> bool {
        if self.closing {
            return false;
        }
        if matches!(self.pending, Some((pid, false)) if pid == id) {
            self.pending = None;
            self.closing = true;
            return true;
        }
        false
    }

    /// Whether the watchdog for `id` still needs to wait.
    fn waiting_ack(&self, id: u64) -> bool {
        !self.closing && matches!(self.pending, Some((pid, false)) if pid == id)
    }

    /// User answered the dialog (`close`: true = Close anyway, false = Keep open).
    fn answer(&mut self, id: u64, close: bool, applying: bool) -> CloseDecision {
        if self.closing {
            return CloseDecision::Ignore;
        }
        let Some((pid, _)) = self.pending else {
            return CloseDecision::Ignore;
        };
        if close {
            // Accept Close anyway even if a second X click bumped `pid` right as the user clicked Close anyway.
            if id > pid {
                return CloseDecision::Ignore;
            }
            self.pending = None;
            if applying {
                return CloseDecision::KeepOpen;
            }
            self.closing = true;
            CloseDecision::CloseNow
        } else {
            if id != pid {
                return CloseDecision::Ignore;
            }
            self.pending = None;
            CloseDecision::KeepOpen
        }
    }

    /// Whether the question `id` is on screen and not answered.
    fn asking(&self, id: u64) -> bool {
        !self.closing && matches!(self.pending, Some((pid, _)) if pid == id)
    }

    /// The work the question `id` was about has ended by itself: the window closes as the player asked. False: answered meanwhile.
    fn work_ended(&mut self, id: u64) -> bool {
        if !self.asking(id) {
            return false;
        }
        self.pending = None;
        self.closing = true;
        true
    }

    fn abort_closing(&mut self) {
        self.closing = false;
    }
}

struct CloseCoordinator {
    gate: Mutex<CloseGate>,
    cv: Condvar,
}

impl CloseCoordinator {
    fn new() -> Self {
        Self { gate: Mutex::new(CloseGate::default()), cv: Condvar::new() }
    }
}

static CLOSE: LazyLock<CloseCoordinator> = LazyLock::new(CloseCoordinator::new);

#[derive(Default, Clone, Copy)]
struct CloseFlags {
    setup: bool,
    world: bool,
    storage: bool,
    update: bool,
    download: bool,
    game: bool,
    editor: bool,
}

fn collect_close_reasons(f: CloseFlags) -> Vec<&'static str> {
    let mut reasons = Vec::new();
    if f.setup {
        reasons.push("setup");
    }
    if f.world {
        reasons.push("world");
    }
    if f.storage {
        reasons.push("storage");
    }
    if f.update {
        reasons.push("update");
    }
    if f.download {
        reasons.push("download");
    }
    if f.game {
        reasons.push("game");
    }
    if f.editor {
        reasons.push("editor");
    }
    reasons
}

/// What background work, running game, unsaved save edits, or hosted world currently needs confirmation before closing the window.
pub fn active_close_reasons(window: &tauri::Window) -> Vec<&'static str> {
    let recompia_running = window
        .play()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .state
        == crate::play::GameState::Running;
    collect_close_reasons(CloseFlags {
        setup: window.setup().running()
            || window.setup().unpack_running.load(Ordering::SeqCst)
            || crate::crest_cmds::preparing(),
        world: crate::world_server::is_running(window.world_server().inner()),
        storage: window.storage().running.load(Ordering::SeqCst),
        update: window.updates().busy() && !window.updates().applying(),
        download: window.dlss().running()
            || crate::zonith_cmds::job_running()
            || crate::crest_cmds::downloading(),
        game: recompia_running
            || crate::zonith_cmds::game_running()
            || crate::crest_cmds::game_running(),
        editor: editor_dirty(),
    })
}

/// Registers the page's `"close-ack"`, `"close-answer"`, and `"editor-dirty"` event listeners once at startup (main.rs).
pub fn init(app: &AppHandle) {
    let handle_ack = app.clone();
    handle_ack.listen("close-ack", |ev| {
        if let Ok(p) = serde_json::from_str::<CloseAckPayload>(ev.payload()) {
            let mut g = CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner());
            if g.ack(p.id) {
                CLOSE.cv.notify_all();
            }
        }
    });

    app.listen("editor-dirty", |ev| {
        if let Ok(p) = serde_json::from_str::<EditorDirtyPayload>(ev.payload()) {
            set_editor_dirty(p.dirty);
        }
    });

    let handle_ans = app.clone();
    app.listen("close-answer", move |ev| {
        let Ok(p) = serde_json::from_str::<CloseAnswerPayload>(ev.payload()) else { return };
        let Some(win) = handle_ans.get_webview_window("main") else { return };
        let applying = handle_ans.updates().applying();
        let decision = {
            let mut g = CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner());
            let d = g.answer(p.id, p.close, applying);
            CLOSE.cv.notify_all();
            d
        };
        if decision == CloseDecision::CloseNow {
            perform_close(win.as_ref().window());
        }
    });
}

/// Performs the actual close after confirmation (or ack timeout): saves window place, signals background work to stop,
/// stops a running local world server gracefully so it saves, then destroys the window.
fn perform_close(window: tauri::Window) {
    if window.updates().applying() {
        let mut g = CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner());
        g.abort_closing();
        return;
    }
    save_window_place(&window);
    window.setup().cancel.store(true, Ordering::SeqCst);
    window.setup().unpack_cancel.store(true, Ordering::SeqCst);
    window.storage().cancel.store(true, Ordering::SeqCst);
    window.updates().cancel();
    crate::zonith_cmds::zonith_cancel();
    crate::crest_cmds::crest_cancel();
    let _ = window.set_progress_bar(ProgressBarState { status: Some(ProgressBarStatus::None), progress: None });

    let ws = window.world_server().inner().clone();
    if crate::world_server::is_running(&ws) {
        std::thread::spawn(move || {
            let _ = crate::world_server::stop_server(&ws);
            let _ = window.destroy();
        });
    } else {
        let _ = window.destroy();
    }
}

/// Close and focus handling:
/// - An update moving files keeps the window open without prompting.
/// - Setup, shader packing, downloads/updates, or a hosted world prompt the page once and wait for its answer,
///   with an ack timeout so a dead or unloaded page can never lock the window open.
/// - Otherwise the window's place is saved and it closes immediately.
pub fn on_event(window: &tauri::Window, event: &WindowEvent) {
    match event {
        WindowEvent::Focused(true) => {
            if ATTENTION_REQUESTED.swap(false, Ordering::SeqCst) {
                let _ = window.request_user_attention(None);
            }
            crate::update_schedule::on_focus(window.app_handle());
        }
        WindowEvent::CloseRequested { api, .. } => {
            if window.updates().applying() {
                api.prevent_close();
                return;
            }
            {
                let g = CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner());
                if g.is_closing() {
                    api.prevent_close();
                    return;
                }
            }
            let reasons = active_close_reasons(window);
            if reasons.is_empty() {
                save_window_place(window);
                return;
            }
            api.prevent_close();
            let id = {
                let mut g = CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner());
                let Some(id) = g.request() else { return };
                CLOSE.cv.notify_all();
                id
            };
            let _ = window.emit("close-requested", CloseRequestPayload { id, reasons });
            let win = window.clone();
            std::thread::spawn(move || {
                let deadline = Instant::now() + CLOSE_ACK_TIMEOUT;
                let mut g = CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner());
                while g.waiting_ack(id) {
                    let Some(rem) = deadline.checked_duration_since(Instant::now()) else { break };
                    let (guard, res) = CLOSE.cv.wait_timeout(g, rem).unwrap_or_else(|e| e.into_inner());
                    g = guard;
                    if res.timed_out() {
                        break;
                    }
                }
                let expired = g.expire(id);
                drop(g);
                if expired {
                    perform_close(win);
                    return;
                }
                // the question is open: once nothing needs it any more (the save's backup is made, the download is in) it answers itself
                loop {
                    std::thread::sleep(CLOSE_RECHECK);
                    if !CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner()).asking(id) {
                        return;
                    }
                    if active_close_reasons(&win).is_empty() && CLOSE.gate.lock().unwrap_or_else(|e| e.into_inner()).work_ended(id) {
                        perform_close(win);
                        return;
                    }
                }
            });
        }
        _ => {}
    }
}

// ---- Taskbar progress & attention for setup ----------------------------------------------------------------------------------------

const SETUP_STEPS: f64 = 3.0;

/// Step index and [from, to] percentage within that step for Recompia setup phases (matching src/action.js PHASES).
fn setup_phase_range(phase: &str) -> Option<(u8, f64, f64)> {
    match phase {
        "check" => Some((0, 0.0, 0.0)),
        "tools" => Some((0, 0.0, 5.0)),
        "verify" => Some((0, 5.0, 10.0)),
        "lift" => Some((0, 10.0, 35.0)),
        "profile" => Some((0, 10.0, 100.0)),
        "compile" => Some((0, 35.0, 95.0)),
        "link" => Some((0, 95.0, 100.0)),
        "finish" => Some((0, 100.0, 100.0)),
        "extract" => Some((1, 0.0, 5.0)),
        "recheck" => Some((1, 5.0, 10.0)),
        "translate" => Some((1, 5.0, 98.0)),
        "linkdata" => Some((1, 98.0, 100.0)),
        "warmup" => Some((2, 0.0, 10.0)),
        "coop-lift" => Some((2, 10.0, 25.0)),
        "coop-compile" => Some((2, 25.0, 95.0)),
        "coop-link" => Some((2, 95.0, 100.0)),
        _ => None,
    }
}

/// Overall setup progress 0..=99 computed from step index + step share so it spans all setup steps cleanly.
pub fn step_overall(phase: &str, done: u64, total: u64) -> Option<u64> {
    let (step, from, to) = setup_phase_range(phase)?;
    let share = if total > 0 {
        let frac = (done.min(total) as f64) / (total as f64);
        from + (to - from) * frac
    } else {
        from
    };
    let overall = ((f64::from(step) + share / 100.0) / SETUP_STEPS * 100.0).floor();
    Some(overall.clamp(0.0, 99.0) as u64)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskbarAction {
    Indeterminate,
    Progress(u64),
    ClearAndNotify,
}

/// Monotonic taskbar progress state for a single setup run. Never jumps backwards and suppresses duplicate OS updates.
#[derive(Default, Debug)]
pub struct TaskbarProgress {
    high_water: Option<u64>,
    last: Option<TaskbarAction>,
    ended: bool,
}

impl TaskbarProgress {
    pub fn overall_pct(&self) -> Option<u64> {
        self.high_water
    }

    pub fn update_setup(&mut self, p: &shaders::Progress) -> Option<TaskbarAction> {
        match p.state {
            RunState::Running => {
                let raw = step_overall(&p.phase, p.done, p.total);
                let action = match (raw, self.high_water, p.total) {
                    (Some(0), None, 0) => TaskbarAction::Indeterminate,
                    (Some(n), prev, _) => {
                        let next = prev.map_or(n, |h| h.max(n));
                        self.high_water = Some(next);
                        TaskbarAction::Progress(next)
                    }
                    (None, Some(h), _) => TaskbarAction::Progress(h),
                    (None, None, _) => TaskbarAction::Indeterminate,
                };
                self.emit_if_changed(action)
            }
            RunState::Done | RunState::Cancelled | RunState::Error => self.finish(),
            RunState::Idle => None,
        }
    }

    pub fn update_pct(&mut self, running: bool, pct: Option<f64>) -> Option<TaskbarAction> {
        if running {
            let action = match (pct, self.high_water) {
                (Some(v), prev) if v.is_finite() => {
                    let n = v.floor().clamp(0.0, 99.0) as u64;
                    let next = prev.map_or(n, |h| h.max(n));
                    self.high_water = Some(next);
                    TaskbarAction::Progress(next)
                }
                (_, Some(h)) => TaskbarAction::Progress(h),
                (_, None) => TaskbarAction::Indeterminate,
            };
            self.emit_if_changed(action)
        } else {
            self.finish()
        }
    }

    fn emit_if_changed(&mut self, action: TaskbarAction) -> Option<TaskbarAction> {
        if self.ended || self.last == Some(action) {
            return None;
        }
        self.last = Some(action);
        Some(action)
    }

    fn finish(&mut self) -> Option<TaskbarAction> {
        if self.ended {
            return None;
        }
        self.ended = true;
        self.last = Some(TaskbarAction::ClearAndNotify);
        Some(TaskbarAction::ClearAndNotify)
    }
}

/// Requests taskbar attention once when the window is not focused (cleared automatically on focus).
pub fn notify_if_unfocused(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if !w.is_focused().unwrap_or(false) {
            ATTENTION_REQUESTED.store(true, Ordering::SeqCst);
            let _ = w.request_user_attention(Some(UserAttentionType::Informational));
        }
    }
}

/// Applies a `TaskbarAction` to the main window. Failures on platforms without taskbar progress or attention are ignored.
pub fn apply_taskbar(app: &AppHandle, action: TaskbarAction) {
    let Some(w) = app.get_webview_window("main") else { return };
    match action {
        TaskbarAction::Indeterminate => {
            let _ = w.set_progress_bar(ProgressBarState {
                status: Some(ProgressBarStatus::Indeterminate),
                progress: None,
            });
        }
        TaskbarAction::Progress(pct) => {
            let _ = w.set_progress_bar(ProgressBarState {
                status: Some(ProgressBarStatus::Normal),
                progress: Some(pct.min(100)),
            });
        }
        TaskbarAction::ClearAndNotify => {
            let _ = w.set_progress_bar(ProgressBarState {
                status: Some(ProgressBarStatus::None),
                progress: None,
            });
            if !w.is_focused().unwrap_or(false) {
                ATTENTION_REQUESTED.store(true, Ordering::SeqCst);
                let _ = w.request_user_attention(Some(UserAttentionType::Informational));
            }
        }
    }
}

/// Clears the taskbar progress bar if a setup worker exits unexpectedly (e.g. panic) before emitting its terminal state.
pub struct TaskbarGuard {
    app: AppHandle,
    cleared: bool,
}

impl TaskbarGuard {
    pub fn new(app: AppHandle) -> Self {
        Self { app, cleared: false }
    }

    pub fn mark_cleared(&mut self) {
        self.cleared = true;
    }
}

impl Drop for TaskbarGuard {
    fn drop(&mut self) {
        if !self.cleared {
            if let Some(w) = self.app.get_webview_window("main") {
                let _ = w.set_progress_bar(ProgressBarState {
                    status: Some(ProgressBarStatus::None),
                    progress: None,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prog(state: RunState, phase: &str, done: u64, total: u64) -> shaders::Progress {
        shaders::Progress { state, phase: phase.into(), done, total, message: String::new(), overall_pct: None }
    }

    #[test]
    fn close_gate_expires_when_page_never_acks() {
        let mut g = CloseGate::default();
        let id = g.request().unwrap();
        assert!(g.waiting_ack(id));
        assert!(g.expire(id), "unacked close must expire so a dead/unloaded page never locks the window");
        assert!(g.is_closing());
        assert!(g.request().is_none(), "no second prompt once closing");
    }

    #[test]
    fn close_gate_ack_stops_timeout_and_respects_user_answer() {
        let mut g = CloseGate::default();
        let id = g.request().unwrap();
        assert!(g.ack(id));
        assert!(!g.waiting_ack(id));
        assert!(!g.expire(id), "an acked dialog stays open while the player reads it");
        assert_eq!(g.answer(id, false, false), CloseDecision::KeepOpen);
        assert!(!g.is_closing());

        // Second close attempt later asks again; Close anyway closes unless an update started applying
        let id2 = g.request().unwrap();
        assert!(g.ack(id2));
        assert_eq!(g.answer(id2, true, true), CloseDecision::KeepOpen, "update moving files still blocks close");
        assert!(!g.is_closing());

        let id3 = g.request().unwrap();
        assert!(g.ack(id3));
        assert_eq!(g.answer(id3, true, false), CloseDecision::CloseNow);
        assert!(g.is_closing());
    }

    #[test]
    fn close_gate_second_click_re_pings_and_accepts_latest_answer() {
        let mut g = CloseGate::default();
        let id1 = g.request().unwrap();
        assert!(g.ack(id1));
        // Second click while dialog is open: re-pings with id2; stale KeepOpen from id1 is ignored
        let id2 = g.request().unwrap();
        assert_ne!(id1, id2);
        assert_eq!(g.answer(id1, false, false), CloseDecision::Ignore);
        assert!(g.waiting_ack(id2), "if the page froze while the dialog was open, id2 can time out and close");
        assert!(g.ack(id2));
        assert_eq!(g.answer(id2, true, false), CloseDecision::CloseNow);
    }

    #[test]
    fn close_gate_closes_by_itself_when_the_work_ends_unless_answered() {
        let mut g = CloseGate::default();
        let id = g.request().unwrap();
        g.ack(id);
        assert!(g.asking(id));
        assert!(g.work_ended(id) && g.is_closing());

        let mut g = CloseGate::default();
        let id = g.request().unwrap();
        g.ack(id);
        assert_eq!(g.answer(id, false, false), CloseDecision::KeepOpen);
        assert!(!g.work_ended(id) && !g.is_closing(), "Keep open stays open when the work ends later");
        let (a, b) = (g.request().unwrap(), g.request().unwrap());
        assert!(!g.work_ended(a), "only the newest question");
        assert!(g.work_ended(b));
    }

    #[test]
    fn taskbar_progress_is_monotonic_across_steps_and_clears_at_end() {
        let mut tb = TaskbarProgress::default();
        assert_eq!(tb.update_setup(&prog(RunState::Running, "check", 0, 0)), Some(TaskbarAction::Indeterminate));
        assert_eq!(tb.update_setup(&prog(RunState::Running, "check", 0, 0)), None, "duplicates suppressed");

        let seq = [
            ("tools", 1, 2),
            ("verify", 1, 1),
            ("lift", 2, 4),
            ("compile", 50, 100),
            ("compile", 100, 100),
            ("link", 1, 1),
            ("extract", 0, 0),
            ("recheck", 0, 0),
            ("translate", 0, 100),
            ("translate", 50, 100),
            ("translate", 100, 100),
            ("linkdata", 10, 10),
            ("warmup", 0, 0),
            ("coop-lift", 0, 10),
            ("coop-compile", 50, 100),
            ("coop-link", 1, 1),
        ];
        let mut last = 0u64;
        for (phase, done, total) in seq {
            if let Some(TaskbarAction::Progress(p)) = tb.update_setup(&prog(RunState::Running, phase, done, total)) {
                assert!(p >= last, "progress jumped back at {phase} ({done}/{total}): {p} < {last}");
                assert!(p <= 99, "running progress should stay <= 99");
                last = p;
            }
        }
        assert!(last >= 95, "full walk should approach 100, reached {last}");

        // Going back to an earlier phase/count must never decrease the bar
        assert_eq!(tb.update_setup(&prog(RunState::Running, "compile", 1, 100)), None);
        assert_eq!(tb.update_setup(&prog(RunState::Running, "unknown_phase", 0, 0)), None);

        // Terminal states clear and notify once
        assert_eq!(tb.update_setup(&prog(RunState::Done, "finish", 0, 0)), Some(TaskbarAction::ClearAndNotify));
        assert_eq!(tb.update_setup(&prog(RunState::Done, "finish", 0, 0)), None);
        assert!(tb.ended);
    }

    #[test]
    fn taskbar_progress_clears_and_notifies_on_cancel_and_error() {
        for end in [RunState::Cancelled, RunState::Error] {
            let mut tb = TaskbarProgress::default();
            let _ = tb.update_setup(&prog(RunState::Running, "translate", 10, 100));
            assert_eq!(tb.update_setup(&prog(end, "", 0, 0)), Some(TaskbarAction::ClearAndNotify));
        }
    }

    #[test]
    fn taskbar_pct_for_crest_is_monotonic_and_clears() {
        let mut tb = TaskbarProgress::default();
        assert_eq!(tb.update_pct(true, Some(10.0)), Some(TaskbarAction::Progress(10)));
        assert_eq!(tb.update_pct(true, Some(5.0)), None, "never jumps back");
        assert_eq!(tb.update_pct(true, Some(55.4)), Some(TaskbarAction::Progress(55)));
        assert_eq!(tb.update_pct(false, Some(100.0)), Some(TaskbarAction::ClearAndNotify));
    }

    #[test]
    fn close_reasons_include_game_and_editor() {
        assert!(collect_close_reasons(CloseFlags::default()).is_empty());
        assert_eq!(collect_close_reasons(CloseFlags { game: true, ..Default::default() }), vec!["game"]);
        assert_eq!(collect_close_reasons(CloseFlags { editor: true, ..Default::default() }), vec!["editor"]);
        assert_eq!(
            collect_close_reasons(CloseFlags {
                setup: true,
                world: true,
                storage: true,
                update: true,
                download: true,
                game: true,
                editor: true,
            }),
            vec!["setup", "world", "storage", "update", "download", "game", "editor"]
        );
        set_editor_dirty(true);
        assert!(editor_dirty());
        set_editor_dirty(false);
        assert!(!editor_dirty());
    }

    #[test]
    fn tauri_conf_window_title_is_dittobyte_without_changing_identity() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["app"]["windows"][0]["title"], "Dittobyte");
        assert_eq!(conf["app"]["windows"][0]["decorations"], false);
        assert_eq!(conf["productName"], "Recompia");
        assert_eq!(conf["identifier"], "org.pkp-recomp.launcher");

        let mac: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let mw = &mac["app"]["windows"][0];
        assert_eq!(mw["title"], "Dittobyte");
        assert_eq!(mw["decorations"], true);
        assert_eq!(mw["titleBarStyle"], "Overlay");
        assert_eq!(mw["hiddenTitle"], true);
        assert!(mw["trafficLightPosition"]["x"].as_f64().is_some());
        assert!(mw["trafficLightPosition"]["y"].as_f64().is_some());
    }
}
