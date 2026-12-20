import { useEffect, useMemo, useState, type ComponentType } from 'react'
import type { StockDetailResponse } from '~/lib/types'
import { chain } from '~/lib/chains'
import { formatPrice, formatUsd } from '~/lib/format'
import { issuerName } from '~/lib/issuers'
import { parseUsdInput, presetLabel, TRADE_PRESETS, type Ranked } from '~/lib/estimate'
import { externalTradeUrl, type TradeVenue } from '~/lib/venues'
import { ArrowUpRightIcon, BuySellToggle, ChainPill, ShieldCheckIcon, WarnIcon } from '~/components/ui/primitives'
import type { SwapSelectionOverride, UniswapSwapWidgetProps } from '~/components/trade/UniswapSwapWidget'

let loadedEvmSwap: ComponentType<UniswapSwapWidgetProps> | null = null
let evmSwapPromise: Promise<ComponentType<UniswapSwapWidgetProps>> | null = null

function loadEvmSwapIsland(): Promise<ComponentType<UniswapSwapWidgetProps>> {
  if (loadedEvmSwap) return Promise.resolve(loadedEvmSwap)
  if (!evmSwapPromise) {
    evmSwapPromise = import('./EvmSwapIsland').then((m) => {
      loadedEvmSwap = m.default
      return loadedEvmSwap
    })
  }
  return evmSwapPromise
}

export interface TradePanelProps {
  ticker: string
  stockName: string
  detail: Pick<StockDetailResponse, 'deployments' | 'pools'>
  /** Every venue ranked for the current side and size, best first. */
  ranked: Ranked<TradeVenue>[]
  selected: TradeVenue | null
  side: 'buy' | 'sell'
  usd: number
  refPrice: number | null
  onSideChange: (side: 'buy' | 'sell') => void
  onUsdChange: (usd: number) => void
  onSelect: (venueId: number) => void
  /** Pool or quote token pinned from a link, applied once to the in-app swap. */
  pinned?: { poolId?: string | null; quoteAddress?: string | null } | null
  onClearPinned?: () => void
  className?: string
}

function fmtTokens(n: number) {
  if (!(n > 0)) return '0'
  return n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toFixed(4)
}

function fmtUsd2(n: number) {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** Hint shown when the selected venue is not the best one at this size. */
export function BestVenueHint({
  ranked,
  selectedId,
  onSelect,
}: {
  ranked: Ranked<TradeVenue>[]
  selectedId: number | null
  onSelect: (id: number) => void
}) {
  const best = ranked[0]
  const current = ranked.find((r) => r.item.id === selectedId)
  if (!best || !best.isBest || !current || current.item.id === best.item.id) return null
  const more = current.est.value > 0 ? (best.est.value / current.est.value - 1) * 100 : null
  if (more !== null && more < 0.05) return null
  return (
    <div className="flex items-start gap-2 rounded-lg border border-warn-line bg-warn-bg px-3 py-2.5 text-xs text-warn-soft">
      <span className="mt-px shrink-0">
        <WarnIcon />
      </span>
      <span className="min-w-0 flex-1">
        {issuerName(best.item.issuer, best.item.issuerName)} on {chain(best.item.chain).name}{' '}
        {more === null ? 'can fill this size.' : `gives ${more.toFixed(2)}% more at this size.`}{' '}
        <button
          type="button"
          onClick={() => onSelect(best.item.id)}
          className="border-0 bg-transparent p-0 font-semibold text-warn underline underline-offset-2"
        >
          Switch
        </button>
      </span>
    </div>
  )
}

export function TradePanel(props: TradePanelProps) {
  const { selected, className = '' } = props
  const wrap = `flex flex-col gap-2.5 rounded-[14px] border border-line bg-surface p-4 ${className}`

  if (!selected) {
    return (
      <aside aria-label="Swap" className={wrap}>
        <p className="m-0 text-[13px] text-dim">No venue holds a priced pool for this stock yet.</p>
      </aside>
    )
  }

  if (chain(selected.chain).swap === 'uniswap') {
    return (
      <aside aria-label="Swap" className={className}>
        <EvmPanel {...props} selected={selected} />
      </aside>
    )
  }
  return (
    <aside aria-label="Swap" className={wrap}>
      <EstimatePanel {...props} selected={selected} />
    </aside>
  )
}

function EvmPanel({
  ticker,
  stockName,
  detail,
  ranked,
  selected,
  side,
  usd,
  onSideChange,
  onSelect,
  refPrice,
  pinned,
  onClearPinned,
}: TradePanelProps & { selected: TradeVenue }) {
  // Same conversion as the ranking: the size is valued at the reference share price.
  const tokenPrice = refPrice && refPrice > 0 ? refPrice * selected.mult : selected.price ?? 0
  // The swap takes stablecoin for a buy and tokens for a sell.
  const amount = side === 'buy' ? String(Math.round(usd * 100) / 100) : tokenPrice > 0 ? (usd / tokenPrice).toFixed(6) : ''

  const override = useMemo<SwapSelectionOverride>(
    () => ({
      deploymentId: selected.id,
      side,
      amount,
      ...(pinned?.poolId !== undefined ? { poolId: pinned.poolId } : {}),
      ...(pinned?.quoteAddress ? { quoteAddress: pinned.quoteAddress } : {}),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected.id, side, amount, pinned?.poolId, pinned?.quoteAddress],
  )

  const [SwapIsland, setSwapIsland] = useState<ComponentType<UniswapSwapWidgetProps> | null>(() => loadedEvmSwap)

  useEffect(() => {
    if (SwapIsland) return
    let cancelled = false
    void loadEvmSwapIsland().then((Comp) => {
      if (!cancelled) setSwapIsland(() => Comp)
    })
    return () => {
      cancelled = true
    }
  }, [SwapIsland])

  if (!SwapIsland) {
    return (
      <div className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-4 text-[13px] text-dim">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-ink">
            {side === 'buy' ? 'Buy' : 'Sell'} {selected.symbol}
          </span>
          <ChainPill id={selected.chain} short={false} />
        </div>
        <div className="h-[104px] animate-pulse rounded-[10px] bg-raised" />
        <div className="h-[84px] animate-pulse rounded-[10px] bg-raised" />
        <div className="h-[46px] animate-pulse rounded-[10px] bg-chip" />
        <p className="m-0 text-xs text-muted">Loading live Uniswap quote engine…</p>
      </div>
    )
  }

  return (
    <SwapIsland
      ticker={ticker}
      stockName={stockName}
      deployments={detail.deployments}
      pools={detail.pools}
      referencePriceUsd={refPrice}
      selectionOverride={override}
      onClearForcedPool={onClearPinned}
      onSideChange={onSideChange}
      onDeploymentChange={onSelect}
      belowQuote={<BestVenueHint ranked={ranked} selectedId={selected.id} onSelect={onSelect} />}
    />
  )
}

function EstimatePanel({
  ranked,
  selected,
  side,
  usd,
  refPrice,
  onSideChange,
  onUsdChange,
  onSelect,
}: TradePanelProps & { selected: TradeVenue }) {
  const m = chain(selected.chain)
  const isJupiter = m.swap === 'jupiter'
  const entry = ranked.find((r) => r.item.id === selected.id)
  const est = entry?.est
  // Same conversion as the ranking: the size is valued at the reference share price.
  const tokenPrice = refPrice && refPrice > 0 ? refPrice * selected.mult : selected.price ?? 0
  const name = issuerName(selected.issuer, selected.issuerName)

  // Buy is typed in USD, sell in tokens; both drive the page's USD size.
  const external = side === 'buy' ? usd : tokenPrice > 0 ? usd / tokenPrice : 0
  const [text, setText] = useState(() => (side === 'buy' ? String(usd) : fmtTokens(external)))
  useEffect(() => {
    const parsed = parseUsdInput(text)
    if (Math.abs(parsed - external) > Math.max(1e-6, external * 1e-6)) {
      setText(side === 'buy' ? String(Math.round(usd * 100) / 100) : external > 0 ? external.toFixed(4) : '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, usd, tokenPrice])

  const onType = (value: string) => {
    if (value !== '' && !/^[\d,]*\.?\d*$/.test(value)) return
    setText(value)
    const n = parseUsdInput(value)
    onUsdChange(side === 'buy' ? n : n * tokenPrice)
  }

  const url = externalTradeUrl(selected, side)
  const payAsset = side === 'buy' ? m.stable : selected.symbol
  const outAsset = side === 'buy' ? selected.symbol : m.stable
  const out = est?.out ?? 0
  const minOut = out * 0.995
  const impact = est?.impact ?? 0

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <BuySellToggle side={side} onChange={onSideChange} />
        <ChainPill id={selected.chain} short={false} />
      </div>
      <div className="flex flex-wrap items-baseline gap-1.5 text-[13px] text-dim">
        <span className="font-semibold text-ink">{selected.symbol}</span>
        <span>by {name}</span>
      </div>

      <div className="relative flex flex-col gap-1">
        <label className="block rounded-[10px] bg-raised p-3.5">
          <span className="flex justify-between text-xs text-muted">
            <span>{side === 'buy' ? 'You pay' : 'You sell'}</span>
            <span style={{ color: m.light }}>on {m.name}</span>
          </span>
          <span className="mt-1.5 flex items-center gap-2.5">
            <input
              value={text}
              onChange={(e) => onType(e.target.value)}
              inputMode="decimal"
              placeholder="0.00"
              aria-label={side === 'buy' ? `Amount of ${m.stable} to pay` : `Amount of ${selected.symbol} to sell`}
              className="num min-w-0 flex-1 border-0 bg-transparent text-[28px] font-medium text-ink outline-none"
            />
            <span className="rounded-full bg-chip px-2.5 py-1.5 text-[13px] font-semibold">{payAsset}</span>
          </span>
          <span className="mt-2.5 flex flex-wrap gap-1.5">
            {TRADE_PRESETS.map((p) => {
              const on = Math.abs(usd - p) < 0.005
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onUsdChange(p)}
                  className={`h-[26px] rounded-md border px-2.5 text-xs font-medium transition-colors ${
                    on ? 'border-focus bg-chip text-ink' : 'border-edge bg-transparent text-dim hover:border-focus'
                  }`}
                >
                  {presetLabel(p)}
                </button>
              )
            })}
          </span>
          {side === 'sell' && usd > 0 && (
            <span className="num mt-2 block text-xs text-muted">≈ {fmtUsd2(usd)} at the reference price</span>
          )}
        </label>
        <button
          type="button"
          onClick={() => onSideChange(side === 'buy' ? 'sell' : 'buy')}
          aria-label="Switch direction"
          className="absolute left-1/2 top-[58%] z-10 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-lg border-[3px] border-surface bg-chip text-ink hover:bg-strong"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4" />
          </svg>
        </button>
        <div className="rounded-[10px] bg-raised p-3.5">
          <div className="text-xs text-muted">You receive (estimate)</div>
          <div className="mt-1.5 flex items-center gap-2.5">
            <span className="num min-w-0 flex-1 truncate text-[28px] font-medium">
              {side === 'buy' ? fmtTokens(out) : out.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <span className="rounded-full bg-chip px-2.5 py-1.5 text-[13px] font-semibold">{outAsset}</span>
          </div>
        </div>
      </div>

      <dl className="m-0 mt-0.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-[13px]">
        <dt className="text-muted">Route</dt>
        <dd className="m-0 text-right">{m.route}</dd>
        <dt className="text-muted">Venue price</dt>
        <dd className="num m-0 text-right">
          {formatPrice(selected.price)}
          {refPrice && selected.price ? (
            <span className="ml-1.5 text-muted">
              {(((selected.price / (selected.mult || 1)) / refPrice - 1) * 10_000).toFixed(0)} bps vs ref
            </span>
          ) : null}
        </dd>
        <dt className="text-muted">Price impact</dt>
        <dd className={`num m-0 text-right ${impact > 0.01 ? 'text-warn-soft' : ''}`}>{(impact * 100).toFixed(2)}%</dd>
        <dt className="text-muted">Fees</dt>
        <dd className="num m-0 text-right">
          {est ? (
            <>
              {fmtUsd2(est.feesUsd)}{' '}
              <span className="text-muted">
                ({(est.poolFee * 100).toFixed(2)}% + {fmtUsd2(est.gasUsd)} gas)
              </span>
            </>
          ) : (
            '—'
          )}
        </dd>
        <dt className="text-muted">Minimum at 0.5%</dt>
        <dd className="num m-0 text-right">
          {side === 'buy' ? `${fmtTokens(minOut)} ${selected.symbol}` : `${fmtUsd2(minOut)} ${m.stable}`}
        </dd>
        <dt className="text-muted">Pool liquidity</dt>
        <dd className="num m-0 text-right">{formatUsd(selected.routeDepthUsd)}</dd>
      </dl>

      <BestVenueHint ranked={ranked} selectedId={selected.id} onSelect={onSelect} />

      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 flex h-[46px] items-center justify-center gap-2 rounded-[10px] bg-ink text-sm font-semibold text-canvas no-underline hover:bg-white"
        >
          {isJupiter ? `Open ${side === 'buy' ? 'buy' : 'sell'} in Jupiter` : 'Open pool on DEX Screener'}
          <ArrowUpRightIcon />
        </a>
      ) : (
        <span className="mt-1 flex h-[46px] items-center justify-center rounded-[10px] border border-strong text-sm text-dim">
          No pool to open yet
        </span>
      )}
      <p className="m-0 flex items-start gap-1.5 text-xs text-muted">
        <span className="mt-px shrink-0 text-up">
          <ShieldCheckIcon />
        </span>
        <span>
          {isJupiter
            ? `Jupiter opens with ${payAsset} → ${outAsset} selected. You sign in ${m.wallet}. Stocks 0nchain does not sign Solana swaps yet.`
            : `Trade this venue through ${m.route} in ${m.wallet}. Stocks 0nchain lists it for research and does not sign swaps on ${m.name}.`}
        </span>
      </p>
    </>
  )
}
