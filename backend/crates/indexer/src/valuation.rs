//! Sanity layer between what DEX aggregators report and what we store as price and TVL.
//!
//! `liquidity.usd` is `base_reserve * price + quote_reserve * quote_price`, so it is only as good
//! as the price behind it. Two failures dominate in practice:
//!
//! 1. One-sided proprietary AMMs (e.g. Metric) without a recent trade are priced as
//!    `quote_reserve / base_reserve`. An almost empty stock side then shows an absurd price and
//!    doubles the TVL (NVDAB at $11,040 instead of $143).
//! 2. Anyone can pair billions of a worthless token with a dust amount of a real stock token. The
//!    worthless side is valued at its own made-up price ($500M of "NVDA liquidity").
//! 3. flap.sh bonding curves report virtual reserves, so a launch nobody ever bought still shows
//!    over $12k of liquidity.
//!
//! Prices are therefore checked against independent evidence about the same token, and a token we
//! know nothing about never counts for more than the known asset it is paired with.

use crate::dexscreener::DexPair;
use anyhow::Result;
use sqlx::{PgPool, Row};
use std::collections::{HashMap, HashSet};

/// A pool price further than this factor from every reference is not believed.
const MAX_PRICE_DEVIATION: f64 = 1.5;
/// Prices derived from reserves carry no market information, so they get far less slack.
const MAX_RATIO_PRICE_DEVIATION: f64 = 1.05;
const RATIO_PRICE_TOLERANCE: f64 = 2e-3;
/// Prices within this factor of the median count as agreeing with each other.
const CONSENSUS_SPREAD: f64 = 1.1;
const FEED_SPREAD: f64 = 1.25;
const MIN_CONSENSUS_POOLS: usize = 3;
const MIN_CONSENSUS_TVL_USD: f64 = 1_000.0;
const UNKNOWN_SIDE_SLACK: f64 = 1.05;
/// A price history further than this from the share price is broken, not an unsynced split.
const MAX_SPLIT_FACTOR: f64 = 25.0;
/// Proprietary AMM that DEX Screener prices from its inventory when it has no recent trade.
const INVENTORY_PRICED_DEX: &str = "metric";
const VIRTUAL_RESERVE_DEX: &str = "flapsh";
/// Virtual token reserve of an untouched flap.sh curve: 1B supply plus a 107,036,752 offset.
const FLAPSH_INITIAL_TOKENS: f64 = 1_107_036_752.0;

pub(crate) const NOTE_PRICE_REJECTED: &str = "price_rejected";
pub(crate) const NOTE_UNKNOWN_SIDE_CAPPED: &str = "unknown_side_capped";
pub(crate) const NOTE_VIRTUAL_RESERVES: &str = "virtual_reserves";

/// Widely traded non-stablecoin assets (plus stablecoins outside the canonical list) whose USD
/// price can be trusted. Matched by address because symbols are trivial to spoof.
fn major_assets(chain_id: &str) -> &'static [&'static str] {
    const NATIVE: &str = "0x0000000000000000000000000000000000000000";
    match chain_id {
        "bsc" => &[
            NATIVE,
            "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", // WBNB
            "0x2170ed0880ac9a755fd29b2688956bd959f933f8", // ETH
            "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c", // BTCB
            "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", // CAKE
            "0xce24439f2d9c6a2289f741120fe202248b666666", // U
            "0x21caef8a43163eea865baee23b9c2e327696a3bf", // XAUt0
        ],
        "ethereum" => &[
            NATIVE,
            "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", // WETH
            "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599", // WBTC
            "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf", // cbBTC
            "0x6b175474e89094c44da98b954eedeac495271d0f", // DAI
            "0x68749665ff8d2d112fa859aa293f07a622782f38", // XAUt
            "0x45804880de22913dafe09f4980848ece6ecbaf78", // PAXG
        ],
        "base" => &[
            NATIVE,
            "0x4200000000000000000000000000000000000006", // WETH
            "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf", // cbBTC
            "0x940181a94a35a4569e4529a3cdfb74e38fd98631", // AERO
        ],
        "robinhood" => &[
            NATIVE,
            "0x0bd7d308f8e1639fab988df18a8011f41eacad73", // WETH
            "0xcec185eb182c47d1ba1efc84e6959e18cd620be4", // cbBTC
        ],
        "arbitrum" => &[
            NATIVE,
            "0x82af49447d8a07e3bd95bd0d56f35241523fbab1", // WETH
            "0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f", // WBTC
            "0x912ce59144191c1204e64559fe8253a0e49e6548", // ARB
        ],
        "solana" => &[
            "So11111111111111111111111111111111111111112",  // SOL
            "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",  // cbBTC
            "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC
            "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P", // XAUt0
        ],
        "hedera" => &[
            "0x0000000000000000000000000000000000163b5a", // WHBAR
        ],
        _ => &[NATIVE],
    }
}

/// Independent evidence about what one tracked token is worth, in USD per token.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct TokenReference {
    /// Median of the token's own recent spot prices.
    history: Option<f64>,
    /// Cross-issuer share price times this token's multiplier.
    share_adjusted: Option<f64>,
    /// Cross-issuer share price as is, for tokens whose multiplier we have not synced yet.
    share_raw: Option<f64>,
}

fn positive(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v > 0.0)
}

fn midpoint(bid: Option<f64>, ask: Option<f64>) -> Option<f64> {
    Some((positive(bid)? + positive(ask)?) / 2.0)
}

fn within(a: f64, b: f64, factor: f64) -> bool {
    a > 0.0 && b > 0.0 && a <= b * factor && b <= a * factor
}

fn median(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let mid = sorted.len() / 2;
    Some(if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    })
}

struct ReferenceRow {
    deployment_id: i64,
    underlying_id: i64,
    multiplier: f64,
    feed_share_price: Option<f64>,
    history: Option<f64>,
    last_spot: Option<f64>,
}

/// Agreement between issuer feeds and DEX prices for one underlying, in USD per share.
fn consensus_share_price(rows: &[&ReferenceRow]) -> Option<f64> {
    let feeds: Vec<f64> = rows.iter().filter_map(|r| r.feed_share_price).collect();
    let samples: Vec<f64> = feeds
        .iter()
        .copied()
        .chain(rows.iter().filter_map(|r| Some(r.history.or(r.last_spot)? / r.multiplier)))
        .collect();
    let mid = median(&samples)?;
    let agreeing = samples.iter().filter(|s| within(**s, mid, FEED_SPREAD)).count();
    if agreeing >= 2 {
        Some(mid)
    } else {
        // Two or more sources that all disagree prove nothing; a lone issuer feed is still usable.
        (samples.len() == 1).then(|| feeds.first().copied()).flatten()
    }
}

fn build_references(rows: &[ReferenceRow]) -> HashMap<i64, TokenReference> {
    let mut by_underlying: HashMap<i64, Vec<&ReferenceRow>> = HashMap::new();
    for row in rows {
        by_underlying.entry(row.underlying_id).or_default().push(row);
    }
    let shares: HashMap<i64, f64> = by_underlying
        .iter()
        .filter_map(|(id, rows)| Some((*id, consensus_share_price(rows)?)))
        .collect();
    rows.iter()
        .map(|row| {
            let share = shares.get(&row.underlying_id).copied();
            let share_adjusted = share.map(|s| s * row.multiplier);
            // A token that was mispriced for days has a mispriced median too.
            let history = row
                .history
                .filter(|h| share_adjusted.is_none_or(|s| within(*h, s, MAX_SPLIT_FACTOR)));
            let reference = TokenReference {
                history,
                share_adjusted,
                share_raw: share,
            };
            (row.deployment_id, reference)
        })
        .collect()
}

/// Loads price evidence for every tracked deployment. Database only, no network requests.
pub(crate) async fn load_token_references(pool: &PgPool) -> Result<HashMap<i64, TokenReference>> {
    let rows = sqlx::query(
        r#"
        WITH recent AS (
            SELECT deployment_id,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY spot_price_usd) AS median_spot
            FROM market_snapshots
            WHERE captured_at >= NOW() - INTERVAL '7 days'
              AND spot_price_usd > 0
              AND NOT is_suspect
            GROUP BY deployment_id
            HAVING COUNT(*) >= 3
        )
        SELECT td.id, td.underlying_id, td.ui_multiplier, td.nav_price_usd,
               td.underlying_bid_usd, td.underlying_ask_usd, td.token_bid_usd, td.token_ask_usd,
               COALESCE(td.largest_stable_price_usd, td.largest_pool_price_usd) AS last_spot,
               recent.median_spot
        FROM token_deployments td
        LEFT JOIN recent ON recent.deployment_id = td.id
        WHERE td.status <> 'not_observed'
        "#,
    )
    .fetch_all(pool)
    .await?;

    let rows: Vec<ReferenceRow> = rows
        .into_iter()
        .map(|r| {
            let multiplier = positive(r.get("ui_multiplier")).unwrap_or(1.0);
            let token_feed = midpoint(r.get("token_bid_usd"), r.get("token_ask_usd"))
                .or_else(|| positive(r.get("nav_price_usd")));
            ReferenceRow {
                deployment_id: r.get("id"),
                underlying_id: r.get("underlying_id"),
                multiplier,
                feed_share_price: midpoint(r.get("underlying_bid_usd"), r.get("underlying_ask_usd"))
                    .or_else(|| token_feed.map(|p| p / multiplier)),
                history: positive(r.get("median_spot")),
                last_spot: positive(r.get("last_spot")),
            }
        })
        .collect();
    Ok(build_references(&rows))
}

/// What we store for a pool after checking the aggregator's numbers.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PoolValuation {
    /// `None` when the source reported no liquidity at all, which is not the same as zero.
    pub(crate) tvl_usd: Option<f64>,
    /// `None` when the reported price was missing or rejected.
    pub(crate) price_usd: Option<f64>,
    pub(crate) note: Option<&'static str>,
}

enum Side<'a> {
    Tracked(TokenEvidence<'a>),
    Stablecoin,
    Major,
    Unknown,
}

struct TokenEvidence<'a> {
    /// Median price across this chain's own liquid pools for the token.
    pools: Option<f64>,
    references: Vec<&'a TokenReference>,
}

enum Verdict {
    Believed,
    /// Wrong price; value the reserve at this one instead.
    Replace(f64),
    /// Wrong price and nothing to replace it with.
    Unpriced,
}

impl TokenEvidence<'_> {
    fn history(&self) -> Option<f64> {
        self.references.iter().find_map(|r| r.history)
    }

    fn share_adjusted(&self) -> Option<f64> {
        self.references.iter().find_map(|r| r.share_adjusted)
    }

    fn best(&self) -> Option<f64> {
        self.pools.or_else(|| self.history()).or_else(|| self.share_adjusted())
    }

    fn judge(&self, price: f64, is_ratio_price: bool, counterparty_is_known: bool) -> Verdict {
        if is_ratio_price {
            let agrees = |reference: f64| within(price, reference, MAX_RATIO_PRICE_DEVIATION);
            // The 7-day median lags behind a moving stock, so the live share price counts as well.
            let believable = match self.pools {
                Some(pools) => agrees(pools),
                None => [self.history(), self.share_adjusted()].into_iter().flatten().any(agrees),
            };
            return match self.best() {
                _ if believable => Verdict::Believed,
                Some(best) => Verdict::Replace(best),
                None => Verdict::Unpriced,
            };
        }
        let same_token = self.pools.or_else(|| self.history());
        let believable = self
            .pools
            .into_iter()
            .chain(self.references.iter().flat_map(|r| {
                [r.history, r.share_adjusted, r.share_raw].into_iter().flatten()
            }))
            .any(|reference| within(price, reference, MAX_PRICE_DEVIATION));
        if believable {
            return Verdict::Believed;
        }
        match self.best() {
            // Against a known asset only the token's own prices can overrule the market: the share
            // price alone may be off by a split factor until the issuer's multiplier is synced.
            Some(best) if same_token.is_some() || !counterparty_is_known => Verdict::Replace(best),
            _ => Verdict::Believed,
        }
    }
}

/// Values the pools of one chain against evidence about the tracked tokens in them.
pub(crate) struct PoolAppraiser<'a> {
    addr_to_deps: &'a HashMap<String, Vec<i64>>,
    stablecoins: &'a HashSet<String>,
    majors: &'static [&'static str],
    references: &'a HashMap<i64, TokenReference>,
    pool_consensus: HashMap<String, f64>,
}

struct PairNumbers {
    base_price: f64,
    quote_price: f64,
    base_reserve: Option<f64>,
    quote_reserve: Option<f64>,
    is_ratio_price: bool,
}

fn parse_positive(value: &Option<String>) -> Option<f64> {
    positive(value.as_deref().and_then(|v| v.trim().parse().ok()))
}

fn reserve(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v >= 0.0)
}

fn pair_numbers(pair: &DexPair) -> Option<PairNumbers> {
    let base_price = parse_positive(&pair.price_usd)?;
    let native = parse_positive(&pair.price_native)?;
    let base_reserve = reserve(pair.liquidity.as_ref().and_then(|l| l.base));
    let quote_reserve = reserve(pair.liquidity.as_ref().and_then(|l| l.quote));
    // Constant-product and full-range pools trade at their reserve ratio by design, so a match only
    // means "made up" on a DEX whose reserves do not set the price.
    let is_ratio_price = pair.dex_id.eq_ignore_ascii_case(INVENTORY_PRICED_DEX)
        && base_reserve.zip(quote_reserve).is_some_and(|(base, quote)| {
            base > 0.0 && (quote / base / native - 1.0).abs() <= RATIO_PRICE_TOLERANCE
        });
    Some(PairNumbers {
        base_price,
        quote_price: base_price / native,
        base_reserve,
        quote_reserve,
        is_ratio_price,
    })
}

/// USD value actually deposited in a flap.sh curve. The curve is `x * y = k` over virtual reserves,
/// so what buyers paid in is today's virtual quote reserve minus the one the curve started with.
fn bonding_curve_deposits(numbers: &PairNumbers, quote_price: f64) -> Option<f64> {
    let (tokens, quote) = (numbers.base_reserve?, numbers.quote_reserve?);
    let deposited = quote * (1.0 - tokens / FLAPSH_INITIAL_TOKENS).max(0.0);
    Some(deposited * quote_price)
}

impl<'a> PoolAppraiser<'a> {
    /// `pairs` yields each pool with its normalized base and quote addresses.
    pub(crate) fn new<'p>(
        chain_id: &str,
        addr_to_deps: &'a HashMap<String, Vec<i64>>,
        stablecoins: &'a HashSet<String>,
        references: &'a HashMap<i64, TokenReference>,
        pairs: impl Iterator<Item = (String, String, &'p DexPair)>,
    ) -> Self {
        let mut appraiser = Self {
            addr_to_deps,
            stablecoins,
            majors: major_assets(chain_id),
            references,
            pool_consensus: HashMap::new(),
        };
        let mut prices: HashMap<String, Vec<f64>> = HashMap::new();
        for (base, quote, pair) in pairs {
            let tvl = pair.liquidity.as_ref().and_then(|l| l.usd).unwrap_or(0.0);
            let Some(numbers) = pair_numbers(pair) else { continue };
            if numbers.is_ratio_price || tvl < MIN_CONSENSUS_TVL_USD {
                continue;
            }
            if appraiser.is_known(&quote) && addr_to_deps.contains_key(&base) {
                prices.entry(base).or_default().push(numbers.base_price);
            } else if appraiser.is_known(&base) && addr_to_deps.contains_key(&quote) {
                prices.entry(quote).or_default().push(numbers.quote_price);
            }
        }
        appraiser.pool_consensus = prices
            .into_iter()
            .filter_map(|(address, prices)| {
                let mid = median(&prices)?;
                let agreeing =
                    prices.iter().filter(|p| within(**p, mid, CONSENSUS_SPREAD)).count();
                (prices.len() >= MIN_CONSENSUS_POOLS && agreeing * 3 >= prices.len() * 2)
                    .then_some((address, mid))
            })
            .collect();
        appraiser
    }

    fn is_known(&self, address: &str) -> bool {
        self.stablecoins.contains(address) || self.majors.contains(&address)
    }

    fn side(&self, address: &str) -> Side<'_> {
        if let Some(deployments) = self.addr_to_deps.get(address) {
            Side::Tracked(TokenEvidence {
                pools: self.pool_consensus.get(address).copied(),
                references: deployments.iter().filter_map(|id| self.references.get(id)).collect(),
            })
        } else if self.stablecoins.contains(address) {
            Side::Stablecoin
        } else if self.majors.contains(&address) {
            Side::Major
        } else {
            Side::Unknown
        }
    }

    pub(crate) fn appraise(&self, base: &str, quote: &str, pair: &DexPair) -> PoolValuation {
        let reported = reserve(pair.liquidity.as_ref().and_then(|l| l.usd));
        let Some(numbers) = pair_numbers(pair) else {
            return PoolValuation {
                tvl_usd: reported,
                price_usd: parse_positive(&pair.price_usd),
                note: None,
            };
        };
        let base_side = self.side(base);
        let quote_side = self.side(quote);
        let mut price_rejected = false;
        let mut token_value = |side: &Side<'_>, other: &Side<'_>, price: f64| match side {
            Side::Stablecoin => 1.0,
            Side::Major | Side::Unknown => price,
            Side::Tracked(evidence) => {
                let counterparty_is_known = !matches!(other, Side::Unknown);
                match evidence.judge(price, numbers.is_ratio_price, counterparty_is_known) {
                    Verdict::Believed => price,
                    Verdict::Replace(reference) => {
                        price_rejected = true;
                        reference
                    }
                    Verdict::Unpriced => {
                        price_rejected = true;
                        0.0
                    }
                }
            }
        };
        let base_price = token_value(&base_side, &quote_side, numbers.base_price);
        let quote_price = token_value(&quote_side, &base_side, numbers.quote_price);
        let price_usd = (!price_rejected).then_some(numbers.base_price);
        let price_note = price_rejected.then_some(NOTE_PRICE_REJECTED);

        if reported.is_some() && pair.dex_id.eq_ignore_ascii_case(VIRTUAL_RESERVE_DEX) {
            return PoolValuation {
                // The unsold tokens of the launch itself are not liquidity.
                tvl_usd: bonding_curve_deposits(&numbers, quote_price).or(Some(0.0)),
                price_usd,
                note: Some(NOTE_VIRTUAL_RESERVES),
            };
        }

        let (Some(_), Some(base_reserve), Some(quote_reserve)) =
            (reported, numbers.base_reserve, numbers.quote_reserve)
        else {
            return PoolValuation { tvl_usd: reported, price_usd, note: price_note };
        };
        let mut base_value = base_reserve * base_price;
        let mut quote_value = quote_reserve * quote_price;
        let mut capped = false;
        if matches!(base_side, Side::Unknown) && base_value > quote_value * UNKNOWN_SIDE_SLACK {
            base_value = quote_value;
            capped = true;
        } else if matches!(quote_side, Side::Unknown)
            && quote_value > base_value * UNKNOWN_SIDE_SLACK
        {
            quote_value = base_value;
            capped = true;
        }
        PoolValuation {
            // Leave the aggregator's own figure alone unless there is a reason to overrule it.
            tvl_usd: if price_rejected || capped { Some(base_value + quote_value) } else { reported },
            price_usd,
            note: price_note.or_else(|| capped.then_some(NOTE_UNKNOWN_SIDE_CAPPED)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const STOCK: &str = "0x00000000000000000000000000000000000000aa";
    const USDT: &str = "0x55d398326f99059ff775485246999027b3197955";
    const WBNB: &str = "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c";
    const JUNK: &str = "0x00000000000000000000000000000000000000ff";

    fn pair(dex: &str, label: Option<&str>, native: f64, usd: f64, base: f64, quote: f64, tvl: f64) -> DexPair {
        serde_json::from_value(json!({
            "chainId": "bsc", "dexId": dex, "url": "https://example.test", "pairAddress": "0x1",
            "labels": label.map(|l| vec![l]),
            "baseToken": { "address": "", "name": "", "symbol": "" },
            "quoteToken": { "address": "", "name": "", "symbol": "" },
            "priceNative": native.to_string(), "priceUsd": usd.to_string(),
            "liquidity": { "usd": tvl, "base": base, "quote": quote }
        }))
        .unwrap()
    }

    fn reference(history: Option<f64>, adjusted: Option<f64>, raw: Option<f64>) -> TokenReference {
        TokenReference { history, share_adjusted: adjusted, share_raw: raw }
    }

    fn appraise(token: TokenReference, others: &[DexPair], base: &str, quote: &str, pool: &DexPair) -> PoolValuation {
        let deps = HashMap::from([(STOCK.to_string(), vec![1])]);
        let stables = HashSet::from([USDT.to_string()]);
        let references = HashMap::from([(1, token)]);
        PoolAppraiser::new(
            "bsc",
            &deps,
            &stables,
            &references,
            others.iter().map(|p| (STOCK.to_string(), USDT.to_string(), p)),
        )
        .appraise(base, quote, pool)
    }

    fn nvda() -> TokenReference {
        reference(Some(140.0), Some(142.98), Some(142.71))
    }

    #[test]
    fn rejects_a_price_that_is_only_the_reserve_ratio() {
        // Real NVDAB/USDT pool on Metric, 2026-12-24.
        let pool = pair("metric", None, 11040.5939, 11040.59, 87.3383, 964_267.0, 1_928_534.82);
        let value = appraise(nvda(), &[], STOCK, USDT, &pool);
        assert_eq!(value.price_usd, None);
        assert_eq!(value.note, Some(NOTE_PRICE_REJECTED));
        assert!((value.tvl_usd.unwrap() - (964_267.0 + 87.3383 * 140.0)).abs() < 1.0);

        // Without any reference only the stablecoin side can be counted.
        let value = appraise(TokenReference::default(), &[], STOCK, USDT, &pool);
        assert_eq!(value.tvl_usd, Some(964_267.0));
    }

    #[test]
    fn prefers_the_price_other_pools_on_the_chain_agree_on() {
        let others: Vec<_> = [142.6, 142.77, 142.46]
            .iter()
            .map(|p| pair("pancakeswap", Some("v3"), *p, *p, 500.0, 30_000.0, 100_000.0))
            .collect();
        let pool = pair("metric", None, 11040.5939, 11040.59, 87.3383, 964_267.0, 1_928_534.82);
        let value = appraise(TokenReference::default(), &others, STOCK, USDT, &pool);
        assert!((value.tvl_usd.unwrap() - (964_267.0 + 87.3383 * 142.6)).abs() < 1.0);
    }

    #[test]
    fn caps_worthless_tokens_at_the_value_they_are_paired_with() {
        // Real RSM/NVDAB pool on Uniswap v4: 405M junk tokens against 0.00000005 NVDAB.
        let pool = pair("uniswap", Some("v4"), 0.00003136, 0.004278, 405_064_119.0, 4.972e-8, 1_733_038.61);
        let value = appraise(nvda(), &[], JUNK, STOCK, &pool);
        assert_eq!(value.note, Some(NOTE_UNKNOWN_SIDE_CAPPED));
        assert!(value.tvl_usd.unwrap() < 0.01);
    }

    #[test]
    fn values_a_stock_priced_only_by_a_worthless_token_at_its_reference() {
        let pool = pair("uniswap", Some("v4"), 2_637_770.0, 2637.77, 0.004, 47_860_000.0, 47_871.0);
        let value = appraise(nvda(), &[], STOCK, JUNK, &pool);
        assert_eq!(value.price_usd, None);
        assert!(value.tvl_usd.unwrap() < 2.0);
    }

    #[test]
    fn keeps_reported_numbers_for_healthy_pools() {
        let one_sided = pair("metric", None, 135.78, 135.78, 0.001, 475_356.0, 475_357.0);
        let concentrated = pair("pancakeswap", Some("v3"), 142.77, 142.77, 5752.19, 252_962.0, 1_074_208.19);
        for pool in [&one_sided, &concentrated] {
            let value = appraise(nvda(), &[], STOCK, USDT, pool);
            assert_eq!(value.tvl_usd, pool.liquidity.as_ref().unwrap().usd);
            assert!(value.price_usd.is_some());
            assert_eq!(value.note, None);
        }
        // v2 pools with an unknown token are balanced by construction.
        let v2 = pair("pancakeswap", Some("v2"), 0.00001752, 0.002493, 33_691_868.0, 590.4042, 168_052.66);
        assert_eq!(appraise(nvda(), &[], JUNK, STOCK, &v2).tvl_usd, Some(168_052.66));
        let wbnb = pair("pancakeswap", Some("v3"), 0.3050, 142.75, 645.8414, 409.675, 283_926.27);
        assert_eq!(appraise(nvda(), &[], STOCK, WBNB, &wbnb).tvl_usd, Some(283_926.27));
    }

    #[test]
    fn an_unsynced_split_does_not_reject_the_market_price() {
        // SNDKx trades at $720 per token while the post-split share price is $90.
        let pool = pair("raydium", Some("CLMM"), 720.16, 720.16, 17.0, 435.0, 14_908.0);
        let value = appraise(reference(None, Some(90.0), Some(90.0)), &[], STOCK, USDT, &pool);
        assert_eq!((value.price_usd, value.tvl_usd), (Some(720.16), Some(14_908.0)));
        let value = appraise(reference(Some(715.0), Some(90.0), Some(90.0)), &[], STOCK, USDT, &pool);
        assert_eq!(value.price_usd, Some(720.16));
    }

    #[test]
    fn the_tokens_own_history_overrules_a_broken_pool_price() {
        // QQQ.US on Solana was reported at $0.033, hiding its whole stock side.
        let pool = pair("raydium", Some("CLMM"), 0.0331, 0.0331, 350.0, 150_000.0, 150_011.0);
        let value = appraise(reference(Some(645.0), Some(650.0), Some(650.0)), &[], STOCK, USDT, &pool);
        assert_eq!(value.price_usd, None);
        assert_eq!(value.tvl_usd, Some(150_000.0 + 350.0 * 645.0));
    }

    #[test]
    fn missing_liquidity_is_not_reported_as_zero() {
        let mut pool = pair("uniswap", Some("v3"), 142.0, 142.0, 1.0, 1.0, 1.0);
        pool.liquidity = None;
        let value = appraise(nvda(), &[], STOCK, USDT, &pool);
        assert_eq!((value.tvl_usd, value.price_usd), (None, Some(142.0)));
    }

    #[test]
    fn bonding_curves_count_deposits_instead_of_virtual_reserves() {
        let mrna = || reference(Some(250.0), Some(250.63), Some(250.63));
        // Real flap.sh launches paired with MRNAB: one never bought, one with a few buyers.
        let untouched = pair("flapsh", None, 2.202e-8, 5.586e-6, 1_107_036_751.0, 24.385, 12_370.0);
        let value = appraise(mrna(), &[], JUNK, STOCK, &untouched);
        assert_eq!(value.note, Some(NOTE_VIRTUAL_RESERVES));
        assert!(value.tvl_usd.unwrap() < 0.01);
        let bought = pair("flapsh", None, 3.632e-8, 9.214e-6, 862_025_759.0, 31.3159, 15_886.0);
        let tvl = appraise(mrna(), &[], JUNK, STOCK, &bought).tvl_usd.unwrap();
        assert!((tvl - (31.3159 - 24.385) * 253.7).abs() < 5.0, "{tvl}");
    }

    #[test]
    fn full_range_pools_may_trade_at_their_reserve_ratio() {
        // Real KUAISHOUB/U pool on PancakeSwap v3; the stock moved away from its 7-day median.
        let pool = pair("pancakeswap", Some("v3"), 3.001082, 3.0036, 16_050.0, 48_232.0, 96_480.0);
        let value = appraise(reference(Some(3.17), Some(3.0), Some(3.0)), &[], STOCK, USDT, &pool);
        assert_eq!((value.price_usd, value.tvl_usd, value.note), (Some(3.0036), Some(96_480.0), None));
        // On Metric the live share price can vouch for it as well.
        let metric = pair("metric", None, 3.005109, 3.0051, 16_050.0, 48_232.0, 96_480.0);
        let value = appraise(reference(Some(3.17), Some(3.0), Some(3.0)), &[], STOCK, USDT, &metric);
        assert_eq!(value.price_usd, Some(3.0051));
    }

    #[test]
    fn a_broken_price_history_is_not_a_reference() {
        let row = |id, multiplier, feed, history| ReferenceRow {
            deployment_id: id,
            underlying_id: 7,
            multiplier,
            feed_share_price: feed,
            history,
            last_spot: None,
        };
        // SMHB: a dust pool had set its price to about $31,567 for days.
        let refs = build_references(&[
            row(1, 1.0, Some(454.77), Some(31_567.0)),
            row(2, 1.0, None, Some(453.56)),
        ]);
        assert_eq!(refs[&1].history, None);
        let pool = pair("uniswap", Some("v4"), 255.2901, 255.29, 0.9682, 246.9958, 494.18);
        assert_eq!(appraise(refs[&1].clone(), &[], STOCK, USDT, &pool).tvl_usd, Some(494.18));
        // An 8:1 split whose multiplier is not synced yet keeps its own history.
        let refs = build_references(&[
            row(1, 1.0, None, Some(716.0)),
            row(2, 1.0, Some(89.7), Some(89.5)),
        ]);
        assert_eq!(refs[&1].history, Some(716.0));
    }

    #[test]
    fn share_price_consensus_survives_a_poisoned_source() {
        let row = |id, multiplier, feed, history| ReferenceRow {
            deployment_id: id,
            underlying_id: 7,
            multiplier,
            feed_share_price: feed,
            history,
            last_spot: None,
        };
        let refs = build_references(&[
            row(1, 1.0, Some(89.7), None),
            row(2, 8.0, None, Some(716.0)),
            row(3, 1.0, None, Some(11_040.0)),
        ]);
        assert_eq!(refs[&2].share_adjusted, Some(89.7 * 8.0));
        assert_eq!(refs[&2].history, Some(716.0));

        // Two sources that contradict each other are not a consensus.
        let refs = build_references(&[row(1, 1.0, Some(10.0), None), row(2, 1.0, None, Some(900.0))]);
        assert_eq!(refs[&1].share_raw, None);
        let refs = build_references(&[row(1, 1.0, Some(10.0), None)]);
        assert_eq!(refs[&1].share_raw, Some(10.0));
    }
}
