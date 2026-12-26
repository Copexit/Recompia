// SPDX-License-Identifier: GPL-3.0-or-later
//! Prevents a newly updated launcher from ever displaying a stale cached page from an older version.
//!
//! Tauri 2.12.5 serves embedded frontend assets without a `Cache-Control` header and simplifies `"index.html"` to the bare origin
//! root (`http://tauri.localhost/`). Together, that allows WebView2 / WebKitGTK / WKWebView to reuse an older cached `index.html`
//! inside a newer binary. This module prevents that in three layers:
//! 1. The main window is built with `index.html?v=<version>` so each launcher version starts at a distinct URL.
//! 2. `on_web_resource_request` adds `Cache-Control: no-store` and `Pragma: no-cache` to every `tauri` protocol response.
//! 3. If the running page still reports an older build version than Rust (`reload_fresh_page`), Rust logs the mismatch, clears the
//!    webview cache once (guarded by an `AtomicBool` so it can never loop), preserves `localStorage` across the clear (since Wry's
//!    `clear_all_browsing_data` wipes `localStorage` too), and reloads to `index.html?v=<version>&fresh=1`.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use tauri::http::header::{HeaderValue, CACHE_CONTROL, PRAGMA};
use tauri::{App, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::config::game_dir;
use crate::setuplog::SetupLog;

static RELOADED_ONCE: AtomicBool = AtomicBool::new(false);
static PRESERVED_STORAGE: Mutex<Option<BTreeMap<String, String>>> = Mutex::new(None);

/// Builds the versioned start path (`index.html?v=<version>` or `index.html?v=<version>&fresh=1`).
pub fn versioned_index_url(version: &str, fresh: bool) -> String {
    let clean: String = version
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    let v = if clean.is_empty() { "0" } else { clean.as_str() };
    if fresh {
        format!("index.html?v={v}&fresh=1")
    } else {
        format!("index.html?v={v}")
    }
}

/// Adds `Cache-Control: no-store` and `Pragma: no-cache` to a Tauri web resource response.
pub fn add_no_store(headers: &mut tauri::http::HeaderMap) {
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(PRAGMA, HeaderValue::from_static("no-cache"));
}

/// Creates the `"main"` window from `tauri.conf.json`'s window definition, overriding its URL to `index.html?v=<version>` and
/// attaching `Cache-Control: no-store` to every served page/asset.
pub fn create_main_window(app: &App) -> tauri::Result<WebviewWindow> {
    let mut cfg = app.config().app.windows[0].clone();
    cfg.create = true;
    let version = app.package_info().version.to_string();
    cfg.url = WebviewUrl::App(PathBuf::from(versioned_index_url(&version, false)));
    WebviewWindowBuilder::from_config(app.handle(), &cfg)?
        .on_web_resource_request(|_req, resp| {
            add_no_store(resp.headers_mut());
        })
        .build()
}

/// Builds the safe JS snippet that restores `storage` entries and replaces the page with `target_path` on the current origin.
pub fn build_restore_and_reload_js(storage: &BTreeMap<String, String>, target_path: &str) -> String {
    let entries_json = serde_json::to_string(storage).unwrap_or_else(|_| "{}".into());
    let path_json = serde_json::to_string(target_path).unwrap_or_else(|_| "\"index.html?fresh=1\"".into());
    format!(
        "(function(){{try{{var s={entries_json};for(var k in s){{if(Object.prototype.hasOwnProperty.call(s,k))localStorage.setItem(k,s[k]);}}}}catch(e){{}}window.location.replace(new URL({path_json},window.location.origin).href);}})();"
    )
}

/// Pure one-shot guard check, testable without touching the global static.
fn claim_once(flag: &AtomicBool) -> bool {
    !flag.swap(true, SeqCst)
}

/// Called by the frontend at startup when its embedded build version differs from Rust's `app.package_info().version`.
/// Returns `Ok(true)` if a cache clear + one-shot reload was initiated, `Ok(false)` if already reloaded once in this process.
#[tauri::command]
pub fn reload_fresh_page(app: AppHandle, build_version: String, storage: BTreeMap<String, String>) -> Result<bool, String> {
    let rust_version = app.package_info().version.to_string();
    if !claim_once(&RELOADED_ONCE) {
        diagnostic!("page_fresh: version mismatch persisted after reload (page={build_version}, launcher={rust_version}); stopping to avoid loop");
        return Ok(false);
    }
    let msg = format!("=== Stale page detected (page={build_version}, launcher={rust_version}): clearing webview cache and reloading once");
    diagnostic!("{msg}");
    SetupLog::open(&game_dir(&app)).line(&msg);

    *PRESERVED_STORAGE.lock().unwrap_or_else(|e| e.into_inner()) = Some(storage.clone());

    let Some(win) = app.get_webview_window("main") else {
        return Err("Main window not found.".into());
    };
    if let Err(e) = win.clear_all_browsing_data() {
        diagnostic!("page_fresh: clear_all_browsing_data failed (navigating with cache-bust anyway): {e}");
    }
    let target = versioned_index_url(&rust_version, true);
    let script = build_restore_and_reload_js(&storage, &target);
    std::thread::spawn(move || {
        // Wry's clear_all_browsing_data is asynchronous on WebView2 / WebKitGTK / WKWebView; give it a moment to finish before
        // rewriting localStorage and navigating.
        std::thread::sleep(Duration::from_millis(300));
        if let Err(e) = win.eval(&script) {
            diagnostic!("page_fresh: reload eval failed: {e}");
        }
    });
    Ok(true)
}

/// Returns and clears any `localStorage` snapshot saved before a stale-page cache clear (called by `main.js` before importing `i18n.js`).
#[tauri::command]
pub fn take_preserved_storage() -> Option<BTreeMap<String, String>> {
    PRESERVED_STORAGE.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versioned_url_encodes_version_and_fresh_flag() {
        assert_eq!(versioned_index_url("0.26.5", false), "index.html?v=0.26.5");
        assert_eq!(versioned_index_url("0.26.5-beta.1", true), "index.html?v=0.26.5-beta.1&fresh=1");
        assert_eq!(versioned_index_url(" 0.26.5?bad&x ", false), "index.html?v=0.26.5badx");
        assert_eq!(versioned_index_url("", false), "index.html?v=0");
    }

    #[test]
    fn no_store_headers_are_added() {
        let mut h = tauri::http::HeaderMap::new();
        add_no_store(&mut h);
        assert_eq!(h.get(CACHE_CONTROL).and_then(|v| v.to_str().ok()), Some("no-store"));
        assert_eq!(h.get(PRAGMA).and_then(|v| v.to_str().ok()), Some("no-cache"));
    }

    #[test]
    fn one_shot_guard_never_loops() {
        let flag = AtomicBool::new(false);
        assert!(claim_once(&flag));
        assert!(!claim_once(&flag));
        assert!(!claim_once(&flag));
    }

    #[test]
    fn restore_script_safely_embeds_storage_and_target() {
        let mut map = BTreeMap::new();
        map.insert("language".into(), "ja".into());
        map.insert("mode".into(), "coop".into());
        let js = build_restore_and_reload_js(&map, "index.html?v=0.26.5&fresh=1");
        assert!(js.contains("\"language\":\"ja\"") && js.contains("\"mode\":\"coop\""));
        assert!(js.contains("index.html?v=0.26.5&fresh=1"));
    }
}
