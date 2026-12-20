#!/usr/bin/env python3
"""Build a local DuckDB-powered HTML usage analytics dashboard from GCS JSONL logs.

Examples:
  # Build from an already-downloaded directory of JSONL files
  python3 scripts/analytics/dashboard.py --data-dir ./scripts/analytics/data

  # Sync new date partitions from GCS, materialize DuckDB, and build HTML
  ANALYTICS_BUCKET=your-analytics-bucket GCP_PROJECT=your-project \
    python3 scripts/analytics/dashboard.py --sync --duckdb-out ./scripts/analytics/out/analytics.duckdb

  # Build and serve locally on http://127.0.0.1:8787
  python3 scripts/analytics/dashboard.py --data-dir ./scripts/analytics/data --serve 8787
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


DEFAULT_DATA_DIR = Path("scripts/analytics/data")
DEFAULT_OUT_HTML = Path("scripts/analytics/out/index.html")


def detect_cloudsdk_env() -> dict[str, str]:
    env = os.environ.copy()
    if "CLOUDSDK_PYTHON" not in env:
        for candidate in ("/usr/local/bin/python3.12", "/opt/homebrew/bin/python3.12", "/usr/local/bin/python3.11"):
            if os.path.exists(candidate):
                env["CLOUDSDK_PYTHON"] = candidate
                break
    return env


def sync_from_gcs(
    bucket: str,
    data_dir: Path,
    prefix: str = "api_events",
    project: str | None = None,
    account: str | None = None,
    refresh_recent: int = 2,
) -> None:
    if not bucket:
        raise SystemExit("--sync requires --bucket or ANALYTICS_BUCKET env var")
    gcloud = shutil.which("gcloud")
    if not gcloud:
        raise SystemExit("gcloud CLI not found in PATH")

    data_dir.mkdir(parents=True, exist_ok=True)
    env = detect_cloudsdk_env()
    extra_flags: list[str] = []
    if project:
        extra_flags.append(f"--project={project}")
    if account:
        extra_flags.append(f"--account={account}")

    base_uri = f"gs://{bucket.removeprefix('gs://').strip('/')}/{prefix.strip('/')}/"
    ls_cmd = [gcloud, "storage", "ls", base_uri, *extra_flags]
    print(f"Listing partitions: {base_uri}", file=sys.stderr)
    out = subprocess.check_output(ls_cmd, env=env, text=True)

    date_uris = [
        line.strip().rstrip("/")
        for line in out.splitlines()
        if line.strip().endswith("/") and line.strip().rstrip("/").split("/")[-1][:4].isdigit()
    ]
    date_uris.sort()
    if not date_uris:
        print("No date-partitioned folders found.", file=sys.stderr)
        return

    recent_set = set(date_uris[-refresh_recent:]) if refresh_recent > 0 else set()
    to_copy = []
    for uri in date_uris:
        day = uri.split("/")[-1]
        local_day = data_dir / day
        if uri in recent_set or not local_day.exists() or not any(local_day.glob("*.jsonl")):
            to_copy.append(uri)

    if not to_copy:
        print("All partitions already synced locally.", file=sys.stderr)
        return

    print(f"Syncing {len(to_copy)} partition(s): {to_copy[0].split('/')[-1]} .. {to_copy[-1].split('/')[-1]}", file=sys.stderr)
    cp_cmd = [gcloud, "storage", "cp", "-r", *to_copy, str(data_dir) + "/", *extra_flags, "--quiet"]
    subprocess.check_call(cp_cmd, env=env)


def run_duckdb_json(duckdb_bin: str, db_path: str, sql: str) -> list[dict]:
    res = subprocess.run(
        [duckdb_bin, db_path, "-json", "-c", sql],
        check=True,
        capture_output=True,
        text=True,
    )
    text = res.stdout.strip()
    if not text:
        return []
    return json.loads(text)


def load_events_into_duckdb(duckdb_bin: str, data_dir: Path, db_path: str, extra_dirs: list[Path]) -> dict:
    # Gather all JSONL files while avoiding duplicate Dec-13 overlap if legacy flat files exist
    search_roots = [data_dir, *extra_dirs]
    jsonl_files: list[Path] = []
    for root in search_roots:
        if root.exists():
            jsonl_files.extend(sorted(root.rglob("*.jsonl")))

    if not jsonl_files:
        raise SystemExit(f"No .jsonl files found in {[str(r) for r in search_roots]}")

    # Write a DuckDB SQL list literal of file paths
    # Deduplicating at row level in SQL handles any overlapping exports cleanly.
    file_list_sql = "[" + ",".join("'" + str(p).replace("'", "''") + "'" for p in jsonl_files) + "]"

    raw_ddl = f"""
    CREATE OR REPLACE TABLE raw_events AS
    SELECT * FROM read_json_auto({file_list_sql}, union_by_name=true, ignore_errors=true);
    """
    subprocess.run([duckdb_bin, db_path, "-c", raw_ddl], check=True)

    cols_info = run_duckdb_json(duckdb_bin, db_path, "PRAGMA table_info('raw_events');")
    present_cols = {row["name"] for row in cols_info}

    def opt_str(name: str) -> str:
        return f"CAST({name} AS VARCHAR)" if name in present_cols else "CAST(NULL AS VARCHAR)"

    def opt_bool(name: str) -> str:
        return f"COALESCE(CAST({name} AS BOOLEAN), false)" if name in present_cols else "false"

    def opt_int(name: str) -> str:
        return f"TRY_CAST({name} AS BIGINT)" if name in present_cols else "CAST(NULL AS BIGINT)"

    events_ddl = f"""
    CREATE OR REPLACE TABLE events AS
    SELECT
        CAST(ts AS VARCHAR) AS ts,
        CAST(dt AS VARCHAR) AS dt,
        CAST(hour AS INTEGER) AS hour,
        CAST(service AS VARCHAR) AS service,
        CAST(method AS VARCHAR) AS method,
        CAST(route AS VARCHAR) AS route,
        CAST(status AS INTEGER) AS status,
        CAST(latency_ms AS BIGINT) AS latency_ms,
        CAST(caller_kind AS VARCHAR) AS caller_kind,
        CAST(client_hash AS VARCHAR) AS client_hash,
        NULLIF(TRIM({opt_str('ticker')}), '') AS ticker,
        NULLIF(TRIM({opt_str('chain')}), '') AS chain,
        NULLIF(UPPER(TRIM({opt_str('country')})), '') AS country,
        NULLIF(LOWER(TRIM({opt_str('referer_host')})), '') AS referer_host,
        NULLIF(LOWER(TRIM({opt_str('utm_source')})), '') AS utm_source,
        NULLIF(LOWER(TRIM({opt_str('utm_medium')})), '') AS utm_medium,
        NULLIF(LOWER(TRIM({opt_str('utm_campaign')})), '') AS utm_campaign,
        {opt_int('asn')} AS asn,
        NULLIF(TRIM({opt_str('as_org')}), '') AS as_org,
        NULLIF(LOWER(TRIM({opt_str('sec_fetch_mode')})), '') AS sec_fetch_mode,
        NULLIF(LOWER(TRIM({opt_str('sec_fetch_dest')})), '') AS sec_fetch_dest,
        {opt_int('cf_bot_score')} AS cf_bot_score,
        {opt_bool('verified_bot')} AS verified_bot,
        NULLIF(LOWER(TRIM({opt_str('ua_family')})), '') AS ua_family,
        {opt_bool('x402_paid')} AS x402_paid,
        NULLIF(TRIM({opt_str('payment_rail')}), '') AS payment_rail,
        NULLIF(TRIM({opt_str('mcp_tool')}), '') AS mcp_tool
    FROM raw_events
    WHERE ts IS NOT NULL AND dt IS NOT NULL
    QUALIFY ROW_NUMBER() OVER (
        PARTITION BY ts, route, client_hash, latency_ms, status,
                     COALESCE({opt_str('ticker')}, ''), COALESCE({opt_str('chain')}, '')
        ORDER BY ts
    ) = 1;
    DROP TABLE raw_events;
    """
    subprocess.run([duckdb_bin, db_path, "-c", events_ddl], check=True)

    meta = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT
            COUNT(*)::BIGINT AS total_events,
            MIN(dt) AS min_dt,
            MAX(dt) AS max_dt,
            COUNT(*) FILTER (WHERE country IS NOT NULL)::BIGINT AS with_country,
            COUNT(*) FILTER (WHERE x402_paid)::BIGINT AS paid_x402
        FROM events;
        """,
    )[0]
    meta["file_count"] = len(jsonl_files)
    meta["present_columns"] = sorted(present_cols)
    return meta


def query_dashboard_payload(duckdb_bin: str, db_path: str, meta: dict) -> dict:
    # Compact cube grouped by (dt, caller_kind) for instant client-side filtering
    daily_caller = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT
            dt,
            caller_kind,
            COUNT(*)::BIGINT AS requests,
            COUNT(DISTINCT client_hash)::BIGINT AS uniques,
            COUNT(*) FILTER (WHERE status >= 500)::BIGINT AS err_5xx,
            COUNT(*) FILTER (WHERE status = 402)::BIGINT AS probe_402,
            COUNT(*) FILTER (WHERE x402_paid)::BIGINT AS paid_x402,
            CAST(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms) AS BIGINT) AS p50_ms,
            CAST(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms) AS BIGINT) AS p95_ms
        FROM events
        GROUP BY dt, caller_kind
        ORDER BY dt, caller_kind;
        """,
    )

    daily_route = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT
            dt,
            caller_kind,
            route,
            COUNT(*)::BIGINT AS requests,
            COUNT(*) FILTER (WHERE status < 400)::BIGINT AS ok_cnt,
            COUNT(*) FILTER (WHERE status = 402)::BIGINT AS cnt_402,
            COUNT(*) FILTER (WHERE status >= 400 AND status < 500 AND status != 402)::BIGINT AS cnt_4xx,
            COUNT(*) FILTER (WHERE status >= 500)::BIGINT AS cnt_5xx,
            CAST(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms) AS BIGINT) AS p50_ms,
            CAST(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms) AS BIGINT) AS p95_ms,
            MAX(latency_ms)::BIGINT AS max_ms
        FROM events
        GROUP BY dt, caller_kind, route
        ORDER BY dt, requests DESC;
        """,
    )

    daily_ticker = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT dt, caller_kind, ticker, COUNT(*)::BIGINT AS requests
        FROM events
        WHERE ticker IS NOT NULL
        GROUP BY dt, caller_kind, ticker
        ORDER BY requests DESC;
        """,
    )

    daily_chain = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT dt, caller_kind, chain, COUNT(*)::BIGINT AS requests
        FROM events
        WHERE chain IS NOT NULL
        GROUP BY dt, caller_kind, chain
        ORDER BY requests DESC;
        """,
    )

    daily_country = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT dt, caller_kind, country, COUNT(*)::BIGINT AS requests,
               COUNT(DISTINCT client_hash)::BIGINT AS uniques
        FROM events
        WHERE country IS NOT NULL
        GROUP BY dt, caller_kind, country
        ORDER BY requests DESC;
        """,
    )

    daily_referer = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT dt, caller_kind, referer_host, COUNT(*)::BIGINT AS requests
        FROM events
        WHERE referer_host IS NOT NULL
        GROUP BY dt, caller_kind, referer_host
        ORDER BY requests DESC;
        """,
    )

    daily_asn = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT
            dt,
            caller_kind,
            CONCAT('AS', COALESCE(CAST(asn AS VARCHAR), '?'), ' ', COALESCE(as_org, 'Unknown')) AS network,
            REGEXP_MATCHES(LOWER(COALESCE(as_org, '')),
                'amazon|aws|google cloud|google llc|microsoft|azure|oracle|digitalocean|hetzner|ovh|linode|akamai|vultr|cloudflare|alibaba|tencent|bytedance|contabo|scaleway|choopa|fastly|fly\\.io|render|vercel|railway'
            ) AS is_cloud,
            COUNT(*)::BIGINT AS requests
        FROM events
        WHERE asn IS NOT NULL OR as_org IS NOT NULL
        GROUP BY dt, caller_kind, asn, as_org
        ORDER BY requests DESC;
        """,
    )

    daily_signals = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT
            dt,
            caller_kind,
            COALESCE(ua_family, 'unknown') AS ua_family,
            COALESCE(sec_fetch_mode, 'none') AS sec_fetch_mode,
            COALESCE(sec_fetch_dest, 'none') AS sec_fetch_dest,
            verified_bot,
            CASE
                WHEN cf_bot_score IS NULL THEN NULL
                WHEN cf_bot_score < 30 THEN 'likely_bot (<30)'
                WHEN cf_bot_score < 70 THEN 'uncertain (30-69)'
                ELSE 'likely_human (70+)'
            END AS bot_score_bucket,
            utm_source,
            COUNT(*)::BIGINT AS requests
        FROM events
        GROUP BY dt, caller_kind, ua_family, sec_fetch_mode, sec_fetch_dest, verified_bot, bot_score_bucket, utm_source
        ORDER BY requests DESC;
        """,
    )

    hourly = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT dt, hour, caller_kind, COUNT(*)::BIGINT AS requests
        FROM events
        GROUP BY dt, hour, caller_kind
        ORDER BY dt, hour;
        """,
    )

    top_clients = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        WITH ranked AS (
            SELECT
                dt,
                client_hash,
                caller_kind,
                COUNT(*)::BIGINT AS requests,
                LIST(DISTINCT route)[:4] AS sample_routes,
                ROW_NUMBER() OVER (PARTITION BY dt ORDER BY COUNT(*) DESC) AS rn
            FROM events
            GROUP BY dt, client_hash, caller_kind
        )
        SELECT dt, client_hash, caller_kind, requests, sample_routes
        FROM ranked
        WHERE rn <= 25
        ORDER BY dt DESC, requests DESC;
        """,
    )

    notable_events = run_duckdb_json(
        duckdb_bin,
        db_path,
        """
        SELECT ts, dt, caller_kind, client_hash, method, route, status, latency_ms, ticker, chain, country
        FROM events
        WHERE caller_kind IN ('mcp', 'x402_agent')
           OR route IN ('/api/v1/uniswap/quote', '/api/v1/uniswap/swap')
           OR status >= 500
           OR route LIKE '/.well-known/%'
           OR route = '/openapi.json'
        ORDER BY ts DESC
        LIMIT 250;
        """,
    )

    return {
        "meta": meta,
        "daily_caller": daily_caller,
        "daily_route": daily_route,
        "daily_ticker": daily_ticker,
        "daily_chain": daily_chain,
        "daily_country": daily_country,
        "daily_referer": daily_referer,
        "daily_asn": daily_asn,
        "daily_signals": daily_signals,
        "hourly": hourly,
        "top_clients": top_clients,
        "notable_events": notable_events,
    }


HTML_TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Stocks 0nchain · Local Usage Analytics (DuckDB)</title>
<style>
  :root {
    --bg: #0A0C10;
    --surface: #11151C;
    --surface-2: #171C26;
    --line: #232A36;
    --ink: #EEF2F7;
    --dim: #8D99AE;
    --muted: #5C677D;
    --accent: #38BDF8;
    --green: #34D399;
    --amber: #FBBF24;
    --rose: #FB7185;
    --violet: #A78BFA;
    --cyan: #22D3EE;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: var(--bg);
    color: var(--ink);
    font-size: 13px;
    line-height: 1.45;
  }
  .mono { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }
  .wrap { max-width: 1340px; margin: 0 auto; padding: 24px 20px 48px; }
  header {
    display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between;
    gap: 16px; border-bottom: 1px solid var(--line); padding-bottom: 16px; margin-bottom: 20px;
  }
  h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; font-weight: 650; }
  .subtitle { color: var(--dim); margin-top: 4px; font-size: 12px; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .controls label { color: var(--dim); font-size: 11px; margin-right: 4px; }
  input[type="date"], select, button {
    background: var(--surface); color: var(--ink); border: 1px solid var(--line);
    border-radius: 8px; padding: 6px 10px; font-size: 12px; font-family: inherit;
  }
  button { cursor: pointer; }
  button:hover, button.active { border-color: var(--accent); background: var(--surface-2); }
  .kpis {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 12px; margin-bottom: 16px;
  }
  .card {
    background: var(--surface); border: 1px solid var(--line); border-radius: 12px;
    padding: 14px 16px;
  }
  .kpi-label { color: var(--dim); font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
  .kpi-val { font-size: 24px; font-weight: 650; margin-top: 6px; letter-spacing: -0.02em; }
  .kpi-sub { color: var(--muted); font-size: 11px; margin-top: 2px; }
  .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 12px; }
  .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 12px; }
  @media (max-width: 980px) { .grid-2, .grid-3 { grid-template-columns: 1fr; } }
  .card h2 {
    margin: 0 0 10px; font-size: 13px; font-weight: 600; display: flex;
    align-items: center; justify-content: space-between; gap: 8px;
  }
  .card h2 span { color: var(--dim); font-size: 11px; font-weight: 400; }
  .legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11px; color: var(--dim); margin-bottom: 8px; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
  svg.chart { width: 100%; height: 220px; display: block; }
  .bars { display: flex; flex-direction: column; gap: 6px; max-height: 290px; overflow-y: auto; }
  .bar-row { display: grid; grid-template-columns: 110px 1fr 56px; align-items: center; gap: 8px; font-size: 12px; }
  .bar-row .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); }
  .bar-track { height: 8px; background: var(--surface-2); border-radius: 99px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 99px; background: var(--accent); }
  .bar-num { text-align: right; color: var(--dim); font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { text-align: left; color: var(--dim); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); font-size: 11px; }
  th.r, td.r { text-align: right; font-variant-numeric: tabular-nums; }
  td { padding: 6px 8px; border-bottom: 1px solid rgba(35,42,54,0.6); vertical-align: top; }
  tr:hover td { background: rgba(255,255,255,0.02); }
  .scroll-table { max-height: 330px; overflow-y: auto; }
  .badge {
    display: inline-block; padding: 1px 6px; border-radius: 99px; font-size: 10px;
    font-weight: 600; border: 1px solid transparent;
  }
  .ok { color: var(--green); background: rgba(52,211,153,0.1); border-color: rgba(52,211,153,0.25); }
  .warn { color: var(--amber); background: rgba(251,191,36,0.1); border-color: rgba(251,191,36,0.25); }
  .err { color: var(--rose); background: rgba(251,113,133,0.1); border-color: rgba(251,113,133,0.25); }
  .kind-pill { display: inline-block; padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 500; background: var(--surface-2); }
  .empty { color: var(--dim); font-size: 12px; padding: 18px 8px; text-align: center; background: var(--surface-2); border-radius: 8px; }
  pre {
    background: var(--bg); border: 1px solid var(--line); border-radius: 8px;
    padding: 10px 12px; overflow-x: auto; font-size: 11px; color: #A5F3FC; margin: 8px 0 0;
  }
  .heat { display: grid; gap: 2px; font-size: 10px; }
  .heat-cell { height: 14px; border-radius: 2px; }
  #tooltip {
    position: fixed; pointer-events: none; z-index: 50; display: none;
    background: #0D1117; border: 1px solid var(--line); border-radius: 8px;
    padding: 8px 10px; font-size: 11px; box-shadow: 0 8px 24px rgba(0,0,0,0.45);
    max-width: 260px;
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Stocks 0nchain · Local Usage Analytics</h1>
      <div class="subtitle" id="metaLine">Powered by DuckDB · Cloud Run origin events</div>
    </div>
    <div class="controls">
      <button type="button" data-preset="all" class="active">All</button>
      <button type="button" data-preset="postfix">Post-fix (Dec 14+)</button>
      <button type="button" data-preset="7d">Last 7d</button>
      <input type="date" id="startDate" />
      <span style="color:var(--muted)">→</span>
      <input type="date" id="endDate" />
      <select id="callerFilter">
        <option value="ALL">All callers</option>
        <option value="web_ssr">web_ssr</option>
        <option value="web_ssr_bot">web_ssr_bot</option>
        <option value="web_browser">web_browser</option>
        <option value="direct_api">direct_api</option>
        <option value="mcp">mcp</option>
        <option value="x402_agent">x402_agent</option>
        <option value="monitor">monitor</option>
      </select>
    </div>
  </header>

  <section class="kpis" id="kpis"></section>

  <div class="grid-2">
    <section class="card">
      <h2>Daily Requests <span>stacked by caller kind</span></h2>
      <div class="legend" id="reqLegend"></div>
      <svg class="chart" id="dailyReqChart"></svg>
    </section>
    <section class="card">
      <h2>Daily Unique Client Hashes <span>user-days, salted daily by (dt, ip, ua)</span></h2>
      <div class="legend">
        <span><i class="dot" style="background:var(--accent)"></i>web_ssr</span>
        <span><i class="dot" style="background:var(--muted)"></i>web_ssr_bot</span>
        <span><i class="dot" style="background:var(--green)"></i>browser + api + mcp</span>
      </div>
      <svg class="chart" id="dailyUniqChart"></svg>
    </section>
  </div>

  <div class="grid-3">
    <section class="card">
      <h2>Top Tickers <span id="tickerCount"></span></h2>
      <div class="bars" id="tickerBars"></div>
    </section>
    <section class="card">
      <h2>Top Chains <span id="chainCount"></span></h2>
      <div class="bars" id="chainBars"></div>
    </section>
    <section class="card">
      <h2>Countries <span id="countryCount"></span></h2>
      <div id="countryPanel"></div>
    </section>
  </div>

  <div class="grid-3">
    <section class="card">
      <h2>Top Referrers <span id="refererCount"></span></h2>
      <div id="refererPanel"></div>
    </section>
    <section class="card">
      <h2>Top Networks (ASN) <span id="asnCount"></span></h2>
      <div id="asnPanel"></div>
    </section>
    <section class="card">
      <h2>Client Signals <span id="signalCount"></span></h2>
      <div id="signalPanel"></div>
    </section>
  </div>

  <div class="grid-2">
    <section class="card">
      <h2>Routes & Latency <span id="routeCount"></span></h2>
      <div class="scroll-table">
        <table>
          <thead><tr><th>Route</th><th class="r">Hits</th><th class="r">p50</th><th class="r">p95</th><th class="r">Max</th><th class="r">402</th><th class="r">5xx</th></tr></thead>
          <tbody id="routeRows"></tbody>
        </table>
      </div>
    </section>
    <section class="card">
      <h2>Hourly Activity (UTC) <span>requests per hour</span></h2>
      <div id="heatmap"></div>
    </section>
  </div>

  <div class="grid-2">
    <section class="card">
      <h2>Top Clients (by day) <span>daily-salted client_hash</span></h2>
      <div class="scroll-table">
        <table>
          <thead><tr><th>Date</th><th>Client</th><th>Kind</th><th class="r">Hits</th><th>Top Routes</th></tr></thead>
          <tbody id="clientRows"></tbody>
        </table>
      </div>
    </section>
    <section class="card">
      <h2>Notable Events <span>MCP, x402, discovery, quotes, 5xx</span></h2>
      <div class="scroll-table">
        <table>
          <thead><tr><th>Time (UTC)</th><th>Kind</th><th>Method</th><th>Route</th><th class="r">Status</th><th class="r">ms</th></tr></thead>
          <tbody id="eventRows"></tbody>
        </table>
      </div>
    </section>
  </div>

  <section class="card">
    <h2>Ad-hoc DuckDB SQL <span>run against the materialized .duckdb file</span></h2>
    <pre class="mono">duckdb ./scripts/analytics/out/analytics.duckdb "
SELECT dt, caller_kind, COUNT(*) AS reqs, COUNT(DISTINCT client_hash) AS uniques
FROM events
GROUP BY 1, 2
ORDER BY 1 DESC, 3 DESC;
"</pre>
  </section>
</div>
<div id="tooltip"></div>

<script>
const DATA = __PAYLOAD_JSON__;
const KINDS = ['web_ssr', 'web_ssr_bot', 'web_browser', 'direct_api', 'mcp', 'x402_agent', 'monitor'];
const KIND_COLOR = {
  web_ssr: '#38BDF8',
  web_ssr_bot: '#4B5563',
  web_browser: '#34D399',
  direct_api: '#FBBF24',
  mcp: '#A78BFA',
  x402_agent: '#FB7185',
  monitor: '#64748B',
};

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tip = document.getElementById('tooltip');
let TIPS = [];
function showTip(e, idxOrHtml) {
  const html = typeof idxOrHtml === 'number' ? (TIPS[idxOrHtml] || '') : idxOrHtml;
  tip.innerHTML = html;
  tip.style.display = 'block';
  const x = Math.min(window.innerWidth - 280, e.clientX + 12);
  const y = Math.min(window.innerHeight - 160, e.clientY + 12);
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}
function addTip(html) { TIPS.push(html); return TIPS.length - 1; }
function hideTip() { tip.style.display = 'none'; }

document.getElementById('metaLine').textContent =
  `DuckDB local report · ${fmt(DATA.meta.total_events)} unique origin events · ${DATA.meta.min_dt} → ${DATA.meta.max_dt} · ${fmt(DATA.meta.file_count)} JSONL files`;

const startEl = document.getElementById('startDate');
const endEl = document.getElementById('endDate');
const callerEl = document.getElementById('callerFilter');
startEl.value = DATA.meta.min_dt;
endEl.value = DATA.meta.max_dt;

document.getElementById('reqLegend').innerHTML = KINDS.map(
  k => `<span><i class="dot" style="background:${KIND_COLOR[k]}"></i>${k}</span>`
).join('');

function matches(row) {
  if (row.dt < startEl.value || row.dt > endEl.value) return false;
  if (callerEl.value !== 'ALL' && row.caller_kind !== callerEl.value) return false;
  return true;
}

function getAllDays() {
  const days = new Set();
  for (const r of DATA.daily_caller) {
    if (r.dt >= startEl.value && r.dt <= endEl.value) days.add(r.dt);
  }
  return [...days].sort();
}

function render() {
  TIPS = [];
  const dc = DATA.daily_caller.filter(matches);
  const days = getAllDays();

  const totalReq = dc.reduce((s, r) => s + r.requests, 0);
  const ssrUniq = dc.filter(r => r.caller_kind === 'web_ssr').reduce((s, r) => s + r.uniques, 0);
  const botReq = dc.filter(r => r.caller_kind === 'web_ssr_bot').reduce((s, r) => s + r.requests, 0);
  const mcpReq = dc.filter(r => r.caller_kind === 'mcp').reduce((s, r) => s + r.requests, 0);
  const p402 = dc.reduce((s, r) => s + r.probe_402, 0);
  const paid = dc.reduce((s, r) => s + r.paid_x402, 0);
  const err5 = dc.reduce((s, r) => s + r.err_5xx, 0);
  const nonSsrUniq = dc.filter(r => !['web_ssr', 'web_ssr_bot', 'monitor'].includes(r.caller_kind)).reduce((s, r) => s + r.uniques, 0);
  const weightedP50 = totalReq ? Math.round(dc.reduce((s, r) => s + r.p50_ms * r.requests, 0) / totalReq) : 0;

  document.getElementById('kpis').innerHTML = [
    ['Origin Requests', fmt(totalReq), `${days.length} days · Cloud Run origin`],
    ['web_ssr User-Days', fmt(ssrUniq), `Non-SSR hashes: ${fmt(nonSsrUniq)}`],
    ['Bot Share', totalReq ? (100 * botReq / totalReq).toFixed(1) + '%' : '0%', `${fmt(botReq)} web_ssr_bot hits`],
    ['Weighted p50 Latency', `${fmt(weightedP50)} ms`, `5xx errors: ${fmt(err5)}`],
    ['MCP Requests', fmt(mcpReq), `Direct /mcp JSON-RPC`],
    ['x402 Paid / 402s', `${fmt(paid)} / ${fmt(p402)}`, paid > 0 ? 'Active revenue' : 'No paid calls yet'],
  ].map(([l, v, sub]) => `
    <div class="card">
      <div class="kpi-label">${l}</div>
      <div class="kpi-val">${v}</div>
      <div class="kpi-sub">${sub}</div>
    </div>
  `).join('');

  renderDailyReqChart(days, dc);
  renderDailyUniqChart(days, dc);
  renderBars('tickerBars', 'tickerCount', aggregateField(DATA.daily_ticker.filter(matches), 'ticker'), '#38BDF8', 20);
  renderBars('chainBars', 'chainCount', aggregateField(DATA.daily_chain.filter(matches), 'chain'), '#34D399', 15);
  renderCountries();
  renderReferers();
  renderAsns();
  renderSignals();
  renderRoutes();
  renderHeatmap(days);
  renderClients();
  renderEvents();
}

function aggregateField(rows, key) {
  const m = new Map();
  for (const r of rows) m.set(r[key], (m.get(r[key]) || 0) + r.requests);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function renderBars(elId, countId, entries, color, limit) {
  document.getElementById(countId).textContent = `${entries.length} unique`;
  const top = entries.slice(0, limit);
  if (!top.length) {
    document.getElementById(elId).innerHTML = '<div class="empty">No data in range</div>';
    return;
  }
  const max = top[0][1] || 1;
  document.getElementById(elId).innerHTML = top.map(([name, val]) => `
    <div class="bar-row">
      <div class="name mono" title="${esc(name)}">${esc(name)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${(100 * val / max).toFixed(1)}%;background:${color}"></div></div>
      <div class="bar-num">${fmt(val)}</div>
    </div>
  `).join('');
}

function renderCountries() {
  const rows = DATA.daily_country.filter(matches);
  const entries = aggregateField(rows, 'country');
  document.getElementById('countryCount').textContent = `${entries.length} unique`;
  const panel = document.getElementById('countryPanel');
  if (!entries.length) {
    panel.innerHTML = `<div class="empty">No <code class="mono">country</code> values in this range (live from 2026-12-19T10:55Z onward).</div>`;
    return;
  }
  panel.innerHTML = '<div class="bars" id="countryBarsInner"></div>';
  renderBars('countryBarsInner', 'countryCount', entries, '#A78BFA', 15);
}

function renderReferers() {
  const entries = aggregateField((DATA.daily_referer || []).filter(matches), 'referer_host');
  document.getElementById('refererCount').textContent = `${entries.length} unique`;
  const panel = document.getElementById('refererPanel');
  if (!entries.length) {
    panel.innerHTML = `<div class="empty">No external referrers logged in this range yet.</div>`;
    return;
  }
  panel.innerHTML = '<div class="bars" id="refererBarsInner"></div>';
  renderBars('refererBarsInner', 'refererCount', entries, '#FBBF24', 15);
}

function renderAsns() {
  const rows = (DATA.daily_asn || []).filter(matches);
  const m = new Map();
  let cloudHits = 0, totalHits = 0;
  for (const r of rows) {
    totalHits += r.requests;
    if (r.is_cloud) cloudHits += r.requests;
    const cur = m.get(r.network) || { v: 0, cloud: r.is_cloud };
    cur.v += r.requests;
    m.set(r.network, cur);
  }
  const entries = [...m.entries()].sort((a, b) => b[1].v - a[1].v);
  document.getElementById('asnCount').textContent = totalHits ? `${Math.round(100 * cloudHits / totalHits)}% cloud/DC` : '0 unique';
  const panel = document.getElementById('asnPanel');
  if (!entries.length) {
    panel.innerHTML = `<div class="empty">No ASN / network data in this range yet.</div>`;
    return;
  }
  const max = entries[0][1].v || 1;
  panel.innerHTML = '<div class="bars">' + entries.slice(0, 15).map(([name, info]) => `
    <div class="bar-row" style="grid-template-columns:1fr 68px 50px">
      <div class="name mono" title="${esc(name)}">${info.cloud ? '<span class="badge warn" style="margin-right:4px">DC</span>' : ''}${esc(name)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${(100 * info.v / max).toFixed(1)}%;background:${info.cloud ? '#FBBF24' : '#34D399'}"></div></div>
      <div class="bar-num">${fmt(info.v)}</div>
    </div>
  `).join('') + '</div>';
}

function renderSignals() {
  const rows = (DATA.daily_signals || []).filter(matches);
  const ua = aggregateField(rows, 'ua_family');
  const sfm = aggregateField(rows, 'sec_fetch_mode');
  const sfd = aggregateField(rows.filter(r => r.sec_fetch_dest && r.sec_fetch_dest !== 'none'), 'sec_fetch_dest');
  const botBucket = aggregateField(rows.filter(r => r.bot_score_bucket), 'bot_score_bucket');
  const utm = aggregateField(rows.filter(r => r.utm_source), 'utm_source');
  document.getElementById('signalCount').textContent = `${ua.length} UA`;
  const panel = document.getElementById('signalPanel');
  const section = (title, items, color) => items.length ? `
    <div style="font-size:10px;color:var(--dim);text-transform:uppercase;margin:6px 0 4px">${title}</div>
    ${items.slice(0, 5).map(([k, v]) => `
      <div class="bar-row" style="grid-template-columns:108px 1fr 48px;margin-bottom:3px">
        <div class="name mono">${esc(k)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${(100 * v / (items[0][1] || 1)).toFixed(1)}%;background:${color}"></div></div>
        <div class="bar-num">${fmt(v)}</div>
      </div>`).join('')}` : '';
  const body =
    section('UA Family', ua, '#38BDF8') +
    section('Sec-Fetch-Mode', sfm, '#22D3EE') +
    section('Sec-Fetch-Dest', sfd, '#818CF8') +
    section('CF Bot Score', botBucket, '#FB7185') +
    section('UTM Source', utm, '#34D399');
  panel.innerHTML = body || '<div class="empty">No client signals in this range yet.</div>';
}

function renderDailyReqChart(days, dc) {
  const svg = document.getElementById('dailyReqChart');
  const W = 580, H = 220, pad = { l: 42, r: 10, t: 12, b: 26 };
  const byDay = new Map();
  for (const d of days) byDay.set(d, {});
  for (const r of dc) {
    const obj = byDay.get(r.dt) || {};
    obj[r.caller_kind] = (obj[r.caller_kind] || 0) + r.requests;
    byDay.set(r.dt, obj);
  }
  const maxY = Math.max(1, ...days.map(d => Object.values(byDay.get(d)).reduce((a, b) => a + b, 0)));
  const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
  const bw = Math.max(4, (pw / Math.max(1, days.length)) * 0.72);
  let html = '';
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + ph - (ph * i / 4);
    html += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="#232A36" stroke-width="1"/>`;
    html += `<text x="${pad.l - 6}" y="${y + 4}" fill="#5C677D" font-size="10" text-anchor="end">${fmt(Math.round(maxY * i / 4))}</text>`;
  }
  days.forEach((d, idx) => {
    const x = pad.l + (idx + 0.5) * (pw / Math.max(1, days.length)) - bw / 2;
    const obj = byDay.get(d);
    let yCur = pad.t + ph;
    const total = Object.values(obj).reduce((a, b) => a + b, 0);
    for (const k of KINDS) {
      const v = obj[k] || 0;
      if (!v) continue;
      const h = (v / maxY) * ph;
      yCur -= h;
      html += `<rect x="${x}" y="${yCur}" width="${bw}" height="${Math.max(1, h)}" fill="${KIND_COLOR[k]}" rx="1"/>`;
    }
    const tipLines = KINDS.filter(k => obj[k]).map(k => `<div><i class="dot" style="background:${KIND_COLOR[k]}"></i>${k}: <b>${fmt(obj[k])}</b></div>`).join('');
    const ti = addTip(`<b>${d}</b> · ${fmt(total)} hits<div style="margin-top:4px">${tipLines}</div>`);
    html += `<rect x="${x - 2}" y="${pad.t}" width="${bw + 4}" height="${ph}" fill="transparent"
      onmousemove="showTip(event, ${ti})"
      onmouseleave="hideTip()"/>`;
    if (days.length <= 14 || idx % Math.ceil(days.length / 8) === 0 || idx === days.length - 1) {
      html += `<text x="${x + bw / 2}" y="${H - 8}" fill="#8D99AE" font-size="9.5" text-anchor="middle">${d.slice(5)}</text>`;
    }
  });
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = html;
}

function renderDailyUniqChart(days, dc) {
  const svg = document.getElementById('dailyUniqChart');
  const W = 580, H = 220, pad = { l: 42, r: 10, t: 12, b: 26 };
  const ssr = [], bot = [], other = [];
  for (const d of days) {
    const sub = dc.filter(r => r.dt === d);
    ssr.push(sub.filter(r => r.caller_kind === 'web_ssr').reduce((s, r) => s + r.uniques, 0));
    bot.push(sub.filter(r => r.caller_kind === 'web_ssr_bot').reduce((s, r) => s + r.uniques, 0));
    other.push(sub.filter(r => !['web_ssr', 'web_ssr_bot', 'monitor'].includes(r.caller_kind)).reduce((s, r) => s + r.uniques, 0));
  }
  const maxY = Math.max(1, ...ssr, ...bot, ...other);
  const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
  const xAt = (i) => pad.l + (days.length === 1 ? pw / 2 : (i / (days.length - 1)) * pw);
  const yAt = (v) => pad.t + ph - (v / maxY) * ph;
  let html = '';
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + ph - (ph * i / 4);
    html += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="#232A36" stroke-width="1"/>`;
    html += `<text x="${pad.l - 6}" y="${y + 4}" fill="#5C677D" font-size="10" text-anchor="end">${fmt(Math.round(maxY * i / 4))}</text>`;
  }
  const line = (arr, color) => {
    const pts = arr.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
    return `<polyline fill="none" stroke="${color}" stroke-width="2" points="${pts}"/>` +
      arr.map((v, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(v).toFixed(1)}" r="3" fill="${color}"/>`).join('');
  };
  html += line(bot, '#5C677D') + line(other, '#34D399') + line(ssr, '#38BDF8');
  days.forEach((d, i) => {
    const cx = xAt(i);
    if (days.length <= 14 || i % Math.ceil(days.length / 8) === 0 || i === days.length - 1) {
      html += `<text x="${cx}" y="${H - 8}" fill="#8D99AE" font-size="9.5" text-anchor="middle">${d.slice(5)}</text>`;
    }
    const ti = addTip(`<b>${d}</b><div>web_ssr: <b>${fmt(ssr[i])}</b></div><div>web_ssr_bot: <b>${fmt(bot[i])}</b></div><div>browser/api/mcp: <b>${fmt(other[i])}</b></div>`);
    html += `<rect x="${cx - 12}" y="${pad.t}" width="24" height="${ph}" fill="transparent"
      onmousemove="showTip(event, ${ti})"
      onmouseleave="hideTip()"/>`;
  });
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = html;
}

function renderRoutes() {
  const m = new Map();
  for (const r of DATA.daily_route.filter(matches)) {
    const cur = m.get(r.route) || { route: r.route, requests: 0, p50s: [], p95s: [], max: 0, c402: 0, c5xx: 0 };
    cur.requests += r.requests;
    cur.p50s.push([r.p50_ms, r.requests]);
    cur.p95s.push([r.p95_ms, r.requests]);
    cur.max = Math.max(cur.max, r.max_ms);
    cur.c402 += r.cnt_402;
    cur.c5xx += r.cnt_5xx;
    m.set(r.route, cur);
  }
  const rows = [...m.values()].sort((a, b) => b.requests - a.requests);
  document.getElementById('routeCount').textContent = `${rows.length} routes`;
  const wavg = (pairs) => {
    const t = pairs.reduce((s, [, w]) => s + w, 0) || 1;
    return Math.round(pairs.reduce((s, [v, w]) => s + v * w, 0) / t);
  };
  document.getElementById('routeRows').innerHTML = rows.map(r => `
    <tr>
      <td class="mono">${esc(r.route)}</td>
      <td class="r">${fmt(r.requests)}</td>
      <td class="r">${fmt(wavg(r.p50s))}ms</td>
      <td class="r">${fmt(wavg(r.p95s))}ms</td>
      <td class="r" style="color:var(--dim)">${fmt(r.max)}ms</td>
      <td class="r">${r.c402 ? `<span class="badge warn">${r.c402}</span>` : '0'}</td>
      <td class="r">${r.c5xx ? `<span class="badge err">${r.c5xx}</span>` : '0'}</td>
    </tr>
  `).join('');
}

function renderHeatmap(days) {
  const map = new Map();
  let maxV = 1;
  for (const r of DATA.hourly.filter(matches)) {
    const key = `${r.dt}|${r.hour}`;
    const v = (map.get(key) || 0) + r.requests;
    map.set(key, v);
    if (v > maxV) maxV = v;
  }
  const cols = `48px repeat(24, minmax(8px, 1fr))`;
  let html = `<div class="heat" style="grid-template-columns:${cols}"><div></div>`;
  for (let h = 0; h < 24; h++) html += `<div style="text-align:center;color:var(--muted)">${h % 3 === 0 ? h : ''}</div>`;
  for (const d of days) {
    html += `<div class="mono" style="color:var(--dim);font-size:10px;line-height:14px">${d.slice(5)}</div>`;
    for (let h = 0; h < 24; h++) {
      const v = map.get(`${d}|${h}`) || 0;
      const alpha = v ? (0.15 + 0.85 * Math.sqrt(v / maxV)).toFixed(2) : 0;
      const bg = v ? `rgba(56,189,248,${alpha})` : '#171C26';
      const ti = addTip(`<b>${d} ${String(h).padStart(2,'0')}:00Z</b><div>${fmt(v)} requests</div>`);
      html += `<div class="heat-cell" style="background:${bg}"
        onmousemove="showTip(event, ${ti})"
        onmouseleave="hideTip()"></div>`;
    }
  }
  html += '</div>';
  document.getElementById('heatmap').innerHTML = html;
}

function renderClients() {
  const rows = DATA.top_clients.filter(matches).slice(0, 60);
  document.getElementById('clientRows').innerHTML = rows.length ? rows.map(r => `
    <tr>
      <td class="mono" style="color:var(--dim)">${r.dt.slice(5)}</td>
      <td class="mono">${esc(r.client_hash.slice(0, 10))}</td>
      <td><span class="kind-pill" style="color:${KIND_COLOR[r.caller_kind] || '#fff'}">${esc(r.caller_kind)}</span></td>
      <td class="r">${fmt(r.requests)}</td>
      <td class="mono" style="color:var(--dim);font-size:10.5px">${esc((r.sample_routes || []).join(', '))}</td>
    </tr>
  `).join('') : '<tr><td colspan="5" class="empty">No clients in range</td></tr>';
}

function renderEvents() {
  const rows = DATA.notable_events.filter(matches).slice(0, 120);
  document.getElementById('eventRows').innerHTML = rows.length ? rows.map(r => {
    const cls = r.status >= 500 ? 'err' : (r.status === 402 || r.status >= 400 ? 'warn' : 'ok');
    return `
      <tr>
        <td class="mono" style="color:var(--dim);white-space:nowrap">${esc(r.ts.slice(5, 19).replace('T', ' '))}</td>
        <td><span class="kind-pill" style="color:${KIND_COLOR[r.caller_kind] || '#fff'}">${esc(r.caller_kind)}</span></td>
        <td class="mono">${esc(r.method)}</td>
        <td class="mono">${esc(r.route)}${r.ticker ? ` <span style="color:var(--accent)">${esc(r.ticker)}</span>` : ''}${r.chain ? ` <span style="color:var(--green)">${esc(r.chain)}</span>` : ''}</td>
        <td class="r"><span class="badge ${cls}">${r.status}</span></td>
        <td class="r">${fmt(r.latency_ms)}</td>
      </tr>
    `;
  }).join('') : '<tr><td colspan="6" class="empty">No notable events in range</td></tr>';
}

document.querySelectorAll('[data-preset]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const p = btn.dataset.preset;
    endEl.value = DATA.meta.max_dt;
    if (p === 'all') startEl.value = DATA.meta.min_dt;
    else if (p === 'postfix') startEl.value = '2026-12-14' < DATA.meta.max_dt ? '2026-12-14' : DATA.meta.min_dt;
    else if (p === '7d') {
      const d = new Date(DATA.meta.max_dt + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - 6);
      startEl.value = d.toISOString().slice(0, 10);
    }
    render();
  });
});
[startEl, endEl, callerEl].forEach(el => el.addEventListener('change', render));
render();
</script>
</body>
</html>
"""


def main() -> None:
    parser = argparse.ArgumentParser(description="Local DuckDB usage analytics dashboard")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR, help="Local directory with JSONL files")
    parser.add_argument("--extra-dir", type=Path, action="append", default=[], help="Additional JSONL directories")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_HTML, help="Output HTML file path")
    parser.add_argument("--duckdb-out", type=Path, default=None, help="Optional path to persist analytics.duckdb")
    parser.add_argument("--sync", action="store_true", help="Sync partitions from GCS before building")
    parser.add_argument("--bucket", default=os.environ.get("ANALYTICS_BUCKET", ""), help="GCS bucket name")
    parser.add_argument("--prefix", default=os.environ.get("ANALYTICS_PREFIX", "api_events"), help="GCS prefix")
    parser.add_argument("--project", default=os.environ.get("GCP_PROJECT", ""), help="GCP project ID")
    parser.add_argument("--account", default=os.environ.get("GCP_ACCOUNT", ""), help="gcloud account email")
    parser.add_argument("--refresh-recent", type=int, default=2, help="Always re-sync the latest N date folders")
    parser.add_argument("--serve", type=int, default=0, help="Serve output directory on localhost:<port>")
    args = parser.parse_args()

    duckdb_bin = shutil.which("duckdb")
    if not duckdb_bin:
        raise SystemExit("duckdb CLI not found in PATH")

    if args.sync:
        sync_from_gcs(
            bucket=args.bucket,
            data_dir=args.data_dir,
            prefix=args.prefix,
            project=args.project or None,
            account=args.account or None,
            refresh_recent=args.refresh_recent,
        )

    args.out.parent.mkdir(parents=True, exist_ok=True)
    if args.duckdb_out:
        args.duckdb_out.parent.mkdir(parents=True, exist_ok=True)
        db_path = str(args.duckdb_out)
        tmp_dir = None
    else:
        tmp_dir = tempfile.TemporaryDirectory()
        db_path = str(Path(tmp_dir.name) / "analytics.duckdb")

    try:
        meta = load_events_into_duckdb(duckdb_bin, args.data_dir, db_path, args.extra_dir)
        payload = query_dashboard_payload(duckdb_bin, db_path, meta)
    finally:
        if tmp_dir:
            tmp_dir.cleanup()

    payload_json = json.dumps(payload, separators=(",", ":")).replace("</", "<\\/")
    html = HTML_TEMPLATE.replace("__PAYLOAD_JSON__", payload_json)
    args.out.write_text(html, encoding="utf-8")

    print(
        f"Built {args.out} ({len(html) / 1024:.1f} KiB) from "
        f"{meta['total_events']:,} unique events ({meta['min_dt']} -> {meta['max_dt']})"
    )
    if args.duckdb_out:
        print(f"Materialized DuckDB database: {args.duckdb_out}")

    if args.serve > 0:
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(args.out.parent))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", args.serve), handler)
        print(f"Serving at http://127.0.0.1:{args.serve}/{args.out.name} (Ctrl+C to stop)")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
