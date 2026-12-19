use crate::state::AppState;
use crate::x402::constant_time_eq;
use alloy_primitives::keccak256;
use axum::Json;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tracing::warn;

pub const TURNSTILE_COOKIE_NAME: &str = "sc_ts";
const DEFAULT_TURNSTILE_VERIFY_URL: &str =
    "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const DEFAULT_SESSION_TTL_SECS: u64 = 1800;

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
pub struct TurnstileService {
    http: Client,
    secret_key: Option<String>,
    session_key: [u8; 32],
    verify_url: String,
    ttl_secs: u64,
    secure_cookie: bool,
}

#[derive(Debug, Deserialize)]
pub struct TurnstileVerifyRequest {
    pub token: String,
}

#[derive(Debug, Serialize)]
pub struct TurnstileVerifyResponse {
    pub verified: bool,
    pub enabled: bool,
    pub token: Option<String>,
    pub expires_at: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct CloudflareVerifyResponse {
    success: bool,
    #[serde(rename = "error-codes", default)]
    error_codes: Vec<String>,
}

impl TurnstileService {
    pub fn from_env(site_url: &str) -> Self {
        let secret_key = std::env::var("TURNSTILE_SECRET_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let session_seed = std::env::var("TURNSTILE_SESSION_SECRET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| secret_key.clone())
            .unwrap_or_else(|| "stockchain-local-turnstile-disabled".to_string());

        let session_key: [u8; 32] = keccak256(format!("stockchain:ts:v1:{session_seed}").as_bytes()).0;

        let ttl_secs = std::env::var("TURNSTILE_TTL_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| (60..=86_400).contains(&v))
            .unwrap_or(DEFAULT_SESSION_TTL_SECS);

        let verify_url = std::env::var("TURNSTILE_VERIFY_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_TURNSTILE_VERIFY_URL.to_string());

        let secure_cookie = site_url.starts_with("https://");

        let http = Client::builder()
            .timeout(Duration::from_secs(6))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            http,
            secret_key,
            session_key,
            verify_url,
            ttl_secs,
            secure_cookie,
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.secret_key.is_some()
    }

    pub fn ttl_secs(&self) -> u64 {
        self.ttl_secs
    }

    fn sign_payload(&self, payload: &str) -> String {
        let mut buf = Vec::with_capacity(32 + 1 + payload.len());
        buf.extend_from_slice(&self.session_key);
        buf.push(b'|');
        buf.extend_from_slice(payload.as_bytes());
        hex::encode(keccak256(&buf).as_slice())
    }

    pub fn issue_session(&self) -> (String, u64) {
        let now = now_unix_secs();
        let exp = now.saturating_add(self.ttl_secs);
        let seq = NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nonce_hash = keccak256(format!("{now}:{seq}:{:?}", std::process::id()).as_bytes());
        let nonce = hex::encode(&nonce_hash.as_slice()[..8]);
        let payload = format!("{exp}.{nonce}");
        let sig = self.sign_payload(&payload);
        (format!("{payload}.{sig}"), exp)
    }

    pub fn validate_session(&self, token: &str) -> bool {
        self.validate_session_at(token, now_unix_secs())
    }

    fn validate_session_at(&self, token: &str, now_secs: u64) -> bool {
        let mut parts = token.trim().split('.');
        let (Some(exp_str), Some(nonce), Some(sig), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return false;
        };
        if nonce.is_empty() || nonce.len() > 32 || sig.len() != 64 {
            return false;
        }
        let Ok(exp) = exp_str.parse::<u64>() else {
            return false;
        };
        if exp <= now_secs {
            return false;
        }
        let expected = self.sign_payload(&format!("{exp_str}.{nonce}"));
        constant_time_eq(sig, &expected)
    }

    pub async fn verify_turnstile_token(
        &self,
        token: &str,
        remote_ip: Option<&str>,
    ) -> Result<(), String> {
        let Some(secret) = self.secret_key.as_deref() else {
            return Ok(());
        };
        let cleaned = token.trim();
        if cleaned.is_empty() || cleaned.len() > 4096 {
            return Err("Missing or invalid Turnstile token".to_string());
        }

        let mut form = vec![("secret", secret), ("response", cleaned)];
        if let Some(ip) = remote_ip.filter(|s| !s.trim().is_empty()) {
            form.push(("remoteip", ip));
        }

        let resp = self
            .http
            .post(&self.verify_url)
            .form(&form)
            .send()
            .await
            .map_err(|err| {
                warn!(%err, "Cloudflare Turnstile verification request failed");
                "Human verification service temporarily unavailable".to_string()
            })?;

        if !resp.status().is_success() {
            warn!(status = %resp.status(), "Cloudflare Turnstile returned non-200 status");
            return Err("Human verification service returned an error".to_string());
        }

        let body: CloudflareVerifyResponse = resp.json().await.map_err(|err| {
            warn!(%err, "Failed to parse Cloudflare Turnstile response");
            "Invalid verification response".to_string()
        })?;

        if body.success {
            metrics::counter!("stockchain_turnstile_verifications_total", "result" => "ok")
                .increment(1);
            Ok(())
        } else {
            metrics::counter!("stockchain_turnstile_verifications_total", "result" => "failed")
                .increment(1);
            warn!(codes = ?body.error_codes, "Cloudflare Turnstile verification rejected");
            Err("Human verification challenge failed or expired".to_string())
        }
    }

    pub fn build_set_cookie(&self, session_token: &str) -> Option<HeaderValue> {
        let secure = if self.secure_cookie { "; Secure" } else { "" };
        let value = format!(
            "{TURNSTILE_COOKIE_NAME}={session_token}; Path=/; HttpOnly; SameSite=Lax{secure}; Max-Age={}",
            self.ttl_secs
        );
        HeaderValue::from_str(&value).ok()
    }
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    for raw in headers.get_all(header::COOKIE).iter() {
        let Ok(cookie_str) = raw.to_str() else {
            continue;
        };
        for pair in cookie_str.split(';') {
            let trimmed = pair.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim() == name {
                    let val = v.trim();
                    if !val.is_empty() {
                        return Some(val);
                    }
                }
            }
        }
    }
    None
}

fn extract_remote_ip(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            headers
                .get("x-forwarded-for")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split(',').next())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
}

pub async fn verify_turnstile_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TurnstileVerifyRequest>,
) -> Response {
    if !state.turnstile.is_enabled() {
        return (
            StatusCode::OK,
            Json(TurnstileVerifyResponse {
                verified: true,
                enabled: false,
                token: None,
                expires_at: None,
            }),
        )
            .into_response();
    }

    let remote_ip = extract_remote_ip(&headers);
    if let Err(message) = state
        .turnstile
        .verify_turnstile_token(&req.token, remote_ip)
        .await
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": message,
                "code": "turnstile_failed"
            })),
        )
            .into_response();
    }

    let (session_token, expires_at) = state.turnstile.issue_session();
    let mut resp = (
        StatusCode::OK,
        Json(TurnstileVerifyResponse {
            verified: true,
            enabled: true,
            token: Some(session_token.clone()),
            expires_at: Some(expires_at),
        }),
    )
        .into_response();

    if let Some(cookie) = state.turnstile.build_set_cookie(&session_token) {
        resp.headers_mut().append(header::SET_COOKIE, cookie);
    }
    resp
}

pub async fn require_turnstile_session(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    if !state.turnstile.is_enabled() {
        return next.run(req).await;
    }

    let headers = req.headers();

    // 1. Existing signed session token (cookie or header)
    let session_candidate = headers
        .get("x-turnstile-session")
        .and_then(|v| v.to_str().ok())
        .or_else(|| extract_cookie(headers, TURNSTILE_COOKIE_NAME));

    if let Some(token) = session_candidate {
        if state.turnstile.validate_session(token) {
            return next.run(req).await;
        }
    }

    // 2. One-shot fresh Turnstile challenge token in header (exchanged inline for a session cookie)
    if let Some(one_shot) = headers
        .get("x-turnstile-token")
        .and_then(|v| v.to_str().ok())
    {
        let remote_ip = extract_remote_ip(headers).map(str::to_string);
        if state
            .turnstile
            .verify_turnstile_token(one_shot, remote_ip.as_deref())
            .await
            .is_ok()
        {
            let (session_token, _) = state.turnstile.issue_session();
            let mut resp = next.run(req).await;
            if let Some(cookie) = state.turnstile.build_set_cookie(&session_token) {
                resp.headers_mut().append(header::SET_COOKIE, cookie);
            }
            return resp;
        }
    }

    metrics::counter!("stockchain_turnstile_verifications_total", "result" => "session_rejected")
        .increment(1);
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": "Human verification required to quote or build swaps",
            "code": "turnstile_required"
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_service() -> TurnstileService {
        TurnstileService {
            http: Client::new(),
            secret_key: Some("test-secret".to_string()),
            session_key: keccak256(b"test-session-key").0,
            verify_url: DEFAULT_TURNSTILE_VERIFY_URL.to_string(),
            ttl_secs: 600,
            secure_cookie: true,
        }
    }

    #[test]
    fn issues_and_validates_signed_session() {
        let svc = test_service();
        let (tok, exp) = svc.issue_session();
        assert!(svc.validate_session_at(&tok, exp - 1));
        assert!(!svc.validate_session_at(&tok, exp));
        assert!(!svc.validate_session_at(&format!("{tok}a"), exp - 1));

        let tampered = tok.replacen('.', ".x", 1);
        assert!(!svc.validate_session_at(&tampered, exp - 1));
    }

    #[test]
    fn parses_cookie_value() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            HeaderValue::from_static("foo=bar; sc_ts=abc.def.123; other=1"),
        );
        assert_eq!(extract_cookie(&headers, TURNSTILE_COOKIE_NAME), Some("abc.def.123"));
        assert_eq!(extract_cookie(&headers, "missing"), None);
    }
}
