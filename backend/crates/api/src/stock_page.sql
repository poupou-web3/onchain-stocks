WITH catalog AS MATERIALIZED (
    SELECT td.id, td.underlying_id, td.chain_id, td.issuer_id, td.token_symbol,
           td.contract_address, COALESCE(td.dividend_mode_override, i.dividend_mode) AS dividend_mode
    FROM token_deployments td
    JOIN chains c ON c.id = td.chain_id AND c.is_active
    JOIN issuers i ON i.id = td.issuer_id AND i.status = 'active'
    WHERE td.status = 'active'
), candidates AS (
    SELECT u.id, u.ticker
    FROM underlyings u
    JOIN catalog td ON td.underlying_id = u.id
    WHERE ($2::text[] IS NULL OR u.ticker = ANY($2))
    GROUP BY u.id
    HAVING ($1::text IS NULL
            OR strpos(LOWER(u.ticker), $1) > 0
            OR strpos(LOWER(u.name), $1) > 0
            OR strpos(LOWER(u.isin), $1) > 0
            OR BOOL_OR(strpos(LOWER(td.token_symbol), $1) > 0
                       OR strpos(LOWER(td.contract_address), $1) > 0))
       AND BOOL_OR(($3::text IS NULL OR td.chain_id = $3) AND ($4::text IS NULL OR td.issuer_id = $4))
       AND ($5::text IS NULL OR BOOL_OR(
            CASE WHEN $5 = 'auto_reinvest' THEN starts_with(td.dividend_mode, 'auto_reinvest')
                 ELSE td.dividend_mode = $5 END))
       AND (NOT $6::boolean OR COUNT(DISTINCT td.chain_id) >= 2)
), linked AS (
    SELECT td.underlying_id, td.chain_id, td.issuer_id, dp.id AS pool_id, dp.tvl_usd,
           dp.volume_24h_usd, dp.is_canonical_stable_pair AS stable
    FROM candidates u
    JOIN catalog td ON td.underlying_id = u.id
    JOIN pool_token_links ptl ON ptl.deployment_id = td.id
    JOIN dex_pools dp ON dp.id = ptl.pool_id
), overall AS (
    SELECT underlying_id, SUM(tvl_usd) AS tvl, SUM(volume_24h_usd) AS vol,
           SUM(tvl_usd) FILTER (WHERE stable) AS stable_tvl,
           SUM(volume_24h_usd) FILTER (WHERE stable) AS stable_vol, COUNT(*) AS pools
    FROM (SELECT DISTINCT underlying_id, pool_id, tvl_usd, volume_24h_usd, stable FROM linked) dp
    GROUP BY underlying_id
), venue_liquidity AS (
    SELECT underlying_id, chain_id, issuer_id, SUM(tvl_usd) AS tvl, SUM(volume_24h_usd) AS vol
    FROM (
        SELECT DISTINCT underlying_id, chain_id, issuer_id, pool_id, tvl_usd, volume_24h_usd
        FROM linked
        WHERE ($3 IS NULL OR chain_id = $3) AND ($4 IS NULL OR issuer_id = $4)
    ) dp
    GROUP BY underlying_id, chain_id, issuer_id
), best_venue AS (
    SELECT DISTINCT ON (underlying_id) underlying_id, tvl, vol
    FROM venue_liquidity
    ORDER BY underlying_id, tvl DESC, vol DESC, chain_id, issuer_id
), filtered AS (
    SELECT u.ticker, COALESCE(best.tvl, 0) AS best_tvl, COALESCE(all_pools.tvl, 0) AS total_tvl,
           COALESCE(all_pools.stable_tvl, 0) AS stable_tvl,
           COALESCE(all_pools.stable_vol, 0) AS stable_vol, COALESCE(all_pools.pools, 0) AS pools,
           COALESCE(CASE WHEN $3 IS NULL AND $4 IS NULL THEN all_pools.vol ELSE best.vol END, 0) AS volume
    FROM candidates u
    LEFT JOIN overall all_pools ON all_pools.underlying_id = u.id
    LEFT JOIN best_venue best ON best.underlying_id = u.id
    WHERE (NOT $7::boolean OR best.underlying_id IS NOT NULL)
      AND ($8::double precision IS NULL OR COALESCE(best.tvl, 0) >= $8)
)
SELECT (SELECT COUNT(*) FROM filtered) AS total,
       ARRAY(SELECT ticker FROM filtered /* page_order */ LIMIT $9 OFFSET $10) AS tickers
