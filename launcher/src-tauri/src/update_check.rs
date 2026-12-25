// SPDX-License-Identifier: GPL-3.0-or-later
//! Cheap, rate-limit-free update check against `SHA256SUMS.txt` and zero-quota `/releases/latest` tag probes.
//!
//! Checks `https://github.com/Dittobyte/Recompia/releases/latest/download/SHA256SUMS.txt` without using GitHub's 60/hr API:
//! - Redirect hop 1 must land on `https://github.com/Dittobyte/Recompia/releases/download/<tag>/SHA256SUMS.txt` (names the tag).
//! - Redirect hop 2 (if any) must land on GitHub's CDN (`github.com` or `*.githubusercontent.com`).
//! - The body is checked against Content-Length and parsed line by line; a missing entry for this platform means the release is still
//!   uploading (`PlatformPending`, retried soon).
//! - Background scheduling lives in `update_schedule.rs`.

use std::collections::BTreeMap;
use std::io::Read;
use std::time::Duration;

use crate::release_names::Suffixes;
use crate::releases::{self, Target, UpdateInfo, Version, REPO};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const READ_TIMEOUT: Duration = Duration::from_secs(20);
const SUMS_LIMIT: u64 = 64 << 10;
const SUMS_ASSET: &str = "SHA256SUMS.txt";
const LATEST_SUMS_URL: &str = "https://github.com/Dittobyte/Recompia/releases/latest/download/SHA256SUMS.txt";
pub const MAX_RETRY_AFTER_SECS: u64 = 2 * 3600;

/// Minimal HTTP response recorded for pure parsing and offline tests.
#[derive(Clone, Debug, PartialEq)]
pub struct HttpResp {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

impl HttpResp {
    pub fn header(&self, name: &str) -> Option<&str> {
        let lower = name.to_ascii_lowercase();
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(&lower)).map(|(_, v)| v.as_str())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum HttpErr {
    Timeout(String),
    Network(String),
}

/// One transport request (no automatic redirects).
pub trait Transport {
    fn request(&mut self, method: &str, url: &str, max_bytes: u64) -> Result<HttpResp, HttpErr>;
}

/// Real `ureq` transport with separate connect and read limits and `redirects(0)`.
pub struct LiveTransport {
    agent: ureq::Agent,
}

impl LiveTransport {
    pub fn new(version: &str) -> Self {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(CONNECT_TIMEOUT)
            .timeout_read(READ_TIMEOUT)
            .redirects(0)
            .user_agent(&releases::user_agent(version))
            .build();
        Self { agent }
    }
}

impl Transport for LiveTransport {
    fn request(&mut self, method: &str, url: &str, max_bytes: u64) -> Result<HttpResp, HttpErr> {
        let req = self.agent.request(method, url);
        let resp = match req.call() {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(ureq::Error::Transport(t)) => {
                let msg = t.to_string();
                let is_timeout = matches!(t.kind(), ureq::ErrorKind::Io) && msg.to_ascii_lowercase().contains("timed out");
                return Err(if is_timeout { HttpErr::Timeout(msg) } else { HttpErr::Network(msg) });
            }
        };
        let status = resp.status();
        let mut headers = BTreeMap::new();
        for name in resp.headers_names() {
            if let Some(val) = resp.header(&name) {
                headers.insert(name.to_ascii_lowercase(), val.to_string());
            }
        }
        let mut body = Vec::new();
        if method != "HEAD" && max_bytes > 0 {
            if let Err(e) = resp.into_reader().take(max_bytes + 1).read_to_end(&mut body) {
                let msg = e.to_string();
                return Err(if e.kind() == std::io::ErrorKind::TimedOut { HttpErr::Timeout(msg) } else { HttpErr::Network(msg) });
            }
        }
        Ok(HttpResp { status, headers, body })
    }
}

/// Result of one cheap update check.
#[derive(Clone, Debug, PartialEq)]
pub enum CheckOutcome {
    UpToDate { latest_tag: String },
    /// Experimental, or a version the player picked: nothing was asked and no update is offered.
    NotFollowing,
    PlatformPending { tag: String },
    UpdateAvailable { update: UpdateInfo, target: Target },
}

#[derive(Clone, Debug, PartialEq)]
pub struct CheckFailure {
    /// "rate_limited" | "timeout" | "offline" | "bad_response" | "bad_redirect"
    pub kind: &'static str,
    pub message: String,
    pub retry_after_secs: Option<u64>,
}

/// Builds a verified `Target` directly from the repository's latest release tag and platform asset name.
pub fn target_from_latest(tag: &str, asset: &str, size: u64, suffix: Suffixes) -> Option<Target> {
    let (tag, asset) = (tag.trim(), asset.trim());
    Version::parse(tag)?;
    if tag.contains(['/', '\\', '?', '#', ' ']) || tag.contains("..") {
        return None;
    }
    if asset.contains(['/', '\\', '?', '#', ' ']) || asset.contains("..") || !suffix.matches(asset) {
        return None;
    }
    let base = format!("https://github.com/{REPO}/releases/download/{tag}");
    let asset_url = format!("{base}/{asset}");
    let sums_url = format!("{base}/{SUMS_ASSET}");
    if !asset_url.starts_with("https://github.com/") || asset_url.chars().any(char::is_whitespace) {
        return None;
    }
    Some(Target { tag: tag.to_string(), asset: asset.to_string(), asset_url, size, sums_url })
}

/// Validates a redirect from `.../releases/latest/download/SHA256SUMS.txt` and returns `<tag>`.
pub fn parse_sums_redirect(location: &str, repo: &str) -> Option<String> {
    let loc = location.trim();
    if loc.chars().any(char::is_whitespace) || loc.contains("..") || loc.contains(['?', '#']) {
        return None;
    }
    let rest = loc.strip_prefix("https://github.com/")?;
    let (head, tail) = (rest.get(..repo.len())?, rest.get(repo.len()..)?);
    if !head.eq_ignore_ascii_case(repo) {
        return None;
    }
    let tag = tail.strip_prefix("/releases/download/")?.strip_suffix("/SHA256SUMS.txt")?;
    if tag.is_empty() || tag.contains(['/', '\\']) || Version::parse(tag).is_none() {
        return None;
    }
    Some(tag.to_string())
}

/// True only for HTTPS URLs hosted on `github.com` or `*.githubusercontent.com`.
pub fn is_github_cdn(url: &str) -> bool {
    let u = url.trim();
    if u.chars().any(char::is_whitespace) || u.contains('@') {
        return false;
    }
    let Some(rest) = u.strip_prefix("https://") else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("").to_ascii_lowercase();
    host == "github.com" || (host.ends_with(".githubusercontent.com") && host.len() > ".githubusercontent.com".len())
}

/// Parses `Retry-After` (delta seconds) or `X-RateLimit-Reset` (epoch seconds) relative to `now_wall`.
pub fn parse_retry_after(resp: &HttpResp, now_wall: u64) -> Option<u64> {
    if let Some(ra) = resp.header("retry-after") {
        if let Ok(secs) = ra.trim().parse::<u64>() {
            return Some(secs.clamp(1, MAX_RETRY_AFTER_SECS));
        }
    }
    if let Some(reset) = resp.header("x-ratelimit-reset") {
        if let Ok(epoch) = reset.trim().parse::<u64>() {
            if epoch > now_wall {
                return Some((epoch - now_wall).clamp(1, MAX_RETRY_AFTER_SECS));
            }
        }
    }
    None
}

/// Parses `SHA256SUMS.txt` strictly: every non-empty line must be `<64 hex><ws>[*]<filename>` so a cut or corrupted file is rejected.
pub fn parse_sums_strict(text: &str) -> Result<Vec<(String, String)>, String> {
    let trimmed = text.trim_start_matches('\u{feff}');
    let mut out = Vec::new();
    for raw in trimmed.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let Some((hex, rest)) = line.split_once(char::is_whitespace) else {
            return Err("The checksum file was incomplete.".into());
        };
        let file = rest.trim_start().trim_start_matches('*').trim();
        if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) || file.is_empty() || file.contains(['/', '\\']) {
            return Err("The checksum file was incomplete or unreadable.".into());
        }
        out.push((file.to_string(), hex.to_ascii_lowercase()));
    }
    if out.is_empty() {
        return Err("The checksum file was empty.".into());
    }
    Ok(out)
}

fn classify_status(resp: &HttpResp, now_wall: u64) -> CheckFailure {
    let retry_after_secs = parse_retry_after(resp, now_wall);
    if resp.status == 429 || (resp.status == 403 && (retry_after_secs.is_some() || resp.header("x-ratelimit-remaining") == Some("0"))) {
        return CheckFailure {
            kind: "rate_limited",
            message: "GitHub temporarily limited update checks from this connection.".into(),
            retry_after_secs,
        };
    }
    CheckFailure { kind: "bad_response", message: format!("GitHub answered with status {}.", resp.status), retry_after_secs }
}

fn map_http_err(e: HttpErr) -> CheckFailure {
    match e {
        HttpErr::Timeout(_) => CheckFailure { kind: "timeout", message: "The update check timed out.".into(), retry_after_secs: None },
        HttpErr::Network(_) => CheckFailure { kind: "offline", message: "Could not reach GitHub.".into(), retry_after_secs: None },
    }
}

fn is_redirect(status: u16) -> bool {
    matches!(status, 301 | 302 | 303 | 307 | 308)
}

/// Runs the cheap `SHA256SUMS.txt` check through `transport` (pure, testable with recorded responses).
pub fn check_latest_with(
    transport: &mut dyn Transport,
    current: &str,
    suffix: Suffixes,
    now_wall: u64,
) -> Result<CheckOutcome, CheckFailure> {
    let hop1 = transport.request("GET", LATEST_SUMS_URL, 0).map_err(map_http_err)?;
    if !is_redirect(hop1.status) {
        return Err(classify_status(&hop1, now_wall));
    }
    let loc1 = hop1.header("location").ok_or_else(|| CheckFailure {
        kind: "bad_redirect",
        message: "GitHub returned a redirect without a destination.".into(),
        retry_after_secs: None,
    })?;
    let tag = parse_sums_redirect(loc1, REPO).ok_or_else(|| CheckFailure {
        kind: "bad_redirect",
        message: "The update check was redirected to an unexpected address.".into(),
        retry_after_secs: None,
    })?;

    let hop2 = transport.request("GET", loc1, SUMS_LIMIT).map_err(map_http_err)?;
    let sums_resp = if hop2.status == 404 {
        return Ok(if releases::is_newer(&tag, current) {
            CheckOutcome::PlatformPending { tag }
        } else {
            CheckOutcome::UpToDate { latest_tag: tag }
        });
    } else if is_redirect(hop2.status) {
        let loc2 = hop2.header("location").filter(|u| is_github_cdn(u)).ok_or_else(|| CheckFailure {
            kind: "bad_redirect",
            message: "The checksum download was redirected to an unexpected address.".into(),
            retry_after_secs: None,
        })?;
        transport.request("GET", loc2, SUMS_LIMIT).map_err(map_http_err)?
    } else {
        hop2
    };

    if sums_resp.status == 404 {
        return Ok(if releases::is_newer(&tag, current) {
            CheckOutcome::PlatformPending { tag }
        } else {
            CheckOutcome::UpToDate { latest_tag: tag }
        });
    }
    if sums_resp.status != 200 {
        return Err(classify_status(&sums_resp, now_wall));
    }
    if sums_resp.body.len() as u64 > SUMS_LIMIT {
        return Err(CheckFailure { kind: "bad_response", message: "The checksum file was unexpectedly large.".into(), retry_after_secs: None });
    }
    if let Some(cl) = sums_resp.header("content-length").and_then(|s| s.trim().parse::<usize>().ok()) {
        if sums_resp.body.len() != cl {
            return Err(CheckFailure { kind: "bad_response", message: "The checksum file was cut off while downloading.".into(), retry_after_secs: None });
        }
    }
    let text = std::str::from_utf8(&sums_resp.body).map_err(|_| CheckFailure {
        kind: "bad_response",
        message: "The checksum file was not readable text.".into(),
        retry_after_secs: None,
    })?;
    let entries = parse_sums_strict(text).map_err(|msg| CheckFailure { kind: "bad_response", message: msg, retry_after_secs: None })?;

    if !releases::is_newer(&tag, current) {
        return Ok(CheckOutcome::UpToDate { latest_tag: tag });
    }
    let Some((asset, _sha)) = entries.into_iter().find(|(name, _)| suffix.matches(name)) else {
        return Ok(CheckOutcome::PlatformPending { tag });
    };
    let size = probe_asset_size(transport, &tag, &asset);
    let target = target_from_latest(&tag, &asset, size, suffix).ok_or_else(|| CheckFailure {
        kind: "bad_response",
        message: "The latest release name could not be verified.".into(),
        retry_after_secs: None,
    })?;
    let ver = tag.trim_start_matches(['v', 'V']);
    let update = UpdateInfo {
        tag: tag.clone(),
        name: format!("Recompia {ver}"),
        url: format!("https://github.com/{REPO}/releases/tag/{tag}"),
        size,
    };
    Ok(CheckOutcome::UpdateAvailable { update, target })
}

/// Optional zero-quota HEAD probe for the package's Content-Length; returns 0 if unavailable (update.rs reads Content-Length on GET).
fn probe_asset_size(transport: &mut dyn Transport, tag: &str, asset: &str) -> u64 {
    let url = format!("https://github.com/{REPO}/releases/download/{tag}/{asset}");
    let Ok(r1) = transport.request("HEAD", &url, 0) else { return 0 };
    let r2 = if is_redirect(r1.status) {
        let Some(loc) = r1.header("location").filter(|u| is_github_cdn(u)) else { return 0 };
        match transport.request("HEAD", loc, 0) {
            Ok(r) => r,
            Err(_) => return 0,
        }
    } else {
        r1
    };
    if r2.status == 200 {
        r2.header("content-length").and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0)
    } else {
        0
    }
}

/// Result of probing `https://github.com/<repo>/releases/latest` (0 API quota) for Zonith and Crest.
#[derive(Clone, Debug, PartialEq)]
pub enum LatestTag {
    Tag(String),
    NotPublic,
    NoReleases,
}

/// Parses the `Location` of `https://github.com/<repo>/releases/latest`.
pub fn parse_latest_tag_redirect(location: &str, repo: &str) -> Option<LatestTag> {
    let loc = location.trim();
    if loc.chars().any(char::is_whitespace) || loc.contains("..") || loc.contains(['?', '#']) {
        return None;
    }
    let rest = loc.strip_prefix("https://github.com/")?;
    let (head, tail) = (rest.get(..repo.len())?, rest.get(repo.len()..)?);
    if !head.eq_ignore_ascii_case(repo) {
        return None;
    }
    if tail == "/releases" || tail == "/releases/" {
        return Some(LatestTag::NoReleases);
    }
    let tag = tail.strip_prefix("/releases/tag/")?;
    if tag.is_empty() || tag.contains(['/', '\\']) {
        return None;
    }
    Some(LatestTag::Tag(tag.to_string()))
}

pub fn probe_latest_tag_with(transport: &mut dyn Transport, repo: &str) -> Result<LatestTag, String> {
    let url = format!("https://github.com/{repo}/releases/latest");
    let resp = transport.request("GET", &url, 0).map_err(|e| format!("{e:?}"))?;
    if resp.status == 404 {
        return Ok(LatestTag::NotPublic);
    }
    if !is_redirect(resp.status) {
        return Err(format!("status {}", resp.status));
    }
    let loc = resp.header("location").ok_or("missing location")?;
    parse_latest_tag_redirect(loc, repo).ok_or_else(|| "unexpected redirect".into())
}

pub fn probe_latest_tag(repo: &str, version: &str) -> Result<LatestTag, String> {
    let mut tr = LiveTransport::new(version);
    probe_latest_tag_with(&mut tr, repo)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Recorded {
        steps: Vec<Result<HttpResp, HttpErr>>,
        calls: Vec<(String, String)>,
    }

    impl Recorded {
        fn new(steps: Vec<Result<HttpResp, HttpErr>>) -> Self {
            Self { steps, calls: Vec::new() }
        }
    }

    impl Transport for Recorded {
        fn request(&mut self, method: &str, url: &str, _max_bytes: u64) -> Result<HttpResp, HttpErr> {
            self.calls.push((method.into(), url.into()));
            if self.steps.is_empty() {
                panic!("unexpected HTTP request: {method} {url}");
            }
            self.steps.remove(0)
        }
    }

    fn resp(status: u16, headers: &[(&str, &str)], body: &[u8]) -> Result<HttpResp, HttpErr> {
        Ok(HttpResp {
            status,
            headers: headers.iter().map(|(k, v)| (k.to_ascii_lowercase(), (*v).to_string())).collect(),
            body: body.to_vec(),
        })
    }

    const HEX: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn sums_redirect(tag: &str) -> Result<HttpResp, HttpErr> {
        let loc = format!("https://github.com/Dittobyte/Recompia/releases/download/{tag}/SHA256SUMS.txt");
        resp(302, &[("location", &loc)], b"")
    }

    fn cdn_redirect(tag: &str) -> Result<HttpResp, HttpErr> {
        let loc = format!("https://objects.githubusercontent.com/github-production-release-asset/{tag}/SHA256SUMS.txt");
        resp(302, &[("location", &loc)], b"")
    }

    #[test]
    fn rate_limited_with_retry_after_and_ratelimit_reset() {
        let mut tr = Recorded::new(vec![resp(429, &[("retry-after", "420")], b"slow down")]);
        let err = check_latest_with(&mut tr, "0.26.0", Suffixes::WINDOWS, 10_000).unwrap_err();
        assert_eq!((err.kind, err.retry_after_secs), ("rate_limited", Some(420)));

        let mut tr2 = Recorded::new(vec![resp(403, &[("x-ratelimit-remaining", "0"), ("x-ratelimit-reset", "10900")], b"")]);
        let err2 = check_latest_with(&mut tr2, "0.26.0", Suffixes::WINDOWS, 10_000).unwrap_err();
        assert_eq!((err2.kind, err2.retry_after_secs), ("rate_limited", Some(900)));
    }

    #[test]
    fn timeout_is_classified_cleanly() {
        let mut tr = Recorded::new(vec![Err(HttpErr::Timeout("timed out".into()))]);
        let err = check_latest_with(&mut tr, "0.26.0", Suffixes::WINDOWS, 10_000).unwrap_err();
        assert_eq!(err.kind, "timeout");
    }

    #[test]
    fn cut_file_is_rejected_by_content_length_and_by_truncated_line() {
        let good = format!("{HEX} *Recompia-0.27.0-windows-x64.zip\n");
        let mut tr = Recorded::new(vec![
            sums_redirect("v0.27.0"),
            cdn_redirect("v0.27.0"),
            resp(200, &[("content-length", &(good.len() + 20).to_string())], good.as_bytes()),
        ]);
        assert_eq!(check_latest_with(&mut tr, "0.26.0", Suffixes::WINDOWS, 10_000).unwrap_err().kind, "bad_response");

        let cut = format!("{HEX} *Recompia-0.27.0-windows-x64.zip\n0123456789");
        let mut tr2 = Recorded::new(vec![sums_redirect("v0.27.0"), cdn_redirect("v0.27.0"), resp(200, &[], cut.as_bytes())]);
        assert_eq!(check_latest_with(&mut tr2, "0.26.0", Suffixes::WINDOWS, 10_000).unwrap_err().kind, "bad_response");
    }

    #[test]
    fn sums_without_this_platform_marks_pending() {
        let body = format!("{HEX} *Recompia-0.27.0-windows-x64.zip\n");
        let mut tr = Recorded::new(vec![sums_redirect("v0.27.0"), cdn_redirect("v0.27.0"), resp(200, &[], body.as_bytes())]);
        assert_eq!(check_latest_with(&mut tr, "0.26.0", Suffixes::LINUX_X64, 10_000).unwrap(), CheckOutcome::PlatformPending { tag: "v0.27.0".into() });
    }

    #[test]
    fn same_version_is_up_to_date_without_extra_head_request() {
        let body = format!("{HEX} *Recompia-0.26.5-windows-x64.zip\n");
        let mut tr = Recorded::new(vec![sums_redirect("v0.26.5"), cdn_redirect("v0.26.5"), resp(200, &[], body.as_bytes())]);
        assert_eq!(check_latest_with(&mut tr, "0.26.5", Suffixes::WINDOWS, 10_000).unwrap(), CheckOutcome::UpToDate { latest_tag: "v0.26.5".into() });
        assert_eq!(tr.calls.len(), 3, "no HEAD probe when already up to date");
    }

    #[test]
    fn version_far_behind_resolves_newest_directly() {
        let body = format!("{HEX} *Recompia-0.27.0-windows-x64.zip\n");
        let mut tr = Recorded::new(vec![
            sums_redirect("v0.27.0"),
            cdn_redirect("v0.27.0"),
            resp(200, &[], body.as_bytes()),
            resp(302, &[("location", "https://objects.githubusercontent.com/pkg")], b""),
            resp(200, &[("content-length", "178257920")], b""),
        ]);
        match check_latest_with(&mut tr, "0.7.5", Suffixes::WINDOWS, 10_000).unwrap() {
            CheckOutcome::UpdateAvailable { update, target } => {
                assert_eq!((update.tag.as_str(), update.size), ("v0.27.0", 178_257_920));
                assert_eq!(target.asset, "Recompia-0.27.0-windows-x64.zip");
                assert_eq!(target.asset_url, "https://github.com/Dittobyte/Recompia/releases/download/v0.27.0/Recompia-0.27.0-windows-x64.zip");
            }
            other => panic!("expected UpdateAvailable, got {other:?}"),
        }
    }

    #[test]
    fn redirect_elsewhere_is_refused() {
        for bad in [
            "https://evil.example/Dittobyte/Recompia/releases/download/v0.27.0/SHA256SUMS.txt",
            "https://github.com/someone-else/Recompia/releases/download/v0.27.0/SHA256SUMS.txt",
            "http://github.com/Dittobyte/Recompia/releases/download/v0.27.0/SHA256SUMS.txt",
            "https://github.com/Dittobyte/Recompia/releases/download/../x/SHA256SUMS.txt",
        ] {
            let mut tr = Recorded::new(vec![resp(302, &[("location", bad)], b"")]);
            assert_eq!(check_latest_with(&mut tr, "0.26.0", Suffixes::WINDOWS, 10_000).unwrap_err().kind, "bad_redirect", "{bad}");
        }
        let mut tr = Recorded::new(vec![sums_redirect("v0.27.0"), resp(302, &[("location", "https://evil.example/SHA256SUMS.txt")], b"")]);
        assert_eq!(check_latest_with(&mut tr, "0.26.0", Suffixes::WINDOWS, 10_000).unwrap_err().kind, "bad_redirect");
    }

    #[test]
    fn probe_latest_tag_for_zonith_and_crest() {
        let mut tr = Recorded::new(vec![resp(302, &[("location", "https://github.com/Dittobyte/Zonith/releases/tag/v0.5.2")], b"")]);
        assert_eq!(probe_latest_tag_with(&mut tr, "Dittobyte/Zonith").unwrap(), LatestTag::Tag("v0.5.2".into()));
        let mut tr404 = Recorded::new(vec![resp(404, &[], b"")]);
        assert_eq!(probe_latest_tag_with(&mut tr404, "Dittobyte/Zonith").unwrap(), LatestTag::NotPublic);
        let mut tr_bad = Recorded::new(vec![resp(302, &[("location", "https://evil.example/x")], b"")]);
        assert!(probe_latest_tag_with(&mut tr_bad, "Dittobyte/Zonith").is_err());
    }

    /// Asks the real GitHub: `cargo test live_github -- --ignored`.
    #[test]
    #[ignore = "needs the network"]
    fn live_github() {
        let found = check_latest_with(&mut LiveTransport::new("0.0.1"), "0.25.11", Suffixes::HERE, 0).unwrap();
        println!("{found:?}");
        let CheckOutcome::UpdateAvailable { target, .. } = found else { panic!("an old launcher must be offered the newest release") };
        assert!(target.size > 1_000_000 && Suffixes::HERE.matches(&target.asset));
        let same = check_latest_with(&mut LiveTransport::new("0.0.1"), &target.tag, Suffixes::HERE, 0).unwrap();
        assert_eq!(same, CheckOutcome::UpToDate { latest_tag: target.tag });
        for repo in ["Dittobyte/Zonith", "Dittobyte/Crest"] {
            assert!(matches!(probe_latest_tag(repo, "0.0.1"), Ok(LatestTag::Tag(_))), "{repo}");
        }
    }
}
