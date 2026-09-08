//! How much of the Claude subscription is left, BEFORE it runs out.
//!
//! The DM console used to learn about a usage limit exactly one way: a turn
//! failed mid-session. dm.rs now fails over to another engine when that
//! happens, but a failover is damage control — the borrowed engine has none of
//! tonight's conversation. Knowing an hour earlier is worth more than
//! recovering gracefully at the moment it lands.
//!
//! ## Where the number comes from
//!
//! `claude -p` does not expose this. Its result JSON carries tokens SPENT and
//! no remaining quota, and the CLI has no `usage` subcommand — which is why an
//! earlier look concluded, wrongly, that no signal existed at all.
//!
//! Claude Code itself uses two sources, and the second is reachable from here:
//!
//! 1. `anthropic-ratelimit-unified-*-utilization` response headers on every API
//!    call. Not available to us — we shell out to the CLI and never see its
//!    HTTP traffic.
//! 2. `GET /api/oauth/usage`, authenticated with the same OAuth token already
//!    sitting in `~/.claude/.credentials.json`. That is what this module calls.
//!    Verified live 2026-09-07: it returns a `limits` array of
//!    `{kind, percent, severity, resets_at, is_active}` — the exact numbers
//!    behind Claude Code's own "approaching your usage limit" bar.
//!
//! ## Caveats, stated rather than discovered later
//!
//! That endpoint is INTERNAL. It is not a documented API and it may change or
//! disappear without notice, so every failure here is soft: a bad status, a
//! shape that no longer parses, an expired token, or no network all return
//! `None` and the app carries on exactly as it did before. Nothing routes on
//! this, nothing blocks on it, and a turn is never refused because of it.
//!
//! The token is read to send one `Authorization` header and is never logged,
//! returned, or written anywhere — same rule as dm.rs's expiry check.

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The worst limit currently in play, flattened for the UI.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct UsageSnapshot {
    /// "session" (the 5-hour window), "weekly_all", "weekly_opus"… — whatever
    /// the API called it, passed through rather than mapped, so a new limit kind
    /// shows up as itself instead of being silently dropped.
    pub kind: String,
    /// 0-100.
    pub percent: f64,
    /// "normal" | "warning" | anything else the API starts sending.
    pub severity: String,
    /// ISO 8601, or empty when the API did not give one.
    pub resets_at: String,
    /// Stop spending Claude on this and use another engine — computed HERE so the
    /// console, the DM turn and ingestion cannot each hold a different opinion
    /// about where the line is.
    pub should_fall_back: bool,
    /// Worth putting a banner in front of someone. Serialized rather than
    /// re-derived in the frontend: the same rule written twice in two languages
    /// is the drift these flags exist to prevent.
    pub warn: bool,
}

/// Where to stop, per window, as asked for: 90% of the 5-hour session window,
/// 95% of a weekly one.
///
/// The session window is the tighter number on purpose — it refills in hours,
/// so leaving a slice of it unspent costs little and buys the end of tonight's
/// game. A weekly window may be days from resetting, and bailing out of it early
/// would mean playing on the fallback engine for days to protect quota that is
/// no use to anyone unspent.
fn fall_back_at(kind: &str) -> f64 {
    if kind.starts_with("session") || kind.starts_with("five_hour") { 90.0 } else { 95.0 }
}

/// Worth interrupting someone mid-session for. `severity` is the API's own
/// judgement and is trusted first; the percentage is a floor under it so a
/// severity we do not recognise still can't hide a nearly-spent window.
fn is_warning(severity: &str, percent: f64) -> bool {
    severity.eq_ignore_ascii_case("warning")
        || severity.eq_ignore_ascii_case("critical")
        || percent >= 80.0
}

/// Pick the limit a person actually needs to be told about: the highest
/// percentage among the ACTIVE ones, falling back to the highest overall.
///
/// `is_active` matters because the payload lists every window that exists,
/// including ones that do not apply to this account and read as a flat 0.
pub fn worst_limit(body: &serde_json::Value) -> Option<UsageSnapshot> {
    let limits = body.get("limits")?.as_array()?;
    let read = |v: &serde_json::Value| -> Option<UsageSnapshot> {
        let kind = v.get("kind")?.as_str()?.to_string();
        let percent = v.get("percent")?.as_f64()?;
        let severity = v.get("severity").and_then(|s| s.as_str()).unwrap_or("normal").to_string();
        Some(UsageSnapshot {
            should_fall_back: percent >= fall_back_at(&kind),
            warn: is_warning(&severity, percent),
            kind,
            percent,
            severity,
            resets_at: v.get("resets_at").and_then(|s| s.as_str()).unwrap_or("").to_string(),
        })
    };
    let pick = |active_only: bool| {
        limits
            .iter()
            .filter(|v| !active_only || v.get("is_active").and_then(|a| a.as_bool()).unwrap_or(false))
            .filter_map(read)
            // A limit that has TRIPPED outranks a higher percentage that has not:
            // 91% of the session window means stop, 94% of the weekly does not,
            // and reporting the 94% would hide the one that changes behaviour.
            .max_by(|a, b| a.should_fall_back.cmp(&b.should_fall_back)
                .then(a.percent.total_cmp(&b.percent)))
    };
    pick(true).or_else(|| pick(false))
}

/// Cached because the DM console polls this and the number moves slowly — a
/// five-hour window does not need a network round trip per turn.
static CACHE: Mutex<Option<(Instant, Option<UsageSnapshot>)>> = Mutex::new(None);
const CACHE_FOR: Duration = Duration::from_secs(120);

fn cached() -> Option<Option<UsageSnapshot>> {
    let guard = CACHE.lock().ok()?;
    let (at, snap) = guard.as_ref()?;
    (at.elapsed() < CACHE_FOR).then(|| snap.clone())
}

/// The OAuth access token Claude Code stores. Read on every call rather than
/// held, so a re-authentication mid-session is picked up without a restart.
fn access_token() -> Option<String> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let path = std::path::Path::new(&home).join(".claude").join(".credentials.json");
    let raw = std::fs::read_to_string(path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let token = v.get("claudeAiOauth")?.get("accessToken")?.as_str()?;
    (!token.is_empty()).then(|| token.to_string())
}

fn fetch() -> Option<UsageSnapshot> {
    let token = access_token()?;
    let resp = ureq::get("https://api.anthropic.com/api/oauth/usage")
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", "application/json")
        .timeout(Duration::from_secs(8))
        .call();
    let body: serde_json::Value = match resp {
        Ok(r) => r.into_json().ok()?,
        // Never log the error verbatim: an auth failure from this endpoint can
        // echo request detail, and nothing here is worth risking the token in a
        // file. The status alone says everything the log needs to.
        Err(ureq::Error::Status(code, _)) => {
            crate::maplog::log("USAGE CHECK", &format!("/api/oauth/usage returned {code}"));
            return None;
        }
        Err(_) => return None,
    };
    worst_limit(&body)
}

/// Whether Claude should be skipped right now, using the cached answer only.
///
/// Deliberately never fetches: this is called on the path to a live turn, and a
/// network round trip there would put a pause into the table's game to answer a
/// question that is already answered every time `requireAi` runs. No cached
/// answer means "no information", which means carry on with Claude.
pub fn should_fall_back_now() -> bool {
    cached().flatten().map(|s| s.should_fall_back).unwrap_or(false)
}

/// `None` whenever the answer isn't knowable — signed out, offline, endpoint
/// changed. Callers must treat that as "no information", never as "plenty left".
#[tauri::command]
pub async fn claude_usage() -> Result<Option<UsageSnapshot>, String> {
    if let Some(hit) = cached() {
        return Ok(hit);
    }
    let snap = tokio::task::spawn_blocking(fetch)
        .await
        .map_err(|e| format!("usage check panicked: {e}"))?;
    if let Ok(mut c) = CACHE.lock() {
        *c = Some((Instant::now(), snap.clone()));
    }
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The real payload, trimmed — captured live on 2026-09-07 from an account
    /// sitting at 76% of its weekly window.
    fn live_shape() -> serde_json::Value {
        serde_json::json!({
            "five_hour": { "utilization": 30.0, "resets_at": "2026-09-08T08:30:00Z" },
            "limits": [
                { "kind": "session", "group": "session", "percent": 30,
                  "severity": "normal", "resets_at": "2026-09-08T08:30:00Z", "is_active": false },
                { "kind": "weekly_all", "group": "weekly", "percent": 76,
                  "severity": "warning", "resets_at": "2026-09-08T10:00:00Z", "is_active": true }
            ]
        })
    }

    #[test]
    fn reports_the_active_limit_that_is_actually_biting() {
        let s = worst_limit(&live_shape()).expect("a limit");
        assert_eq!(s.kind, "weekly_all");
        assert_eq!(s.percent, 76.0);
        assert!(s.warn, "76% at severity warning is exactly the case this exists for");
        assert_eq!(s.resets_at, "2026-09-08T10:00:00Z");
    }

    /// The payload lists every window that could exist, including ones this
    /// account does not have — those sit at a flat 0 and must not be reported
    /// as the answer just because they come first.
    #[test]
    fn an_inactive_zero_never_outranks_an_active_limit() {
        let body = serde_json::json!({ "limits": [
            { "kind": "weekly_opus", "percent": 0, "severity": "normal", "is_active": false },
            { "kind": "session", "percent": 12, "severity": "normal",
              "resets_at": "2026-09-08T08:30:00Z", "is_active": true },
        ]});
        assert_eq!(worst_limit(&body).unwrap().kind, "session");
    }

    /// Nothing active yet is still worth reading — otherwise the first 79% of a
    /// window reports nothing at all.
    #[test]
    fn falls_back_to_the_highest_when_none_is_flagged_active() {
        let body = serde_json::json!({ "limits": [
            { "kind": "session", "percent": 4, "severity": "normal", "is_active": false },
            { "kind": "weekly_all", "percent": 41, "severity": "normal", "is_active": false },
        ]});
        let s = worst_limit(&body).unwrap();
        assert_eq!(s.kind, "weekly_all");
        assert!(!s.warn, "41% is not worth interrupting anyone for");
    }

    /// This endpoint is undocumented. If its shape changes the app must lose a
    /// warning, not a working DM.
    #[test]
    fn an_unrecognised_payload_is_no_information_not_a_failure() {
        assert!(worst_limit(&serde_json::json!({})).is_none());
        assert!(worst_limit(&serde_json::json!({ "limits": "not an array" })).is_none());
        assert!(worst_limit(&serde_json::json!({ "limits": [{ "kind": "session" }] })).is_none());
    }

    /// The thresholds, as specified: 90% of the 5-hour session window, 95% of a
    /// weekly one. Boundary values included — "at 90%" means fall back.
    #[test]
    fn falls_back_at_ninety_percent_of_a_session_and_ninety_five_of_a_week() {
        let limit = |kind: &str, percent: f64| {
            let body = serde_json::json!({ "limits": [
                { "kind": kind, "percent": percent, "severity": "normal", "is_active": true }
            ]});
            worst_limit(&body).unwrap().should_fall_back
        };
        assert!(!limit("session", 89.9));
        assert!(limit("session", 90.0), "90% of the session window is the line");
        assert!(!limit("weekly_all", 94.0), "the weekly window runs closer to the edge");
        assert!(limit("weekly_all", 95.0));
        // An unfamiliar window is treated as a long one, so a new limit kind can
        // never make the app bail out of Claude earlier than asked.
        assert!(!limit("some_future_window", 94.0));
    }

    /// The number shown must be the one that CHANGES behaviour. A 91% session
    /// window is the reason turns are moving; a 94% weekly is the bigger number
    /// and explains nothing.
    #[test]
    fn a_tripped_limit_outranks_a_higher_one_that_has_not_tripped() {
        let body = serde_json::json!({ "limits": [
            { "kind": "weekly_all", "percent": 94, "severity": "warning", "is_active": true },
            { "kind": "session", "percent": 91, "severity": "warning", "is_active": true },
        ]});
        let s = worst_limit(&body).unwrap();
        assert_eq!(s.kind, "session");
        assert!(s.should_fall_back);
    }

    /// A severity nobody has seen before must not read as "fine" at 95%.
    #[test]
    fn a_high_percentage_warns_even_under_an_unknown_severity() {
        let body = serde_json::json!({ "limits": [
            { "kind": "weekly_all", "percent": 95, "severity": "some_future_word", "is_active": true }
        ]});
        assert!(worst_limit(&body).unwrap().warn);
    }
}
