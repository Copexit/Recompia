// SPDX-License-Identifier: GPL-3.0-or-later
//! Notices the project can change without a release: `NOTICES.md` of the launcher's repository, read raw from GitHub. The page reads and
//! checks the text (src/remote-notices-model.js). The last good copy is kept in the settings folder for a start without internet.

use std::io::Read;
use std::path::Path;

use tauri::AppHandle;

use crate::{download, config::config_path};

const URL: &str = "https://raw.githubusercontent.com/Dittobyte/launcher/main/NOTICES.md";
const LIMIT: u64 = 64 * 1024;

/// The file as text: none for one that is too large, empty or not text (what is kept then stays).
fn usable(body: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(body).ok()?;
    (body.len() as u64 <= LIMIT && text.contains("# Launcher notices")).then_some(text)
}

fn fetch() -> Result<Vec<u8>, String> {
    let resp = download::agent(false).get(URL).call().map_err(|e| e.to_string())?;
    let mut body = Vec::new();
    resp.into_reader().take(LIMIT + 1).read_to_end(&mut body).map_err(|e| e.to_string())?;
    Ok(body)
}

fn load(cache: &Path, refresh: bool, fetch: impl FnOnce() -> Result<Vec<u8>, String>) -> String {
    let kept = std::fs::read(cache).ok().and_then(|b| usable(&b).map(str::to_owned)).unwrap_or_default();
    if !refresh {
        return kept;
    }
    match fetch() {
        Ok(body) => match usable(&body) {
            Some(text) => {
                if text != kept {
                    if let Err(e) = crate::settings::write_atomic(cache, text) {
                        diagnostic!("notices not kept: {}", e);
                    }
                }
                text.to_owned()
            }
            None => kept,
        },
        Err(e) => {
            diagnostic!("notices: {}", e);
            kept
        }
    }
}

/// The notices' text: the kept copy, or with `refresh` the one on GitHub (the kept copy when that fails, "" when there is none).
#[tauri::command]
pub async fn remote_notices(app: AppHandle, refresh: Option<bool>) -> String {
    let Ok(cache) = config_path(&app).map(|p| p.with_file_name("notices.md")) else { return String::new() };
    tauri::async_runtime::spawn_blocking(move || load(&cache, refresh.unwrap_or(false), fetch)).await.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_good_copy_stays() {
        let dir = std::env::temp_dir().join(format!("notices-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cache = dir.join("notices.md");
        let good = "# Launcher notices\n\n## A\n- where: solo\n";
        assert_eq!(load(&cache, true, || Err("offline".into())), "");
        assert_eq!(load(&cache, true, || Ok(good.into())), good);
        assert_eq!(load(&cache, false, || panic!("no request without refresh")), good);
        for bad in [Err("offline".into()), Ok(b"404: Not Found".to_vec()), Ok(vec![0xff; 9]), Ok(format!("{good}{}", "x".repeat(70_000)).into_bytes())] {
            assert_eq!(load(&cache, true, || bad), good);
        }
        // taking every notice out empties it for the players too
        assert_eq!(load(&cache, true, || Ok(b"# Launcher notices\n".to_vec())), "# Launcher notices\n");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Reads the real file: cargo test live_notices -- --ignored
    #[test]
    #[ignore = "needs internet"]
    fn live_notices() {
        let body = fetch().unwrap();
        assert!(usable(&body).unwrap().contains("coop-beta"));
    }
}
