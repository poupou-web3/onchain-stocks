import { useEffect, useState } from 'react'
import type { Ranked } from '~/lib/estimate'
import { parseUsdInput, presetLabel, TRADE_PRESETS } from '~/lib/estimate'
import { chain } from '~/lib/chains'
import { formatPrice, formatUsd } from '~/lib/format'
import { issuerName } from '~/lib/issuers'
import { LIQUID_VENUE_USD, sharePrice, type PriceSummary, type TradeVenue } from '~/lib/venues'
import { BuySellToggle, ChainDot, listJoin } from '~/components/ui/primitives'
import { BestChip, fmtReceive, fmtVsBest, TagChip, VenueCardList, venueTag } from '~/components/trade/VenueList'

const TH = 'px-[7px] py-2.5 font-medium'
const TD = 'px-[7px] py-[11px] align-middle'

export function TradeSizeInput({
  side,
  usd,
  onUsdChange,
}: {
  side: 'buy' | 'sell'
  usd: number
  onUsdChange: (usd: number) => void
}) {
  const [text, setText] = useState(String(usd))
  useEffect(() => {
    if (Math.abs(parseUsdInput(text) - usd) > 0.004) setText(String(Math.round(usd * 100) / 100))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usd])
  return (
    <label className="flex h-9 items-center gap-1.5 rounded-lg border border-strong bg-canvas px-2.5 text-[13px] text-muted">
      <span>{side === 'buy' ? 'Buy for' : 'Sell worth'}</span>
      <span className="text-ink">$</span>
      <input
        value={text}
        onChange={(e) => {
          const value = e.target.value
          if (value !== '' && !/^[\d,]*\.?\d*$/.test(value)) return
          setText(value)
          onUsdChange(parseUsdInput(value))
        }}
        inputMode="decimal"
        aria-label="Trade size in US dollars"
        className="num w-[84px] border-0 bg-transparent text-[15px] font-semibold text-ink outline-none"
      />
    </label>
  )
}

export function PresetButtons({ usd, onUsdChange }: { usd: number; onUsdChange: (usd: number) => void }) {
  return (
    <>
      {TRADE_PRESETS.map((p) => {
        const on = Math.abs(usd - p) < 0.005
        return (
          <button
            key={p}
            type="button"
            aria-pressed={on}
            onClick={() => onUsdChange(p)}
            className={`h-[30px] rounded-[7px] border px-2.5 text-xs font-medium transition-colors ${
              on ? 'border-focus bg-chip text-ink' : 'border-edge bg-transparent text-dim hover:border-focus'
            }`}
          >
            {presetLabel(p)}
          </button>
        )
      })}
    </>
  )
}

/** Where each liquid venue's share price sits, dot size by liquidity. */
function PriceDots({ summary, ticker }: { summary: PriceSummary; ticker: string }) {
  const { liquid, min, max, median } = summary
  if (liquid.length < 2 || min == null || max == null || median == null) return null
  const pad = Math.max((max - min) * 0.08, max * 0.0005)
  const lo = min - pad
  const hi = max + pad
  const x = (p: number) => ((p - lo) / (hi - lo)) * 100
  const maxTvl = Math.max(...liquid.map((v) => v.tvl))
  return (
    <div className="px-4 pb-4 sm:px-6">
      {/* Median label above the track, so it never collides with the min and max labels below. */}
      <div className="num relative h-4 text-[11px] text-dim" aria-hidden="true">
        <span
          className="absolute -translate-x-1/2 whitespace-nowrap"
          style={{ left: `${Math.min(85, Math.max(15, x(median)))}%` }}
        >
          Median {formatPrice(median)}
        </span>
      </div>
      <div
        className="relative h-[34px]"
        role="img"
        aria-label={`${ticker} share price on ${liquid.length} venues with at least ${formatUsd(LIQUID_VENUE_USD)}: from ${formatPrice(min)} to ${formatPrice(max)}, median ${formatPrice(median)}.`}
      >
        <div className="absolute inset-x-0 top-4 h-0.5 bg-line" />
        <div className="absolute top-1 h-[26px] w-px bg-faint" style={{ left: `${x(median)}%` }} />
        {liquid.map((v) => {
          const p = sharePrice(v)!
          const size = 6 + Math.round(Math.sqrt(v.tvl / maxTvl) * 8)
          return (
            <span
              key={v.id}
              title={`${issuerName(v.issuer, v.issuerName)} on ${chain(v.chain).name} · ${formatPrice(p)} · ${formatUsd(v.tvl)}`}
              className="absolute top-[17px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface"
              style={{ left: `${x(p)}%`, width: size, height: size, background: chain(v.chain).color }}
            />
          )
        })}
      </div>
      <div className="num relative h-4 text-[11px] text-muted" aria-hidden="true">
        <span className="absolute left-0">{formatPrice(min)}</span>
        <span className="absolute right-0">{formatPrice(max)}</span>
      </div>
    </div>
  )
}

export function WhereToTrade({
  ticker,
  ranked,
  summary,
  side,
  onSideChange,
  usd,
  onUsdChange,
  selectedId,
  onSelect,
}: {
  ticker: string
  ranked: Ranked<TradeVenue>[]
  summary: PriceSummary
  side: 'buy' | 'sell'
  onSideChange: (s: 'buy' | 'sell') => void
  usd: number
  onUsdChange: (usd: number) => void
  selectedId: number | null
  onSelect: (id: number) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const liquid = ranked.filter((r) => r.item.tvl >= LIQUID_VENUE_USD)
  const small = ranked.filter((r) => r.item.tvl < LIQUID_VENUE_USD)
  const shown = showAll || liquid.length === 0 ? ranked : liquid
  const maxTvl = Math.max(1, ...shown.map((r) => r.item.tvl))

  const smallWithPools = small.filter((r) => r.item.pools > 0)
  const noPools = small.length - smallWithPools.length
  const smallNames = listJoin(
    [...new Set(smallWithPools.map((r) => `${issuerName(r.item.issuer, r.item.issuerName)} on ${chain(r.item.chain).short}`))].slice(0, 4),
  )
  const smallNote =
    small.length === 0
      ? ''
      : `${small.length} more venue${small.length === 1 ? '' : 's'} under ${formatUsd(LIQUID_VENUE_USD)} liquidity` +
        (smallWithPools.length > 0 ? ` (${smallNames}${noPools ? `, plus ${noPools} with no pools yet` : ''})` : noPools ? ', with no pools yet' : '')

  return (
    <section aria-labelledby="where-to-trade" className="@container overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-1 pt-[18px] sm:px-6">
        <h2 id="where-to-trade" className="m-0 text-base font-semibold">
          Where to trade {ticker}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <BuySellToggle side={side} onChange={onSideChange} size="sm" />
          <TradeSizeInput side={side} usd={usd} onUsdChange={onUsdChange} />
          <PresetButtons usd={usd} onUsdChange={onUsdChange} />
        </div>
      </div>
      <p className="m-0 px-4 pb-3 pt-1 text-xs text-muted sm:px-6">
        Ranked by what you get for ${usd.toLocaleString('en-US', { maximumFractionDigits: 2 })}, after pool fee, network fee and price
        impact. Estimates from the liquidity each route can reach; the swap panel shows the live quote.
      </p>
      <PriceDots summary={summary} ticker={ticker} />

      {/* Comparison table when the section is at least 800px wide, cards otherwise. */}
      <div className="hidden overflow-x-auto @min-[800px]:block">
        <table className="w-full min-w-[800px] table-fixed border-collapse text-left">
          <colgroup>
            <col />
            <col style={{ width: 84 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 64 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 156 }} />
            <col style={{ width: 100 }} />
          </colgroup>
          <caption className="sr-only">
            {ticker} venues ranked for a ${usd} {side}
          </caption>
          <thead>
            <tr className="border-t border-row text-xs text-muted">
              <th scope="col" className={`${TH} pl-6`}>Venue</th>
              <th scope="col" className={`${TH} text-right`}>Price</th>
              <th scope="col" className={TH}>Liquidity</th>
              <th scope="col" className={`${TH} text-right`} title="How far your own trade moves the pool price">
                Impact
              </th>
              <th scope="col" className={`${TH} text-right`} title="Pool fee, network fee and, for in-app swaps, the 0.01% interface fee">
                Fees
              </th>
              <th scope="col" className={`${TH} text-right text-ink`}>
                You receive ↓ <span className="font-normal text-muted">· vs best</span>
              </th>
              <th scope="col" className={`${TH} pr-4`}>
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const v = r.item
              const m = chain(v.chain)
              const on = v.id === selectedId
              const tag = venueTag(v)
              const has = r.est.out > 0
              return (
                <tr
                  key={v.id}
                  className={`border-t border-row transition-colors ${
                    on ? 'bg-[#121722]' : 'hover:bg-hover'
                  }`}
                >
                  <th scope="row" className={`${TD} pl-6 text-left font-normal`}>
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-sm font-semibold">{issuerName(v.issuer, v.issuerName)}</span>
                      <span className="font-mono text-xs text-muted">{v.symbol}</span>
                    </span>
                    <span className="mt-px flex items-center gap-1.5 text-xs">
                      <ChainDot id={v.chain} />
                      <span style={{ color: m.light }}>{m.name}</span>
                    </span>
                    {tag && (
                      <span className="mt-1 block">
                        <TagChip tag={tag} wrap />
                      </span>
                    )}
                  </th>
                  <td className={`${TD} num text-right font-medium`}>{formatPrice(v.price)}</td>
                  <td className={TD}>
                    <span className="flex items-center gap-2">
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-row">
                        <span
                          className="block h-full"
                          style={{ width: `${Math.max(1, (v.tvl / maxTvl) * 100)}%`, background: m.color }}
                        />
                      </span>
                      <span className="num w-14 text-right text-xs text-dim">{formatUsd(v.tvl)}</span>
                    </span>
                    {m.swap === 'uniswap' && v.outsideRouteUsd > v.routeDepthUsd && v.outsideRouteUsd >= 10_000 && (
                      <span className="num mt-0.5 block text-right text-[11px] text-warn-soft">
                        {formatUsd(v.routeDepthUsd)} Uniswap
                      </span>
                    )}
                  </td>
                  <td
                    className={`${TD} num text-right text-[13px] ${
                      !has ? 'text-faint' : r.est.impact > 0.05 ? 'text-warn' : r.est.impact > 0.01 ? 'text-warn-soft' : 'text-dim'
                    }`}
                  >
                    {has ? `${(r.est.impact * 100).toFixed(2)}%` : '—'}
                  </td>
                  <td className={`${TD} text-right`}>
                    {has ? (
                      <>
                        <span className="num block text-[13px]">${r.est.feesUsd.toFixed(2)}</span>
                        <span className="num block whitespace-nowrap text-[11px] text-muted">
                          {(r.est.poolFee * 100).toFixed(2)}% + ${r.est.gasUsd.toFixed(2)} gas
                        </span>
                      </>
                    ) : (
                      <span className="text-faint">—</span>
                    )}
                  </td>
                  <td className={`${TD} text-right`}>
                    <span className={`num block text-sm ${has ? 'font-semibold' : 'text-faint'}`}>{fmtReceive(r, side)}</span>
                    {has && (
                      <span className="mt-0.5 block">
                        {r.isBest ? <BestChip /> : <span className="num text-[11px] text-muted">{fmtVsBest(r)}</span>}
                      </span>
                    )}
                  </td>
                  <td className={`${TD} pr-4 text-right`}>
                    <button
                      type="button"
                      aria-pressed={on}
                      aria-label={`${on ? 'Selected' : 'Trade'}: ${issuerName(v.issuer, v.issuerName)} on ${m.name}`}
                      onClick={() => onSelect(v.id)}
                      className={`h-[30px] rounded-[7px] border px-3 text-xs font-semibold transition-colors ${
                        on ? 'border-ink bg-ink text-canvas' : 'border-strong bg-transparent text-ink hover:border-focus'
                      }`}
                    >
                      {on ? 'Selected' : 'Trade'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="@min-[800px]:hidden">
        <VenueCardList ranked={shown} side={side} selectedId={selectedId} onSelect={onSelect} maxTvl={maxTvl} />
      </div>

      {small.length > 0 && liquid.length > 0 && (
        <div className="flex items-start justify-between gap-3 border-t border-row px-4 py-3 text-[13px] text-muted sm:px-6">
          <span>{showAll ? `Showing every venue, including ${small.length} under ${formatUsd(LIQUID_VENUE_USD)}.` : smallNote}</span>
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="shrink-0 border-0 bg-transparent p-0 text-[13px] font-medium text-ink"
          >
            {showAll ? 'Show fewer' : 'Show all'}
          </button>
        </div>
      )}
    </section>
  )
}
