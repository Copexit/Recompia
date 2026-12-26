// SPDX-License-Identifier: GPL-3.0-or-later
//! The save editor's file access (the Save Editor page embeds PokoHex, a save editor that runs in the page). Reading hands the active
//! profile's save to the page as files; writing puts the edited files back as that save. A co-op save is edited by its host through
//! saveedit_coop.rs, with the same files and the same swap.
//!
//! Only the game's own save parts travel: `G00/` and `S00/` (what PokoHex reads and writes). A write never deletes a file: it copies the
//! live folder beside it, writes the edited files over that copy, makes a before-edit safety copy (savebackup.rs) and swaps the copy in
//! the way a restore does (savebackup::swap_in), so anything else in the folder (B00) stays, and a failure part way leaves the save as it
//! was. The caller checks that the game is closed.

use std::fs;
use std::path::{Component, Path};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::saveimport::{is_save_folder, locate};
use crate::savebackup::{self, Entry, KIND_EDIT};

/// The save parts the editor may read and write.
const PARTS: [&str; 2] = ["G00", "S00"];
/// What one save may hold at most (the runtime's account save is 64 MiB with its journal; this leaves room).
const MAX_BYTES: u64 = 128 * 1024 * 1024;
const MAX_FILES: usize = 512;

/// Returned when the save on disk changed between `read` and `write`; mapped to `error::SAVE_CHANGED`.
pub const CHANGED: &str = "The save on disk changed since you opened it in the editor. Nothing was written. Reload the save to edit the latest version.";

/// One file of the save: its path below the account folder with `/` between parts (`G00/CMNDAT.BIN`) and its bytes as base64.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SaveFile {
    pub path: String,
    pub data: String,
}

/// What the editor opens: the save's files, the bag records among them it edits per player (a co-op save's; empty otherwise),
/// and a content fingerprint of the save on disk at the moment it was read.
#[derive(Serialize, Debug)]
pub struct Opened {
    pub files: Vec<SaveFile>,
    pub bags: Vec<Bag>,
    pub fingerprint: String,
}

/// A bag record among the opened files: its path (`bags/<member id>.bin`) and the player it belongs to.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Bag {
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Debug)]
pub struct Written {
    /// how many files were written
    pub files: usize,
    /// the copy of the save as it was just before the write (Settings > Saves > Backups can put it back)
    pub safety: Option<Entry>,
    /// the save's fingerprint after writing, so a follow-up write in the same editor session still matches disk
    pub fingerprint: String,
}

/// The active profile's save as files, sorted by path, with its on-disk content fingerprint.
pub fn read(game_dir: &Path) -> Result<Opened, String> {
    let (sd, key) = locate(game_dir);
    let root = sd.join("account").join(&key);
    if !is_save_folder(&root) {
        return Err("There is no save to edit yet. Play the game once, or import a save in Settings, then try again.".into());
    }
    let raw = read_parts_raw(&root)?;
    let fingerprint = fingerprint_parts(&key, &raw);
    let files = raw.into_iter().map(|(path, bytes)| file(path, &bytes)).collect();
    Ok(Opened { files, bags: Vec::new(), fingerprint })
}

/// The raw G00 and S00 files of the account save folder `root`, sorted by path.
pub(crate) fn read_parts_raw(root: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut out = Vec::new();
    let mut total = 0u64;
    for part in PARTS {
        collect_raw(&root.join(part), part, &mut out, &mut total)?;
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

/// Deterministic SHA-256 over the account key and every file under G00/ and S00/ (path, length, and bytes, sorted by path).
/// Any edited byte, missing file, added file, or profile switch yields a different digest.
pub(crate) fn fingerprint_parts(key: &str, files: &[(String, Vec<u8>)]) -> String {
    let mut refs: Vec<&(String, Vec<u8>)> = files.iter().collect();
    refs.sort_by(|a, b| a.0.cmp(&b.0));
    let mut h = Sha256::new();
    h.update(b"saveedit-v1\0");
    h.update((key.len() as u64).to_le_bytes());
    h.update(key.as_bytes());
    h.update((refs.len() as u64).to_le_bytes());
    for (path, bytes) in refs {
        h.update((path.len() as u64).to_le_bytes());
        h.update(path.as_bytes());
        h.update((bytes.len() as u64).to_le_bytes());
        h.update(bytes);
    }
    h.finalize().iter().map(|b| format!("{:02x}", b)).collect()
}

/// One file as the editor gets it.
pub(crate) fn file(path: String, bytes: &[u8]) -> SaveFile {
    SaveFile { path, data: base64::engine::general_purpose::STANDARD.encode(bytes) }
}

fn collect_raw(dir: &Path, rel: &str, out: &mut Vec<(String, Vec<u8>)>, total: &mut u64) -> Result<(), String> {
    let rd = fs::read_dir(dir).map_err(|e| format!("Cannot read {}: {}", dir.display(), e))?;
    for entry in rd {
        let e = entry.map_err(|e| format!("Cannot read {}: {}", dir.display(), e))?;
        let name = e.file_name().to_string_lossy().into_owned();
        let path = format!("{}/{}", rel, name);
        let md = e.metadata().map_err(|e| e.to_string())?;
        if md.is_dir() {
            collect_raw(&e.path(), &path, out, total)?;
        } else if md.is_file() {
            *total += md.len();
            if *total > MAX_BYTES || out.len() >= MAX_FILES {
                return Err("The save is larger than the editor can open.".into());
            }
            let bytes = fs::read(e.path()).map_err(|e| format!("Cannot read {}: {}", path, e))?;
            out.push((path, bytes));
        }
    }
    Ok(())
}

/// A path the editor may write: relative, inside G00/ or S00/, plain names only (no `..`, no drive, no empty part).
pub(crate) fn valid_path(path: &str) -> bool {
    let p = Path::new(path);
    let parts: Vec<_> = path.split('/').collect();
    parts.len() >= 2
        && PARTS.contains(&parts[0])
        && parts.iter().all(|s| !s.is_empty() && *s != "." && *s != ".." && !s.contains(['\\', ':', '\0']))
        && p.components().all(|c| matches!(c, Component::Normal(_)))
}

/// Decodes and checks the files before anything is touched. `also`: the other paths this save may take (a co-op save's bag records).
pub(crate) fn decode(files: &[SaveFile], also: impl Fn(&str) -> bool) -> Result<Vec<(String, Vec<u8>)>, String> {
    if files.is_empty() || files.len() > MAX_FILES {
        return Err("The editor sent no save to write.".into());
    }
    let mut out = Vec::with_capacity(files.len());
    let mut total = 0u64;
    for f in files {
        // a folder opened in the editor itself (with B00, or another save's) has no way back here: Write to Game writes only what Load
        // Game save read
        if !valid_path(&f.path) && !also(&f.path) {
            return Err(format!("Write to Game writes only a save opened with Load Game save. ({})", f.path));
        }
        let bytes = base64::engine::general_purpose::STANDARD.decode(&f.data).map_err(|_| format!("The editor sent a damaged file: {}", f.path))?;
        total += bytes.len() as u64;
        if total > MAX_BYTES {
            return Err("The edited save is larger than the game's save can hold.".into());
        }
        out.push((f.path.clone(), bytes));
    }
    if !out.iter().any(|(p, _)| p == "G00/CMNDAT.BIN") {
        return Err("The editor sent a save without G00/CMNDAT.BIN.".into());
    }
    Ok(out)
}

/// Writes the edited files over the active profile's save (see the module comment). The game must be closed (the caller checks).
/// Compares the on-disk save's fingerprint with `expected_fingerprint` before copying or replacing anything; a mismatch writes nothing.
pub fn write(game_dir: &Path, files: &[SaveFile], expected_fingerprint: &str) -> Result<Written, String> {
    let decoded = decode(files, |_| false)?;
    let (sd, key) = locate(game_dir);
    let live = sd.join("account").join(&key);
    if !is_save_folder(&live) {
        return Err("There is no save to write to. Play the game once, or import a save in Settings, then try again.".into());
    }
    let current = read_parts_raw(&live)?;
    if fingerprint_parts(&key, &current) != expected_fingerprint {
        return Err(CHANGED.into());
    }
    let safety = swap_parts(&sd, &key, &decoded, || savebackup::safety_copy(game_dir, KIND_EDIT))?;
    // The save is written by now: a failed re-read must not report a failed write. An empty fingerprint only makes the next write ask for a reload.
    let fingerprint = read_parts_raw(&live).map(|raw| fingerprint_parts(&key, &raw)).unwrap_or_default();
    Ok(Written { files: decoded.len(), safety, fingerprint })
}

/// Puts `files` (G00/ and S00/ paths) over the account save `<sd>/account/<key>`: a copy of the live folder beside it gets them, `before`
/// runs (the caller's copy of the save as it was; its error stops everything), then the copy is swapped in. A failure leaves the save as
/// it was.
pub(crate) fn swap_parts<T>(sd: &Path, key: &str, files: &[(String, Vec<u8>)], before: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let acc = sd.join("account");
    let live = acc.join(key);
    let incoming = acc.join(format!("{}.edit-{}", key, savebackup::swap_stamp()));
    let _ = fs::remove_dir_all(&incoming);
    let staged = (|| -> std::io::Result<()> {
        crate::fsutil::copy_tree(&live, &incoming)?;
        for (rel, bytes) in files {
            let to = incoming.join(rel);
            if let Some(dir) = to.parent() {
                fs::create_dir_all(dir)?;
            }
            fs::write(&to, bytes)?;
        }
        Ok(())
    })();
    if let Err(e) = staged {
        let _ = fs::remove_dir_all(&incoming);
        return Err(format!("Cannot prepare the edited save: {}. Your save was not changed.", e));
    }
    let made = match before() {
        Ok(m) => m,
        Err(e) => {
            let _ = fs::remove_dir_all(&incoming);
            return Err(e);
        }
    };
    savebackup::swap_in(sd, key, &incoming, None)?;
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const KEY: &str = "010000000000000070636552484e4341";

    fn make_game() -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let d = std::env::temp_dir().join(format!("pkp-saveedit-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join(crate::settings::PKP_INI), "[account]\nuid = 000000000000000141434e4852656370\n").unwrap();
        let live = d.join("save").join("account").join(KEY);
        fs::create_dir_all(live.join("G00")).unwrap();
        fs::create_dir_all(live.join("S00")).unwrap();
        fs::create_dir_all(live.join("B00")).unwrap();
        fs::write(live.join("G00").join("CMNDAT.BIN"), b"common-v1").unwrap();
        fs::write(live.join("S00").join("SYDAT.BIN"), b"system-v1").unwrap();
        fs::write(live.join("S00").join("EXTRA.BIN"), b"extra-v1").unwrap();
        fs::write(live.join("B00").join("KEEP.BIN"), b"keep-b00").unwrap();
        d
    }

    fn live(d: &Path) -> PathBuf {
        d.join("save").join("account").join(KEY)
    }

    fn edited_files(cmn: &[u8]) -> Vec<SaveFile> {
        vec![
            file("G00/CMNDAT.BIN".into(), cmn),
            file("S00/SYDAT.BIN".into(), b"system-v1"),
            file("S00/EXTRA.BIN".into(), b"extra-v1"),
        ]
    }

    fn has_staging_leftovers(d: &Path) -> bool {
        let acc = d.join("save").join("account");
        fs::read_dir(&acc)
            .unwrap()
            .flatten()
            .any(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                n.contains(".edit-") || n.contains(".replaced-")
            })
    }

    #[test]
    fn paths() {
        assert!(valid_path("G00/CMNDAT.BIN"));
        assert!(valid_path("S00/sub/SYDAT.BIN"));
        for bad in ["", "G00", "B00/x", "../G00/x", "G00/../x", "G00//x", "G00/./x", "/G00/x", "G00/a\\b", "G00/C:x", "g00/x"] {
            assert!(!valid_path(bad), "{bad}");
        }
    }

    #[test]
    fn decode_needs_the_common_file() {
        let enc = |s: &[u8]| base64::engine::general_purpose::STANDARD.encode(s);
        let none = |_: &str| false;
        assert!(decode(&[SaveFile { path: "S00/SYDAT.BIN".into(), data: enc(b"x") }], none).is_err());
        assert!(decode(&[SaveFile { path: "G00/CMNDAT.BIN".into(), data: "!!".into() }], none).is_err());
        let ok = decode(&[SaveFile { path: "G00/CMNDAT.BIN".into(), data: enc(b"abc") }], none).unwrap();
        assert_eq!(ok, vec![("G00/CMNDAT.BIN".to_string(), b"abc".to_vec())]);
    }

    #[test]
    fn write_succeeds_when_unchanged() {
        let d = make_game();
        let opened = read(&d).unwrap();
        assert_eq!(opened.fingerprint.len(), 64);

        let w1 = write(&d, &edited_files(b"common-v2"), &opened.fingerprint).unwrap();
        assert_eq!(w1.files, 3);
        assert!(w1.safety.is_some(), "before-edit safety backup created");
        assert_ne!(w1.fingerprint, opened.fingerprint, "returned fingerprint reflects written bytes");
        assert_eq!(fs::read(live(&d).join("G00").join("CMNDAT.BIN")).unwrap(), b"common-v2");
        assert_eq!(fs::read(live(&d).join("B00").join("KEEP.BIN")).unwrap(), b"keep-b00");
        assert!(!has_staging_leftovers(&d));

        // Old fingerprint is now rejected; follow-up write with the returned fingerprint succeeds.
        assert_eq!(write(&d, &edited_files(b"common-stale"), &opened.fingerprint).unwrap_err(), CHANGED);
        let w2 = write(&d, &edited_files(b"common-v3"), &w1.fingerprint).unwrap();
        assert_eq!(fs::read(live(&d).join("G00").join("CMNDAT.BIN")).unwrap(), b"common-v3");
        assert_ne!(w2.fingerprint, w1.fingerprint);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn write_refuses_when_file_changed_and_writes_nothing() {
        let d = make_game();
        let opened = read(&d).unwrap();

        // Same-length change on disk after read (e.g. player progressed in game).
        fs::write(live(&d).join("G00").join("CMNDAT.BIN"), b"common-v9").unwrap();

        let err = write(&d, &edited_files(b"editor-old"), &opened.fingerprint).unwrap_err();
        assert_eq!(err, CHANGED);
        assert_eq!(fs::read(live(&d).join("G00").join("CMNDAT.BIN")).unwrap(), b"common-v9", "newer progress preserved");
        assert!(savebackup::list(&d).is_empty(), "mismatch makes no backup copy");
        assert!(!has_staging_leftovers(&d), "mismatch stages nothing");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn write_refuses_when_file_missing_and_writes_nothing() {
        let d = make_game();
        let opened = read(&d).unwrap();

        fs::remove_file(live(&d).join("S00").join("EXTRA.BIN")).unwrap();

        let err = write(&d, &edited_files(b"editor-old"), &opened.fingerprint).unwrap_err();
        assert_eq!(err, CHANGED);
        assert_eq!(fs::read(live(&d).join("G00").join("CMNDAT.BIN")).unwrap(), b"common-v1");
        assert!(!live(&d).join("S00").join("EXTRA.BIN").exists(), "nothing recreated");
        assert!(savebackup::list(&d).is_empty(), "mismatch makes no backup copy");
        assert!(!has_staging_leftovers(&d), "mismatch stages nothing");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn write_refuses_when_file_added_and_writes_nothing() {
        let d = make_game();
        let opened = read(&d).unwrap();

        fs::write(live(&d).join("G00").join("NEWSLOT.BIN"), b"new-progress").unwrap();

        let err = write(&d, &edited_files(b"editor-old"), &opened.fingerprint).unwrap_err();
        assert_eq!(err, CHANGED);
        assert_eq!(fs::read(live(&d).join("G00").join("CMNDAT.BIN")).unwrap(), b"common-v1");
        assert_eq!(fs::read(live(&d).join("G00").join("NEWSLOT.BIN")).unwrap(), b"new-progress");
        assert!(savebackup::list(&d).is_empty(), "mismatch makes no backup copy");
        assert!(!has_staging_leftovers(&d), "mismatch stages nothing");
        let _ = fs::remove_dir_all(&d);
    }
}
