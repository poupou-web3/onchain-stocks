import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { TokenDeploymentView } from '~/lib/types'
import { formatMultiplier, formatUsd } from '~/lib/format'
import type { QuoteTokenOption } from '~/lib/web3Meta'
import { chain } from '~/lib/chains'
import { shortProviderName } from '~/components/chips/Badges'
import { ChainDot, ChainPill } from '~/components/ui/primitives'

const LIQUID_THRESHOLD_USD = 1_000

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, close])
  return ref
}

function VenueSummary({ dep }: { dep: TokenDeploymentView }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ChainPill id={dep.chain_id} size="sm" />
      <span className="truncate text-[13px] font-medium text-ink">
        {shortProviderName(dep.issuer_id, dep.issuer_name)}
      </span>
      <span className="truncate font-mono text-xs text-muted">{dep.token_symbol}</span>
    </span>
  )
}

export function VenuePicker({
  deployments,
  selected,
  onSelect,
}: {
  deployments: TokenDeploymentView[]
  selected: TokenDeploymentView
  onSelect: (depId: number) => void
}) {
  const [open, setOpen] = useState(false)
  const [chainTab, setChainTab] = useState<string>('all')
  const [showLowLiq, setShowLowLiq] = useState(false)
  const close = useMemo(() => () => setOpen(false), [])
  const containerRef = useDismiss(open, close)

  const canSwitch = deployments.length > 1

  const presentChains = useMemo(
    () => Array.from(new Set(deployments.map((d) => d.chain_id))),
    [deployments],
  )

  const deepestId = useMemo(() => {
    let best: TokenDeploymentView | null = null
    for (const d of deployments) {
      if (d.all_tvl_usd > (best?.all_tvl_usd ?? 0)) best = d
    }
    return best && best.all_tvl_usd >= LIQUID_THRESHOLD_USD ? best.id : null
  }, [deployments])

  const scoped = useMemo(
    () => (chainTab === 'all' ? deployments : deployments.filter((d) => d.chain_id === chainTab)),
    [deployments, chainTab],
  )

  const { liquid, lowLiq } = useMemo(() => {
    const hi: TokenDeploymentView[] = []
    const lo: TokenDeploymentView[] = []
    for (const d of scoped) {
      if (d.all_tvl_usd >= LIQUID_THRESHOLD_USD) hi.push(d)
      else lo.push(d)
    }
    return { liquid: hi, lowLiq: lo }
  }, [scoped])

  const selectedIsLowLiq = lowLiq.some((d) => d.id === selected.id)
  const expandLowLiq = showLowLiq || liquid.length === 0 || selectedIsLowLiq

  const tvlText = selected.all_tvl_usd > 0 ? formatUsd(selected.all_tvl_usd) : 'No pools'

  if (!canSwitch) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-edge bg-canvas px-3 py-2">
        <VenueSummary dep={selected} />
        <span className="num shrink-0 text-xs text-dim">{tvlText}</span>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Venue: ${shortProviderName(selected.issuer_id, selected.issuer_name)} on ${chain(selected.chain_id).name}. Change venue`}
        onClick={() => {
          setOpen((v) => !v)
          setChainTab('all')
        }}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border bg-canvas px-3 py-2 text-left transition-colors ${
          open ? 'border-focus' : 'border-edge hover:border-strong'
        }`}
      >
        <VenueSummary dep={selected} />
        <span className="flex shrink-0 items-center gap-2">
          <span className="num text-xs text-dim">{tvlText}</span>
          <ChevronDown
            aria-hidden="true"
            className={`h-3.5 w-3.5 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Select tokenized stock venue"
          className="absolute inset-x-0 top-full z-40 mt-1.5 overflow-hidden rounded-xl border border-pop-line bg-pop shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
        >
          {deployments.length >= 4 && presentChains.length > 1 && (
            <div className="flex flex-wrap items-center gap-1 border-b border-strong px-2 py-2">
              <TabButton active={chainTab === 'all'} onClick={() => setChainTab('all')}>
                All {deployments.length}
              </TabButton>
              {presentChains.map((cid) => (
                <TabButton key={cid} active={chainTab === cid} onClick={() => setChainTab(cid)}>
                  <ChainDot id={cid} size={6} />
                  {chain(cid).short}
                </TabButton>
              ))}
            </div>
          )}

          <div className="max-h-72 space-y-0.5 overflow-y-auto p-1.5">
            {liquid.map((dep) => (
              <VenueOptionRow
                key={dep.id}
                dep={dep}
                selected={dep.id === selected.id}
                isDeepest={dep.id === deepestId}
                onPick={() => {
                  onSelect(dep.id)
                  setOpen(false)
                }}
              />
            ))}

            {lowLiq.length > 0 && (
              <>
                {liquid.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowLowLiq((v) => !v)}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[11px] font-medium text-muted transition-colors hover:bg-raised hover:text-dim"
                  >
                    <span>Under $1k liquidity or no pools ({lowLiq.length})</span>
                    <ChevronDown
                      aria-hidden="true"
                      className={`h-3 w-3 transition-transform ${expandLowLiq ? 'rotate-180' : ''}`}
                    />
                  </button>
                )}
                {expandLowLiq &&
                  lowLiq.map((dep) => (
                    <VenueOptionRow
                      key={dep.id}
                      dep={dep}
                      selected={dep.id === selected.id}
                      isDeepest={false}
                      dimmed
                      onPick={() => {
                        onSelect(dep.id)
                        setOpen(false)
                      }}
                    />
                  ))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors ${
        active ? 'bg-chip text-ink' : 'text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

function VenueOptionRow({
  dep,
  selected,
  isDeepest,
  dimmed = false,
  onPick,
}: {
  dep: TokenDeploymentView
  selected: boolean
  isDeepest: boolean
  dimmed?: boolean
  onPick: () => void
}) {
  const hasMult = Math.abs(dep.ui_multiplier - 1) > 0.0001

  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onPick}
      className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
        selected ? 'bg-selected ring-1 ring-inset ring-focus' : 'hover:bg-raised'
      } ${dimmed && !selected ? 'opacity-70 hover:opacity-100' : ''}`}
    >
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-1.5">
          <VenueSummary dep={dep} />
          {isDeepest && (
            <span className="rounded-full border border-up-line bg-up-bg px-1.5 text-[10px] font-medium leading-4 text-up">
              Deepest
            </span>
          )}
          {dep.is_wrapped && (
            <span className="rounded-full border border-strong px-1.5 text-[10px] font-medium leading-4 text-dim">
              Wrapped
            </span>
          )}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
          {dep.observed_pool_count > 0 ? (
            <span className="num">
              {dep.observed_pool_count} {dep.observed_pool_count === 1 ? 'pool' : 'pools'} ·{' '}
              {formatUsd(dep.all_volume_24h_usd)} 24h vol
            </span>
          ) : (
            <span>No DEX pools</span>
          )}
          {hasMult && (
            <>
              <span aria-hidden="true">·</span>
              <span className="num text-dim">{formatMultiplier(dep.ui_multiplier)} per token</span>
            </>
          )}
        </span>
      </span>

      <span className="flex shrink-0 items-center gap-2">
        <span className="text-right">
          <span className={`num block text-[13px] ${dep.all_tvl_usd > 0 ? 'font-medium text-ink' : 'text-faint'}`}>
            {dep.all_tvl_usd > 0 ? formatUsd(dep.all_tvl_usd) : '—'}
          </span>
          {dep.all_tvl_usd > 0 && <span className="block text-[10px] text-muted">TVL</span>}
        </span>
        <span className="flex w-4 justify-center">
          {selected && <Check aria-hidden="true" className="h-3.5 w-3.5 text-ink" />}
        </span>
      </span>
    </button>
  )
}

export function QuoteTokenPicker({
  options,
  selected,
  onSelect,
  ariaLabel,
}: {
  options: QuoteTokenOption[]
  selected: QuoteTokenOption | null
  onSelect: (address: string) => void
  ariaLabel: string
}) {
  const [open, setOpen] = useState(false)
  const close = useMemo(() => () => setOpen(false), [])
  const ref = useDismiss(open, close)

  if (options.length <= 1) {
    return (
      <div className="shrink-0 rounded-full border border-strong bg-raised px-3 py-1.5 text-[13px] font-semibold text-ink">
        {selected?.symbol ?? '—'}
      </div>
    )
  }

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 rounded-full border bg-raised px-3 py-1.5 text-[13px] font-semibold text-ink transition-colors ${
          open ? 'border-focus' : 'border-strong hover:border-focus'
        }`}
      >
        <span>{selected?.symbol ?? '—'}</span>
        <ChevronDown
          aria-hidden="true"
          className={`h-3.5 w-3.5 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute right-0 top-full z-40 mt-1.5 w-40 overflow-hidden rounded-xl border border-pop-line bg-pop p-1 shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
        >
          {options.map((opt) => {
            const isSelected = Boolean(selected && opt.address.toLowerCase() === selected.address.toLowerCase())
            return (
              <button
                key={opt.address}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onSelect(opt.address)
                  setOpen(false)
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                  isSelected ? 'bg-selected text-ink' : 'text-dim hover:bg-raised hover:text-ink'
                }`}
              >
                <span>
                  <span className="block text-[13px] font-semibold">{opt.symbol}</span>
                  <span className="block text-[11px] text-muted">{opt.isNative ? 'Native gas token' : 'Token'}</span>
                </span>
                {isSelected && <Check aria-hidden="true" className="h-3.5 w-3.5 text-ink" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
