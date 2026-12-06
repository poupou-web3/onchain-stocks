import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { TokenDeploymentView } from '~/lib/types'
import { formatMultiplier, formatUsd } from '~/lib/format'
import type { QuoteTokenOption } from '~/lib/web3'
import { chainMeta, shortProviderName } from '~/components/chips/Badges'

const LIQUID_THRESHOLD_USD = 1_000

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
  const containerRef = useRef<HTMLDivElement>(null)

  const selectedMeta = chainMeta(selected.chain_id)
  const canSwitch = deployments.length > 1

  useEffect(() => {
    if (!open) return
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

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
    () =>
      chainTab === 'all'
        ? deployments
        : deployments.filter((d) => d.chain_id === chainTab),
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

  if (!canSwitch) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#0b1117]/80 px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${selectedMeta.dot}`} />
          <span className="font-mono font-bold text-white">{selected.token_symbol}</span>
          <span className="truncate text-slate-400">
            {shortProviderName(selected.issuer_id, selected.issuer_name)}
          </span>
          <span
            className={`inline-flex shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${selectedMeta.pill}`}
          >
            {selectedMeta.short}
          </span>
        </div>
        <div className="shrink-0 font-mono text-[11px] text-slate-300 tabular-nums">
          {selected.all_tvl_usd > 0 ? formatUsd(selected.all_tvl_usd) : 'Catalog'}
        </div>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v)
          setChainTab('all')
        }}
        className={`flex w-full items-center justify-between gap-2 rounded-xl border bg-[#0b1117] px-3 py-2 text-left text-xs transition ${
          open
            ? 'border-emerald-500/50 ring-1 ring-emerald-500/20'
            : 'border-slate-800 hover:border-slate-700'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${selectedMeta.dot}`} />
          <span className="font-mono font-bold text-white">{selected.token_symbol}</span>
          <span className="truncate text-slate-400">
            {shortProviderName(selected.issuer_id, selected.issuer_name)}
          </span>
          <span
            className={`inline-flex shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${selectedMeta.pill}`}
          >
            {selectedMeta.short}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[11px] font-semibold tabular-nums text-slate-200">
            {selected.all_tvl_usd > 0 ? formatUsd(selected.all_tvl_usd) : 'Catalog'}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </div>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Select tokenized stock venue"
          className="absolute inset-x-0 top-full z-40 mt-1.5 overflow-hidden rounded-xl border border-slate-700/80 bg-[#0f1721] shadow-2xl shadow-black/70"
        >
          {/* Optional Chain Filter Strip when 4+ venues span multiple chains */}
          {deployments.length >= 4 && presentChains.length > 1 && (
            <div className="flex flex-wrap items-center gap-1 border-b border-slate-800/80 bg-[#0b1117]/80 px-2.5 py-2">
              <button
                type="button"
                onClick={() => setChainTab('all')}
                className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition ${
                  chainTab === 'all'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                All ({deployments.length})
              </button>
              {presentChains.map((cid) => {
                const cm = chainMeta(cid)
                const active = chainTab === cid
                return (
                  <button
                    key={cid}
                    type="button"
                    onClick={() => setChainTab(cid)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium transition ${
                      active
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${cm.dot}`} />
                    {cm.short}
                  </button>
                )
              })}
            </div>
          )}

          <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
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
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[10px] font-medium text-slate-500 transition hover:bg-slate-800/40 hover:text-slate-300"
                  >
                    <span>
                      Low liquidity &amp; catalog ({lowLiq.length})
                    </span>
                    <ChevronDown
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
  const m = chainMeta(dep.chain_id)
  const provider = shortProviderName(dep.issuer_id, dep.issuer_name)
  const hasMult = Math.abs(dep.ui_multiplier - 1) > 0.0001

  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onPick}
      className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition ${
        selected
          ? 'bg-emerald-500/12 ring-1 ring-inset ring-emerald-500/35'
          : 'hover:bg-slate-800/60'
      } ${dimmed && !selected ? 'opacity-70 hover:opacity-100' : ''}`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${m.dot}`} />
          <span className="font-mono text-xs font-bold text-white">{dep.token_symbol}</span>
          <span className="text-xs text-slate-300">{provider}</span>
          {isDeepest && (
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-emerald-300">
              Deepest
            </span>
          )}
          {dep.is_wrapped && (
            <span className="rounded bg-cyan-500/15 px-1 py-0.5 text-[9px] font-medium text-cyan-300">
              Wrapped
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 pl-3.5 text-[10px] text-slate-500">
          <span className={m.text}>{m.short}</span>
          {dep.observed_pool_count > 0 ? (
            <>
              <span>·</span>
              <span className="font-mono">
                {dep.observed_pool_count}p · {formatUsd(dep.all_volume_24h_usd)} vol
              </span>
            </>
          ) : (
            <>
              <span>·</span>
              <span>No DEX pools</span>
            </>
          )}
          {hasMult && (
            <>
              <span>·</span>
              <span className="font-mono text-emerald-300/90">
                {formatMultiplier(dep.ui_multiplier)}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <div className="text-right font-mono text-xs tabular-nums">
          <div className={dep.all_tvl_usd > 0 ? 'font-semibold text-white' : 'text-slate-500'}>
            {dep.all_tvl_usd > 0 ? formatUsd(dep.all_tvl_usd) : 'Catalog'}
          </div>
          {dep.all_tvl_usd > 0 && (
            <div className="text-[10px] text-slate-500">TVL</div>
          )}
        </div>
        <div className="flex w-4 justify-center">
          {selected && <Check className="h-3.5 w-3.5 text-emerald-400" />}
        </div>
      </div>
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
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  if (options.length <= 1) {
    return (
      <div className="shrink-0 rounded-lg border border-slate-700/90 bg-slate-900 px-2.5 py-1.5 font-mono text-xs font-bold text-white">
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
        className={`inline-flex items-center gap-1.5 rounded-lg border bg-slate-900 px-2.5 py-1.5 font-mono text-xs font-bold text-white transition ${
          open ? 'border-emerald-500/50' : 'border-slate-700/90 hover:border-slate-600'
        }`}
      >
        <span>{selected?.symbol ?? '—'}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute right-0 top-full z-40 mt-1.5 w-40 overflow-hidden rounded-xl border border-slate-700/80 bg-[#0f1721] p-1 shadow-2xl shadow-black/70"
        >
          {options.map((opt) => {
            const isSelected =
              selected && opt.address.toLowerCase() === selected.address.toLowerCase()
            return (
              <button
                key={opt.address}
                type="button"
                role="option"
                aria-selected={Boolean(isSelected)}
                onClick={() => {
                  onSelect(opt.address)
                  setOpen(false)
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isSelected
                    ? 'bg-emerald-500/12 text-white'
                    : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                }`}
              >
                <div>
                  <div className="font-mono text-xs font-bold">{opt.symbol}</div>
                  <div className="text-[10px] text-slate-500">
                    {opt.isNative ? 'Native gas' : 'Token'}
                  </div>
                </div>
                {isSelected && <Check className="h-3.5 w-3.5 text-emerald-400" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
