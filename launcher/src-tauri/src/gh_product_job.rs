// SPDX-License-Identifier: GPL-3.0-or-later
//! A game whose releases come from a GitHub repository: the part with the network and the AppHandle. One `GhProduct` per game (a
//! static: its state lives as long as the launcher) fetches the release list (once per session unless refreshed, cached in
//! `<app local data>/<id>/releases.json` and served from there offline) and runs one download at a time: the asset is downloaded into
//! `<id>/<tag>/`, checked against its size and SHA-256 (download.rs), unpacked there by the system's tar (update::extract) and handed
//! to the game's own `Place`, which puts it where the game keeps its install. The `<tag>/` folder is then deleted. Progress goes out as
//! `<id>-progress` (gh_product::Progress) and is kept for the status of a page opened later. The pure part is gh_product.rs.
//! Zonith still runs its own copy of this (zonith_cmds.rs); Crest uses this one (crest_cmds.rs).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

use crate::gh_product::{self, GhRelease, Latest, Progress};

const LIST_LIMIT: u64 = 4 << 20;

/// What the game does with an unpacked release: (the package's top folder, the cancel flag). Runs on the job's thread.
pub type Place = Box<dyn FnOnce(&Path, &AtomicBool) -> Result<(), String> + Send>;

pub struct GhProduct {
    /// the folder name under app local data and the event's prefix
    pub id: &'static str,
    /// the game's name, for messages and release titles
    pub name: &'static str,
    /// the API's release list (unauthenticated; 404 = not public yet)
    pub releases_url: &'static str,
    busy: AtomicBool,
    cancel: AtomicBool,
    progress: Mutex<Option<Progress>>,
    /// the last release list (None until asked) and why it could not be fetched ("not_public" | "offline")
    releases: Mutex<Option<(Vec<GhRelease>, Option<String>)>>,
    /// ETag of the last API response so 304 Not Modified spends no GitHub API quota
    etag: Mutex<Option<String>>,
}

/// Holds the product's one job; dropping it frees the product for the next.
pub struct Claim(&'static GhProduct);

impl Drop for Claim {
    fn drop(&mut self) {
        self.0.busy.store(false, SeqCst);
    }
}

impl GhProduct {
    pub const fn new(id: &'static str, name: &'static str, releases_url: &'static str) -> GhProduct {
        GhProduct {
            id,
            name,
            releases_url,
            busy: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            progress: Mutex::new(None),
            releases: Mutex::new(None),
            etag: Mutex::new(None),
        }
    }

    /// `<app local data>/<id>`.
    pub fn dir(&self) -> Result<PathBuf, String> {
        crate::paths::local_data_dir().map(|d| d.join(self.id)).ok_or_else(|| "The launcher's data folder is unknown.".to_string())
    }

    /// The product's job runs (the game's own jobs may claim it too, so a download and a set up never overlap).
    pub fn running(&self) -> bool {
        self.busy.load(SeqCst)
    }

    /// None: a job already runs.
    pub fn claim(&'static self) -> Option<Claim> {
        if self.busy.swap(true, SeqCst) {
            return None;
        }
        self.cancel.store(false, SeqCst);
        Some(Claim(self))
    }

    pub fn cancel(&self) {
        if self.running() {
            self.cancel.store(true, SeqCst);
        }
    }

    pub fn cancelled(&self) -> bool {
        self.cancel.load(SeqCst)
    }

    /// The flag `cancel` sets, for a job of the game's own that holds the claim (Crest's Set up).
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }

    /// The download's last progress while it runs.
    pub fn job(&self) -> Option<Progress> {
        let p = self.progress.lock().unwrap_or_else(|e| e.into_inner()).clone();
        p.filter(|p| p.running() && self.running())
    }

    fn emit(&self, app: &AppHandle, p: Progress) {
        *self.progress.lock().unwrap_or_else(|e| e.into_inner()) = Some(p.clone());
        let _ = app.emit(&format!("{}-progress", self.id), p);
    }

    /// One GET of the release list with separate connect/read timeouts and conditional ETag (304 costs no API quota).
    fn fetch(&self, version: &str) -> Result<Option<Vec<u8>>, String> {
        use std::io::Read;
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(15))
            .timeout_read(Duration::from_secs(20))
            .user_agent(&crate::releases::user_agent(version))
            .build();
        let mut req = agent.get(self.releases_url).set("Accept", "application/vnd.github+json");
        if let Some(tag) = self.etag.lock().unwrap_or_else(|e| e.into_inner()).as_deref() {
            req = req.set("If-None-Match", tag);
        }
        match req.call() {
            Ok(r) if r.status() == 304 => Ok(None),
            Ok(r) => {
                if let Some(tag) = r.header("etag") {
                    *self.etag.lock().unwrap_or_else(|e| e.into_inner()) = Some(tag.to_string());
                }
                let mut body = Vec::new();
                r.into_reader().take(LIST_LIMIT).read_to_end(&mut body).map_err(|_| "offline".to_string())?;
                Ok(Some(body))
            }
            Err(ureq::Error::Status(404, _)) => Err("not_public".into()),
            Err(e) => {
                diagnostic!("{}: release check failed: {e}", self.id);
                Err("offline".into())
            }
        }
    }

    /// Cheap zero-quota probe against `https://github.com/<repo>/releases/latest` before touching the API: returns true if a newer
    /// release list was fetched into the session cache.
    pub fn check_background(&self, repo: &str, version: &str) -> bool {
        let cached_latest = self
            .releases
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|(list, _)| list.iter().find(|r| !r.prerelease).map(|r| r.tag_name.clone()));
        match crate::update_check::probe_latest_tag(repo, version) {
            Ok(crate::update_check::LatestTag::Tag(tag)) => {
                if cached_latest.as_deref() == Some(tag.as_str()) {
                    return false;
                }
                let (list, err) = self.releases(version, true);
                err.is_none() && !list.is_empty()
            }
            Ok(crate::update_check::LatestTag::NotPublic | crate::update_check::LatestTag::NoReleases) | Err(_) => false,
        }
    }

    /// The releases: this session's copy unless `refresh`, else one GET, then the cache file on failure. The lock is not held over the
    /// GET: two refreshes at once each ask, and the later answer stays.
    pub fn releases(&self, version: &str, refresh: bool) -> (Vec<GhRelease>, Option<String>) {
        if !refresh {
            if let Some(v) = self.releases.lock().unwrap_or_else(|e| e.into_inner()).clone() {
                return v;
            }
        }
        let cache = self.dir().map(|d| d.join("releases.json")).ok();
        let fetched = self.fetch(version).and_then(|opt| match opt {
            None => Ok(None),
            Some(b) => gh_product::parse_releases(&b).map(|l| Some((b, l))).map_err(|_| "offline".to_string()),
        });
        let got = match fetched {
            Ok(Some((body, list))) => {
                if let Some(c) = &cache {
                    let _ = std::fs::create_dir_all(c.parent().unwrap_or(Path::new(".")));
                    if let Err(e) = crate::settings::write_atomic(c, &String::from_utf8_lossy(&body)) {
                        diagnostic!("{}: release list not cached: {e}", self.id);
                    }
                }
                (list, None)
            }
            Ok(None) => {
                let mem = self.releases.lock().unwrap_or_else(|e| e.into_inner()).clone().map(|v| v.0);
                let cached = cache.and_then(|c| std::fs::read(c).ok()).and_then(|b| gh_product::parse_releases(&b).ok());
                (mem.or(cached).unwrap_or_default(), None)
            }
            // not public: nothing to show, whatever an older cache says
            Err(e) if e == "not_public" => (Vec::new(), Some(e)),
            Err(e) => {
                let cached = cache.and_then(|c| std::fs::read(c).ok()).and_then(|b| gh_product::parse_releases(&b).ok());
                let mem = self.releases.lock().unwrap_or_else(|e| e.into_inner()).clone().map(|v| v.0);
                (cached.or(mem).unwrap_or_default(), Some(e))
            }
        };
        *self.releases.lock().unwrap_or_else(|e| e.into_inner()) = Some(got.clone());
        got
    }

    /// Downloads, checks and unpacks `l` on a thread of its own, then hands the package to `place`. `claim` is this product's job; it
    /// ends with the thread. Ends with a `done`, `error` or `cancelled` progress.
    pub fn download(&'static self, app: AppHandle, claim: Claim, l: Latest, place: Place) -> Result<(), String> {
        let root = self.dir()?;
        self.emit(&app, Progress::download(0, l.size));
        std::thread::spawn(move || {
            let started = Instant::now();
            let _claim = claim;
            let end = match self.run(&app, &root, &l, place) {
                Ok(()) => Progress::end("done", None),
                Err(e) if self.cancelled() => {
                    diagnostic!("{}: download stopped: {e}", self.id);
                    Progress::end("cancelled", None)
                }
                Err(e) => Progress::end("error", Some(e)),
            };
            let elapsed = started.elapsed();
            let state = end.state.clone();
            self.emit(&app, end);
            match state.as_str() {
                "done" => crate::notify::task_ended(&app, self.name, "Download finished.", "", elapsed, false, false),
                "error" => crate::notify::task_ended(&app, self.name, "The {name} download did not finish.", self.name, elapsed, true, false),
                _ => {}
            }
        });
        Ok(())
    }

    fn run(&self, app: &AppHandle, root: &Path, l: &Latest, place: Place) -> Result<(), String> {
        let dir = root.join(gh_product::safe_tag(&l.tag));
        let fwd = crate::dump::fwd;
        std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make {}: {}", fwd(&dir), e))?;
        let pinned = crate::download::Pinned { file: &l.asset, url: &l.download_url, size: l.size, sha256: &l.sha256 };
        let mut last = Instant::now() - Duration::from_secs(1);
        let fetched = crate::download::fetch(&crate::download::agent(true), &pinned, &dir, &self.cancel, &mut |n| {
            if last.elapsed() >= Duration::from_millis(250) || n == l.size {
                last = Instant::now();
                self.emit(app, Progress::download(n, l.size));
            }
        })?;
        if !fetched {
            return Err(crate::update::CANCELLED.into());
        }
        self.emit(app, Progress::unpack());
        let _ = std::fs::remove_dir_all(dir.join("unpacked"));
        crate::update::extract(&dir, &l.asset, "unpacked", &self.cancel).map_err(|e| e.replace("the update", &format!("{} {}", self.name, l.tag)))?;
        let top = gh_product::single_top(&dir.join("unpacked")).ok_or_else(|| format!("{} {} did not unpack as expected: its archive should hold one folder.", self.name, l.tag))?;
        place(&top, &self.cancel)?;
        // the package is in place: the archive and what is left of it go
        if let Err(e) = std::fs::remove_dir_all(&dir) {
            diagnostic!("{}: {} not cleaned up: {e}", self.id, fwd(&dir));
        }
        Ok(())
    }
}
