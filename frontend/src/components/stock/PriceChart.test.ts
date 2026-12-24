import { describe, expect, it } from 'vitest'
import type { MarketSnapshotPoint } from '~/lib/types'
import { buildPriceSeries } from './PriceChart'

function snap(deployment_id: number, captured_at: string, spot_price_usd: number | null, all_tvl_usd: number, ui_multiplier = 1) {
  return { deployment_id, captured_at, spot_price_usd, all_tvl_usd, ui_multiplier } as MarketSnapshotPoint
}

describe('buildPriceSeries', () => {
  it('merges chains synced minutes apart into one point per run', () => {
    const series = buildPriceSeries([
      snap(1, '2026-12-24T14:00:00Z', 142, 5_000_000),
      snap(2, '2026-12-24T14:01:30Z', 142.4, 6_000_000),
      snap(3, '2026-12-24T14:03:00Z', 127.14, 3_000_000), // stale venue
      snap(1, '2026-12-24T16:00:00Z', 143, 5_000_000),
      snap(2, '2026-12-24T16:01:30Z', 143.2, 6_000_000),
      snap(3, '2026-12-24T16:03:00Z', 127.14, 3_000_000),
    ])
    expect(series.map((p) => p.price)).toEqual([142, 143])
  })

  it('is not moved by one venue with a broken price', () => {
    const series = buildPriceSeries([
      snap(1, '2026-12-24T16:00:00Z', 143, 5_800_000),
      snap(2, '2026-12-24T16:01:00Z', 142.8, 6_800_000),
      snap(3, '2026-12-24T16:04:00Z', 11_040.59, 6_000_000),
    ])
    expect(series).toEqual([{ t: Date.parse('2026-12-24T16:04:00Z'), price: 143 }])
  })

  it('compares share prices, ignores thin venues and skips runs without a price', () => {
    const series = buildPriceSeries([
      snap(1, '2026-12-24T14:00:00Z', null, 0),
      snap(1, '2026-12-24T16:00:00Z', 720, 100_000, 8),
      snap(2, '2026-12-24T16:01:00Z', 500, 200),
    ])
    expect(series.map((p) => p.price)).toEqual([90])
  })
})
