// SPDX-License-Identifier: GPL-3.0-or-later
//! Pictures from SteamGridDB, the pure part and the cache. The launcher carries no third-party game art: a game's picture (games.js
//! `LOOKS`, or one the player picked) is a SteamGridDB CDN address, downloaded once into `<local data>/griddb/` (previews into their
//! own subfolders) and served to the window by the `griddb-data` protocol. Only `https://cdn2.steamgriddb.com/` hero, grid, logo, icon
//! and preview paths with `<32 hex>.<png|jpg|webp>` are ever fetched, with no redirects and a size cap, so a page can never make the
//! launcher fetch or serve anything else. Listing a game's pictures is griddb_api.rs; the commands are griddb_cmds.rs.

use std::io::Read;
use std::path::{Path, PathBuf};

/// The protocol the window loads a cached picture through (http://griddb-data.localhost/ on Windows, griddb-data://localhost/ elsewhere).
pub const PROTOCOL: &str = "griddb-data";
const CDN_ROOT: &str = "https://cdn2.steamgriddb.com/";
const CDN_SGDB: &str = "file/sgdb-cdn/";
const THUMBS: &str = "thumb";
/// A hero is a 1920 x 620 or 3840 x 1240 picture; the largest PNGs on SteamGridDB stay well under this.
const MAX_PICTURE: u64 = 24_000_000;

/// Which kind of SteamGridDB asset is being fetched or listed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AssetKind {
    Hero,
    Grid,
    Logo,
    Icon,
}

impl AssetKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "hero" => Some(Self::Hero),
            "grid" => Some(Self::Grid),
            "logo" => Some(Self::Logo),
            "icon" => Some(Self::Icon),
            _ => None,
        }
    }

    /// Cache subfolder inside `<local data>/griddb` (empty for heroes to stay compatible with existing caches).
    fn cache_subdir(self) -> Option<&'static str> {
        match self {
            Self::Hero => None,
            Self::Grid => Some("grid"),
            Self::Logo => Some("logo"),
            Self::Icon => Some("icon"),
        }
    }
}

/// The cache's file name of a picture: `<32 hex>.<png|jpg|webp>`, the CDN's own name. None for anything else.
pub fn file_name(name: &str) -> Option<&str> {
    let (stem, ext) = name.split_once('.')?;
    let hex = stem.len() == 32 && stem.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    (hex && matches!(ext, "png" | "jpg" | "webp")).then_some(name)
}

/// Strips the SteamGridDB CDN host (and optional `file/sgdb-cdn/` prefix).
fn cdn_rel(url: &str) -> Option<&str> {
    let rest = url.strip_prefix(CDN_ROOT)?;
    Some(rest.strip_prefix(CDN_SGDB).unwrap_or(rest))
}

/// The file name of an asset's CDN address for `kind`, when the address is exactly one the launcher fetches.
pub fn asset_file(kind: AssetKind, url: &str) -> Option<&str> {
    let prefix = match kind {
        AssetKind::Hero => "hero/",
        AssetKind::Grid => "grid/",
        AssetKind::Logo => "logo/",
        AssetKind::Icon => "icon/",
    };
    cdn_rel(url)?.strip_prefix(prefix).and_then(file_name)
}

/// The kind and file name of any supported SteamGridDB full-size asset CDN address.
pub fn asset_kind_and_file(url: &str) -> Option<(AssetKind, &str)> {
    for kind in [AssetKind::Hero, AssetKind::Grid, AssetKind::Logo, AssetKind::Icon] {
        if let Some(name) = asset_file(kind, url) {
            return Some((kind, name));
        }
    }
    None
}

/// The file name of a hero's CDN address, when the address is exactly one the launcher fetches.
#[cfg(test)]
pub fn hero_file(url: &str) -> Option<&str> {
    asset_file(AssetKind::Hero, url)
}

/// The file name of a hero preview's CDN address, when the address is exactly one the launcher fetches.
#[cfg(test)]
pub fn thumb_file(url: &str) -> Option<&str> {
    cdn_rel(url)?.strip_prefix("hero_thumb/").and_then(file_name)
}

/// The file name of a preview's CDN address for `kind`.
pub fn thumb_file_for(kind: AssetKind, url: &str) -> Option<&str> {
    let rel = cdn_rel(url)?;
    match kind {
        AssetKind::Hero => rel.strip_prefix("hero_thumb/").and_then(file_name),
        AssetKind::Grid => rel.strip_prefix("grid_thumb/").or_else(|| rel.strip_prefix("thumb/")).and_then(file_name),
        AssetKind::Logo => rel.strip_prefix("logo_thumb/").or_else(|| rel.strip_prefix("logo/")).and_then(file_name),
        AssetKind::Icon => rel.strip_prefix("icon_thumb/").or_else(|| rel.strip_prefix("icon/")).and_then(file_name),
    }
}

/// Maps any allowed preview CDN address to its `(cache_subdir, file_name)`.
fn thumb_cache_target(url: &str) -> Option<(&'static str, &str)> {
    let rel = cdn_rel(url)?;
    for (prefix, subdir) in [
        ("hero_thumb/", THUMBS),
        ("grid_thumb/", "grid_thumb"),
        ("thumb/", "grid_thumb"),
        ("logo_thumb/", "logo_thumb"),
        ("icon_thumb/", "icon_thumb"),
        ("logo/", "logo"),
        ("icon/", "icon"),
    ] {
        if let Some(name) = rel.strip_prefix(prefix).and_then(file_name) {
            return Some((subdir, name));
        }
    }
    None
}

/// `<local data>/griddb`.
fn cache_dir() -> Result<PathBuf, String> {
    Ok(crate::paths::local_data_dir().ok_or("The launcher's data folder is not known.")?.join("griddb"))
}

/// Protocol path for a cached asset of `kind` with verified `name`.
fn protocol_path(kind: AssetKind, name: &str) -> String {
    match kind.cache_subdir() {
        Some(sub) => format!("{sub}/{name}"),
        None => name.to_owned(),
    }
}

/// Returns the `griddb-data` protocol path if the asset at `url` is already present in the cache as a real file.
pub fn cached_asset_path(kind: AssetKind, url: &str) -> Option<String> {
    let name = asset_file(kind, url)?;
    let root = cache_dir().ok()?;
    let path = match kind.cache_subdir() {
        Some(sub) => root.join(sub).join(name),
        None => root.join(name),
    };
    let meta = std::fs::symlink_metadata(&path).ok()?;
    (!meta.file_type().is_symlink() && meta.is_file() && meta.len() > 0 && meta.len() <= MAX_PICTURE).then(|| protocol_path(kind, name))
}

/// The hero at `url` in the cache, downloaded first when it is not there yet. Returns its path for the protocol: its file name.
pub fn fetch(url: &str) -> Result<String, String> {
    fetch_kind(AssetKind::Hero, url)
}

/// The asset of `kind` at `url` in the cache, downloaded first when it is not there yet. Returns its protocol path.
pub fn fetch_kind(kind: AssetKind, url: &str) -> Result<String, String> {
    let name = asset_file(kind, url).ok_or("That is not a SteamGridDB picture.")?;
    let root = cache_dir()?;
    let dir = match kind.cache_subdir() {
        Some(sub) => root.join(sub),
        None => root,
    };
    keep(url, &dir, name).map(|()| protocol_path(kind, name))
}

/// Any supported SteamGridDB full-size asset (hero, grid, logo, icon) in the cache. Returns its protocol path.
pub fn fetch_any_asset(url: &str) -> Result<String, String> {
    let (kind, _) = asset_kind_and_file(url).ok_or("That is not a SteamGridDB picture.")?;
    fetch_kind(kind, url)
}

/// The preview of a SteamGridDB asset at `url` in the cache, downloaded first when it is not there yet.
/// Returns its path for the protocol (e.g. `thumb/<file name>`, `grid_thumb/<file name>`).
pub fn fetch_thumb(url: &str) -> Result<String, String> {
    let (subdir, name) = thumb_cache_target(url).ok_or("That is not a SteamGridDB preview.")?;
    keep(url, &cache_dir()?.join(subdir), name).map(|()| format!("{subdir}/{name}"))
}

/// `url`'s picture as `dir/name`, downloaded when it is not there yet.
fn keep(url: &str, dir: &Path, name: &str) -> Result<(), String> {
    let path = dir.join(name);
    if path.is_file() {
        return Ok(());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let resp = crate::download::agent(false).get(url).call().map_err(|e| format!("SteamGridDB did not send the picture: {e}"))?;
    // with redirects off, a 3xx comes back as an answer: only the picture itself is kept
    if resp.status() != 200 {
        return Err(format!("SteamGridDB answered {} instead of the picture.", resp.status()));
    }
    let mut bytes = Vec::new();
    resp.into_reader().take(MAX_PICTURE + 1).read_to_end(&mut bytes).map_err(|e| format!("The picture did not arrive whole: {e}"))?;
    if bytes.len() as u64 > MAX_PICTURE {
        return Err("The picture is larger than a hero picture can be.".into());
    }
    // a kept file is never fetched again, so a page or an empty answer must never be kept under a picture's name
    if !is_picture(&bytes) {
        return Err("SteamGridDB sent something that is not a picture.".into());
    }
    write(&path, &bytes)
}

/// Returns `"png"`, `"jpg"` or `"webp"` if `bytes` start with a PNG, JPEG or WebP header.
pub(crate) fn picture_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

/// Whether `bytes` start as a PNG, JPEG or WebP file.
fn is_picture(bytes: &[u8]) -> bool {
    picture_ext(bytes).is_some()
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    crate::fsutil::write_atomic(path, bytes).map_err(|e| match e {
        crate::fsutil::AtomicFail::Write { tmp, error } => format!("cannot write {}: {error}", tmp.display()),
        crate::fsutil::AtomicFail::Replace { error } => format!("cannot save {}: {error}", path.display()),
    })
}

/// What the protocol serves: `<file name>` (a hero) or `<allowed subdir>/<file name>`, nothing else.
fn served(path: &str) -> Option<&str> {
    let p = path.trim_start_matches('/');
    if let Some((sub, rest)) = p.split_once('/') {
        matches!(sub, "thumb" | "grid" | "logo" | "icon" | "grid_thumb" | "logo_thumb" | "icon_thumb")
            .then(|| file_name(rest))
            .flatten()
    } else {
        file_name(p)
    }
}

/// The `griddb-data` protocol: one cached picture or preview, nothing else.
pub fn respond(request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let path = crate::local_files::percent_decode(request.uri().path());
    match (served(&path), cache_dir()) {
        (Some(_), Ok(dir)) => crate::local_files::respond(&dir, request),
        _ => tauri::http::Response::builder().status(404).body(Vec::new()).unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fetches_only_cdn_hero_pictures() {
        let ok = "https://cdn2.steamgriddb.com/hero/2ae92c49c7bf7541caa804e8c47b28a8.png";
        assert_eq!(hero_file(ok), Some("2ae92c49c7bf7541caa804e8c47b28a8.png"));
        for bad in [
            "http://cdn2.steamgriddb.com/hero/2ae92c49c7bf7541caa804e8c47b28a8.png",
            "https://cdn2.steamgriddb.com/grid/2ae92c49c7bf7541caa804e8c47b28a8.png",
            "https://cdn2.steamgriddb.com/hero/2ae92c49c7bf7541caa804e8c47b28a8.gif",
            "https://cdn2.steamgriddb.com/hero/../2ae92c49c7bf7541caa804e8c47b28a8.png",
            "https://cdn2.steamgriddb.com/hero/2AE92C49C7BF7541CAA804E8C47B28A8.png",
            "https://cdn2.steamgriddb.com/hero/2ae92c49c7bf7541caa804e8c47b28a8.png?x=1",
            "https://evil.example/hero/2ae92c49c7bf7541caa804e8c47b28a8.png",
        ] {
            assert_eq!(hero_file(bad), None, "{bad}");
        }
        assert_eq!(file_name("../x.png"), None);
        assert_eq!(thumb_file("https://cdn2.steamgriddb.com/hero_thumb/2ae92c49c7bf7541caa804e8c47b28a8.jpg"), Some("2ae92c49c7bf7541caa804e8c47b28a8.jpg"));
        assert_eq!(thumb_file(ok), None);
    }

    #[test]
    fn allows_grids_logos_and_icons_on_cdn_only() {
        let id = "2ae92c49c7bf7541caa804e8c47b28a8";
        assert_eq!(asset_file(AssetKind::Grid, &format!("https://cdn2.steamgriddb.com/grid/{id}.png")), Some("2ae92c49c7bf7541caa804e8c47b28a8.png"));
        assert_eq!(asset_file(AssetKind::Grid, &format!("https://cdn2.steamgriddb.com/file/sgdb-cdn/grid/{id}.webp")), Some("2ae92c49c7bf7541caa804e8c47b28a8.webp"));
        assert_eq!(asset_file(AssetKind::Logo, &format!("https://cdn2.steamgriddb.com/logo/{id}.png")), Some("2ae92c49c7bf7541caa804e8c47b28a8.png"));
        assert_eq!(asset_file(AssetKind::Icon, &format!("https://cdn2.steamgriddb.com/icon/{id}.png")), Some("2ae92c49c7bf7541caa804e8c47b28a8.png"));
        assert_eq!(asset_file(AssetKind::Icon, &format!("https://cdn2.steamgriddb.com/icon/{id}.ico")), None);
        assert_eq!(asset_file(AssetKind::Grid, &format!("https://cdn2.steamgriddb.com/hero/{id}.png")), None);
        assert_eq!(thumb_file_for(AssetKind::Grid, &format!("https://cdn2.steamgriddb.com/thumb/{id}.jpg")), Some("2ae92c49c7bf7541caa804e8c47b28a8.jpg"));
        assert_eq!(thumb_file_for(AssetKind::Logo, &format!("https://cdn2.steamgriddb.com/logo_thumb/{id}.png")), Some("2ae92c49c7bf7541caa804e8c47b28a8.png"));
        assert_eq!(thumb_file_for(AssetKind::Icon, &format!("https://cdn2.steamgriddb.com/icon_thumb/{id}.png")), Some("2ae92c49c7bf7541caa804e8c47b28a8.png"));
        assert_eq!(thumb_cache_target(&format!("https://cdn2.steamgriddb.com/thumb/{id}.jpg")), Some(("grid_thumb", "2ae92c49c7bf7541caa804e8c47b28a8.jpg")));
        assert_eq!(thumb_cache_target(&format!("https://evil.example/thumb/{id}.jpg")), None);
    }

    #[test]
    fn serves_only_cached_pictures() {
        assert!(served("/2ae92c49c7bf7541caa804e8c47b28a8.png").is_some());
        assert!(served("/thumb/2ae92c49c7bf7541caa804e8c47b28a8.jpg").is_some());
        assert!(served("/grid/2ae92c49c7bf7541caa804e8c47b28a8.png").is_some());
        assert!(served("/logo/2ae92c49c7bf7541caa804e8c47b28a8.png").is_some());
        assert!(served("/icon/2ae92c49c7bf7541caa804e8c47b28a8.png").is_some());
        assert!(served("/grid_thumb/2ae92c49c7bf7541caa804e8c47b28a8.jpg").is_some());
        assert!(served("/logo_thumb/2ae92c49c7bf7541caa804e8c47b28a8.png").is_some());
        assert!(served("/icon_thumb/2ae92c49c7bf7541caa804e8c47b28a8.png").is_some());
        for bad in [
            "/thumb/../key",
            "/../griddb-key",
            "/thumb/thumb/2ae92c49c7bf7541caa804e8c47b28a8.jpg",
            "/x/2ae92c49c7bf7541caa804e8c47b28a8.jpg",
            "/grid/../2ae92c49c7bf7541caa804e8c47b28a8.png",
        ] {
            assert!(served(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn keeps_only_pictures() {
        assert!(is_picture(b"\x89PNG\r\n\x1a\n...."));
        assert!(is_picture(&[0xFF, 0xD8, 0xFF, 0xE0]));
        assert!(is_picture(b"RIFF\x10\0\0\0WEBPVP8 "));
        for bad in [&b""[..], b"<!DOCTYPE html>", b"RIFF\x10\0\0\0WAVE", b"\x89PN"] {
            assert!(!is_picture(bad));
        }
    }
}
