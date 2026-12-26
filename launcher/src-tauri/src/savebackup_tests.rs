// SPDX-License-Identifier: GPL-3.0-or-later
//! Unit tests for savebackup.rs (included as `mod tests` via #[path]).

use super::*;
use std::sync::atomic::AtomicUsize;

fn tmp() -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let d = std::env::temp_dir().join(format!("pkp-backup-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

const KEY: &str = "010000000000000070636552484e4341";

/// A game folder with a save in the runtime's layout (account/<key>/ + <key>.meta) and a pkp.ini.
fn game(ini: &str) -> PathBuf {
    let d = tmp();
    fs::write(d.join(PKP_INI), format!("[account]\nuid = 000000000000000141434e4852656370\n\n{}", ini)).unwrap();   // the uid maps to KEY (saveimport::uid_key)
    let live = d.join("save").join("account").join(KEY);
    fs::create_dir_all(live.join("S00")).unwrap();
    fs::write(live.join("S00").join("slot"), b"slot one").unwrap();
    fs::write(live.join("G00"), b"global").unwrap();
    fs::write(d.join("save").join("account").join(format!("{}.meta", KEY)), "size=4194304\nattr=00\n").unwrap();
    d
}

fn live(d: &Path) -> PathBuf {
    d.join("save").join("account").join(KEY)
}

fn make(d: &Path, kind: &str) -> Entry {
    match snapshot_with(d, kind, Duration::from_millis(10)).unwrap() {
        Outcome::Made { entry } => entry,
        other => panic!("expected a new copy, got {:?}", other),
    }
}

#[test]
fn the_settings_default_to_on_close_and_explicit_zero_or_garbage_means_off() {
    let d = tmp();
    assert_eq!(settings_of(&d), Settings { minutes: 0, keep: 10, on_exit: true }, "no file: copy on close");
    fs::write(d.join(PKP_INI), "[backup]\ninterval_minutes = \n").unwrap();
    assert_eq!(settings_of(&d), Settings { minutes: 0, keep: 10, on_exit: true }, "empty interval_minutes: copy on close");
    fs::write(d.join(PKP_INI), "[backup]\ninterval_minutes = 0\n").unwrap();
    assert_eq!(settings_of(&d), Settings { minutes: 0, keep: 10, on_exit: false }, "explicit 0: off");
    for (ini, want_min, want_exit) in [
        ("[backup]\ninterval_minutes = 5\n", 5, true),
        ("[backup]\ninterval_minutes = 15\nkeep = 3\non_exit = off\n", 15, false),
        ("[backup]\ninterval_minutes = soon\n", 0, false),
        ("[backup]\ninterval_minutes = 999\n", 0, false),
        ("[backup]\ninterval_minutes = -5\n", 0, false),
        ("[backup]\non_exit = off\n", 0, false),
    ] {
        fs::write(d.join(PKP_INI), ini).unwrap();
        let s = settings_of(&d);
        assert_eq!((s.minutes, s.on_exit), (want_min, want_exit), "{}", ini);
    }
    fs::write(d.join(PKP_INI), "[backup]\ninterval_minutes = 10\nkeep = 3\non_exit = off\n").unwrap();
    assert_eq!(settings_of(&d), Settings { minutes: 10, keep: 3, on_exit: false });
    fs::write(d.join(PKP_INI), "[backup]\nkeep = 0\n").unwrap();
    assert_eq!(settings_of(&d).keep, 10, "keep 0 is not valid");
    fs::write(d.join(PKP_INI), "[backup]\nkeep = 9999\n").unwrap();
    assert_eq!(settings_of(&d).keep, 50);
}

#[test]
fn a_copy_holds_the_save_and_its_meta_and_describes_itself() {
    let d = game("");
    let e = make(&d, KIND_MANUAL);
    assert_eq!((e.kind.as_str(), e.key.as_str(), e.files), (KIND_MANUAL, KEY, 2));
    let dir = d.join(DIR).join(KEY).join(&e.name);
    assert_eq!(fs::read(dir.join(DATA).join("S00").join("slot")).unwrap(), b"slot one");
    assert!(dir.join(META).is_file() && dir.join(MANIFEST).is_file());
    assert_eq!(list(&d), vec![e]);
    assert!(!fs::read_dir(d.join(DIR).join(KEY)).unwrap().flatten().any(|x| x.file_name().to_string_lossy().starts_with(".tmp-")), "no half-made folder is left");
}

#[test]
fn an_unchanged_save_is_not_copied_again_and_a_changed_one_is() {
    let d = game("");
    make(&d, KIND_AUTO);
    assert_eq!(snapshot_with(&d, KIND_AUTO, Duration::from_millis(10)).unwrap(), Outcome::Unchanged);
    assert_eq!(list(&d).len(), 1);
    fs::write(live(&d).join("G00"), b"global changed").unwrap();
    make(&d, KIND_AUTO);
    assert_eq!(list(&d).len(), 2);
}

#[test]
fn no_save_yet_is_not_an_error() {
    let d = tmp();
    fs::write(d.join(PKP_INI), "").unwrap();
    assert_eq!(snapshot(&d, KIND_AUTO).unwrap(), Outcome::NoSave);
    assert!(!d.join(DIR).exists());
}

#[test]
fn a_pending_commit_stops_the_copy_and_nothing_is_left_behind() {
    let d = game("");
    let marker = d.join("save").join("account").join(format!("{}.commit", KEY));
    fs::write(&marker, b"decided").unwrap();
    let err = snapshot_with(&d, KIND_AUTO, Duration::from_millis(5)).unwrap_err();
    assert!(err.contains("being written"), "{}", err);
    assert!(list(&d).is_empty());
    fs::remove_file(&marker).unwrap();
    fs::write(d.join("save").join("account").join(format!("{}.journal.4242", KEY)), b"changes").unwrap();
    assert!(snapshot_with(&d, KIND_AUTO, Duration::from_millis(5)).is_err(), "a journal counts too");
    fs::remove_file(d.join("save").join("account").join(format!("{}.journal.4242", KEY))).unwrap();
    make(&d, KIND_AUTO);
}

#[test]
fn one_committed_file_is_read_and_a_pending_commit_hides_it() {
    let d = game("");
    assert_eq!(read_committed(&d, "S00/slot", Duration::from_millis(1)).as_deref(), Some(&b"slot one"[..]));
    assert_eq!(read_committed(&d, "S00/missing", Duration::from_millis(1)), None);
    fs::write(d.join("save").join("account").join(format!("{}.journal.7", KEY)), b"changes").unwrap();
    assert_eq!(read_committed(&d, "S00/slot", Duration::from_millis(1)), None);
}

#[test]
fn only_the_newest_copies_stay() {
    let d = game("[backup]\nkeep = 3\n");
    for i in 0..6 {
        fs::write(live(&d).join("G00"), format!("global {}", i)).unwrap();
        make(&d, KIND_AUTO);
    }
    let l = list(&d);
    assert_eq!(l.len(), 3);
    assert!(l[0].name > l[1].name && l[1].name > l[2].name, "newest first");
    let on_disk = fs::read_dir(d.join(DIR).join(KEY)).unwrap().count();
    assert_eq!(on_disk, 3, "the pruned folders are gone");
}

#[test]
fn a_restore_puts_the_old_save_back_after_saving_the_current_one_and_removes_stale_commit_files() {
    let d = game("");
    let old = make(&d, KIND_MANUAL);
    fs::write(live(&d).join("G00"), b"after the bug").unwrap();
    fs::write(live(&d).join("S00").join("new_slot"), b"new").unwrap();
    let acc = d.join("save").join("account");
    fs::write(acc.join(format!("{}.commit", KEY)), b"old marker").unwrap();
    fs::write(acc.join(format!("{}.journal.1", KEY)), b"old journal").unwrap();
    fs::create_dir_all(acc.join(format!("{}.work.1", KEY))).unwrap();
    let other = acc.join("other-account");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("keep"), b"untouched").unwrap();
    let r = restore(&d, &old.name).unwrap();
    assert_eq!(fs::read(live(&d).join("G00")).unwrap(), b"global");
    assert!(!live(&d).join("S00").join("new_slot").exists(), "the file made after the backup is gone");
    let safety = r.safety.expect("the current save was copied first");
    assert_eq!(safety.kind, KIND_SAFETY);
    assert_eq!(fs::read(d.join(DIR).join(KEY).join(&safety.name).join(DATA).join("G00")).unwrap(), b"after the bug");
    for stale in [format!("{}.commit", KEY), format!("{}.journal.1", KEY), format!("{}.work.1", KEY)] {
        assert!(!acc.join(&stale).exists(), "{} must be removed", stale);
    }
    assert_eq!(fs::read(other.join("keep")).unwrap(), b"untouched", "other accounts are not touched");
    assert!(fs::read_dir(&acc).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().contains(".replaced-") && !e.file_name().to_string_lossy().contains(".restore-")));
    // the restore itself can be undone with the safety copy
    restore(&d, &safety.name).unwrap();
    assert_eq!(fs::read(live(&d).join("G00")).unwrap(), b"after the bug");
}

#[test]
fn a_restore_refuses_names_that_leave_the_folder_and_unknown_copies() {
    let d = game("");
    make(&d, KIND_AUTO);
    for bad in ["", "..", "../x", "a/b", "a\\b", ".tmp-1", "does-not-exist"] {
        assert!(restore(&d, bad).is_err(), "{:?}", bad);
    }
    assert_eq!(fs::read(live(&d).join("G00")).unwrap(), b"global", "a refused restore changes nothing");
}

#[test]
fn a_copy_without_its_data_cannot_be_restored() {
    let d = game("");
    let e = make(&d, KIND_AUTO);
    fs::remove_dir_all(d.join(DIR).join(KEY).join(&e.name).join(DATA)).unwrap();
    assert!(restore(&d, &e.name).unwrap_err().contains("incomplete"));
    assert_eq!(fs::read(live(&d).join("G00")).unwrap(), b"global");
}

#[test]
fn manual_and_safety_copies_are_never_deleted_to_make_room() {
    let d = game("[backup]\nkeep = 2\n");
    for i in 0..3 {
        fs::write(live(&d).join("G00"), format!("manual {}", i)).unwrap();
        make(&d, KIND_MANUAL);
    }
    for i in 0..4 {
        fs::write(live(&d).join("G00"), format!("safety {}", i)).unwrap();
        make(&d, KIND_SAFETY);
    }
    for i in 0..5 {
        fs::write(live(&d).join("G00"), format!("auto {}", i)).unwrap();
        make(&d, KIND_AUTO);
    }
    let l = list(&d);
    assert_eq!(l.iter().filter(|e| e.kind == KIND_AUTO).count(), 2, "automatic copies respect keep");
    assert_eq!(l.iter().filter(|e| e.kind == KIND_MANUAL).count(), 3, "manual copies are never deleted");
    assert_eq!(l.iter().filter(|e| e.kind == KIND_SAFETY).count(), 4, "safety copies are never deleted");
}

#[test]
fn the_timer_makes_a_copy_when_it_is_on_and_none_when_it_is_off() {
    let run_for = |d: &PathBuf, ms: u64| {
        let stop = AtomicBool::new(false);
        std::thread::scope(|s| {
            let h = s.spawn(|| run(d, &stop, Duration::from_millis(5), Duration::from_millis(5), Duration::from_millis(20)));
            std::thread::sleep(Duration::from_millis(ms));
            stop.store(true, Ordering::SeqCst);
            h.join().unwrap();
        });
    };
    let off = game("[backup]\ninterval_minutes = 0\n");
    run_for(&off, 300);
    assert!(list(&off).is_empty(), "off: no copy");
    let on_close = game("");
    run_for(&on_close, 300);
    assert!(list(&on_close).is_empty(), "close-only: no periodic copy while running");
    let on = game("[backup]\ninterval_minutes = 5\n");   // 5 "minutes" of 20 ms: 100 ms
    run_for(&on, 600);
    let l = list(&on);
    assert_eq!(l.len(), 1, "on: one copy, and the second tick finds the save unchanged");
    assert_eq!(l[0].kind, KIND_AUTO);
    fs::write(live(&on).join("G00"), b"played on").unwrap();
    run_for(&on, 600);
    assert_eq!(list(&on).len(), 2, "a changed save is copied again");
    assert!(Duration::from_secs(5 * 60) > TICK, "the real tick is far below the shortest interval");
}

#[test]
fn finish_makes_closing_copy_by_default_and_respects_explicit_off() {
    let default_dir = game("");
    assert_eq!(Watch::start(&default_dir).finish(), None);
    assert_eq!(list(&default_dir).iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(), vec![KIND_EXIT], "no interval_minutes: copies on close");

    let timed = game("[backup]\ninterval_minutes = 5\n");
    assert_eq!(Watch::start(&timed).finish(), None);
    assert_eq!(list(&timed).iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(), vec![KIND_EXIT]);

    let off = game("[backup]\ninterval_minutes = 0\n");
    assert_eq!(Watch::start(&off).finish(), None);
    assert!(list(&off).is_empty(), "explicit 0 stays off: nothing copied at exit");

    let no_exit = game("[backup]\ninterval_minutes = 5\non_exit = 0\n");
    assert_eq!(Watch::start(&no_exit).finish(), None);
    assert!(list(&no_exit).is_empty());
}

#[test]
fn failed_exit_backup_reports_error_without_blocking_and_clears_on_success() {
    let d = game("");
    // Place a regular file where the backup directory must be so mkdir fails cleanly without risking real disks.
    fs::write(d.join(DIR), b"not a dir").unwrap();
    let err = Watch::start(&d).finish();
    assert!(err.is_some(), "failed closing copy reports an error");
    assert_eq!(status(&d).last_error, err, "status exposes the last backup error");
    // Removing the obstruction lets a subsequent backup succeed and clear last_error.
    fs::remove_file(d.join(DIR)).unwrap();
    make(&d, KIND_MANUAL);
    assert_eq!(status(&d).last_error, None);
}
