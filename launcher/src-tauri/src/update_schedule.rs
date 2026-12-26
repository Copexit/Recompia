// SPDX-License-Identifier: GPL-3.0-or-later
//! Rust-owned update check scheduler, backoff/wake/clock-jump state machine, single-flight coordinator, and Tauri commands.
//!
//! - Startup check; periodic every 30 min ± 5 min jitter while open.
//! - Focus, game close, PC wake, or back online triggers a check if the last check is older than 10 min.
//! - Failures retry sooner with growing backoff (1, 5, 15, 30 min), respecting Retry-After.
//! - Persists `update-check.json` so >24 h consecutive failures survive restarts.
//! - Emits `"update-check"`, `"zonith-update"`, `"crest-update"` and requests taskbar attention once per new version when unfocused.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

use crate::config::{config_path, load_config};
use crate::release_names::Suffixes;
use crate::releases::{self, Target, UpdateInfo, RELEASES_PAGE_URL};
use crate::update_check::{check_latest_with, CheckFailure, CheckOutcome, LiveTransport, MAX_RETRY_AFTER_SECS};

pub const NORMAL_BASE_SECS: u64 = 30 * 60;
pub const JITTER_SPREAD_SECS: i64 = 5 * 60;
pub const STALE_TRIGGER_SECS: u64 = 10 * 60;
pub const PENDING_RETRY_SECS: u64 = 5 * 60;
pub const BACKOFF_SECS: [u64; 4] = [60, 5 * 60, 15 * 60, 30 * 60];
pub const FAIL_NOTICE_AFTER_SECS: u64 = 24 * 3600;
const TICK_SECS: u64 = 30;
const WAKE_JUMP_SECS: u64 = 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    Startup,
    Timer,
    Manual,
    Focus,
    GameClosed,
    Wake,
    Online,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClockEvent {
    Normal,
    Wake,
    WallBackward,
    WallForward,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct PersistedCheck {
    pub last_checked_at: u64,
    pub last_ok_at: u64,
    pub first_fail_at: u64,
    pub consecutive_failures: u32,
    pub last_error_kind: Option<String>,
    pub last_error_message: Option<String>,
}

/// Snapshot sent to the frontend via `"update-check"` event and `update_check_status` / `check_updates` commands.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct UpdateCheckState {
    /// "idle" | "checking" | "up_to_date" | "not_following" | "available" | "pending" | "error"
    pub state: String,
    pub last_checked_at: u64,
    pub last_ok_at: u64,
    pub update: Option<UpdateInfo>,
    pub pending_tag: Option<String>,
    pub error_kind: Option<String>,
    pub error_message: Option<String>,
    pub show_error: bool,
    pub consecutive_failures: u32,
    pub next_check_at: u64,
    pub releases_url: String,
    pub disk_newer: bool,
}

impl Default for UpdateCheckState {
    fn default() -> Self {
        Self {
            state: "idle".into(),
            last_checked_at: 0,
            last_ok_at: 0,
            update: None,
            pending_tag: None,
            error_kind: None,
            error_message: None,
            show_error: false,
            consecutive_failures: 0,
            next_check_at: 0,
            releases_url: RELEASES_PAGE_URL.into(),
            disk_newer: false,
        }
    }
}

/// Pure scheduling state using monotonic seconds and wall epoch seconds so tests control time deterministically.
#[derive(Clone, Debug)]
pub struct Schedule {
    pub last_checked_mono: Option<u64>,
    pub last_checked_wall: u64,
    pub last_ok_wall: u64,
    pub first_fail_wall: u64,
    pub consecutive_failures: u32,
    pub next_due_mono: u64,
    pub next_due_wall: u64,
    pub last_tick_mono: u64,
    pub last_tick_wall: u64,
    pub notified_tag: Option<String>,
    pub state: UpdateCheckState,
    pub latest_target: Option<Target>,
}

impl Schedule {
    pub fn new(now_mono: u64, now_wall: u64, persisted: PersistedCheck) -> Self {
        let mut s = Self {
            last_checked_mono: None,
            last_checked_wall: persisted.last_checked_at.min(now_wall),
            last_ok_wall: persisted.last_ok_at.min(now_wall),
            first_fail_wall: persisted.first_fail_at.min(now_wall),
            consecutive_failures: persisted.consecutive_failures,
            next_due_mono: now_mono,
            next_due_wall: now_wall,
            last_tick_mono: now_mono,
            last_tick_wall: now_wall,
            notified_tag: None,
            state: UpdateCheckState::default(),
            latest_target: None,
        };
        s.state.last_checked_at = s.last_checked_wall;
        s.state.last_ok_at = s.last_ok_wall;
        s.state.consecutive_failures = s.consecutive_failures;
        if s.consecutive_failures > 0 && s.first_fail_wall > 0 && now_wall.saturating_sub(s.first_fail_wall) >= FAIL_NOTICE_AFTER_SECS {
            s.state.state = "error".into();
            s.state.error_kind = persisted.last_error_kind;
            s.state.error_message = persisted.last_error_message;
            s.state.show_error = true;
        }
        s
    }

    pub fn persisted(&self) -> PersistedCheck {
        PersistedCheck {
            last_checked_at: self.last_checked_wall,
            last_ok_at: self.last_ok_wall,
            first_fail_at: self.first_fail_wall,
            consecutive_failures: self.consecutive_failures,
            last_error_kind: self.state.error_kind.clone(),
            last_error_message: self.state.error_message.clone(),
        }
    }

    /// Detects PC sleep/wake or wall clock jumps between scheduler ticks and heals any future timestamps.
    pub fn observe_clock(&mut self, now_mono: u64, now_wall: u64) -> ClockEvent {
        let dm = now_mono.saturating_sub(self.last_tick_mono);
        let event = if now_wall < self.last_tick_wall {
            self.last_checked_wall = self.last_checked_wall.min(now_wall);
            self.last_ok_wall = self.last_ok_wall.min(now_wall);
            if self.first_fail_wall > now_wall {
                self.first_fail_wall = now_wall;
            }
            self.state.last_checked_at = self.last_checked_wall;
            self.state.last_ok_at = self.last_ok_wall;
            self.next_due_wall = now_wall.saturating_add(self.next_due_mono.saturating_sub(now_mono));
            self.state.next_check_at = self.next_due_wall;
            ClockEvent::WallBackward
        } else {
            let dw = now_wall - self.last_tick_wall;
            if dw > dm.saturating_add(WAKE_JUMP_SECS) || dm > TICK_SECS + WAKE_JUMP_SECS {
                ClockEvent::Wake
            } else if dw > dm.saturating_add(15) {
                ClockEvent::WallForward
            } else {
                ClockEvent::Normal
            }
        };
        self.last_tick_mono = now_mono;
        self.last_tick_wall = now_wall;
        event
    }

    pub fn age_since_last_check(&self, now_mono: u64, now_wall: u64) -> u64 {
        match self.last_checked_mono {
            Some(m) => now_mono.saturating_sub(m).max(now_wall.saturating_sub(self.last_checked_wall)),
            None => u64::MAX,
        }
    }

    pub fn should_trigger(&self, trigger: Trigger, now_mono: u64, now_wall: u64) -> bool {
        match trigger {
            Trigger::Manual | Trigger::Startup => true,
            Trigger::Timer => now_mono >= self.next_due_mono || (self.next_due_wall > 0 && now_wall >= self.next_due_wall),
            Trigger::Online => self.consecutive_failures > 0 || self.age_since_last_check(now_mono, now_wall) >= STALE_TRIGGER_SECS,
            Trigger::Focus | Trigger::GameClosed | Trigger::Wake => self.age_since_last_check(now_mono, now_wall) >= STALE_TRIGGER_SECS,
        }
    }

    pub fn normal_delay(jitter_signed: i64) -> u64 {
        let j = jitter_signed.clamp(-JITTER_SPREAD_SECS, JITTER_SPREAD_SECS);
        (NORMAL_BASE_SECS as i64 + j).max(60) as u64
    }

    pub fn failure_delay(failures: u32, retry_after: Option<u64>) -> u64 {
        let idx = failures.saturating_sub(1).min((BACKOFF_SECS.len() - 1) as u32) as usize;
        let base = BACKOFF_SECS[idx];
        match retry_after {
            Some(ra) => base.max(ra.clamp(1, MAX_RETRY_AFTER_SECS)),
            None => base,
        }
    }

    pub fn record_outcome(&mut self, outcome: CheckOutcome, now_mono: u64, now_wall: u64, jitter_signed: i64) -> Option<String> {
        self.last_checked_mono = Some(now_mono);
        self.last_checked_wall = now_wall;
        self.last_ok_wall = now_wall;
        self.first_fail_wall = 0;
        self.consecutive_failures = 0;

        self.state.last_checked_at = now_wall;
        self.state.last_ok_at = now_wall;
        self.state.error_kind = None;
        self.state.error_message = None;
        self.state.show_error = false;
        self.state.consecutive_failures = 0;

        let mut notify_tag = None;
        let delay = match outcome {
            CheckOutcome::UpToDate { .. } => {
                self.state.state = "up_to_date".into();
                self.state.update = None;
                self.state.pending_tag = None;
                self.latest_target = None;
                Self::normal_delay(jitter_signed)
            }
            CheckOutcome::NotFollowing => {
                self.state.state = "not_following".into();
                self.state.update = None;
                self.state.pending_tag = None;
                self.latest_target = None;
                Self::normal_delay(jitter_signed)
            }
            CheckOutcome::PlatformPending { tag } => {
                self.state.state = "pending".into();
                self.state.update = None;
                self.state.pending_tag = Some(tag);
                self.latest_target = None;
                PENDING_RETRY_SECS
            }
            CheckOutcome::UpdateAvailable { update, target } => {
                if self.notified_tag.as_deref() != Some(update.tag.as_str()) {
                    self.notified_tag = Some(update.tag.clone());
                    notify_tag = Some(update.tag.clone());
                }
                self.state.state = "available".into();
                self.state.update = Some(update);
                self.state.pending_tag = None;
                self.latest_target = Some(target);
                Self::normal_delay(jitter_signed)
            }
        };
        self.next_due_mono = now_mono.saturating_add(delay);
        self.next_due_wall = now_wall.saturating_add(delay);
        self.state.next_check_at = self.next_due_wall;
        notify_tag
    }

    pub fn record_failure(&mut self, fail: CheckFailure, now_mono: u64, now_wall: u64, manual: bool) {
        self.last_checked_mono = Some(now_mono);
        self.last_checked_wall = now_wall;
        if self.consecutive_failures == 0 || self.first_fail_wall == 0 {
            self.first_fail_wall = now_wall;
        }
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        let delay = Self::failure_delay(self.consecutive_failures, fail.retry_after_secs);
        self.next_due_mono = now_mono.saturating_add(delay);
        self.next_due_wall = now_wall.saturating_add(delay);

        let failed_for = now_wall.saturating_sub(self.first_fail_wall);
        self.state.state = "error".into();
        self.state.last_checked_at = now_wall;
        self.state.error_kind = Some(fail.kind.into());
        self.state.error_message = Some(fail.message);
        self.state.consecutive_failures = self.consecutive_failures;
        self.state.show_error = manual || failed_for >= FAIL_NOTICE_AFTER_SECS;
        self.state.next_check_at = self.next_due_wall;
    }
}

// ---- Runtime singleton + background scheduler thread -------------------------------------------------------------------------------

struct Coordinator {
    epoch: Instant,
    inner: Mutex<RuntimeState>,
    cv: Condvar,
}

struct RuntimeState {
    started: bool,
    in_flight: bool,
    pending_trigger: Option<Trigger>,
    schedule: Schedule,
}

static COORD: LazyLock<Coordinator> = LazyLock::new(|| {
    let epoch = Instant::now();
    let now_wall = wall_secs();
    Coordinator {
        epoch,
        inner: Mutex::new(RuntimeState {
            started: false,
            in_flight: false,
            pending_trigger: None,
            schedule: Schedule::new(0, now_wall, load_persisted()),
        }),
        cv: Condvar::new(),
    }
});

fn wall_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn mono_secs() -> u64 {
    COORD.epoch.elapsed().as_secs()
}

fn random_jitter() -> i64 {
    let mut b = [0u8; 4];
    let n = if pokopia_relay::random::os_random(&mut b).is_ok() { u32::from_le_bytes(b) } else { wall_secs() as u32 };
    let span = (JITTER_SPREAD_SECS * 2 + 1) as u32;
    (n % span) as i64 - JITTER_SPREAD_SECS
}

fn state_path(app: Option<&AppHandle>) -> Option<PathBuf> {
    let cfg = match app {
        Some(a) => config_path(a).ok(),
        None => crate::config::config_path_on_disk().ok(),
    }?;
    Some(cfg.with_file_name("update-check.json"))
}

fn load_persisted() -> PersistedCheck {
    let Some(p) = state_path(None) else { return PersistedCheck::default() };
    fs::read_to_string(p).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save_persisted(app: &AppHandle, p: &PersistedCheck) {
    let Some(path) = state_path(Some(app)) else { return };
    if let Ok(text) = serde_json::to_string(p) {
        let _ = crate::settings::write_atomic(&path, &text);
    }
}

fn emit_state(app: &AppHandle, state: &UpdateCheckState) {
    let _ = app.emit("update-check", state.clone());
}

/// Starts the Rust background update scheduler once at app startup.
pub fn start(app: AppHandle) {
    {
        let mut g = COORD.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.started {
            return;
        }
        g.started = true;
    }
    std::thread::spawn(move || {
        run_once(&app, Trigger::Startup);
        loop {
            let trigger = {
                let mut g = COORD.inner.lock().unwrap_or_else(|e| e.into_inner());
                let (guard, _) = COORD.cv.wait_timeout(g, Duration::from_secs(TICK_SECS)).unwrap_or_else(|e| e.into_inner());
                g = guard;
                let (now_m, now_w) = (mono_secs(), wall_secs());
                let clk = g.schedule.observe_clock(now_m, now_w);
                if let Some(tr) = g.pending_trigger.take() {
                    Some(tr)
                } else if clk == ClockEvent::Wake {
                    Some(Trigger::Wake)
                } else if g.schedule.should_trigger(Trigger::Timer, now_m, now_w) {
                    Some(Trigger::Timer)
                } else {
                    None
                }
            };
            if crate::single_instance::check_disk_newer() {
                set_disk_newer(&app);
            }
            if let Some(tr) = trigger {
                run_once(&app, tr);
            }
        }
    });
}

pub fn notify_trigger(app: &AppHandle, trigger: Trigger) {
    if crate::single_instance::check_disk_newer() {
        set_disk_newer(app);
    }
    let mut g = COORD.inner.lock().unwrap_or_else(|e| e.into_inner());
    if g.schedule.should_trigger(trigger, mono_secs(), wall_secs()) {
        g.pending_trigger = Some(trigger);
        COORD.cv.notify_all();
    }
}

pub fn on_focus(app: &AppHandle) {
    notify_trigger(app, Trigger::Focus);
}

pub fn on_game_closed(app: &AppHandle) {
    notify_trigger(app, Trigger::GameClosed);
}

pub fn set_disk_newer(app: &AppHandle) {
    let snap = {
        let mut g = COORD.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.schedule.state.disk_newer {
            return;
        }
        g.schedule.state.disk_newer = true;
        g.schedule.state.clone()
    };
    emit_state(app, &snap);
}

pub fn latest_target(current: &str) -> Option<Target> {
    let g = COORD.inner.lock().unwrap_or_else(|e| e.into_inner());
    g.schedule.latest_target.clone().filter(|t| releases::is_newer(&t.tag, current))
}

/// Single-flight execution of one check cycle (Recompia + Zonith + Crest).
pub fn run_once(app: &AppHandle, trigger: Trigger) -> UpdateCheckState {
    let manual = trigger == Trigger::Manual;
    {
        let mut g = COORD.inner.lock().unwrap_or_else(|e| e.into_inner());
        while g.in_flight {
            g = COORD.cv.wait(g).unwrap_or_else(|e| e.into_inner());
            if !manual {
                return g.schedule.state.clone();
            }
        }
        if !g.schedule.should_trigger(trigger, mono_secs(), wall_secs()) {
            return g.schedule.state.clone();
        }
        g.in_flight = true;
        g.schedule.state.state = "checking".into();
        let checking_snap = g.schedule.state.clone();
        drop(g);
        emit_state(app, &checking_snap);
    }

    let cfg = load_config(app);
    let version = app.package_info().version.to_string();
    let own = crate::update_cmds::update_version(app);
    let picked = own.is_some();
    let follows = own.filter(|v| crate::update_cmds::follows_latest(&cfg.channel, &cfg.picked_version, v));

    let result = match follows {
        Some(cur) if releases::Channel::parse(&cfg.channel) == releases::Channel::Experimental => crate::update_cmds::check_experimental(app, &cur),
        Some(cur) => {
            let mut tr = LiveTransport::new(&version);
            check_latest_with(&mut tr, &cur, Suffixes::HERE, wall_secs())
        }
        None if picked => Ok(CheckOutcome::NotFollowing),
        None => Ok(CheckOutcome::UpToDate { latest_tag: version.clone() }),
    };

    if trigger != Trigger::Startup {
        if crate::zonith_cmds::check_background(app) {
            let _ = app.emit("zonith-update", ());
        }
        if crate::crest_cmds::check_background(app) {
            let _ = app.emit("crest-update", ());
        }
    }

    let (now_m, now_w, jitter) = (mono_secs(), wall_secs(), random_jitter());
    let (snap, persisted, notify_tag) = {
        let mut g = COORD.inner.lock().unwrap_or_else(|e| e.into_inner());
        let notify_tag = match result {
            Ok(outcome) => g.schedule.record_outcome(outcome, now_m, now_w, jitter),
            Err(fail) => {
                diagnostic!("update_check: {} ({})", fail.message, fail.kind);
                g.schedule.record_failure(fail, now_m, now_w, manual);
                None
            }
        };
        g.in_flight = false;
        let snap = g.schedule.state.clone();
        let persisted = g.schedule.persisted();
        COORD.cv.notify_all();
        (snap, persisted, notify_tag)
    };

    save_persisted(app, &persisted);
    emit_state(app, &snap);
    if notify_tag.is_some() {
        crate::window::notify_if_unfocused(app);
    }
    snap
}

pub fn current_state() -> UpdateCheckState {
    COORD.inner.lock().unwrap_or_else(|e| e.into_inner()).schedule.state.clone()
}

#[tauri::command]
pub fn update_check_status() -> UpdateCheckState {
    current_state()
}

#[tauri::command]
pub async fn check_updates(app: AppHandle, manual: Option<bool>, reason: Option<String>) -> UpdateCheckState {
    let trigger = if manual.unwrap_or(false) {
        Trigger::Manual
    } else {
        match reason.as_deref() {
            Some("online") => Trigger::Online,
            Some("focus") => Trigger::Focus,
            Some("game_closed") => Trigger::GameClosed,
            _ => Trigger::Manual,
        }
    };
    tauri::async_runtime::spawn_blocking(move || run_once(&app, trigger))
        .await
        .unwrap_or_else(|_| current_state())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update_check::target_from_latest;

    #[test]
    fn backoff_ladder_respects_retry_after_and_24h_notice_threshold() {
        let mut s = Schedule::new(0, 1_000_000, PersistedCheck::default());
        let fail = || CheckFailure { kind: "offline", message: "offline".into(), retry_after_secs: None };

        s.record_failure(fail(), 10, 1_000_010, false);
        assert_eq!((s.next_due_mono, s.state.show_error), (10 + 60, false));
        s.record_failure(fail(), 70, 1_000_070, false);
        assert_eq!(s.next_due_mono, 70 + 300);
        s.record_failure(fail(), 370, 1_000_370, false);
        assert_eq!(s.next_due_mono, 370 + 900);
        s.record_failure(fail(), 1270, 1_001_270, false);
        assert_eq!(s.next_due_mono, 1270 + 1800);

        s.record_failure(CheckFailure { kind: "rate_limited", message: "limit".into(), retry_after_secs: Some(3600) }, 3070, 1_003_070, false);
        assert_eq!(s.next_due_mono, 3070 + 3600);

        s.record_failure(fail(), 3100, 1_003_100, true);
        assert!(s.state.show_error, "manual failure shows notice immediately");

        s.record_failure(fail(), 90_000, 1_000_010 + FAIL_NOTICE_AFTER_SECS, false);
        assert!(s.state.show_error, "background failure past 24h shows notice");

        let notify = s.record_outcome(CheckOutcome::UpToDate { latest_tag: "v0.26.5".into() }, 90_100, 1_090_100, 0);
        assert_eq!((notify, s.consecutive_failures, s.state.show_error, s.state.state.as_str()), (None, 0, false, "up_to_date"));
        assert_eq!(s.next_due_mono, 90_100 + NORMAL_BASE_SECS);
    }

    #[test]
    fn clock_changes_and_wake_detection_behave_safely() {
        let mut s = Schedule::new(100, 1_000_000, PersistedCheck::default());
        s.record_outcome(CheckOutcome::UpToDate { latest_tag: "v0.26.5".into() }, 100, 1_000_000, 0);
        assert!(!s.should_trigger(Trigger::Focus, 200, 1_000_100), "within 10 min cooldown");
        assert!(s.should_trigger(Trigger::Focus, 700, 1_000_600), "after 10 min cooldown");

        assert_eq!(s.observe_clock(130, 1_000_000 - 7200), ClockEvent::WallBackward);
        assert!(s.last_checked_wall <= 1_000_000 - 7200);
        assert!(!s.should_trigger(Trigger::Focus, 200, 1_000_000 - 7130));
        assert!(s.should_trigger(Trigger::Focus, 700, 1_000_000 - 6630));

        let wall_before = s.last_tick_wall;
        assert_eq!(s.observe_clock(160, wall_before + 7200), ClockEvent::Wake);
        assert!(s.should_trigger(Trigger::Wake, 160, wall_before + 7200));
    }

    #[test]
    fn taskbar_attention_fires_once_per_version() {
        let mut s = Schedule::new(0, 1_000, PersistedCheck::default());
        let mk = |tag: &str| {
            let asset = format!("Recompia-{}-windows-x64.zip", tag.trim_start_matches('v'));
            let target = target_from_latest(tag, &asset, 100, Suffixes::WINDOWS).unwrap();
            CheckOutcome::UpdateAvailable {
                update: UpdateInfo { tag: tag.into(), name: tag.into(), url: RELEASES_PAGE_URL.into(), size: 100 },
                target,
            }
        };
        assert_eq!(s.record_outcome(mk("v0.27.0"), 10, 1_010, 0).as_deref(), Some("v0.27.0"));
        assert_eq!(s.record_outcome(mk("v0.27.0"), 2000, 3_000, 0), None);
        assert_eq!(s.record_outcome(mk("v0.27.1"), 4000, 5_000, 0).as_deref(), Some("v0.27.1"));
    }
}
