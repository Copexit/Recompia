// SPDX-License-Identifier: GPL-3.0-or-later
//! Player-chosen pictures per game (background, card, logo, icon) plus header layout choices (name vs logo, background crop height).
//! Local picks are checked as untrusted input (no links, 16 MB cap, PNG / WebP / JPEG by magic bytes, no SVG), copied atomically into
//! `<local data>/pictures/` under a generated safe name, and served read-only through the `pictures-data` protocol. SteamGridDB picks
//! are validated against `griddb.rs`'s allow-list and cached there. A replaced or reset local copy is removed; a missing or broken
//! copy falls back to the game's default without error at start. Nothing here touches a game's install, exe icon or Steam shortcuts.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::griddb::{self, AssetKind};

/// The protocol the window loads player-copied pictures through (http://pictures-data.localhost/ on Windows,
/// pictures-data://localhost/ elsewhere).
pub const PROTOCOL: &str = "pictures-data";
const MANIFEST: &str = "pictures.json";
const MAX_PICTURE: u64 = 16_000_000;
const MAX_MANIFEST: u64 = 256 * 1024;

static STATE_LOCK: Mutex<()> = Mutex::new(());
static FILE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Which picture of a game is being changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    Bg,
    Card,
    Logo,
    Icon,
}

impl Slot {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "bg" => Some(Self::Bg),
            "card" => Some(Self::Card),
            "logo" => Some(Self::Logo),
            "icon" => Some(Self::Icon),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Bg => "bg",
            Self::Card => "card",
            Self::Logo => "logo",
            Self::Icon => "icon",
        }
    }

    pub fn asset_kind(self) -> AssetKind {
        match self {
            Self::Bg => AssetKind::Hero,
            Self::Card => AssetKind::Grid,
            Self::Logo => AssetKind::Logo,
            Self::Icon => AssetKind::Icon,
        }
    }
}

/// One customized picture slot for a game.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default)]
pub struct PictureSlot {
    /// `"file"` (served via `pictures-data`) or `"griddb"` (served via `griddb-data`).
    pub source: String,
    /// Protocol-relative path (`<safe-name>.<ext>` for file; `<subdir>/<32hex>.<ext>` or `<32hex>.<ext>` for griddb).
    pub path: String,
    /// Original SteamGridDB CDN URL when `source == "griddb"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Artist credit when `source == "griddb"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
}

/// All player picture and header layout choices for one game.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default)]
pub struct GamePictures {
    pub bg: Option<PictureSlot>,
    pub card: Option<PictureSlot>,
    pub logo: Option<PictureSlot>,
    pub icon: Option<PictureSlot>,
    /// `"name"` (default) or `"logo"`.
    pub header: String,
    /// `""` (game default) or `"top" | "upper" | "middle" | "lower" | "bottom"`.
    pub bg_position: String,
}

impl GamePictures {
    fn normalized(mut self) -> Self {
        if !header_ok(&self.header) {
            self.header = "name".into();
        }
        if !bg_position_ok(&self.bg_position) {
            self.bg_position.clear();
        }
        self
    }

    fn slot_mut(&mut self, slot: Slot) -> &mut Option<PictureSlot> {
        match slot {
            Slot::Bg => &mut self.bg,
            Slot::Card => &mut self.card,
            Slot::Logo => &mut self.logo,
            Slot::Icon => &mut self.icon,
        }
    }

    fn is_default(&self) -> bool {
        self.bg.is_none()
            && self.card.is_none()
            && self.logo.is_none()
            && self.icon.is_none()
            && (self.header.is_empty() || self.header == "name")
            && self.bg_position.is_empty()
    }
}

/// Saved manifest on disk and returned to the frontend by `pictures_list`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default)]
pub struct PicturesState {
    pub games: BTreeMap<String, GamePictures>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct StoredManifest {
    format: u32,
    games: BTreeMap<String, GamePictures>,
}

// ---- validation helpers ----------------------------------------------------------------------------------------------------------

pub fn game_id_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 40 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn header_ok(s: &str) -> bool {
    matches!(s, "name" | "logo")
}

pub fn bg_position_ok(s: &str) -> bool {
    matches!(s, "" | "top" | "upper" | "middle" | "lower" | "bottom")
}

/// Plain generated file name inside `<local data>/pictures/`: `<lowercase/digits/hyphens>.<png|jpg|webp>`.
/// Rejects slashes, `..`, drive/stream syntax, `pictures.json`, hidden files and non-picture extensions.
pub fn safe_file_name(name: &str) -> Option<&str> {
    if name.contains(['/', '\\', ':', '\0']) {
        return None;
    }
    let (stem, ext) = name.split_once('.')?;
    let stem_ok = !stem.is_empty()
        && stem.len() <= 64
        && stem.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    (stem_ok && matches!(ext, "png" | "jpg" | "webp")).then_some(name)
}

fn sanitize_artist(s: &str) -> Option<String> {
    let clean: String = s.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    (!clean.is_empty()).then_some(clean)
}

fn pictures_dir() -> Result<PathBuf, String> {
    Ok(crate::paths::local_data_dir().ok_or("The launcher's data folder is not known.")?.join("pictures"))
}

fn content_type_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" => "image/jpeg",
        _ => "application/octet-stream",
    }
}

/// Reads an untrusted source file from the PC: rejects symlinks, non-files, empty or > 16 MB files, and non-PNG/WebP/JPEG bytes.
fn read_checked_picture(src: &Path) -> Result<(Vec<u8>, &'static str), String> {
    let meta = fs::symlink_metadata(src).map_err(|_| "That picture file could not be found.".to_owned())?;
    if meta.file_type().is_symlink() {
        return Err("Links are not allowed. Choose a picture file directly.".into());
    }
    if !meta.is_file() {
        return Err("Choose a picture file.".into());
    }
    if meta.len() == 0 {
        return Err("That file is empty.".into());
    }
    if meta.len() > MAX_PICTURE {
        return Err(format!("That file is larger than {} MB.", MAX_PICTURE / 1_000_000));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(src)
        .and_then(|f| f.take(MAX_PICTURE + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("Cannot read that picture file: {e}"))?;
    if bytes.is_empty() {
        return Err("That file is empty.".into());
    }
    if bytes.len() as u64 > MAX_PICTURE {
        return Err(format!("That file is larger than {} MB.", MAX_PICTURE / 1_000_000));
    }
    let ext = griddb::picture_ext(&bytes).ok_or("Choose a PNG, WebP or JPEG picture.")?;
    Ok((bytes, ext))
}

/// Verifies a stored copy inside `dir` still exists, is not a symlink, is under the cap, and has valid picture magic bytes.
fn valid_stored_file(dir: &Path, name: &str) -> bool {
    let Some(name) = safe_file_name(name) else {
        return false;
    };
    let path = dir.join(name);
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() == 0 || meta.len() > MAX_PICTURE {
        return false;
    }
    let mut head = Vec::new();
    let Ok(_) = fs::File::open(&path).and_then(|f| f.take(16).read_to_end(&mut head)) else {
        return false;
    };
    griddb::picture_ext(&head).is_some()
}

fn remove_stored_copy(dir: &Path, prev: Option<&PictureSlot>) {
    let Some(slot) = prev else { return };
    if slot.source != "file" {
        return;
    }
    let Some(name) = safe_file_name(&slot.path) else { return };
    let path = dir.join(name);
    if let Ok(meta) = fs::symlink_metadata(&path) {
        if !meta.file_type().is_symlink() && meta.is_file() {
            let _ = fs::remove_file(&path);
        }
    }
}

fn read_manifest(dir: &Path) -> StoredManifest {
    let path = dir.join(MANIFEST);
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return StoredManifest { format: 1, games: BTreeMap::new() };
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_MANIFEST {
        return StoredManifest { format: 1, games: BTreeMap::new() };
    }
    let Ok(raw) = fs::read(&path) else {
        return StoredManifest { format: 1, games: BTreeMap::new() };
    };
    serde_json::from_slice::<StoredManifest>(&raw).unwrap_or(StoredManifest { format: 1, games: BTreeMap::new() })
}

fn write_manifest(dir: &Path, games: &BTreeMap<String, GamePictures>) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let payload = StoredManifest { format: 1, games: games.clone() };
    let json = serde_json::to_vec_pretty(&payload).map_err(|e| format!("cannot encode pictures state: {e}"))?;
    write_atomic(&dir.join(MANIFEST), &json)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    crate::fsutil::write_atomic(path, bytes).map_err(|e| match e {
        crate::fsutil::AtomicFail::Write { tmp, error } => format!("cannot write {}: {error}", tmp.display()),
        crate::fsutil::AtomicFail::Replace { error } => format!("cannot save {}: {error}", path.display()),
    })
}

fn clean_slot(dir: &Path, kind: Slot, slot: Option<PictureSlot>, resolve_griddb: bool) -> Option<PictureSlot> {
    let s = slot?;
    match s.source.as_str() {
        "file" => valid_stored_file(dir, &s.path).then_some(PictureSlot {
            source: "file".into(),
            path: s.path,
            url: None,
            artist: None,
        }),
        "griddb" => {
            let url = s.url.filter(|u| griddb::asset_file(kind.asset_kind(), u).is_some())?;
            let path = if resolve_griddb {
                griddb::cached_asset_path(kind.asset_kind(), &url).unwrap_or_default()
            } else {
                s.path
            };
            Some(PictureSlot {
                source: "griddb".into(),
                path,
                url: Some(url),
                artist: s.artist.as_deref().and_then(sanitize_artist),
            })
        }
        _ => None,
    }
}

fn clean_game(dir: &Path, g: GamePictures, resolve_griddb: bool) -> GamePictures {
    GamePictures {
        bg: clean_slot(dir, Slot::Bg, g.bg, resolve_griddb),
        card: clean_slot(dir, Slot::Card, g.card, resolve_griddb),
        logo: clean_slot(dir, Slot::Logo, g.logo, resolve_griddb),
        icon: clean_slot(dir, Slot::Icon, g.icon, resolve_griddb),
        header: g.header,
        bg_position: g.bg_position,
    }
    .normalized()
}

fn make_file_name(game: &str, slot: Slot, bytes: &[u8], ext: &str) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    h.update(std::process::id().to_le_bytes());
    h.update(FILE_SEQ.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    let digest = h.finalize();
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        hex.push_str(&format!("{b:02x}"));
    }
    format!("{game}-{}-{hex}.{ext}", slot.as_str())
}

// ---- core operations (testable in any folder) ------------------------------------------------------------------------------------

/// Reads all valid player picture choices from `dir`. Missing or broken files silently fall back without error.
pub fn load_in(dir: &Path, resolve_griddb: bool) -> PicturesState {
    let stored = read_manifest(dir);
    let mut games = BTreeMap::new();
    for (id, gp) in stored.games {
        if !game_id_ok(&id) {
            continue;
        }
        let cleaned = clean_game(dir, gp, resolve_griddb);
        if !cleaned.is_default() {
            games.insert(id, cleaned);
        }
    }
    PicturesState { games }
}

/// Copies a local picture file into `dir` atomically, updates `pictures.json`, and removes any previous local copy for that slot.
pub fn set_file_in(dir: &Path, game: &str, slot: Slot, src: &Path) -> Result<GamePictures, String> {
    if !game_id_ok(game) {
        return Err("That is not a valid game.".into());
    }
    let (bytes, ext) = read_checked_picture(src)?;
    let name = make_file_name(game, slot, &bytes, ext);
    if safe_file_name(&name).is_none() {
        return Err("Cannot name that picture file.".into());
    }
    fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let dest = dir.join(&name);
    write_atomic(&dest, &bytes)?;

    let mut stored = read_manifest(dir);
    let entry = stored.games.entry(game.to_owned()).or_default();
    let prev = entry.slot_mut(slot).replace(PictureSlot {
        source: "file".into(),
        path: name.clone(),
        url: None,
        artist: None,
    });
    let result = entry.clone().normalized();
    if let Err(e) = write_manifest(dir, &stored.games) {
        let _ = fs::remove_file(&dest);
        return Err(e);
    }
    if prev.as_ref().is_none_or(|p| p.path != name) {
        remove_stored_copy(dir, prev.as_ref());
    }
    Ok(result)
}

/// Records a validated SteamGridDB picture for `(game, slot)` in `dir` and removes any previous local copy for that slot.
pub fn set_griddb_in(dir: &Path, game: &str, slot: Slot, url: &str, cache_path: &str, artist: &str) -> Result<GamePictures, String> {
    if !game_id_ok(game) {
        return Err("That is not a valid game.".into());
    }
    if griddb::asset_file(slot.asset_kind(), url).is_none() {
        return Err("That is not a SteamGridDB picture for this slot.".into());
    }
    let mut stored = read_manifest(dir);
    let entry = stored.games.entry(game.to_owned()).or_default();
    let prev = entry.slot_mut(slot).replace(PictureSlot {
        source: "griddb".into(),
        path: cache_path.to_owned(),
        url: Some(url.to_owned()),
        artist: sanitize_artist(artist),
    });
    let result = entry.clone().normalized();
    write_manifest(dir, &stored.games)?;
    remove_stored_copy(dir, prev.as_ref());
    Ok(result)
}

/// Saves header display (`name` | `logo`) and/or background position (`""` | `top` | `upper` | `middle` | `lower` | `bottom`).
pub fn set_layout_in(dir: &Path, game: &str, header: Option<&str>, bg_position: Option<&str>) -> Result<GamePictures, String> {
    if !game_id_ok(game) {
        return Err("That is not a valid game.".into());
    }
    if let Some(h) = header {
        if !header_ok(h) {
            return Err("Unknown header display choice.".into());
        }
    }
    if let Some(p) = bg_position {
        if !bg_position_ok(p) {
            return Err("Unknown background position.".into());
        }
    }
    let mut stored = read_manifest(dir);
    let entry = stored.games.entry(game.to_owned()).or_default();
    if let Some(h) = header {
        entry.header = h.to_owned();
    }
    if let Some(p) = bg_position {
        entry.bg_position = p.to_owned();
    }
    let result = entry.clone().normalized();
    if result.is_default() {
        stored.games.remove(game);
    }
    write_manifest(dir, &stored.games)?;
    Ok(result)
}

/// Resets one slot (or all slots and layout choices when `slot` is `None`) for `game`, deleting any copied local files.
pub fn reset_in(dir: &Path, game: &str, slot: Option<Slot>) -> Result<GamePictures, String> {
    if !game_id_ok(game) {
        return Err("That is not a valid game.".into());
    }
    let mut stored = read_manifest(dir);
    let mut removed = Vec::new();
    let result = if let Some(s) = slot {
        if let Some(entry) = stored.games.get_mut(game) {
            if let Some(prev) = entry.slot_mut(s).take() {
                removed.push(prev);
            }
            let out = entry.clone().normalized();
            if out.is_default() {
                stored.games.remove(game);
            }
            out
        } else {
            GamePictures::default().normalized()
        }
    } else {
        if let Some(entry) = stored.games.remove(game) {
            removed.extend([entry.bg, entry.card, entry.logo, entry.icon].into_iter().flatten());
        }
        GamePictures::default().normalized()
    };
    write_manifest(dir, &stored.games)?;
    for prev in &removed {
        remove_stored_copy(dir, Some(prev));
    }
    Ok(result)
}

/// Serves one validated picture inside `dir`, never anything outside it, never `pictures.json`, never symlinks or non-pictures.
pub fn respond_in(dir: &Path, request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let not_found = || {
        tauri::http::Response::builder()
            .status(404)
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
    };
    let decoded = crate::local_files::percent_decode(request.uri().path());
    let name = decoded.trim_start_matches('/');
    let Some(safe) = safe_file_name(name) else {
        return not_found();
    };
    let file = dir.join(safe);
    let Ok(meta) = fs::symlink_metadata(&file) else {
        return not_found();
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() == 0 || meta.len() > MAX_PICTURE {
        return not_found();
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    if fs::File::open(&file).and_then(|f| f.take(MAX_PICTURE + 1).read_to_end(&mut bytes)).is_err() {
        return not_found();
    }
    if bytes.is_empty() || bytes.len() as u64 > MAX_PICTURE {
        return not_found();
    }
    let Some(ext) = griddb::picture_ext(&bytes) else {
        return not_found();
    };
    tauri::http::Response::builder()
        .header("Access-Control-Allow-Origin", "*")
        .header("Content-Type", content_type_for_ext(ext))
        .body(bytes)
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

/// The `pictures-data` protocol handler registered in `main.rs`.
pub fn respond(request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    match pictures_dir() {
        Ok(dir) => respond_in(&dir, request),
        Err(_) => tauri::http::Response::builder().status(404).body(Vec::new()).unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
    }
}

// ---- locked entry points for pictures_cmds.rs ------------------------------------------------------------------------------------

pub fn list() -> PicturesState {
    let _g = STATE_LOCK.lock().ok();
    match pictures_dir() {
        Ok(dir) => load_in(&dir, true),
        Err(_) => PicturesState::default(),
    }
}

pub fn set_file(game: &str, slot: Slot, src: &Path) -> Result<GamePictures, String> {
    let _g = STATE_LOCK.lock().map_err(|_| "Cannot access picture settings right now.".to_owned())?;
    set_file_in(&pictures_dir()?, game, slot, src)
}

pub fn set_griddb(game: &str, slot: Slot, url: &str, cache_path: &str, artist: &str) -> Result<GamePictures, String> {
    let _g = STATE_LOCK.lock().map_err(|_| "Cannot access picture settings right now.".to_owned())?;
    set_griddb_in(&pictures_dir()?, game, slot, url, cache_path, artist)
}

pub fn set_layout(game: &str, header: Option<&str>, bg_position: Option<&str>) -> Result<GamePictures, String> {
    let _g = STATE_LOCK.lock().map_err(|_| "Cannot access picture settings right now.".to_owned())?;
    set_layout_in(&pictures_dir()?, game, header, bg_position)
}

pub fn reset(game: &str, slot: Option<Slot>) -> Result<GamePictures, String> {
    let _g = STATE_LOCK.lock().map_err(|_| "Cannot access picture settings right now.".to_owned())?;
    reset_in(&pictures_dir()?, game, slot)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("pkp-pictures-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn png() -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        b.extend_from_slice(&16u32.to_be_bytes());
        b.extend_from_slice(&16u32.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        b
    }

    fn jpeg() -> Vec<u8> {
        vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 16, b'J', b'F', b'I', b'F', 0, 1, 1, 0, 0, 1]
    }

    fn webp() -> Vec<u8> {
        b"RIFF\x18\0\0\0WEBPVP8 \x0c\0\0\0\0\0\0\0".to_vec()
    }

    fn req(path: &str) -> tauri::http::Request<Vec<u8>> {
        tauri::http::Request::builder().uri(format!("pictures-data://localhost{path}")).body(Vec::new()).unwrap()
    }

    #[test]
    fn refuses_svg_and_non_picture_files() {
        let root = tmp("magic");
        let dir = root.join("pictures");
        for (name, bytes) in [
            ("fake.png", b"<svg xmlns='http://www.w3.org/2000/svg'></svg>".to_vec()),
            ("page.webp", b"<!DOCTYPE html><html></html>".to_vec()),
            ("anim.jpg", b"GIF89a\x01\0\x01\0\0\0\0;".to_vec()),
            ("empty.png", Vec::new()),
            ("short.png", b"\x89PN".to_vec()),
        ] {
            let src = root.join(name);
            fs::write(&src, bytes).unwrap();
            assert!(set_file_in(&dir, "recompia", Slot::Bg, &src).is_err(), "{name} should be refused");
        }
        assert!(load_in(&dir, false).games.is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_oversized_file() {
        let root = tmp("size");
        let dir = root.join("pictures");
        let big = root.join("big.png");
        let mut data = png();
        data.resize((MAX_PICTURE + 1) as usize, 0);
        fs::write(&big, data).unwrap();
        let err = set_file_in(&dir, "recompia", Slot::Bg, &big).unwrap_err();
        assert!(err.contains("16 MB"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_directory_and_links() {
        let root = tmp("links");
        let dir = root.join("pictures");
        let folder = root.join("folder");
        fs::create_dir_all(&folder).unwrap();
        assert!(set_file_in(&dir, "recompia", Slot::Bg, &folder).is_err());

        let missing = root.join("does-not-exist.png");
        assert!(set_file_in(&dir, "recompia", Slot::Bg, &missing).is_err());

        #[cfg(unix)]
        {
            let real = root.join("real.png");
            fs::write(&real, png()).unwrap();
            let link = root.join("link.png");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            let err = set_file_in(&dir, "recompia", Slot::Bg, &link).unwrap_err();
            assert!(err.contains("Links"), "{err}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_unsafe_game_ids_names_and_protocol_escapes() {
        let root = tmp("names");
        let dir = root.join("pictures");
        let src = root.join("ok.png");
        fs::write(&src, png()).unwrap();

        for bad_game in ["", "../evil", "Recompia", "a/b", "a\\b", "has space"] {
            assert!(set_file_in(&dir, bad_game, Slot::Bg, &src).is_err(), "{bad_game}");
            assert!(set_layout_in(&dir, bad_game, Some("logo"), None).is_err(), "{bad_game}");
            assert!(reset_in(&dir, bad_game, None).is_err(), "{bad_game}");
        }
        assert!(Slot::parse("banner").is_none());
        assert!(set_layout_in(&dir, "recompia", Some("banner"), None).is_err());
        assert!(set_layout_in(&dir, "recompia", None, Some("50% 50%")).is_err());

        // Set one valid file and create a decoy file outside `dir`
        let saved = set_file_in(&dir, "recompia", Slot::Bg, &src).unwrap();
        let file = saved.bg.unwrap().path;
        fs::write(root.join("secret.png"), png()).unwrap();

        assert_eq!(respond_in(&dir, &req(&format!("/{file}"))).status(), 200);
        for bad in [
            "/pictures.json",
            "/../secret.png",
            "/%2e%2e/secret.png",
            "/%2e%2e%2fsecret.png",
            "/sub/a.png",
            "/a\\b.png",
            "/C:/secret.png",
            "/recompia-bg-1234.svg",
            "/missing.png",
        ] {
            assert_eq!(respond_in(&dir, &req(bad)).status(), 404, "{bad}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sets_replaces_and_removes_old_copy() {
        let root = tmp("replace");
        let dir = root.join("pictures");
        let first = root.join("first.png");
        let second = root.join("second.webp");
        let third = root.join("third.jpg");
        fs::write(&first, png()).unwrap();
        fs::write(&second, webp()).unwrap();
        fs::write(&third, jpeg()).unwrap();

        let g1 = set_file_in(&dir, "recompia", Slot::Bg, &first).unwrap();
        let p1 = g1.bg.unwrap().path;
        assert!(p1.ends_with(".png"));
        assert!(dir.join(&p1).is_file());

        // Replace with WebP: old PNG is deleted and new WebP is served with image/webp
        let g2 = set_file_in(&dir, "recompia", Slot::Bg, &second).unwrap();
        let p2 = g2.bg.unwrap().path;
        assert!(p2.ends_with(".webp"));
        assert!(!dir.join(&p1).exists(), "old copy must be removed on replace");
        assert!(dir.join(&p2).is_file());
        let resp = respond_in(&dir, &req(&format!("/{p2}")));
        assert_eq!(resp.status(), 200);
        assert_eq!(resp.headers().get("Content-Type").unwrap(), "image/webp");

        // Replace with JPEG on another slot does not touch bg
        let g3 = set_file_in(&dir, "recompia", Slot::Card, &third).unwrap();
        assert_eq!(g3.bg.as_ref().unwrap().path, p2);
        assert!(g3.card.as_ref().unwrap().path.ends_with(".jpg"));

        // Replace bg with SteamGridDB removes the local WebP copy
        let hero_url = "https://cdn2.steamgriddb.com/hero/2ae92c49c7bf7541caa804e8c47b28a8.png";
        let g4 = set_griddb_in(&dir, "recompia", Slot::Bg, hero_url, "2ae92c49c7bf7541caa804e8c47b28a8.png", "Artist").unwrap();
        assert!(!dir.join(&p2).exists(), "old local copy must be removed when replaced by SteamGridDB");
        assert_eq!(g4.bg.as_ref().unwrap().source, "griddb");
        assert_eq!(g4.bg.as_ref().unwrap().artist.as_deref(), Some("Artist"));

        // Refuses wrong SteamGridDB kind or non-CDN URL
        assert!(set_griddb_in(&dir, "recompia", Slot::Card, hero_url, "x.png", "Artist").is_err());
        assert!(set_griddb_in(&dir, "recompia", Slot::Bg, "https://evil.example/a.png", "a.png", "Artist").is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reset_single_slot_and_reset_all_remove_copies() {
        let root = tmp("reset");
        let dir = root.join("pictures");
        let src = root.join("pic.png");
        fs::write(&src, png()).unwrap();

        let g1 = set_file_in(&dir, "recompia", Slot::Bg, &src).unwrap();
        let bg_path = g1.bg.unwrap().path;
        let g2 = set_file_in(&dir, "recompia", Slot::Icon, &src).unwrap();
        let icon_path = g2.icon.unwrap().path;
        set_layout_in(&dir, "recompia", Some("logo"), Some("top")).unwrap();
        let other = set_file_in(&dir, "zonith", Slot::Card, &src).unwrap();
        let other_path = other.card.unwrap().path;

        // Reset single slot removes only that copy
        let after_one = reset_in(&dir, "recompia", Some(Slot::Bg)).unwrap();
        assert!(after_one.bg.is_none());
        assert!(!dir.join(&bg_path).exists());
        assert!(after_one.icon.is_some());
        assert!(dir.join(&icon_path).is_file());
        assert_eq!(after_one.header, "logo");

        // Reset all removes remaining recompia copies and layout, leaving zonith untouched
        let after_all = reset_in(&dir, "recompia", None).unwrap();
        assert!(after_all.icon.is_none());
        assert_eq!(after_all.header, "name");
        assert_eq!(after_all.bg_position, "");
        assert!(!dir.join(&icon_path).exists());
        let state = load_in(&dir, false);
        assert!(!state.games.contains_key("recompia"));
        assert!(state.games.contains_key("zonith"));
        assert!(dir.join(&other_path).is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_or_broken_file_falls_back_cleanly() {
        let root = tmp("missing");
        let dir = root.join("pictures");
        let src = root.join("pic.png");
        fs::write(&src, png()).unwrap();

        let g1 = set_file_in(&dir, "recompia", Slot::Bg, &src).unwrap();
        let bg_path = g1.bg.unwrap().path;
        let g2 = set_file_in(&dir, "recompia", Slot::Logo, &src).unwrap();
        let logo_path = g2.logo.unwrap().path;
        let g3 = set_file_in(&dir, "recompia", Slot::Icon, &src).unwrap();
        let icon_path = g3.icon.unwrap().path;

        // Delete bg on disk and corrupt logo on disk
        fs::remove_file(dir.join(&bg_path)).unwrap();
        fs::write(dir.join(&logo_path), b"not a picture anymore").unwrap();

        let loaded = load_in(&dir, false);
        let rec = loaded.games.get("recompia").expect("valid icon keeps game entry");
        assert!(rec.bg.is_none(), "missing file must fall back without error");
        assert!(rec.logo.is_none(), "corrupt file must fall back without error");
        assert_eq!(rec.icon.as_ref().unwrap().path, icon_path);
        assert_eq!(respond_in(&dir, &req(&format!("/{logo_path}"))).status(), 404, "corrupt file must not be served");

        // Corrupt pictures.json also falls back cleanly
        fs::write(dir.join(MANIFEST), b"{not valid json").unwrap();
        assert!(load_in(&dir, false).games.is_empty());

        let _ = fs::remove_dir_all(&root);
    }
}
