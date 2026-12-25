// SPDX-License-Identifier: GPL-3.0-or-later
//! Hero pictures from SteamGridDB (griddb.rs holds the cache, griddb_api.rs the key and the list).

/// The hero picture at `url` (a SteamGridDB CDN address), downloaded into the cache when it is not there yet. Returns its file name,
/// which the window loads through the `griddb-data` protocol.
#[tauri::command]
pub async fn griddb_hero(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::griddb::fetch(&url)).await.map_err(|e| e.to_string())?
}

/// A hero's preview, like griddb_hero. Returns its protocol path (`thumb/<file name>`).
#[tauri::command]
pub async fn griddb_thumb(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::griddb::fetch_thumb(&url)).await.map_err(|e| e.to_string())?
}

/// Page `page` of a SteamGridDB game's heroes, with the player's key.
#[tauri::command]
pub async fn griddb_heroes(game: u64, page: u32) -> Result<crate::griddb_api::Heroes, String> {
    tauri::async_runtime::spawn_blocking(move || crate::griddb_api::heroes(game, page)).await.map_err(|e| e.to_string())?
}

/// Whether the player added a SteamGridDB API key (the key itself never reaches the page).
#[tauri::command]
pub fn griddb_has_key() -> bool {
    crate::griddb_api::has_key()
}

/// Saves the player's SteamGridDB API key; empty removes it.
#[tauri::command]
pub fn griddb_set_key(key: String) -> Result<(), String> {
    crate::griddb_api::set_key(&key)
}

/// Any supported SteamGridDB full-size asset (hero, grid, logo, icon) in the cache. Returns its `griddb-data` protocol path.
#[tauri::command]
pub async fn griddb_asset(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::griddb::fetch_any_asset(&url)).await.map_err(|e| e.to_string())?
}

/// Page `page` of a SteamGridDB game's assets of `kind` (`hero`, `grid`, `logo`, `icon`), with the player's key.
#[tauri::command]
pub async fn griddb_assets(game: u64, kind: String, page: u32) -> Result<crate::griddb_api::AssetPage, String> {
    let parsed = crate::griddb::AssetKind::parse(&kind).ok_or_else(|| "Unknown SteamGridDB picture kind.".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || crate::griddb_api::assets(game, parsed, page)).await.map_err(|e| e.to_string())?
}

/// Searches SteamGridDB games by name, with the player's key.
#[tauri::command]
pub async fn griddb_search(query: String) -> Result<Vec<crate::griddb_api::GameMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::griddb_api::search(&query)).await.map_err(|e| e.to_string())?
}
