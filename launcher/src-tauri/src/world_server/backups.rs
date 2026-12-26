// SPDX-License-Identifier: GPL-3.0-or-later
//! Co-op world backups: listing, manual backups (including server player state), and safe stage-and-swap restore.
//!
//! A world folder holds three parts:
//!   - the game save (`account/<key>/G00`, `S00`, `<key>.meta`, `device*`, `cache`),
//!   - server player state under `world-server/` (`players.txt`, `player-data.txt`, `followers.txt`, `dream-state.bin`, `v2-bag.bin`),
//!   - `server.toml` (settings such as `server_id`, `password`, `port`, `relay`, `max_players`, plus `game_version`).
//!
//! Backups live under `<world_dir>/world-server/backups/<name>/`. Restoring checks in Rust that the world's server is stopped,
//! validates the backup from the listing by name (never accepting paths from the page), copies the current world first as a
//! `-before-restore` safety backup, stages the restored files alongside the world, and swaps them in with rollback on any error.

use super::{copy_whole_world, refresh_locked, WorldBackup, WorldServerState};
use crate::{savebackup, world_version};
use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const SERVER_STATE_FILES: [&str; 4] = ["players.txt", "player-data.txt", "followers.txt", "dream-state.bin"];

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorldBackupRestored {
    pub restored: WorldBackup,
    pub safety: WorldBackup,
}

fn dir_bytes(dir: &Path) -> u64 {
    let Ok(rd) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in rd.flatten() {
        let p = entry.path();
        if let Ok(m) = entry.metadata() {
            if m.is_dir() {
                total = total.saturating_add(dir_bytes(&p));
            } else {
                total = total.saturating_add(m.len());
            }
        }
    }
    total
}

fn same_path(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => {
            #[cfg(windows)]
            {
                a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
            }
            #[cfg(not(windows))]
            {
                a == b
            }
        }
    }
}

/// True when `dir` holds a non-empty `CMNDAT.BIN` under `G00/` or `account/<key>/G00/`.
pub fn has_valid_world_save(dir: &Path) -> bool {
    let non_empty = |p: PathBuf| fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() > 0);
    if non_empty(dir.join("G00").join("CMNDAT.BIN")) {
        return true;
    }
    let Ok(rd) = fs::read_dir(dir.join("account")) else {
        return false;
    };
    rd.flatten()
        .any(|e| e.path().is_dir() && non_empty(e.path().join("G00").join("CMNDAT.BIN")))
}

fn has_server_player_state(world_dir: &Path) -> bool {
    let srv = world_dir.join("world-server");
    SERVER_STATE_FILES.iter().any(|f| srv.join(f).is_file())
}

fn is_safe_backup_name(name: &str) -> bool {
    savebackup::safe_name(name) && !name.contains(':')
}

/// Lists timestamped backups under `<world_dir>/world-server/backups/`, newest first (skipping hidden `.tmp-*` staging folders).
pub fn list_backups(world_dir: &str) -> Vec<WorldBackup> {
    let trimmed = world_dir.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let root = PathBuf::from(trimmed).join("world-server").join("backups");
    let Ok(rd) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut list = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_safe_backup_name(&name) {
            continue;
        }
        list.push(WorldBackup {
            bytes: dir_bytes(&path),
            name,
            path: path.display().to_string(),
        });
    }
    list.sort_by(|a, b| b.name.cmp(&a.name));
    list
}

fn unique_backup_path(backups_root: &Path, base_name: &str) -> PathBuf {
    let first = backups_root.join(base_name);
    if !first.exists() {
        return first;
    }
    for n in 2..1000u32 {
        let cand = backups_root.join(format!("{base_name}-{n}"));
        if !cand.exists() {
            return cand;
        }
    }
    first
}

fn create_staged_backup(world_dir: &Path, suffix: &str) -> Result<WorldBackup, String> {
    let backups_root = world_dir.join("world-server").join("backups");
    fs::create_dir_all(&backups_root).map_err(|e| format!("Cannot create {}: {e}", backups_root.display()))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let base_name = if suffix.is_empty() { stamp } else { format!("{stamp}-{suffix}") };
    let dst = unique_backup_path(&backups_root, &base_name);
    let final_name = dst
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or(base_name);
    let tmp = backups_root.join(format!(".tmp-{final_name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    if let Err(e) = copy_whole_world(world_dir, &tmp) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(format!("Failed creating world backup: {e}"));
    }
    if let Err(e) = fs::rename(&tmp, &dst) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(format!("Cannot finish world backup: {e}"));
    }
    Ok(WorldBackup {
        bytes: dir_bytes(&dst),
        name: final_name,
        path: dst.display().to_string(),
    })
}

/// Creates a manual backup of `world_dir` (including `world-server/` player state) when the server is stopped.
pub fn backup_world_now(state: &WorldServerState, world_dir: &str) -> Result<WorldBackup, String> {
    let trimmed = world_dir.trim();
    if trimmed.is_empty() {
        return Err("Select a world folder first.".into());
    }
    let src = PathBuf::from(trimmed);
    if !src.is_dir() {
        return Err(format!("World folder does not exist: {}", src.display()));
    }
    {
        let mut inner = state.0.lock().unwrap();
        refresh_locked(&mut inner);
        if inner.running.is_some() {
            return Err("Server is running; use the Backup console button so it saves safely first.".into());
        }
        if inner.restoring_world.is_some() {
            return Err("A backup restore is already in progress.".into());
        }
    }
    create_staged_backup(&src, "")
}

struct RestoreGuard<'a> {
    state: &'a WorldServerState,
}

impl Drop for RestoreGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.state.0.lock() {
            inner.restoring_world = None;
        }
    }
}

fn validate_backup(backup_dir: &Path, live_world_dir: &Path) -> Result<(), String> {
    if !backup_dir.is_dir() {
        return Err("That backup folder is missing or damaged. Your world was not changed.".into());
    }
    if !has_valid_world_save(backup_dir) {
        return Err("That backup is damaged or missing its world save. Your world was not changed.".into());
    }
    if has_server_player_state(live_world_dir) && !backup_dir.join("world-server").is_dir() {
        return Err("That backup does not include the server's player state, so it cannot be restored safely. Your world was not changed.".into());
    }
    Ok(())
}

fn clean_commit_leftovers(dir: &Path) {
    let acc = dir.join("account");
    let Ok(rd) = fs::read_dir(&acc) else {
        return;
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".commit") || name.contains(".journal.") || name.contains(".work.") {
            let p = entry.path();
            let _ = if p.is_dir() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) };
        }
    }
}

/// Preserves current operator settings in `server.toml` (server_id, password, port, relay, max_players, world_name)
/// while keeping `game_version` aligned with the restored backup's save data.
fn merge_server_toml(live_world: &Path, backup_dir: &Path, stage: &Path) -> Result<(), String> {
    let live_toml = live_world.join("server.toml");
    if !live_toml.is_file() {
        return Ok(());
    }
    let existing = fs::read_to_string(&live_toml)
        .map_err(|e| format!("Cannot read current server.toml: {e}. Your world was not changed."))?;
    let backup_ver = world_version::get_line(backup_dir, "game_version");
    let mut lines: Vec<String> = existing
        .lines()
        .filter(|l| l.split_once('=').is_none_or(|(k, _)| k.trim() != "game_version"))
        .map(|l| l.to_string())
        .collect();
    if let Some(ver) = backup_ver {
        lines.push(format!("game_version = \"{ver}\""));
    }
    let merged = format!("{}\n", lines.join("\n"));
    fs::write(stage.join("server.toml"), merged)
        .map_err(|e| format!("Cannot prepare server.toml: {e}. Your world was not changed."))
}

fn is_preserved_world_server_entry(name: &str) -> bool {
    name == "backups"
        || name.starts_with('.')
        || name.ends_with(".log")
        || name.ends_with(".log.prev")
        || name.ends_with(".zip")
}

fn remove_any(p: &Path) {
    if p.is_dir() {
        let _ = fs::remove_dir_all(p);
    } else {
        let _ = fs::remove_file(p);
    }
}

fn swap_world_contents(
    world_dir: &Path,
    stage: &Path,
    stamp: &str,
    fail_hook: &mut dyn FnMut(&str) -> io::Result<()>,
) -> Result<(), String> {
    let live_srv = world_dir.join("world-server");
    let stash = live_srv.join(format!(".restore-old-{stamp}"));
    let stash_srv = stash.join("world-server");
    let _ = fs::remove_dir_all(&stash);
    fs::create_dir_all(&stash_srv)
        .map_err(|e| format!("Cannot prepare rollback folder: {e}. Your world was not changed."))?;

    let mut moved_out: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut moved_in: Vec<PathBuf> = Vec::new();

    let rollback = |moved_in: &[PathBuf], moved_out: &[(PathBuf, PathBuf)], stash: &Path| {
        for p in moved_in.iter().rev() {
            remove_any(p);
        }
        let mut all_back = true;
        for (orig, stashed) in moved_out.iter().rev() {
            if stashed.exists() {
                all_back &= !orig.exists() && fs::rename(stashed, orig).is_ok();
            }
        }
        if all_back {
            let _ = fs::remove_dir_all(stash);
        }
        all_back   // false: the old files stay in the stash, they are the player's world
    };

    let swap_result: io::Result<()> = (|| {
        // 1. Collect replaceable live entries (top-level except world-server, plus server state inside world-server).
        let mut to_move_out: Vec<(PathBuf, PathBuf)> = Vec::new();
        for entry in fs::read_dir(world_dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "world-server" || name.starts_with('.') {
                continue;
            }
            to_move_out.push((entry.path(), stash.join(&name)));
        }
        if live_srv.is_dir() {
            for entry in fs::read_dir(&live_srv)? {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if is_preserved_world_server_entry(&name) {
                    continue;
                }
                to_move_out.push((entry.path(), stash_srv.join(&name)));
            }
        }
        to_move_out.sort_by(|a, b| a.0.cmp(&b.0));

        // 2. Move live entries into stash.
        for (live_path, stash_path) in to_move_out {
            fail_hook("move_out")?;
            fs::rename(&live_path, &stash_path)?;
            moved_out.push((live_path, stash_path));
        }

        // 3. Move staged entries into live world_dir and live world-server/.
        let mut to_move_in: Vec<(PathBuf, PathBuf)> = Vec::new();
        for entry in fs::read_dir(stage)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "world-server" {
                continue;
            }
            to_move_in.push((entry.path(), world_dir.join(&name)));
        }
        let stage_srv = stage.join("world-server");
        if stage_srv.is_dir() {
            fs::create_dir_all(&live_srv)?;
            for entry in fs::read_dir(&stage_srv)? {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if is_preserved_world_server_entry(&name) {
                    continue;
                }
                to_move_in.push((entry.path(), live_srv.join(&name)));
            }
        }
        to_move_in.sort_by(|a, b| a.1.cmp(&b.1));

        for (src_path, dst_path) in to_move_in {
            fail_hook("move_in")?;
            fs::rename(&src_path, &dst_path)?;
            moved_in.push(dst_path);
        }
        Ok(())
    })();

    if let Err(e) = swap_result {
        if !rollback(&moved_in, &moved_out, &stash) {
            return Err(format!(
                "Could not finish restoring the backup ({e}), and some files of your world could not be put back. They are in {}. A full copy from just before is in this world's backups.",
                stash.display()
            ));
        }
        return Err(format!("Could not finish restoring the backup ({e}). Your previous world was put back."));
    }

    let _ = fs::remove_dir_all(&stash);
    Ok(())
}

/// Restores backup `name` (verified against `list_backups`) into `world_dir`.
pub fn restore_world_backup(
    state: &WorldServerState,
    world_dir: &str,
    name: &str,
) -> Result<WorldBackupRestored, String> {
    restore_world_backup_with_hook(state, world_dir, name, &mut |_| Ok(()))
}

fn restore_world_backup_with_hook(
    state: &WorldServerState,
    world_dir: &str,
    name: &str,
    fail_hook: &mut dyn FnMut(&str) -> io::Result<()>,
) -> Result<WorldBackupRestored, String> {
    let trimmed_dir = world_dir.trim();
    if trimmed_dir.is_empty() {
        return Err("Select a world folder first.".into());
    }
    if !is_safe_backup_name(name) {
        return Err("That is not a valid backup name.".into());
    }
    let dir = PathBuf::from(trimmed_dir);
    if !dir.is_dir() {
        return Err(format!("World folder does not exist: {}", dir.display()));
    }

    // Check in Rust that this world's server (or fresh-world init) is stopped, and reserve restore lock.
    {
        let mut inner = state.0.lock().unwrap();
        refresh_locked(&mut inner);
        if let Some(srv) = inner.running.as_ref() {
            if same_path(&srv.world_dir, &dir) {
                return Err("Stop the world server first before restoring a backup.".into());
            }
        }
        if inner.opening_world().as_ref().is_some_and(|d| same_path(d, &dir)) {
            return Err("Close the game before restoring a backup.".into());
        }
        if inner.restoring_world.is_some() {
            return Err("A backup restore is already in progress.".into());
        }
        inner.restoring_world = Some(dir.clone());
    }
    let _guard = RestoreGuard { state };

    // Accept ONLY names from the listing; verify the resolved folder is a direct child of backups_root.
    let matched = list_backups(trimmed_dir)
        .into_iter()
        .find(|b| b.name == name)
        .ok_or_else(|| "That backup does not exist.".to_string())?;
    let backups_root = dir.join("world-server").join("backups");
    let backup_dir = backups_root.join(&matched.name);
    let (canon_root, canon_backup) = (
        fs::canonicalize(&backups_root).map_err(|_| "That backup does not exist.".to_string())?,
        fs::canonicalize(&backup_dir).map_err(|_| "That backup does not exist.".to_string())?,
    );
    if canon_backup.parent() != Some(canon_root.as_path()) {
        return Err("That backup path is outside this world's backups folder.".into());
    }

    validate_backup(&canon_backup, &dir)?;

    // Copy the current world first so the restore can always be undone.
    let safety = create_staged_backup(&dir, "before-restore")
        .map_err(|e| format!("Your current world could not be backed up first, so nothing was changed: {e}"))?;

    // Stage the backup into a temporary folder on the same volume before touching any live file.
    let stamp = format!("{}-{}", savebackup::swap_stamp(), std::process::id());
    let stage = dir.join("world-server").join(format!(".restore-stage-{stamp}"));
    let _ = fs::remove_dir_all(&stage);
    let staged = (|| -> Result<(), String> {
        copy_whole_world(&canon_backup, &stage)
            .map_err(|e| format!("Cannot copy the backup: {e}. Your world was not changed."))?;
        clean_commit_leftovers(&stage);
        merge_server_toml(&dir, &canon_backup, &stage)?;
        if !has_valid_world_save(&stage) {
            return Err("The staged backup is incomplete. Your world was not changed.".into());
        }
        Ok(())
    })();
    if let Err(e) = staged {
        let _ = fs::remove_dir_all(&stage);
        return Err(e);
    }

    // Swap staged files in with rollback on any error.
    let swap = swap_world_contents(&dir, &stage, &stamp, fail_hook);
    let _ = fs::remove_dir_all(&stage);
    swap?;

    Ok(WorldBackupRestored { restored: matched, safety })
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::RunningServer;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Instant;

    fn tmp_world(tag: &str) -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let d = std::env::temp_dir().join(format!(
            "pkp-world-restore-{}-{}-{}",
            tag,
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("account/acc1/G00")).unwrap();
        fs::create_dir_all(d.join("account/acc1/S00")).unwrap();
        fs::create_dir_all(d.join("world-server/backups")).unwrap();
        fs::write(d.join("account/acc1/G00/CMNDAT.BIN"), b"world-v1").unwrap();
        fs::write(d.join("account/acc1/G00/STGDAT01.BIN"), b"stage-v1").unwrap();
        fs::write(d.join("account/acc1/S00/SYDAT.BIN"), b"sys-v1").unwrap();
        fs::write(d.join("account/acc1.meta"), b"meta-v1").unwrap();
        fs::write(d.join("world-server/players.txt"), b"player-alice-v1").unwrap();
        fs::write(d.join("world-server/player-data.txt"), b"coins=100").unwrap();
        fs::write(d.join("world-server/followers.txt"), b"pikachu").unwrap();
        fs::write(d.join("world-server/server.log"), b"keep-my-log").unwrap();
        fs::write(
            d.join("server.toml"),
            "world_name = \"Test\"\nport = 47620\npassword = \"oldpw\"\nserver_id = \"old-id\"\nmax_players = 3\ngame_version = \"3.0.0\"\n",
        )
        .unwrap();
        d
    }

    fn spawn_sleeper() -> std::process::Child {
        #[cfg(windows)]
        {
            Command::new("powershell")
                .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap()
        }
        #[cfg(not(windows))]
        {
            Command::new("sleep")
                .arg("30")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap()
        }
    }

    #[test]
    fn good_restore_replaces_world_and_player_state_keeps_settings_and_makes_safety_copy() {
        let dir = tmp_world("good");
        let dir_s = dir.display().to_string();
        let state = WorldServerState::default();

        // Take a manual backup of v1 (verifying backup_world_now includes world-server player state).
        let bk = backup_world_now(&state, &dir_s).unwrap();
        assert!(dir.join("world-server/backups").join(&bk.name).join("world-server/players.txt").is_file());

        // Advance world to v2, change settings/ID/password, add an extra file and stale commit marker.
        fs::write(dir.join("account/acc1/G00/CMNDAT.BIN"), b"world-v2-bugged").unwrap();
        fs::write(dir.join("account/acc1/G00/EXTRA.BIN"), b"after-backup").unwrap();
        fs::write(dir.join("account/acc1.commit"), b"stale").unwrap();
        fs::write(dir.join("world-server/players.txt"), b"player-alice-v2").unwrap();
        fs::write(dir.join("world-server/player-data.txt"), b"coins=999").unwrap();
        fs::write(
            dir.join("server.toml"),
            "world_name = \"Test\"\nport = 47699\npassword = \"newpw\"\nserver_id = \"new-id\"\nmax_players = 3\ngame_version = \"3.0.0\"\n",
        )
        .unwrap();

        let res = restore_world_backup(&state, &dir_s, &bk.name).unwrap();
        assert_eq!(res.restored.name, bk.name);
        assert!(res.safety.name.contains("-before-restore"));

        // World save and server player state rolled back to v1; post-backup files and commit leftovers gone.
        assert_eq!(fs::read(dir.join("account/acc1/G00/CMNDAT.BIN")).unwrap(), b"world-v1");
        assert!(!dir.join("account/acc1/G00/EXTRA.BIN").exists());
        assert!(!dir.join("account/acc1.commit").exists());
        assert_eq!(fs::read(dir.join("world-server/players.txt")).unwrap(), b"player-alice-v1");
        assert_eq!(fs::read(dir.join("world-server/player-data.txt")).unwrap(), b"coins=100");
        // Logs and current server settings (port, password, server_id) preserved.
        assert_eq!(fs::read(dir.join("world-server/server.log")).unwrap(), b"keep-my-log");
        let toml = fs::read_to_string(dir.join("server.toml")).unwrap();
        assert!(toml.contains("port = 47699") && toml.contains("password = \"newpw\"") && toml.contains("server_id = \"new-id\""));

        // Safety backup holds v2 and can restore back to v2 (undo).
        let safety_dir = dir.join("world-server/backups").join(&res.safety.name);
        assert_eq!(fs::read(safety_dir.join("account/acc1/G00/CMNDAT.BIN")).unwrap(), b"world-v2-bugged");
        assert_eq!(fs::read(safety_dir.join("world-server/players.txt")).unwrap(), b"player-alice-v2");
        restore_world_backup(&state, &dir_s, &res.safety.name).unwrap();
        assert_eq!(fs::read(dir.join("account/acc1/G00/CMNDAT.BIN")).unwrap(), b"world-v2-bugged");
        assert_eq!(fs::read(dir.join("world-server/players.txt")).unwrap(), b"player-alice-v2");

        // No temporary staging or stash folders left behind.
        assert!(fs::read_dir(dir.join("world-server"))
            .unwrap()
            .flatten()
            .all(|e| !e.file_name().to_string_lossy().starts_with(".restore-")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn damaged_backup_is_refused_without_changing_world() {
        let dir = tmp_world("damaged");
        let dir_s = dir.display().to_string();
        let state = WorldServerState::default();
        let backups = dir.join("world-server/backups");

        // 1. Missing CMNDAT.BIN
        fs::create_dir_all(backups.join("20261108-100000/account/acc1/G00")).unwrap();
        fs::create_dir_all(backups.join("20261108-100000/world-server")).unwrap();
        assert!(restore_world_backup(&state, &dir_s, "20261108-100000").is_err());

        // 2. Empty (0-byte) CMNDAT.BIN
        fs::write(backups.join("20261108-100000/account/acc1/G00/CMNDAT.BIN"), b"").unwrap();
        assert!(restore_world_backup(&state, &dir_s, "20261108-100000").is_err());

        // 3. Backup without world-server/ player state when live world has player state
        fs::create_dir_all(backups.join("20261108-110000/account/acc1/G00")).unwrap();
        fs::write(backups.join("20261108-110000/account/acc1/G00/CMNDAT.BIN"), b"only-save").unwrap();
        assert!(restore_world_backup(&state, &dir_s, "20261108-110000").is_err());

        // Live world untouched and no safety copy created for refused restores.
        assert_eq!(fs::read(dir.join("account/acc1/G00/CMNDAT.BIN")).unwrap(), b"world-v1");
        assert!(list_backups(&dir_s).iter().all(|b| !b.name.contains("before-restore")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn running_server_blocks_restore_without_making_safety_copy() {
        let dir = tmp_world("running");
        let dir_s = dir.display().to_string();
        let state = WorldServerState::default();
        let bk = backup_world_now(&state, &dir_s).unwrap();
        fs::write(dir.join("account/acc1/G00/CMNDAT.BIN"), b"live-running-data").unwrap();

        let child = spawn_sleeper();
        {
            let mut inner = state.0.lock().unwrap();
            inner.running = Some(RunningServer {
                child,
                stdin: None,
                port: 47620,
                world_dir: dir.clone(),
                log_path: dir.join("world-server/server.log"),
                ready: true,
                stopping: false,
                log_scan_pos: 0,
                save_fails: false,
                save_scan_pos: 0,
                relay_state: "",
                relay_scan_pos: 0,
                started: Instant::now(),
            });
        }

        let err = restore_world_backup(&state, &dir_s, &bk.name).unwrap_err();
        assert!(err.to_lowercase().contains("stop"), "unexpected error: {err}");
        assert_eq!(fs::read(dir.join("account/acc1/G00/CMNDAT.BIN")).unwrap(), b"live-running-data");
        assert_eq!(list_backups(&dir_s).len(), 1, "no safety copy when refused");

        // Clean up child process
        if let Some(mut srv) = state.0.lock().unwrap().running.take() {
            let _ = srv.child.kill();
            let _ = srv.child.wait();
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn failure_in_the_middle_rolls_back_and_leaves_old_world_whole() {
        for (phase, fail_on_call) in [("move_out", 2usize), ("move_in", 2usize)] {
            let dir = tmp_world(&format!("mid-{phase}"));
            let dir_s = dir.display().to_string();
            let state = WorldServerState::default();
            let bk = backup_world_now(&state, &dir_s).unwrap();
            fs::write(dir.join("account/acc1/G00/CMNDAT.BIN"), b"current-world").unwrap();
            fs::write(dir.join("world-server/players.txt"), b"current-players").unwrap();
            fs::write(dir.join("world-server/player-data.txt"), b"current-bags").unwrap();

            let mut calls = 0usize;
            let err = restore_world_backup_with_hook(&state, &dir_s, &bk.name, &mut |step| {
                if step == phase {
                    calls += 1;
                    if calls == fail_on_call {
                        return Err(io::Error::other("simulated disk error"));
                    }
                }
                Ok(())
            })
            .unwrap_err();
            assert!(err.contains("put back"), "{phase}: {err}");
            assert_eq!(fs::read(dir.join("account/acc1/G00/CMNDAT.BIN")).unwrap(), b"current-world", "{phase}: save rolled back");
            assert_eq!(fs::read(dir.join("world-server/players.txt")).unwrap(), b"current-players", "{phase}: players rolled back");
            assert_eq!(fs::read(dir.join("world-server/player-data.txt")).unwrap(), b"current-bags", "{phase}: bags rolled back");
            assert!(dir.join("server.toml").is_file(), "{phase}: server.toml intact");
            assert!(fs::read_dir(dir.join("world-server"))
                .unwrap()
                .flatten()
                .all(|e| !e.file_name().to_string_lossy().starts_with(".restore-")));
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn foreign_paths_and_unknown_names_are_rejected() {
        let dir = tmp_world("foreign");
        let dir_s = dir.display().to_string();
        let state = WorldServerState::default();
        backup_world_now(&state, &dir_s).unwrap();
        let outside = dir.parent().unwrap().join("outside-backup-dir");
        fs::create_dir_all(outside.join("account/acc1/G00")).unwrap();
        fs::write(outside.join("account/acc1/G00/CMNDAT.BIN"), b"evil").unwrap();

        for bad in [
            "",
            ".",
            "..",
            "../outside-backup-dir",
            "..\\..\\outside-backup-dir",
            "a/b",
            "a\\b",
            "C:\\evil",
            "/etc/passwd",
            ".tmp-123",
            "not-in-listing",
        ] {
            assert!(restore_world_backup(&state, &dir_s, bad).is_err(), "must reject {bad:?}");
        }
        assert_eq!(fs::read(dir.join("account/acc1/G00/CMNDAT.BIN")).unwrap(), b"world-v1");
        let _ = fs::remove_dir_all(&outside);
        let _ = fs::remove_dir_all(&dir);
    }
}
