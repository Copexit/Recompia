// SPDX-License-Identifier: GPL-3.0-or-later
//! Tauri commands for per-game custom pictures (storage and protocol live in pictures.rs).

use std::path::Path;

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::griddb;
use crate::pictures::{self, GamePictures, PicturesState, Slot};

/// Returns all games' saved picture choices. Missing or broken files are omitted cleanly without an error.
#[tauri::command]
pub fn pictures_list() -> PicturesState {
    pictures::list()
}

/// Opens a native file dialog filtered to PNG, WebP and JPEG pictures; returns None when closed.
#[tauri::command]
pub async fn pictures_pick_file(app: AppHandle) -> Option<String> {
    let dlg = app.dialog().file().set_title("Choose a picture").add_filter("Pictures", &["png", "webp", "jpg", "jpeg"]);
    dlg.blocking_pick_file().and_then(|p| p.into_path().ok()).map(|p| crate::dump::fwd(&p))
}

/// Checks and copies a picked picture file into the launcher's pictures folder for `(game, slot)`.
#[tauri::command]
pub async fn pictures_set_file(game: String, slot: String, path: String) -> Result<GamePictures, String> {
    let parsed = Slot::parse(&slot).ok_or_else(|| "Unknown picture slot.".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || pictures::set_file(&game, parsed, Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// Downloads a SteamGridDB picture (after allow-list check) and saves it for `(game, slot)`.
#[tauri::command]
pub async fn pictures_set_griddb(game: String, slot: String, url: String, artist: String) -> Result<GamePictures, String> {
    let parsed = Slot::parse(&slot).ok_or_else(|| "Unknown picture slot.".to_owned())?;
    if !pictures::game_id_ok(&game) {
        return Err("That is not a valid game.".into());
    }
    if griddb::asset_file(parsed.asset_kind(), &url).is_none() {
        return Err("That is not a SteamGridDB picture for this slot.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let cache_path = griddb::fetch_kind(parsed.asset_kind(), &url)?;
        pictures::set_griddb(&game, parsed, &url, &cache_path, &artist)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Saves header display (`name` | `logo`) and/or background crop height for `game`.
#[tauri::command]
pub fn pictures_set_layout(game: String, header: Option<String>, bg_position: Option<String>) -> Result<GamePictures, String> {
    pictures::set_layout(&game, header.as_deref(), bg_position.as_deref())
}

/// Resets one picture slot (or all pictures and layout for `game` when `slot` is None) and removes local copies.
#[tauri::command]
pub fn pictures_reset(game: String, slot: Option<String>) -> Result<GamePictures, String> {
    let parsed = match slot {
        Some(s) => Some(Slot::parse(&s).ok_or_else(|| "Unknown picture slot.".to_owned())?),
        None => None,
    };
    pictures::reset(&game, parsed)
}
