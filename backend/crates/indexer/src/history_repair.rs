//! Flags snapshots recorded before pool prices were checked, so charts can leave them out.
//!
//! Snapshots do not say which pools they were built from, so a bad one can only be recognised by
//! its shape: TVL or price leaves its recent level and then comes back to it, or passes it. A lasting
//! change of level is kept.

use anyhow::Result;
use chrono::{DateTime, TimeDelta, Utc};
use sqlx::{PgPool, Row};
use std::collections::HashMap;

const BASELINE_POINTS: usize = 6;
const MIN_BASELINE_POINTS: usize = 3;
/// How far a value must move to be suspicious, and how close it must return to confirm it.
const PRICE_JUMP: f64 = 1.3;
const TVL_JUMP: f64 = 1.4;
const SETTLE: f64 = 1.25;
const MIN_TVL_BASELINE_USD: f64 = 1_000.0;
/// Moderate moves are only written off when brief, since liquidity does come and go for real.
const MAX_MODERATE_HOURS: i64 = 24;
const EXTREME_JUMP: f64 = 3.0;
const MAX_EXTREME_HOURS: i64 = 72;
/// The first migration whose indexer validates prices; older snapshots are the ones to repair.
const VALIDATED_SINCE_MIGRATION: i64 = 17;
const DEPLOYMENTS_PER_QUERY: usize = 200;

#[derive(Debug, Clone)]
struct Point {
    id: i64,
    at: DateTime<Utc>,
    tvl: f64,
    price: Option<f64>,
}

fn within(a: f64, b: f64, factor: f64) -> bool {
    a > 0.0 && b > 0.0 && a <= b * factor && b <= a * factor
}

fn median(values: &[f64]) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 { sorted[mid] } else { (sorted[mid - 1] + sorted[mid]) / 2.0 }
}

/// Whether `value` undoes a move away from `baseline`. Ending up on the other side counts too: once
/// fake liquidity is gone, the true level can be below what was normal before the spike.
fn undoes(value: f64, baseline: f64, moved_up: bool) -> bool {
    if moved_up { value > 0.0 && value <= baseline * SETTLE } else { value * SETTLE >= baseline }
}

/// Marks runs that leave the recent level by more than `jump` and soon return to it.
fn excursions(series: &[(DateTime<Utc>, f64)], jump: f64, min_baseline: f64) -> Vec<bool> {
    let mut flags = vec![false; series.len()];
    let mut recent: Vec<f64> = Vec::new();
    let mut i = 0;
    while i < series.len() {
        let (at, value) = series[i];
        let window = &recent[recent.len().saturating_sub(BASELINE_POINTS)..];
        if window.len() >= MIN_BASELINE_POINTS {
            let baseline = median(window);
            if baseline >= min_baseline && !within(value, baseline, jump) {
                let extreme = !within(value, baseline, EXTREME_JUMP);
                let hours = if extreme { MAX_EXTREME_HOURS } else { MAX_MODERATE_HOURS };
                let deadline = at + TimeDelta::hours(hours);
                let back = series[i + 1..]
                    .iter()
                    .take_while(|(t, _)| *t <= deadline)
                    .position(|(_, v)| undoes(*v, baseline, value > baseline));
                if let Some(offset) = back {
                    let end = i + 1 + offset;
                    flags[i..end].fill(true);
                    i = end;
                    continue;
                }
                recent.clear();
            }
        }
        recent.push(value);
        i += 1;
    }
    flags
}

fn suspects(points: &[Point]) -> Vec<bool> {
    let tvl: Vec<_> = points.iter().map(|p| (p.at, p.tvl)).collect();
    let mut flags = excursions(&tvl, TVL_JUMP, MIN_TVL_BASELINE_USD);

    let priced: Vec<usize> = (0..points.len()).filter(|&i| points[i].price.is_some()).collect();
    let prices: Vec<_> = priced.iter().map(|&i| (points[i].at, points[i].price.unwrap())).collect();
    for (&i, bad) in priced.iter().zip(excursions(&prices, PRICE_JUMP, 0.0)) {
        flags[i] |= bad;
    }
    flags
}

#[derive(Debug, Default)]
pub struct RepairReport {
    pub cutoff: Option<DateTime<Utc>>,
    pub scanned: usize,
    pub suspect: usize,
    /// Token, chain and number of suspect snapshots, most affected first.
    pub by_token: Vec<(String, String, usize)>,
}

/// Finds suspect snapshots and, when `apply` is set, flags them. Nothing is deleted.
/// Only snapshots older than `until` are considered, by default those from before validation.
pub async fn repair_history(
    pool: &PgPool,
    apply: bool,
    until: Option<DateTime<Utc>>,
) -> Result<RepairReport> {
    let cutoff = match until {
        Some(until) => until,
        None => {
            sqlx::query_scalar("SELECT installed_on FROM _sqlx_migrations WHERE version = $1")
                .bind(VALIDATED_SINCE_MIGRATION)
                .fetch_one(pool)
                .await?
        }
    };
    let deployments: Vec<(i64, String, String)> = sqlx::query_as(
        "SELECT td.id, td.token_symbol, td.chain_id FROM token_deployments td
         WHERE EXISTS (
             SELECT 1 FROM market_snapshots ms
             WHERE ms.deployment_id = td.id AND (ms.all_tvl_usd > 0 OR ms.spot_price_usd > 0)
         )
         ORDER BY td.id",
    )
    .fetch_all(pool)
    .await?;

    let mut report = RepairReport { cutoff: Some(cutoff), ..Default::default() };
    for chunk in deployments.chunks(DEPLOYMENTS_PER_QUERY) {
        let ids: Vec<i64> = chunk.iter().map(|(id, _, _)| *id).collect();
        let rows = sqlx::query(
            "SELECT id, deployment_id, captured_at, all_tvl_usd, spot_price_usd
             FROM market_snapshots WHERE deployment_id = ANY($1) AND NOT is_suspect
             ORDER BY deployment_id, captured_at, id",
        )
        .bind(&ids)
        .fetch_all(pool)
        .await?;
        let mut series: HashMap<i64, Vec<Point>> = HashMap::new();
        for r in rows {
            series.entry(r.get("deployment_id")).or_default().push(Point {
                id: r.get("id"),
                at: r.get("captured_at"),
                tvl: r.get("all_tvl_usd"),
                price: r.get::<Option<f64>, _>("spot_price_usd").filter(|p| *p > 0.0),
            });
        }

        let mut bad_ids = Vec::new();
        for (id, symbol, chain) in chunk {
            let Some(points) = series.get(id) else { continue };
            report.scanned += points.len();
            let before = bad_ids.len();
            bad_ids.extend(
                points
                    .iter()
                    .zip(suspects(points))
                    .filter(|(p, bad)| *bad && p.at < cutoff)
                    .map(|(p, _)| p.id),
            );
            if bad_ids.len() > before {
                report.by_token.push((symbol.clone(), chain.clone(), bad_ids.len() - before));
            }
        }
        report.suspect += bad_ids.len();
        if apply && !bad_ids.is_empty() {
            sqlx::query("UPDATE market_snapshots SET is_suspect = true WHERE id = ANY($1)")
                .bind(&bad_ids)
                .execute(pool)
                .await?;
        }
    }
    report.by_token.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn points(values: &[(f64, f64)]) -> Vec<Point> {
        let start = DateTime::from_timestamp(1_797_000_000, 0).unwrap();
        values
            .iter()
            .enumerate()
            .map(|(i, (tvl, price))| Point {
                id: i as i64,
                at: start + TimeDelta::hours(2 * i as i64),
                tvl: *tvl,
                price: (*price > 0.0).then_some(*price),
            })
            .collect()
    }

    fn flagged(values: &[(f64, f64)]) -> Vec<usize> {
        let flags = suspects(&points(values));
        (0..flags.len()).filter(|&i| flags[i]).collect()
    }

    #[test]
    fn flags_spikes_and_dropouts_that_return_to_the_old_level() {
        // NVDAB on BSC, 2026-12-22: a junk pool added $497M for a day, on top of price flips.
        let mut values = vec![(3.30e6, 137.0); 6];
        values.push((4.28e6, 7875.0));
        values.extend([(500.9e6, 136.0); 12]);
        values.extend([(3.33e6, 141.0); 3]);
        assert_eq!(flagged(&values), (6..19).collect::<Vec<_>>());

        // A quiet pool missing from the API for a day.
        let mut values = vec![(29_821.0, 126.0); 4];
        values.extend([(0.0, 0.0); 12]);
        values.push((30_179.0, 128.0));
        assert_eq!(flagged(&values), (4..16).collect::<Vec<_>>());
    }

    #[test]
    fn flags_a_spike_that_ends_below_the_old_level() {
        // MRNAB on BSC, 2026-12-24: virtual launchpad reserves, then only real liquidity.
        let mut values = vec![(211_000.0, 252.0); 6];
        values.extend([(678_443.0, 250.0), (2_187_176.0, 250.0)]);
        values.extend([(107_000.0, 250.0); 3]);
        assert_eq!(flagged(&values), vec![6, 7]);
    }

    #[test]
    fn keeps_lasting_changes_and_normal_noise() {
        let mut growth = vec![(100_000.0, 50.0); 6];
        growth.extend([(400_000.0, 52.0); 40]);
        assert!(flagged(&growth).is_empty());

        // NVDA.US on Solana: 56 hours of 45% more liquidity at normal prices.
        let mut deposit = vec![(1_020_000.0, 129.0); 6];
        deposit.extend([(1_480_000.0, 128.0); 28]);
        deposit.extend([(1_097_000.0, 121.0); 4]);
        assert!(flagged(&deposit).is_empty());

        let drift: Vec<_> = (0..40).map(|i| (1e6 * 1.05f64.powi(i), 100.0 + f64::from(i))).collect();
        assert!(flagged(&drift).is_empty());

        // The newest point has not returned yet, so there is no evidence against it.
        let mut latest = vec![(100_000.0, 50.0); 6];
        latest.push((400_000.0, 50.0));
        assert!(flagged(&latest).is_empty());
    }
}
