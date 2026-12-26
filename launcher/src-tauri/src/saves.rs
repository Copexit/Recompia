// SPDX-License-Identifier: GPL-3.0-or-later
//! Where the save lives, importing one from Eden or Ryujinx, and opening its folder.

use std::fs;
use std::path::{Path, PathBuf};
use serde::Serialize;
use tauri::AppHandle;

use crate::config::game_dir;
use crate::guard::{ensure_idle, Need};
use crate::{play, saveimport};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SaveDirCheck {
    pub path: String,
    pub exists: bool,
    pub has_save: bool,
}

fn dir_has_save(dir: &Path) -> bool {
    if saveimport::is_save_folder(dir) || dir.join("G00").is_dir() {
        return true;
    }
    let acc = dir.join("account");
    let Ok(rd) = fs::read_dir(&acc) else {
        return false;
    };
    rd.flatten().any(|e| {
        let p = e.path();
        p.is_dir() && (saveimport::is_save_folder(&p) || p.join("G00").is_dir())
    })
}

/// Read-only inspection of a candidate save folder: never creates, moves, or deletes anything.
pub fn inspect_save_dir(game_dir: &Path, value: &str) -> SaveDirCheck {
    let dir = crate::paths::save_dir_of(game_dir, value);
    let exists = dir.is_dir();
    let has_save = exists && dir_has_save(&dir);
    SaveDirCheck {
        path: crate::dump::fwd(&dir),
        exists,
        has_save,
    }
}

#[tauri::command]
pub fn check_save_dir(app: AppHandle, path: String) -> SaveDirCheck {
    inspect_save_dir(&game_dir(&app), &path)
}

/// Where the runtime keeps the save and which account folder the game uses (saveimport::locate).
pub fn save_paths(app: &AppHandle) -> (PathBuf, String) {
    saveimport::locate(&game_dir(app))
}

/// Eden and Ryujinx saves of the game found on this PC, newest first.
#[tauri::command]
pub fn save_sources() -> Vec<saveimport::Source> {
    saveimport::find_sources_here()
}

/// Imports a save: `source` is a picked folder, or None for the newest one found in Eden / Ryujinx.
#[tauri::command]
pub fn import_save(app: AppHandle, source: Option<String>) -> Result<saveimport::Report, String> {
    ensure_idle(&app, &[Need::Game("The game is running. Close it first, then import the save.")])?;
    let src = match source.filter(|s| !s.trim().is_empty()) {
        Some(p) => saveimport::resolve_picked(Path::new(p.trim()))
            .ok_or_else(|| format!("{} holds no game save (it needs the G00 and S00 folders).", p.trim()))?,
        None => {
            let found = saveimport::find_sources_here();
            let first = found.first().ok_or("No game save found in Eden or Ryujinx. Use \"Pick a folder\" instead.")?;
            PathBuf::from(&first.path)
        }
    };
    let (sd, key) = save_paths(&app);
    saveimport::import(&sd, &key, &src)
}

#[tauri::command]
pub fn open_save_dir(app: AppHandle) -> Result<(), String> {
    let (sd, _) = save_paths(&app);
    fs::create_dir_all(&sd).map_err(|e| e.to_string())?;
    play::open_with_shell(&sd)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn tmp(tag: &str) -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let d = std::env::temp_dir().join(format!("pkp-saves-check-{}-{}-{}", tag, std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn missing_folder_is_reported_and_never_created() {
        let game = tmp("missing");
        let missing = game.join("does-not-exist");
        let res = inspect_save_dir(&game, &missing.display().to_string());
        assert!(!res.exists && !res.has_save);
        assert!(!missing.exists(), "inspect_save_dir must never create a folder");
        let _ = fs::remove_dir_all(&game);
    }

    #[test]
    fn empty_and_populated_folders_are_distinguished() {
        let game = tmp("empty-vs-save");
        let empty = game.join("empty-saves");
        fs::create_dir_all(&empty).unwrap();
        let r_empty = inspect_save_dir(&game, &empty.display().to_string());
        assert!(r_empty.exists && !r_empty.has_save);

        let with_acc = game.join("acc-saves");
        fs::create_dir_all(with_acc.join("account/abc/G00")).unwrap();
        fs::create_dir_all(with_acc.join("account/abc/S00")).unwrap();
        let r_acc = inspect_save_dir(&game, &with_acc.display().to_string());
        assert!(r_acc.exists && r_acc.has_save);

        // Empty string resolves to default <game_dir>/save without creating it
        let r_def = inspect_save_dir(&game, "");
        assert!(r_def.path.ends_with("/save") && !r_def.exists && !game.join("save").exists());
        let _ = fs::remove_dir_all(&game);
    }
}
