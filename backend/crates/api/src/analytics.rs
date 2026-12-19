use crate::state::AppState;
use alloy_primitives::keccak256;
use axum::body::Body;
use axum::extract::{MatchedPath, Request, State};
use axum::http::HeaderMap;
use axum::middleware::Next;
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use chrono::{Datelike, Timelike, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tracing::{debug, warn};

const METADATA_TOKEN_URL: &str =
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const MAX_BUFFERED_EVENTS: usize = 2_000;
const DEFAULT_BATCH_SIZE: usize = 25;
const DEFAULT_FLUSH_INTERVAL_SECS: u64 = 10;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiAnalyticsEvent {
    pub ts: String,
    pub dt: String,
    pub hour: u32,
    pub service: String,
    pub method: String,
    pub route: String,
    pub status: u16,
    pub latency_ms: u64,
    pub caller_kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chain: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub referer_host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub utm_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub utm_medium: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub utm_campaign: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asn: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub as_org: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sec_fetch_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sec_fetch_dest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cf_bot_score: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_bot: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ua_family: Option<String>,
    pub client_hash: String,
}

#[derive(Clone)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

#[derive(Deserialize)]
struct MetadataTokenResponse {
    access_token: String,
    expires_in: u64,
}

struct EventBuffer {
    events: Vec<ApiAnalyticsEvent>,
    last_flush: Instant,
}

#[derive(Clone)]
pub struct AnalyticsPublisher {
    http: Client,
    topic: Option<String>,
    service_name: String,
    hash_salt: String,
    batch_size: usize,
    flush_interval: Duration,
    buffer: Arc<Mutex<EventBuffer>>,
    token_cache: Arc<Mutex<Option<CachedToken>>>,
}

impl AnalyticsPublisher {
    pub fn from_env(service_name: &str) -> Self {
        let topic = std::env::var("PUBSUB_TOPIC")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let batch_size = std::env::var("PUBSUB_BATCH_SIZE")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .map(|v| v.clamp(1, 500))
            .unwrap_or(DEFAULT_BATCH_SIZE);

        let flush_secs = std::env::var("PUBSUB_FLUSH_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map(|v| v.clamp(1, 300))
            .unwrap_or(DEFAULT_FLUSH_INTERVAL_SECS);

        let hash_salt = std::env::var("ANALYTICS_HASH_SALT")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                std::env::var("ORIGIN_SHARED_SECRET")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or_else(|| "stockchain-analytics-v1".to_string());

        let http = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            http,
            topic,
            service_name: service_name.to_string(),
            hash_salt,
            batch_size,
            flush_interval: Duration::from_secs(flush_secs),
            buffer: Arc::new(Mutex::new(EventBuffer {
                events: Vec::with_capacity(batch_size),
                last_flush: Instant::now(),
            })),
            token_cache: Arc::new(Mutex::new(None)),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.topic.is_some()
    }

    pub fn service_name(&self) -> &str {
        &self.service_name
    }

    pub async fn record(&self, event: ApiAnalyticsEvent) {
        if self.topic.is_none() {
            return;
        }
        let batch_to_send = {
            let mut guard = self.buffer.lock().await;
            if guard.events.len() >= MAX_BUFFERED_EVENTS {
                let drop_count = guard.events.len() - MAX_BUFFERED_EVENTS + 1;
                guard.events.drain(0..drop_count);
            }
            guard.events.push(event);
            if guard.events.len() >= self.batch_size
                || guard.last_flush.elapsed() >= self.flush_interval
            {
                guard.last_flush = Instant::now();
                Some(std::mem::take(&mut guard.events))
            } else {
                None
            }
        };

        if let Some(batch) = batch_to_send {
            let publisher = self.clone();
            tokio::spawn(async move {
                publisher.publish_batch(batch).await;
            });
        }
    }

    /// Synchronously drains and publishes all remaining buffered events (called on shutdown).
    pub async fn flush(&self) {
        if self.topic.is_none() {
            return;
        }
        let batch = {
            let mut guard = self.buffer.lock().await;
            if guard.events.is_empty() {
                return;
            }
            guard.last_flush = Instant::now();
            std::mem::take(&mut guard.events)
        };
        self.publish_batch(batch).await;
    }

    async fn access_token(&self) -> Option<String> {
        if let Ok(static_tok) = std::env::var("PUBSUB_ACCESS_TOKEN") {
            let trimmed = static_tok.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }

        {
            let guard = self.token_cache.lock().await;
            if let Some(cached) = guard.as_ref() {
                if Instant::now() < cached.expires_at {
                    return Some(cached.access_token.clone());
                }
            }
        }

        let resp = match self
            .http
            .get(METADATA_TOKEN_URL)
            .header("Metadata-Flavor", "Google")
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                warn!(status = %r.status(), "GCP metadata server rejected token request");
                return None;
            }
            Err(err) => {
                warn!(%err, "Failed to reach GCP metadata server for Pub/Sub token");
                return None;
            }
        };

        let parsed: MetadataTokenResponse = match resp.json().await {
            Ok(v) => v,
            Err(err) => {
                warn!(%err, "Failed to parse GCP metadata token response");
                return None;
            }
        };

        let ttl = parsed.expires_in.saturating_sub(60).max(30);
        let token = parsed.access_token;
        let mut guard = self.token_cache.lock().await;
        *guard = Some(CachedToken {
            access_token: token.clone(),
            expires_at: Instant::now() + Duration::from_secs(ttl),
        });
        Some(token)
    }

    async fn publish_batch(&self, batch: Vec<ApiAnalyticsEvent>) {
        let Some(topic) = self.topic.as_deref() else {
            return;
        };
        if batch.is_empty() {
            return;
        }
        let Some(token) = self.access_token().await else {
            return;
        };

        let mut messages = Vec::with_capacity(batch.len());
        for event in &batch {
            let Ok(encoded_json) = serde_json::to_vec(event) else {
                continue;
            };
            messages.push(json!({
                "data": BASE64_STANDARD.encode(encoded_json),
                "attributes": {
                    "service": event.service,
                    "dt": event.dt,
                    "caller_kind": event.caller_kind,
                }
            }));
        }
        if messages.is_empty() {
            return;
        }

        let url = format!("https://pubsub.googleapis.com/v1/{topic}:publish");
        match self
            .http
            .post(&url)
            .bearer_auth(&token)
            .json(&json!({ "messages": messages }))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                debug!(count = messages.len(), "Published API analytics batch to Pub/Sub");
            }
            Ok(resp) => {
                warn!(
                    status = %resp.status(),
                    count = messages.len(),
                    "Pub/Sub publish returned non-200 status"
                );
            }
            Err(err) => {
                warn!(%err, count = messages.len(), "Pub/Sub publish failed");
            }
        }
    }

    fn hash_client(&self, day: &str, ip: &str, ua: &str) -> String {
        let ua_prefix: String = ua.chars().take(64).collect();
        let digest = keccak256(format!("{}|{day}|{ip}|{ua_prefix}", self.hash_salt).as_bytes());
        hex::encode(&digest.as_slice()[..8])
    }
}

pub async fn analytics_middleware(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    if !state.analytics.is_enabled() {
        return next.run(req).await;
    }

    let path = req.uri().path().to_string();
    if path == "/livez" || path == "/readyz" {
        return next.run(req).await;
    }

    let method = req.method().as_str().to_string();
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|mp| mp.as_str().to_string())
        .unwrap_or_else(|| path.clone());
    let query = req.uri().query().unwrap_or("").to_string();
    let headers = req.headers().clone();

    let started = Instant::now();
    let response = next.run(req).await;
    let latency_ms = started.elapsed().as_millis() as u64;
    let status = response.status().as_u16();

    let now = Utc::now();
    let dt = format!("{:04}-{:02}-{:02}", now.year(), now.month(), now.day());
    let caller_kind = classify_caller(&route, &headers);
    let (ticker, chain) = extract_entity_tags(&path, &query);
    let country = extract_country(&headers);
    let referer_host = extract_referer_host(&headers);
    let utm_source = extract_clean_header(&headers, "x-visitor-utm-source", 48);
    let utm_medium = extract_clean_header(&headers, "x-visitor-utm-medium", 48);
    let utm_campaign = extract_clean_header(&headers, "x-visitor-utm-campaign", 48);
    let asn = headers
        .get("x-visitor-asn")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u32>().ok())
        .filter(|&n| n > 0);
    let as_org = extract_clean_header(&headers, "x-visitor-as-org", 64);
    let sec_fetch_mode = extract_clean_header(&headers, "x-visitor-sec-fetch-mode", 24)
        .or_else(|| extract_clean_header(&headers, "sec-fetch-mode", 24));
    let sec_fetch_dest = extract_clean_header(&headers, "x-visitor-sec-fetch-dest", 24)
        .or_else(|| extract_clean_header(&headers, "sec-fetch-dest", 24));
    let cf_bot_score = headers
        .get("x-visitor-bot-score")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u8>().ok())
        .filter(|&n| (1..=99).contains(&n));
    let verified_bot = headers
        .get("x-visitor-verified-bot")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        });
    let ip = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .or_else(|| {
            headers
                .get("x-forwarded-for")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split(',').next())
        })
        .unwrap_or("unknown")
        .trim();
    let ua = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let ua_family = Some(classify_ua_family(ua).to_string());
    let client_hash = state.analytics.hash_client(&dt, ip, ua);

    let event = ApiAnalyticsEvent {
        ts: now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        dt,
        hour: now.hour(),
        service: state.analytics.service_name().to_string(),
        method,
        route,
        status,
        latency_ms,
        caller_kind: caller_kind.to_string(),
        ticker,
        chain,
        country,
        referer_host,
        utm_source,
        utm_medium,
        utm_campaign,
        asn,
        as_org,
        sec_fetch_mode,
        sec_fetch_dest,
        cf_bot_score,
        verified_bot,
        ua_family,
        client_hash,
    };

    state.analytics.record(event).await;
    response
}

fn extract_country(headers: &HeaderMap) -> Option<String> {
    headers
        .get("x-visitor-country")
        .or_else(|| headers.get("cf-ipcountry"))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_uppercase())
        .filter(|s| s.len() == 2 && s != "XX")
}

fn extract_clean_header(headers: &HeaderMap, name: &str, max_len: usize) -> Option<String> {
    let raw = headers.get(name)?.to_str().ok()?;
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(max_len)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn extract_referer_host(headers: &HeaderMap) -> Option<String> {
    if let Some(host) = extract_clean_header(headers, "x-visitor-referer-host", 80) {
        return Some(host.to_ascii_lowercase());
    }
    let raw = headers.get("referer")?.to_str().ok()?.trim();
    let without_scheme = raw
        .strip_prefix("https://")
        .or_else(|| raw.strip_prefix("http://"))?;
    let host = without_scheme
        .split('/')
        .next()?
        .split('?')
        .next()?
        .split(':')
        .next()?
        .trim()
        .to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    if host.is_empty() || host.len() > 80 || host == "stocks.0nchain.dev" {
        None
    } else {
        Some(host.to_string())
    }
}

fn classify_ua_family(ua: &str) -> &'static str {
    if ua.trim().is_empty() {
        return "empty";
    }
    if is_crawler_user_agent(ua) {
        return "bot";
    }
    let lower = ua.to_ascii_lowercase();
    if lower.contains("curl/") {
        "curl"
    } else if lower.contains("python") || lower.contains("httpx") || lower.contains("aiohttp") {
        "python"
    } else if lower.contains("go-http-client") {
        "go"
    } else if lower.contains("node") || lower.contains("undici") || lower.contains("axios") {
        "node"
    } else if lower.contains("edg/") {
        "edge"
    } else if lower.contains("chrome/") || lower.contains("crios/") {
        "chrome"
    } else if lower.contains("firefox/") || lower.contains("fxios/") {
        "firefox"
    } else if lower.contains("safari/") {
        "safari"
    } else {
        "other"
    }
}

fn is_crawler_user_agent(ua: &str) -> bool {
    let lower = ua.to_ascii_lowercase();
    const PATTERNS: &[&str] = &[
        "bot",
        "crawler",
        "spider",
        "slurp",
        "anthropic-ai",
        "chatgpt-user",
        "oai-searchbot",
        "perplexity",
        "bytespider",
        "facebookexternalhit",
        "whatsapp",
        "headlesschrome",
        "lighthouse",
        "ahrefs",
        "semrush",
        "mj12",
        "petalbot",
        "uptime",
        "monitoring",
    ];
    PATTERNS.iter().any(|pat| lower.contains(pat))
}

fn classify_caller(route: &str, headers: &HeaderMap) -> &'static str {
    if route == "/mcp" || headers.contains_key("mcp-session-id") {
        return "mcp";
    }
    if route.starts_with("/api/v1/agent/")
        || headers.contains_key("payment-signature")
        || headers.contains_key("x-payment")
    {
        return "x402_agent";
    }
    let ua = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if let Some(kind) = headers
        .get("x-stockchain-caller")
        .and_then(|v| v.to_str().ok())
    {
        return match kind {
            "web_ssr" => {
                if is_crawler_user_agent(ua) {
                    "web_ssr_bot"
                } else {
                    "web_ssr"
                }
            }
            "web_browser" => "web_browser",
            _ => "direct_api",
        };
    }
    if headers.contains_key("origin") || headers.contains_key("referer") {
        return "web_browser";
    }
    "direct_api"
}

fn extract_entity_tags(path: &str, query: &str) -> (Option<String>, Option<String>) {
    let mut ticker: Option<String> = None;
    let mut chain: Option<String> = None;

    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() >= 4 && segments[0] == "api" && segments[1] == "v1" {
        match segments[2] {
            "stocks" => {
                let candidate = segments[3].trim().to_uppercase();
                if !candidate.is_empty() && candidate.len() <= 24 {
                    ticker = Some(candidate);
                }
            }
            "chains" => {
                let candidate = segments[3].trim().to_lowercase();
                if !candidate.is_empty() && candidate.len() <= 24 {
                    chain = Some(candidate);
                }
            }
            _ => {}
        }
    }

    for pair in query.split('&') {
        let Some((k, v)) = pair.split_once('=') else {
            continue;
        };
        let v = v.trim();
        if v.is_empty() || v.len() > 32 {
            continue;
        }
        match k {
            "ticker" if ticker.is_none() => ticker = Some(v.to_uppercase()),
            "chain" if chain.is_none() => chain = Some(v.to_lowercase()),
            _ => {}
        }
    }

    (ticker, chain)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn extracts_ticker_and_chain_from_path_and_query() {
        assert_eq!(
            extract_entity_tags("/api/v1/stocks/nvda/history", ""),
            (Some("NVDA".into()), None)
        );
        assert_eq!(
            extract_entity_tags("/api/v1/chains/base", ""),
            (None, Some("base".into()))
        );
        assert_eq!(
            extract_entity_tags("/api/v1/stocks", "chain=solana&ticker=tsla"),
            (Some("TSLA".into()), Some("solana".into()))
        );
    }

    #[test]
    fn classifies_callers_accurately() {
        let mut h = HeaderMap::new();
        assert_eq!(classify_caller("/mcp", &h), "mcp");
        assert_eq!(classify_caller("/api/v1/agent/screener", &h), "x402_agent");
        assert_eq!(classify_caller("/api/v1/stocks", &h), "direct_api");
        h.insert("x-stockchain-caller", HeaderValue::from_static("web_ssr"));
        h.insert(
            "user-agent",
            HeaderValue::from_static("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0"),
        );
        assert_eq!(classify_caller("/api/v1/stocks", &h), "web_ssr");

        h.insert(
            "user-agent",
            HeaderValue::from_static("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"),
        );
        assert_eq!(classify_caller("/api/v1/stocks", &h), "web_ssr_bot");

        h.insert("user-agent", HeaderValue::from_static("ClaudeBot/1.0"));
        assert_eq!(classify_caller("/api/v1/stocks", &h), "web_ssr_bot");

        h.insert("user-agent", HeaderValue::from_static("ChatGPT-User/1.0"));
        assert_eq!(classify_caller("/api/v1/stocks", &h), "web_ssr_bot");
    }

    #[test]
    fn extracts_country_preferring_visitor_header() {
        let mut h = HeaderMap::new();
        assert_eq!(extract_country(&h), None);

        h.insert("cf-ipcountry", HeaderValue::from_static("us"));
        assert_eq!(extract_country(&h), Some("US".into()));

        h.insert("x-visitor-country", HeaderValue::from_static("fr"));
        assert_eq!(extract_country(&h), Some("FR".into()));

        h.insert("x-visitor-country", HeaderValue::from_static("XX"));
        assert_eq!(extract_country(&h), None);

        h.insert("x-visitor-country", HeaderValue::from_static("invalid"));
        assert_eq!(extract_country(&h), None);
    }

    #[test]
    fn extracts_referer_host_and_ua_family() {
        let mut h = HeaderMap::new();
        h.insert("referer", HeaderValue::from_static("https://www.google.com/search?q=nvda"));
        assert_eq!(extract_referer_host(&h), Some("google.com".into()));

        h.insert("referer", HeaderValue::from_static("https://stocks.0nchain.dev/stocks/NVDA"));
        assert_eq!(extract_referer_host(&h), None);

        h.insert("x-visitor-referer-host", HeaderValue::from_static("t.co"));
        assert_eq!(extract_referer_host(&h), Some("t.co".into()));

        assert_eq!(classify_ua_family(""), "empty");
        assert_eq!(classify_ua_family("Googlebot/2.1"), "bot");
        assert_eq!(classify_ua_family("curl/8.7.1"), "curl");
        assert_eq!(classify_ua_family("Mozilla/5.0 Chrome/131.0 Safari/537.36"), "chrome");
        assert_eq!(classify_ua_family("Mozilla/5.0 Safari/605.1.15"), "safari");
        assert_eq!(classify_ua_family("Mozilla/5.0 Edg/131.0"), "edge");
        assert_eq!(classify_ua_family("Mozilla/5.0 Firefox/133.0"), "firefox");
    }
}
