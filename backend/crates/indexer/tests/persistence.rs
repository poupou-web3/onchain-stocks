use domain::RawCatalogToken;
use indexer::persistence::{record_snapshots, upsert_catalog_tokens};
use serde_json::json;
use sqlx::PgPool;

fn catalog() -> Vec<RawCatalogToken> {
    (0..4)
        .map(|index| {
            serde_json::from_value(json!({
                "chain_id": "solana",
                "issuer_id": "backpack",
                "underlying_ticker": format!("FIX{index}"),
                "underlying_isin": format!("US000000000{index}"),
                "underlying_name": format!("Fixture {index}"),
                "instrument_type": "Stock",
                "contract_address": format!("FixtureMint{index}"),
                "is_wrapped": false,
                "token_symbol": format!("FIX{index}.US"),
                "token_name": format!("Fixture {index}"),
                "decimals": 8,
                "status": "active",
                "catalog_source_url": "https://example.test/catalog"
            }))
            .unwrap()
        })
        .collect()
}

#[sqlx::test(migrations = "../../migrations")]
#[ignore = "requires a PostgreSQL test server via DATABASE_URL"]
async fn reconciles_complete_catalogs_without_reassigning_security_identity(pool: PgPool) {
    let tokens = catalog();
    assert_eq!(upsert_catalog_tokens(&pool, &tokens).await.unwrap(), 4);
    assert!(upsert_catalog_tokens(&pool, &tokens[..2]).await.is_err());

    let mut renamed = tokens[..3].to_vec();
    renamed[0].underlying_ticker = "ALIAS".into();
    assert_eq!(upsert_catalog_tokens(&pool, &renamed).await.unwrap(), 3);
    let status: (String, i16) = sqlx::query_as(
        "SELECT status, catalog_missing_runs FROM token_deployments WHERE token_symbol = 'FIX3.US'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(status, ("active".into(), 1));

    let mut conflict = tokens.clone();
    conflict[0].underlying_isin = Some("US9999999999".into());
    assert!(upsert_catalog_tokens(&pool, &conflict).await.is_err());
    assert_eq!(upsert_catalog_tokens(&pool, &renamed).await.unwrap(), 3);
    let status: (String, i16) = sqlx::query_as(
        "SELECT status, catalog_missing_runs FROM token_deployments WHERE token_symbol = 'FIX3.US'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(status, ("not_observed".into(), 2));
    let tickers: Vec<String> = sqlx::query_scalar("SELECT ticker FROM underlyings ORDER BY ticker")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(tickers, ["FIX0", "FIX1", "FIX2", "FIX3"]);
    assert_eq!(upsert_catalog_tokens(&pool, &tokens).await.unwrap(), 4);
    let restored: (String, i16) = sqlx::query_as(
        "SELECT status, catalog_missing_runs FROM token_deployments WHERE token_symbol = 'FIX3.US'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(restored, ("active".into(), 0));
}

#[sqlx::test(migrations = "../../migrations")]
#[ignore = "requires a PostgreSQL test server via DATABASE_URL"]
async fn records_each_fresh_dex_observation_once(pool: PgPool) {
    upsert_catalog_tokens(&pool, &catalog()).await.unwrap();
    sqlx::query(
        "UPDATE token_deployments
         SET observed_pool_count = 1,
             dex_synced_at = NOW() - CASE WHEN token_symbol = 'FIX0.US'
                                         THEN INTERVAL '1 minute' ELSE INTERVAL '1 hour' END",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(record_snapshots(&pool).await.unwrap(), 1);
    assert_eq!(record_snapshots(&pool).await.unwrap(), 0);
    let row: (String, bool) = sqlx::query_as(
        "SELECT td.token_symbol, ms.captured_at = td.dex_synced_at
         FROM market_snapshots ms JOIN token_deployments td ON td.id = ms.deployment_id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(row, ("FIX0.US".into(), true));
    let chain_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM chain_snapshots")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(chain_count, 1);
}
