// SPDX-License-Identifier: GPL-3.0-or-later
//! System notifications when a long setup or update finishes or fails while the window is not in front.
//! Uses only what the OS and existing crates already offer (no extra plugin, no startup permission prompt):
//!   - Windows: Shell_NotifyIconW (NIF_INFO) on the main window's HWND -> native Windows 10/11 Action Center toast.
//!   - Linux:   notify-send (libnotify), silent fallback if absent.
//!   - macOS:   osascript `display notification`, arguments passed via argv (no shell/AppleScript quoting hazards).

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

use crate::config::load_config;

/// Tasks shorter than this do not send a desktop notification (avoids noise on instant up-to-date checks or quick errors).
pub const LONG_TASK_MIN: Duration = Duration::from_secs(10);

/// The texts below in the player's language, by their English text (notify-texts.js sends them when the window opens): the languages live
/// in the page. Empty until then, and a text it has no entry for is shown in English.
static TEXTS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

#[tauri::command]
pub fn set_notify_texts(texts: HashMap<String, String>) {
    *TEXTS.lock().unwrap() = Some(texts);
}

/// `english` in the player's language, with `{name}` filled in.
fn text_in(texts: Option<&HashMap<String, String>>, english: &str, name: &str) -> String {
    texts.and_then(|t| t.get(english)).map_or(english, String::as_str).replace("{name}", name)
}

/// Pure decision rule: notify only when enabled in Settings > General, window is not focused, task wasn't cancelled, and it ran long enough.
pub fn should_notify(enabled: bool, focused: bool, elapsed: Duration, cancelled: bool) -> bool {
    enabled && !focused && !cancelled && elapsed >= LONG_TASK_MIN
}

/// Sends a system notification if a long setup or update ended while the window is not in front and notifications are enabled.
/// `body` is one of the texts of notify-texts.js; its `{name}` is filled with `name`.
pub fn task_ended(app: &AppHandle, title: &str, body: &str, name: &str, elapsed: Duration, failed: bool, cancelled: bool) {
    let enabled = load_config(app).notify_on_done;
    let focused = app
        .get_webview_window("main")
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    if !should_notify(enabled, focused, elapsed, cancelled) {
        return;
    }
    crate::window::notify_if_unfocused(app);
    let body = text_in(TEXTS.lock().unwrap().as_ref(), body, name);
    send_os(app, title, &body, failed);
}

#[cfg(windows)]
fn copy_wide<const N: usize>(dst: &mut [u16; N], text: &str) {
    let mut i = 0;
    for u in text.encode_utf16() {
        if i + 1 >= N {
            break;
        }
        dst[i] = u;
        i += 1;
    }
    if N > 0 {
        dst[i] = 0;
    }
}

#[cfg(windows)]
fn send_os(app: &AppHandle, title: &str, body: &str, failed: bool) {
    use std::sync::atomic::{AtomicU32, Ordering};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{
        Shell_NotifyIconW, NIF_INFO, NIF_TIP, NIIF_ERROR, NIIF_INFO, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW,
    };

    static NEXT_ID: AtomicU32 = AtomicU32::new(1);
    let Some(hwnd_val) = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as usize) else {
        return;
    };
    if hwnd_val == 0 {
        return;
    }
    let title = title.to_string();
    let body = body.to_string();
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    std::thread::spawn(move || {
        let mut data = NOTIFYICONDATAW {
            cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: HWND(hwnd_val as *mut std::ffi::c_void),
            uID: 0xDB00u32.wrapping_add(id),
            uFlags: NIF_INFO | NIF_TIP,
            dwInfoFlags: if failed { NIIF_ERROR } else { NIIF_INFO },
            ..Default::default()
        };
        copy_wide(&mut data.szTip, "Dittobyte");
        copy_wide(&mut data.szInfoTitle, &title);
        copy_wide(&mut data.szInfo, &body);
        // SAFETY: `data` is initialized with `cbSize` matching its exact struct size and valid null-terminated UTF-16 buffers.
        let added = unsafe { Shell_NotifyIconW(NIM_ADD, &data).as_bool() };
        if added {
            std::thread::sleep(Duration::from_secs(6));
            unsafe {
                let _ = Shell_NotifyIconW(NIM_DELETE, &data);
            }
        }
    });
}

#[cfg(target_os = "linux")]
fn send_os(_app: &AppHandle, title: &str, body: &str, failed: bool) {
    let title = title.to_string();
    let body = body.to_string();
    std::thread::spawn(move || {
        let _ = std::process::Command::new("notify-send")
            .arg("--app-name=Dittobyte")
            .arg(if failed { "--urgency=critical" } else { "--urgency=normal" })
            .arg("--")
            .arg(&title)
            .arg(&body)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    });
}

#[cfg(target_os = "macos")]
fn send_os(_app: &AppHandle, title: &str, body: &str, _failed: bool) {
    let title = title.to_string();
    let body = body.to_string();
    std::thread::spawn(move || {
        let _ = std::process::Command::new("osascript")
            .arg("-e")
            .arg("on run argv")
            .arg("-e")
            .arg("display notification (item 2 of argv) with title (item 1 of argv)")
            .arg("-e")
            .arg("end run")
            .arg("--")
            .arg(&title)
            .arg(&body)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    });
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn send_os(_app: &AppHandle, _title: &str, _body: &str, _failed: bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_shown_in_the_players_language() {
        let de = HashMap::from([("Updated to {name}.".to_string(), "Auf {name} aktualisiert.".to_string())]);
        assert_eq!(text_in(Some(&de), "Updated to {name}.", "v1.2.3"), "Auf v1.2.3 aktualisiert.");
        assert_eq!(text_in(Some(&de), "Download finished.", ""), "Download finished.");
        assert_eq!(text_in(None, "Updated to {name}.", "v1.2.3"), "Updated to v1.2.3.");
    }

    #[test]
    fn notifies_only_when_enabled_unfocused_long_and_not_cancelled() {
        assert!(should_notify(true, false, LONG_TASK_MIN, false));
        assert!(should_notify(true, false, Duration::from_secs(120), false));
        assert!(!should_notify(false, false, Duration::from_secs(120), false), "disabled in Settings");
        assert!(!should_notify(true, true, Duration::from_secs(120), false), "window is in front");
        assert!(!should_notify(true, false, Duration::from_secs(3), false), "short task");
        assert!(!should_notify(true, false, Duration::from_secs(120), true), "cancelled by user");
    }
}
