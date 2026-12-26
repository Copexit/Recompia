// SPDX-License-Identifier: GPL-3.0-or-later
//! Play's checks and the lifetime of a game process, shared by the window and the command line.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::config::Config;
use crate::events::ClockOverride;
use crate::game_stderr::{self, GameStderr};
use crate::{branding, dump, host, mods_lock, profiles, readiness, settings, setuplog, shaders};

/// Files the launcher may open for the user, by name, inside the game folder.
pub const REPORT_FILES: [&str; 5] = ["pkp_crash.txt", "pkp_freeze.txt", "pkp_fatal.txt", "pkp.log", game_stderr::FILE];

#[derive(Serialize, Clone, Default)]
pub struct ReportFile {
    pub name: String,
    /// Written since this run started.
    pub fresh: bool,
}

/// What the game is doing. The page gets the lowercase word: "idle", "running" or "exited".
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum GameState {
    Idle,
    Running,
    Exited,
}

#[derive(Serialize, Clone)]
pub struct Status {
    pub state: GameState,
    pub code: Option<i32>,
    pub crashed: bool,
    pub files: Vec<ReportFile>,
    pub message: String,
    /// Why it stopped, when its log says so: "memory" (Windows had not enough of it left at the start).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cause: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_error: Option<String>,
}

impl Default for Status {
    fn default() -> Self {
        Status { state: GameState::Idle, code: None, crashed: false, files: vec![], message: String::new(), cause: None, backup_error: None }
    }
}

/// Refuses a start before setup is ready and applies the paths Play owns in pkp.ini.
pub fn prepare(dir: &Path, cfg: &Config, notice: impl FnOnce(String)) -> Result<(), String> {
    let probe = readiness::readiness(cfg, dir);
    if probe.readiness.kind != "ready" {
        return Err(probe.readiness.detail);
    }
    // Native setup already wrote the paths; readiness has no paths to apply there.
    if let Some(paths) = probe.paths {
        apply_paths(dir, &paths, notice)?;
    }
    Ok(())
}

/// Writes the paths into pkp.ini, which every program of the game folder reads: the game, the co-op server and the co-op client.
pub fn apply_paths(dir: &Path, paths: &readiness::GamePaths, notice: impl FnOnce(String)) -> Result<(), String> {
    if let Some(text) = settings::ensure_play_paths(dir, &paths.exefs, &paths.romfs, &paths.romfs_base, &paths.aoc_dir)? {
        setuplog::SetupLog::open(dir).line(&text);
        notice(text);
    }
    Ok(())
}

/// What a singleplayer start needs on top of `prepare`: the active profile goes into pkp.ini, or the game could start on
/// another player's account and save.
pub fn prepare_singleplayer(dir: &Path) -> Result<(), String> {
    profiles::apply_active(dir)
}

fn report_files(dir: &Path, started: SystemTime) -> Vec<ReportFile> {
    REPORT_FILES
        .iter()
        .filter_map(|n| {
            let md = std::fs::metadata(dir.join(n)).ok()?;
            let fresh = md.modified().map(|m| m + Duration::from_secs(2) >= started).unwrap_or(false);
            Some(ReportFile { name: n.to_string(), fresh })
        })
        .collect()
}

/// The runtime's line for a heap Windows would not commit (runtime svc_memory.cpp out_of_commit): RAM plus page file used up.
pub fn says_out_of_memory(line: &str) -> bool {
    line.contains(" could not reserve ") && line.contains(" of memory for the game")
}

/// Why this run stopped, from the end of its log; None when the log does not say.
fn stop_cause(dir: &Path, files: &[ReportFile]) -> Option<&'static str> {
    use std::io::{Read, Seek, SeekFrom};
    if !files.iter().any(|f| f.fresh && f.name == "pkp.log") {
        return None;
    }
    let mut log = std::fs::File::open(dir.join("pkp.log")).ok()?;
    let len = log.metadata().ok()?.len();
    log.seek(SeekFrom::Start(len.saturating_sub(64 << 10))).ok()?;
    let mut tail = Vec::new();
    log.read_to_end(&mut tail).ok()?;
    String::from_utf8_lossy(&tail).lines().any(says_out_of_memory).then_some("memory")
}

/// One start of the game, from the shaders before it to the shaders it built while it ran. The window (play.rs) and `--play`
/// (cli.rs) both run it; what only the window does comes in through `run`'s hooks.
pub struct Run {
    dir: PathBuf,
    exe: PathBuf,
    cfg: Config,
    without_mods: bool,
    safe_graphics: bool,
}

impl Run {
    pub fn new(dir: &Path, cfg: &Config, without_mods: bool, safe_graphics: bool) -> Result<Self, String> {
        let exe = host::game_exe(dir);
        if !exe.is_file() {
            return Err(format!(
                "{} was not found in {}. Put the launcher next to it or set the game folder in Settings.",
                host::game_exe_name(),
                dump::fwd(dir)
            ));
        }
        // the in-game Mods tab shows the launcher's locks (pkp.ini [mods]); a pkp.ini that cannot be written does not stop the start
        if let Err(e) = mods_lock::mirror(dir, mods_lock::Locks::of(cfg)) {
            diagnostic!("mods: the locks were not written to pkp.ini: {e}");
        }
        Ok(Self { dir: dir.to_path_buf(), exe, cfg: cfg.clone(), without_mods, safe_graphics })
    }

    pub fn initial_status(&self) -> Status {
        let native = host::native_game();
        let warm_up = if native { host::native_needs_warm_up(&self.dir) } else { shaders::needs_warm_up(&self.dir) };
        let message = if warm_up {
            "Collecting the shaders the game builds while it runs (once, about a minute)..."
        } else if native {
            "Starting the game..."
        } else {
            "Checking the shaders the game builds while it runs..."
        };
        Status { state: GameState::Running, message: message.into(), ..Default::default() }
    }

    /// Runs the game until it exits and returns the end status (Err: it could not start). `report`: status while it runs.
    /// `on_start`: called once the game runs; the function it returns once it has ended.
    pub fn run<Finish: FnOnce()>(
        self,
        mut report: impl FnMut(Status),
        on_start: impl FnOnce() -> Finish,
    ) -> Result<Status, String> {
        let Self { dir, exe, cfg, without_mods, safe_graphics } = self;
        let gentle = cfg.gentle_build;
        let cloud_islands = cfg.cloud_islands;
        let tools = crate::paths::exe_dir().join("tools");
        // every start: the run-time shaders seen so far must all be translated (the warm-up run collects them the first
        // time, e.g. for a setup finished before it existed). A failure here is logged in the status, the game still starts.
        // Linux and macOS translate with their own harness (host::native_prepare); the shader tools are Windows programs
        let prep = if crate::host::native_game() {
            match crate::host::native_prepare(&dir, gentle) {
                Ok(Some(line)) => format!(" {}.", line),
                Ok(None) => String::new(),
                Err(e) => format!(" Shaders were not prepared: {}.", e),
            }
        } else {
            match crate::shaders::prepare(&dir, &tools, &std::sync::atomic::AtomicBool::new(false)) {
                Ok(Some(n)) if n > 0 => format!(" {} shaders were translated before the start.", n),
                Err(e) => format!(" Shaders were not prepared: {}.", e),
                _ => String::new(),
            }
        };
        // Set up and updates write pkp.exe with no icon of ours; the game window takes the exe's icon
        if let Err(e) = branding::ensure_game_icon(&dir, &branding::Branding::of(&cfg)) {
            diagnostic!("branding: {e}");
        }
        // Calculate after shader preparation, immediately before the process starts, so a long preparation cannot age the offset.
        let name = host::game_exe_name();
        let start_error = |e| format!("Could not start {name}: {e}");
        let clock = crate::events::override_for(&dir)
            .and_then(|clock| sync_game_runtime(&dir).map(|()| clock))
            .map_err(start_error)?;
        let mut cmd = game_command(&exe, &dir, clock, without_mods, safe_graphics, "pkp.log");
        let player_session = match crate::player_session::Session::start(&dir, &mut cmd, true) {
            Ok(session) => session,
            Err(e) => {
                report(Status { state: GameState::Running, message: format!("In-game player selection is unavailable: {e}"), ..Default::default() });
                None
            }
        };
        // Keep the Cloud Islands gateway up from before the game starts until the game process has ended.
        let cloud_account = crate::cloud_account::Watch::start(&dir, cloud_islands, &mut cmd);
        // last, once the environment is complete: the file lists what the game gets
        let stderr = if host::native_game() { GameStderr::attach(&mut cmd, &dir) } else { None };
        let started = SystemTime::now();
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(e) => {
                cloud_account.finish();
                return Err(start_error(e.to_string()));
            }
        };
        let message = format!("{name} started (process {})", child.id());
        report(Status { state: GameState::Running, message, ..Default::default() });
        // the player's save backups: a timer while the game runs (when switched on), one more copy once it has ended
        let backups = crate::savebackup::Watch::start(&dir);
        let presence = crate::presence::Watch::start(cfg.discord_presence);
        let finish = on_start();
        let result = wait_with_memory_guard(&mut child, stderr.as_ref());
        if let Some(stderr) = &stderr {
            stderr.finish(&result.as_ref().map_or_else(|e| e.to_string(), |s| s.to_string()));
        }
        cloud_account.finish();
        finish();
        presence.finish();
        let backup_error = backups.finish();
        let (code, wait_err) = match result {
            Ok(s) => (s.code(), None),
            Err(e) => (None, Some(e.to_string())),
        };
        // shaders the game built while it ran: translated now, so the next run has them (the state stays "running" meanwhile)
        report(Status { state: GameState::Running, message: "Translating the shaders the game built while it ran...".into(), ..Default::default() });
        let shaders = if crate::host::native_game() {
            match crate::host::native_translate_shaders(&dir, &std::sync::atomic::AtomicBool::new(false), gentle, None) {
                Ok(Some(line)) => format!(" {}.", line),
                Ok(None) => String::new(),
                Err(e) => format!(" New shaders were not translated: {}.", e),
            }
        } else {
            match crate::shaders::translate_missing(&dir, &tools) {
                Ok(0) => String::new(),
                Ok(n) => format!(" {} new shaders translated.", n),
                Err(e) => format!(" New shaders were not translated: {}.", e),
            }
        };
        let files = report_files(&dir, started);
        let crash_file = files.iter().any(|f| f.fresh && !matches!(f.name.as_str(), "pkp.log" | game_stderr::FILE));
        let crashed = crash_file || code.map_or(true, |c| c != 0);
        let cause = if crashed { stop_cause(&dir, &files) } else { None };
        let message = match (&wait_err, code) {
            (Some(e), _) => format!("Lost track of {name}: {e}"),
            (None, Some(0)) => format!("{name} exited normally."),
            (None, Some(c)) => format!("{name} exited with code {} (0x{:08X}).", c, c as u32),
            (None, None) => format!("{name} was ended by the system."),
        };
        let player_note = match player_session.as_ref().map(|session| session.finish(&dir, !crashed)) {
            Some(Ok(Some(note))) => format!(" {note}"),
            Some(Err(e)) => {
                diagnostic!("player session: {e}");
                format!(" Could not select the next player: {e}")
            }
            _ => String::new(),
        };
        Ok(Status { state: GameState::Exited, code, crashed, files, message: message + &prep + &shaders + &player_note, cause, backup_error })
    }
}

/// The runtime libraries are shared by the group and synced before any process loads them.
fn sync_game_runtime(dir: &Path) -> Result<(), String> {
    if !crate::host::native_game() {
        crate::host::sync_runtime_files(&crate::paths::exe_dir(), dir)?;   // pkp_rt.dll and the ASTC decoders: Windows files
    }
    #[cfg(target_os = "macos")]
    crate::host::sync_macos_runtime(dir)?;   // libpkp_rt.dylib and MoltenVK: a launcher update brings newer ones
    Ok(())
}

/// How Play starts the game: `pkp` in its folder on macOS and Linux, `pkp.exe` on Windows (host.rs). Every path (exefs, romfs, shader
/// cache) comes from pkp.ini next to it. `without_mods`: this start runs without mods. `safe_graphics`: this start applies conservative
/// graphics overrides through environment variables only (player ini files are untouched). `log`: the log file, relative to the folder.
fn game_command(exe: &Path, dir: &Path, clock: Option<ClockOverride>, without_mods: bool, safe_graphics: bool, log: &str) -> std::process::Command {
    // host::command: in the AppImage the game must not inherit LD_LIBRARY_PATH into the AppImage, or the system libcurl the
    // runtime loads for mods' HTTPS requests picks up the AppImage's older libnghttp2 and fails to load (#819)
    let mut cmd = crate::host::command(exe);
    cmd.current_dir(dir).args(["--log", log]);
    // macOS: the folder is not the release's installed layout (no exefs/main next to the binary), so name the settings file;
    // the game reads exefs and romfs from it.
    if crate::host::native_game() && dir.join(crate::settings::PKP_INI).is_file() {
        cmd.args(["--ini", crate::settings::PKP_INI]);
    }
    if crate::host::native_game() {
        // The game writes its log to its --log file and tees it to stdout. Windows spawns it with CREATE_NO_WINDOW and a
        // GUI-subsystem exe, so nothing shows; on Linux and macOS it would inherit the launcher's terminal (or the .app's stderr).
        // Stdout holds nothing the log file does not; `run` then points stderr at a file (game_stderr.rs).
        cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    }
    if let Some(clock) = clock {
        clock.apply_to(&mut cmd);
    }
    if without_mods {
        leave_mods_out(&mut cmd);
    }
    if safe_graphics {
        use_safe_graphics(&mut cmd);
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(size) = mesa_shader_cache_size(std::env::var_os(MESA_SHADER_CACHE_VAR).as_deref()) {
            cmd.env(MESA_SHADER_CACHE_VAR, size);
        }
    }
    if let Some(t) = shader_translator(dir) {
        cmd.env("NXRT_NVN_TRANSLATOR", t);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no stray console if pkp.exe is a console build
    }
    cmd
}

/// The release's shader translator for the runtime's `[nvn] translator` (a block missing from the shader cache is translated when
/// it is first used): the Windows translator, or the Linux and macOS builds' own.
fn shader_translator(dir: &Path) -> Option<PathBuf> {
    [crate::paths::exe_dir().join("tools"), crate::host::tools_dir_for(dir)]
        .iter()
        .map(|t| crate::shaders::harness_exe(t))
        .find(|p| p.is_file())
}

/// One start without mods: the runtime's `[mods] off` through its environment override (runtime/docs/CONFIG.md), so pkp.ini and
/// the mods folder are not touched and the next start has its mods again.
fn leave_mods_out(cmd: &mut std::process::Command) {
    cmd.env("NXRT_MODS_OFF", "1");
}

/// One start with conservative graphics settings through documented runtime environment overrides (runtime/docs/CONFIG.md and
/// runtime/docs/controls_schema.json). Neither pkp.ini nor controls.ini is modified, so the player's own settings stay untouched
/// for the next normal start.
pub(crate) const SAFE_GRAPHICS_ENV: [(&str, &str); 12] = [
    ("NXRT_UPSCALE_MODE", "off"),
    ("NXRT_UPSCALE_AA", "off"),
    ("NXRT_HDR_MODE", "off"),
    ("NXRT_LATENCY_MODE", "off"),
    ("NXRT_NVN_POOL_MIRROR", "off"),
    ("NXRT_NVN_POOL_RESIDENCY", "off"),
    ("NXRT_NVN_UNIFORM_SNAPSHOT", "off"),
    ("NXRT_NVN_PASS_BARRIERS", "full"),
    ("NXRT_NVN_PREWARM", "0"),
    ("NXRT_DISPLAY_SHADOW_QUALITY", "default"),
    ("NXRT_GFX_PRESENT_MODE", "fifo"),
    ("NXRT_GFX_ASTC_QUALITY", "fast"),
];

fn use_safe_graphics(cmd: &mut std::process::Command) {
    for (k, v) in SAFE_GRAPHICS_ENV {
        cmd.env(k, v);
    }
}

/// Mesa keeps compiled shaders in a disk cache of 1 GB unless MESA_SHADER_CACHE_MAX_SIZE says otherwise. The game's ~99,000
/// translated shaders fill it, and Mesa then evicts and compiles them again (#815). The game gets 4 GB unless the player has
/// set a size; drivers other than Mesa's ignore the variable.
#[cfg(target_os = "linux")]
const MESA_SHADER_CACHE_VAR: &str = "MESA_SHADER_CACHE_MAX_SIZE";
#[cfg(any(target_os = "linux", test))]
fn mesa_shader_cache_size(players: Option<&std::ffi::OsStr>) -> Option<&'static str> {
    players.is_none().then_some("4G")
}

/// Waits for the game, stopping it if the machine runs out of memory. macOS: the world load needs ~9 GB on a 16 GB host, and
/// the kernel's critical pressure level is the last warning before the machine stops responding (host.rs memory_is_short).
fn wait_with_memory_guard(child: &mut std::process::Child, stderr: Option<&GameStderr>) -> std::io::Result<std::process::ExitStatus> {
    if !crate::host::native_game() {
        return child.wait();
    }
    loop {
        if let Some(s) = child.try_wait()? {
            return Ok(s);
        }
        if crate::host::memory_is_short() {
            diagnostic!("the system is out of memory: stopping the game");
            let _ = child.kill();
            return child.wait();
        }
        if let Some(stderr) = stderr {
            stderr.trim();
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_memory_is_named_as_the_cause() {
        let dir = std::env::temp_dir().join(format!("pkp-stop-cause-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let log = |fresh| vec![ReportFile { name: "pkp.log".into(), fresh }];
        std::fs::write(dir.join("pkp.log"), "[0 I] boot\n[1 E] mem: Recompia could not reserve 10.4 GB of memory for the game: Windows' memory limit (RAM plus page file) is used up.\n").unwrap();
        assert_eq!(stop_cause(&dir, &log(true)), Some("memory"));
        assert_eq!(stop_cause(&dir, &log(false)), None, "a log of an earlier run says nothing about this one");
        std::fs::write(dir.join("pkp.log"), "[0 I] boot\n[9 E] access violation\n").unwrap();
        assert_eq!(stop_cause(&dir, &log(true)), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn without_mods_sets_the_runtime_switch() {
        let mut cmd = std::process::Command::new("pkp-test");
        leave_mods_out(&mut cmd);
        let off = cmd.get_envs().find(|(k, _)| *k == std::ffi::OsStr::new("NXRT_MODS_OFF")).and_then(|(_, v)| v);
        assert_eq!(off, Some(std::ffi::OsStr::new("1")));
    }

    #[test]
    fn safe_graphics_sets_conservative_runtime_overrides() {
        let mut cmd = std::process::Command::new("pkp-test");
        use_safe_graphics(&mut cmd);
        let envs: std::collections::HashMap<_, _> = cmd
            .get_envs()
            .filter_map(|(k, v)| Some((k.to_str()?, v?.to_str()?)))
            .collect();
        for (k, v) in SAFE_GRAPHICS_ENV {
            assert_eq!(envs.get(k).copied(), Some(v), "expected {k}={v}");
        }
    }

    #[test]
    fn mesa_cache_size_only_when_the_player_set_none() {
        assert_eq!(mesa_shader_cache_size(None), Some("4G"));
        assert_eq!(mesa_shader_cache_size(Some(std::ffi::OsStr::new("8G"))), None);
    }
}
