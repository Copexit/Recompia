// SPDX-License-Identifier: GPL-3.0-or-later
//! Save backups: copies of the active profile's save, made on a timer while the game runs (when the player chose it), once when the game
//! ends, and on request, so a progression-stopping bug can be rolled back. Nothing here touches the runtime: it works on the committed
//! save folder from outside, and the whole contract (folder layout, manifest, pkp.ini keys, how a restore is requested) is written down in
//! docs/save-backups.md so the in-game F1 menu or other launcher pages can build on it without changing this module.
//!
//! Safe to copy while the game runs: the runtime keeps the COMMITTED state in `account/<key>/` and never writes there outside its
//! two-phase commit (runtime/src/services/fs_volume.h). A copy is accepted only when no commit marker (`<key>.commit`,
//! `<key>.journal.<pid>`) was present before or after it and the folder listing (path, size, time) did not change meanwhile; otherwise it
//! is thrown away and tried again a moment later. A backup that cannot be made is skipped quietly (the next tick tries again).

use crate::fsutil::{copy_tree, file_stamp};
use crate::saveimport::locate;
use crate::ini::Ini;
use crate::settings::PKP_INI;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Next to the save folder's owner, in the game folder: `save-backups/<account key>/<date-time>-<kind>/`.
pub const DIR: &str = "save-backups";
const MANIFEST: &str = "manifest.json";
const DATA: &str = "data";
const META: &str = "meta";
const VERSION: u32 = 1;
const DEFAULT_KEEP: usize = 10;
const MAX_KEEP: usize = 50;
const MAX_MINUTES: u32 = 240;

pub const KIND_AUTO: &str = "auto";
pub const KIND_EXIT: &str = "exit";
pub const KIND_MANUAL: &str = "manual";
pub const KIND_SAFETY: &str = "before-restore";
/// Safety copy made just before the save editor writes the save (saveedit.rs); kept like a before-restore copy.
pub const KIND_EDIT: &str = "before-edit";

/// Safety copies (made before the launcher replaces the save) are always made, even when unchanged, and never pruned.
fn is_safety(kind: &str) -> bool {
    kind == KIND_SAFETY || kind == KIND_EDIT
}

/// Automatic copies (timer and on-close) are the only ones pruned by `keep`; manual and safety copies are never deleted to make room.
fn is_automatic(kind: &str) -> bool {
    kind == KIND_AUTO || kind == KIND_EXIT
}

static LAST_ERRORS: LazyLock<Mutex<HashMap<PathBuf, String>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn set_last_error(game_dir: &Path, err: Option<String>) {
    let mut map = LAST_ERRORS.lock().unwrap();
    match err {
        Some(msg) => {
            map.insert(game_dir.to_path_buf(), msg);
        }
        None => {
            map.remove(game_dir);
        }
    }
}

pub fn last_error_of(game_dir: &Path) -> Option<String> {
    LAST_ERRORS.lock().unwrap().get(game_dir).cloned()
}

fn is_disk_full(err: &io::Error) -> bool {
    if err.kind() == io::ErrorKind::StorageFull {
        return true;
    }
    #[cfg(windows)]
    if matches!(err.raw_os_error(), Some(112 | 39)) {
        return true;
    }
    #[cfg(unix)]
    if matches!(err.raw_os_error(), Some(28)) {
        return true;
    }
    false
}

fn format_copy_error(err: &io::Error) -> String {
    if is_disk_full(err) {
        "Could not back up the save: the drive is full. Free some space, then try again under Saves.".into()
    } else {
        format!("Could not back up the save: {}", err)
    }
}

/// pkp.ini `[backup]`: `interval_minutes` (missing or empty = copy when the game closes, the default; `0` = off; 1..=240 = every N
/// minutes while running plus on close), `keep` (how many automatic and exit copies stay, default 10; manual and safety copies are never
/// deleted to make room), `on_exit` (copy when the game ends, default on unless `interval_minutes` is explicitly off or `on_exit` is off).
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Settings {
    pub minutes: u32,
    pub keep: usize,
    pub on_exit: bool,
}

pub fn settings_of(game_dir: &Path) -> Settings {
    let ini = fs::read(game_dir.join(PKP_INI)).ok().map(|b| Ini::parse(&String::from_utf8_lossy(&b)));
    let raw_interval = ini.as_ref().and_then(|i| i.get("backup", "interval_minutes"));
    let raw_trimmed = raw_interval.as_deref().map(str::trim).unwrap_or("");
    let (minutes, enabled) = if raw_trimmed.is_empty() {
        (0, true)
    } else if let Ok(m) = raw_trimmed.parse::<u32>() {
        if m == 0 || m > MAX_MINUTES {
            (0, false)
        } else {
            (m, true)
        }
    } else {
        (0, false)
    };
    let get = |k: &str| ini.as_ref().and_then(|i| i.get("backup", k)).unwrap_or_default();
    let keep = get("keep").trim().parse::<usize>().ok().filter(|k| *k >= 1).map_or(DEFAULT_KEEP, |k| k.min(MAX_KEEP));
    let exit_pref = !matches!(get("on_exit").trim().to_ascii_lowercase().as_str(), "0" | "false" | "no" | "off");
    let on_exit = enabled && exit_pref;
    Settings { minutes, keep, on_exit }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    pub version: u32,
    /// the folder name: `<yyyymmdd-hhmmss>-<kind>`
    pub name: String,
    /// UTC, `yyyy-mm-ddThh:mm:ssZ`
    pub created: String,
    pub kind: String,
    /// the account folder the save belongs to (the runtime's name for it)
    pub key: String,
    /// the profile's name when the copy was made (a label only)
    pub profile: String,
    pub files: u64,
    pub bytes: u64,
    /// SHA-256 over the file paths and contents: two copies of the same save have the same hash
    pub hash: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum Outcome {
    /// a new copy was made
    Made { entry: Entry },
    /// the save has not changed since the newest copy
    Unchanged,
    /// there is no save yet
    NoSave,
}

#[derive(Serialize, Debug)]
pub struct Status {
    pub settings: Settings,
    pub count: usize,
    pub bytes: u64,
    pub last: Option<Entry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

// ---- where ----------------------------------------------------------------------------------------------------------------------


fn root_of(game_dir: &Path, key: &str) -> PathBuf {
    game_dir.join(DIR).join(key)
}

fn profile_name(game_dir: &Path) -> String {
    crate::profiles::load(game_dir).active_profile().name.clone()
}

/// A plain folder name: no separators, no `..`, not hidden.
pub fn safe_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains('/') && !name.contains('\\') && !name.contains('\0') && name != ".."
}

/// True while the runtime has a decided but unfinished commit of this account's save (copying then could see a half-applied commit).
fn commit_pending(sd: &Path, key: &str) -> bool {
    let acc = sd.join("account");
    let (a, b) = (format!("{}.commit", key), format!("{}.journal.", key));
    fs::read_dir(&acc).map(|rd| rd.flatten().any(|e| e.file_name().to_str().map_or(false, |n| n == a || n.starts_with(&b)))).unwrap_or(false)
}

// ---- reading and copying --------------------------------------------------------------------------------------------------------

type Listing = Vec<(String, u64, u128)>;

fn listing(root: &Path) -> io::Result<Listing> {
    fn walk(dir: &Path, base: &Path, out: &mut Listing) -> io::Result<()> {
        let mut entries: Vec<_> = fs::read_dir(dir)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let p = e.path();
            let md = e.metadata()?;
            if md.is_dir() {
                walk(&p, base, out)?;
            } else {
                let t = md.modified().ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
                out.push((p.strip_prefix(base).unwrap_or(&p).to_string_lossy().replace('\\', "/"), md.len(), t));
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(root, root, &mut out)?;
    Ok(out)
}

/// SHA-256 over every file (sorted by path) as path, length and bytes; the meta text is part of it. Also the totals.
fn digest(data: &Path, meta: Option<&Path>) -> io::Result<(String, u64, u64)> {
    let mut h = Sha256::new();
    let (mut files, mut bytes) = (0u64, 0u64);
    for (rel, len, _) in listing(data)? {
        h.update(rel.as_bytes());
        h.update([0u8]);
        h.update(len.to_le_bytes());
        h.update(fs::read(data.join(&rel))?);
        files += 1;
        bytes += len;
    }
    if let Some(m) = meta.filter(|m| m.is_file()) {
        let t = fs::read(m)?;
        h.update(b"meta\0");
        h.update(&t);
        bytes += t.len() as u64;
    }
    Ok((h.finalize().iter().map(|b| format!("{:02x}", b)).collect(), files, bytes))
}

fn stamp(root: &Path, kind: &str) -> String {
    let base = file_stamp();
    let first = format!("{}-{}", base, kind);
    if !root.join(&first).exists() {
        return first;
    }
    (2..1000).map(|i| format!("{}-{}-{}", base, kind, i)).find(|n| !root.join(n).exists()).unwrap_or(first)
}

// ---- the list -------------------------------------------------------------------------------------------------------------------

/// The copies of one account's save, newest first. Folders without a readable manifest are not copies and are ignored.
pub fn list_key(game_dir: &Path, key: &str) -> Vec<Entry> {
    let mut out: Vec<Entry> = fs::read_dir(root_of(game_dir, key))
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().is_dir())
                .filter_map(|e| fs::read_to_string(e.path().join(MANIFEST)).ok())
                .filter_map(|t| serde_json::from_str::<Entry>(&t).ok())
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| b.name.cmp(&a.name));
    out
}

pub fn list(game_dir: &Path) -> Vec<Entry> {
    list_key(game_dir, &locate(game_dir).1)
}

pub fn status(game_dir: &Path) -> Status {
    let l = list(game_dir);
    Status {
        settings: settings_of(game_dir),
        count: l.len(),
        bytes: l.iter().map(|e| e.bytes).sum(),
        last: l.first().cloned(),
        last_error: last_error_of(game_dir),
    }
}

/// Removes automatic and exit copies beyond `keep`; older half-made copies go too. Manual and safety copies are never deleted to make room.
fn prune(game_dir: &Path, key: &str, keep: usize) {
    let root = root_of(game_dir, key);
    let all = list_key(game_dir, key);
    for e in all.iter().filter(|e| is_automatic(&e.kind)).skip(keep) {
        if safe_name(&e.name) {
            let _ = fs::remove_dir_all(root.join(&e.name));
        }
    }
    if let Ok(rd) = fs::read_dir(&root) {
        for e in rd.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|m| m.elapsed().ok()).map_or(false, |d| d > Duration::from_secs(900));
            if old && e.file_name().to_str().map_or(false, |n| n.starts_with(".tmp-")) {
                let _ = fs::remove_dir_all(e.path());
            }
        }
    }
}

// ---- making a copy --------------------------------------------------------------------------------------------------------------

/// One copy of the active profile's save. `retry_wait`: how long to wait before trying again when the save is being written.
pub fn snapshot_with(game_dir: &Path, kind: &str, retry_wait: Duration) -> Result<Outcome, String> {
    snapshot_impl(game_dir, kind, retry_wait, false)
}

/// `game_closed`: nothing is writing the save, so a commit marker left by a game that was killed is not a reason to wait (a restore
/// still wants the copy of what is there now); the folder listing must still be the same before and after.
fn snapshot_impl(game_dir: &Path, kind: &str, retry_wait: Duration, game_closed: bool) -> Result<Outcome, String> {
    let (sd, key) = locate(game_dir);
    let live = sd.join("account").join(&key);
    if !live.is_dir() {
        return Ok(Outcome::NoSave);
    }
    let meta = sd.join("account").join(format!("{}.meta", key));
    let root = root_of(game_dir, &key);
    fs::create_dir_all(&root).map_err(|e| format_copy_error(&e))?;
    for _ in 0..3 {
        if !game_closed && commit_pending(&sd, &key) {
            std::thread::sleep(retry_wait);
            continue;
        }
        let before = listing(&live).map_err(|e| format_copy_error(&e))?;
        let tmp = root.join(format!(".tmp-{}", stamp(&root, kind)));
        let _ = fs::remove_dir_all(&tmp);
        let made = (|| -> io::Result<()> {
            copy_tree(&live, &tmp.join(DATA))?;
            if meta.is_file() {
                fs::copy(&meta, tmp.join(META))?;
            }
            Ok(())
        })();
        if let Err(err) = made {
            let _ = fs::remove_dir_all(&tmp);
            let live_changed = !game_closed && (commit_pending(&sd, &key) || listing(&live).map_or(true, |after| after != before));
            if !is_disk_full(&err) && live_changed {
                std::thread::sleep(retry_wait);
                continue;
            }
            return Err(format_copy_error(&err));
        }
        let stable = (game_closed || !commit_pending(&sd, &key)) && listing(&live).map_or(false, |after| after == before);
        if !stable {
            let _ = fs::remove_dir_all(&tmp);
            std::thread::sleep(retry_wait);
            continue;
        }
        let (hash, files, bytes) = digest(&tmp.join(DATA), Some(&tmp.join(META))).map_err(|e| {
            let _ = fs::remove_dir_all(&tmp);
            format_copy_error(&e)
        })?;
        if !is_safety(kind) && list_key(game_dir, &key).first().map_or(false, |e| e.hash == hash) {
            let _ = fs::remove_dir_all(&tmp);
            set_last_error(game_dir, None);
            return Ok(Outcome::Unchanged);
        }
        let name = tmp.file_name().and_then(|n| n.to_str()).unwrap_or_default().trim_start_matches(".tmp-").to_string();
        let entry = Entry {
            version: VERSION,
            name: name.clone(),
            created: chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
            kind: kind.to_string(),
            key: key.clone(),
            profile: profile_name(game_dir),
            files,
            bytes,
            hash,
        };
        let text = serde_json::to_string_pretty(&entry).map_err(|e| e.to_string())?;
        if let Err(e) = crate::settings::write_atomic(&tmp.join(MANIFEST), &text) {
            let _ = fs::remove_dir_all(&tmp);
            return Err(format!("Cannot finish the backup: {}", e));
        }
        fs::rename(&tmp, root.join(&name)).map_err(|e| {
            let _ = fs::remove_dir_all(&tmp);
            format!("Cannot finish the backup: {}", e)
        })?;
        prune(game_dir, &key, settings_of(game_dir).keep);
        set_last_error(game_dir, None);
        return Ok(Outcome::Made { entry });
    }
    Err("The save was being written. Nothing was copied; try again in a moment.".into())
}

pub fn snapshot(game_dir: &Path, kind: &str) -> Result<Outcome, String> {
    snapshot_with(game_dir, kind, Duration::from_secs(1))
}

/// One file of the active profile's committed save (`rel` inside `account/<key>/`, e.g. `G00/CMNDAT.BIN`), read under the same rule as a
/// copy: no commit marker before or after, folder listing unchanged. None: no save, no such file, or still being written after three tries.
pub fn read_committed(game_dir: &Path, rel: &str, retry_wait: Duration) -> Option<Vec<u8>> {
    let (sd, key) = locate(game_dir);
    let live = sd.join("account").join(&key);
    for _ in 0..3 {
        if !commit_pending(&sd, &key) {
            let before = listing(&live).ok()?;
            let data = fs::read(live.join(rel)).ok()?;
            if !commit_pending(&sd, &key) && listing(&live).is_ok_and(|after| after == before) {
                return Some(data);
            }
        }
        std::thread::sleep(retry_wait);
    }
    None
}

// ---- restoring ------------------------------------------------------------------------------------------------------------------

#[derive(Serialize, Debug)]
pub struct Restored {
    pub restored: Entry,
    /// the copy of the save as it was just before the restore (so the restore can be undone), when there was a save
    pub safety: Option<Entry>,
}

/// Puts the copy `name` back as the active profile's save. The game must be closed (the caller checks). The save as it is now is copied
/// first (kind before-restore); the live folder is replaced by renaming, so a failure part way puts the old one back; leftovers of the
/// runtime's commit (`.commit`, `.journal.*`, `.work.*`) are removed so an old unfinished commit cannot be applied over the restore.
pub fn restore(game_dir: &Path, name: &str) -> Result<Restored, String> {
    if !safe_name(name) {
        return Err("That is not a backup name.".into());
    }
    let (sd, key) = locate(game_dir);
    let entry = list_key(game_dir, &key).into_iter().find(|e| e.name == name).ok_or("That backup does not exist (any more).")?;
    if entry.key != key {
        return Err("That backup belongs to another profile's save.".into());
    }
    let src = root_of(game_dir, &key).join(name);
    if !src.join(DATA).is_dir() {
        return Err("That backup is incomplete.".into());
    }
    let safety = safety_copy(game_dir, KIND_SAFETY)?;
    let acc = sd.join("account");
    fs::create_dir_all(&acc).map_err(|e| e.to_string())?;
    let incoming = acc.join(format!("{}.restore-{}", key, swap_stamp()));
    let _ = fs::remove_dir_all(&incoming);
    copy_tree(&src.join(DATA), &incoming).map_err(|e| {
        let _ = fs::remove_dir_all(&incoming);
        format!("Cannot copy the backup: {}. Your save was not changed.", e)
    })?;
    if listing(&incoming).map(|l| l.len() as u64).ok() != Some(entry.files) {
        let _ = fs::remove_dir_all(&incoming);
        return Err("The copy of the backup is not complete. Your save was not changed.".into());
    }
    let meta_from = src.join(META);
    swap_in(&sd, &key, &incoming, Some(&meta_from).filter(|m| m.is_file()).map(|m| m.as_path()))?;
    Ok(Restored { restored: entry, safety })
}

/// A copy of the active profile's save as it is now, made with the game closed and kept as a safety copy (`kind` is KIND_SAFETY or
/// KIND_EDIT). None when there is no save yet. An error says nothing was changed, so the caller can stop.
pub fn safety_copy(game_dir: &Path, kind: &str) -> Result<Option<Entry>, String> {
    debug_assert!(is_safety(kind));
    match snapshot_impl(game_dir, kind, Duration::from_millis(200), true).map_err(|e| format!("Your current progress could not be saved first, so nothing was changed: {}", e))? {
        Outcome::Made { entry } => Ok(Some(entry)),
        _ => Ok(None),
    }
}

/// The time part of the folder names swap_in's callers stage beside the live save.
pub fn swap_stamp() -> String {
    chrono::Utc::now().format("%Y%m%d%H%M%S").to_string()
}

/// Puts `incoming` (a complete save folder the caller filled in `<sd>/account/`) in place as the account `key`'s save. The game must be
/// closed. The live folder is replaced by renaming, so a failure part way puts the old one back; `meta`, when given, is copied over the
/// .meta; leftovers of the runtime's commit (`.commit`, `.journal.*`, `.work.*`) are removed so an old unfinished commit cannot be applied
/// over the new save. On an error `incoming` is removed and the save is as it was.
pub fn swap_in(sd: &Path, key: &str, incoming: &Path, meta: Option<&Path>) -> Result<(), String> {
    let acc = sd.join("account");
    let live = acc.join(key);
    let replaced = acc.join(format!("{}.replaced-{}", key, swap_stamp()));
    let had = live.exists();
    if had {
        fs::rename(&live, &replaced).map_err(|e| {
            let _ = fs::remove_dir_all(incoming);
            format!("Cannot replace the save: {}. Your save was not changed.", e)
        })?;
    }
    if let Err(e) = fs::rename(incoming, &live) {
        if had {
            let _ = fs::rename(&replaced, &live);
        }
        let _ = fs::remove_dir_all(incoming);
        return Err(format!("Cannot put the backup in place: {}. Your save was not changed.", e));
    }
    if let Some(m) = meta {
        let _ = fs::copy(m, acc.join(format!("{}.meta", key)));
    }
    let _ = fs::remove_dir_all(&replaced);
    if let Ok(rd) = fs::read_dir(&acc) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n == format!("{}.commit", key) || n.starts_with(&format!("{}.journal.", key)) || n.starts_with(&format!("{}.work.", key)) {
                let p = e.path();
                let _ = if p.is_dir() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) };
            }
        }
    }
    Ok(())
}

// ---- while the game runs --------------------------------------------------------------------------------------------------------

/// The timer: started when the game starts, finished when it ends. It re-reads pkp.ini every few seconds, so a change made in the
/// launcher (or in a later in-game page) takes effect without restarting anything.
pub struct Watch {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
    dir: PathBuf,
}

const TICK: Duration = Duration::from_secs(5);

impl Watch {
    pub fn start(game_dir: &Path) -> Watch {
        let stop = Arc::new(AtomicBool::new(false));
        let (flag, dir) = (stop.clone(), game_dir.to_path_buf());
        let handle = std::thread::spawn(move || run(&dir, &flag, TICK, Duration::from_secs(1), Duration::from_secs(60)));
        Watch { stop, handle: Some(handle), dir: game_dir.to_path_buf() }
    }

    /// The game has ended: stops the timer, then makes the closing copy (unless backups are off). Never blocks closing; returns any
    /// backup error so the launcher can show it. Call it after the process is gone.
    pub fn finish(mut self) -> Option<String> {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        let s = settings_of(&self.dir);
        if s.on_exit {
            match snapshot_impl(&self.dir, KIND_EXIT, Duration::from_millis(200), true) {
                Ok(_) => {
                    set_last_error(&self.dir, None);
                    None
                }
                Err(e) => {
                    diagnostic!("Save backup at exit: {}", e);
                    set_last_error(&self.dir, Some(e.clone()));
                    Some(e)
                }
            }
        } else {
            last_error_of(&self.dir)
        }
    }
}

/// Sleeps `total`, in short steps, and returns early when `stop` is set (so finish() does not wait out a whole tick).
fn sleep_unless(stop: &AtomicBool, total: Duration) {
    let step = Duration::from_millis(50).min(total);
    let start = Instant::now();
    while start.elapsed() < total && !stop.load(Ordering::SeqCst) {
        std::thread::sleep(step);
    }
}

/// The timer loop (a function so a test can run it with a short tick and a short "minute"). `retry_wait` is passed on to the copy.
fn run(dir: &Path, stop: &AtomicBool, tick: Duration, retry_wait: Duration, minute: Duration) {
    let mut last = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        sleep_unless(stop, tick);
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let s = settings_of(dir);
        if s.minutes == 0 {
            last = Instant::now();   // off or close-only: the clock starts when a timer interval is chosen
            continue;
        }
        if last.elapsed() >= minute * s.minutes {
            last = Instant::now();
            if let Err(e) = snapshot_with(dir, KIND_AUTO, retry_wait) {
                diagnostic!("Save backup: {}", e);
                set_last_error(dir, Some(e));
            }
        }
    }
}

#[cfg(test)]
#[path = "savebackup_tests.rs"]
mod tests;
