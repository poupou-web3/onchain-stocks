import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { chain } from '~/lib/chains'
import { formatUsd } from '~/lib/format'

/* ------------------------------------------------------------------ */
/* Brand                                                               */
/* ------------------------------------------------------------------ */

const DROP_PATH =
  'M96 256A160 200 0 1 0 416 256A160 200 0 1 0 96 256Z M256 135C286.8 179 344 223 344 289A88 88 0 0 1 168 289C168 223 225.2 179 256 135Z'

/** "Drop counter": the space inside the 0 is a drop of liquidity. */
export function Logo({ size = 26, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" className={className}>
      <rect x="10" y="10" width="492" height="492" rx="140" fill="#151922" stroke="#2A3240" strokeWidth="20" />
      <g transform="translate(51.2 51.2) scale(0.8)">
        <path fillRule="evenodd" d={DROP_PATH} fill="#E8ECF1" />
      </g>
    </svg>
  )
}

/* ------------------------------------------------------------------ */
/* Icons (inline, 1.8–2px strokes, match the design boards)            */
/* ------------------------------------------------------------------ */

export function InfoIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8v.01" />
    </svg>
  )
}

export function WarnIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="shrink-0">
      <path d="M12 4l9 16H3z" />
      <path d="M12 10v4" />
    </svg>
  )
}

export function StarIcon({ filled, size = 16 }: { filled: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? '#E8ECF1' : 'none'}
      stroke={filled ? '#E8ECF1' : '#5C6675'}
      strokeWidth="1.8"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" />
    </svg>
  )
}

export function ArrowUpRightIcon({ size = 13, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className={className}>
      <path d="M7 17L17 7M9 7h8v8" />
    </svg>
  )
}

export function SearchIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  )
}

export function CompareIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="3" y="4" width="7" height="16" rx="1.5" />
      <rect x="14" y="4" width="7" height="16" rx="1.5" />
    </svg>
  )
}

export function ShieldCheckIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#3DD68C" strokeWidth="2" aria-hidden="true" className="shrink-0">
      <path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  )
}

/* ------------------------------------------------------------------ */
/* Info tooltip: hover, focus or tap. Text stays in the DOM for         */
/* screen readers and crawlers.                                         */
/* ------------------------------------------------------------------ */

export function InfoTip({
  label,
  children,
  title,
  align = 'center',
  width = 320,
  trigger,
}: {
  /** Accessible name for the trigger, e.g. "About 24h volume". */
  label: string
  children: ReactNode
  title?: string
  align?: 'left' | 'center' | 'right'
  width?: number
  /** Custom trigger content. Defaults to an (i) icon. */
  trigger?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === 'Escape') setOpen(false)
        return
      }
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  const pos =
    align === 'left' ? 'left-0' : align === 'right' ? 'right-0' : 'left-1/2 -translate-x-1/2'

  return (
    <span
      ref={ref}
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={trigger ? undefined : label}
        aria-describedby={id}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className={
          trigger
            ? 'inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-inherit'
            : 'inline-grid h-4 w-4 cursor-help place-items-center border-0 bg-transparent p-0 text-inherit'
        }
      >
        {trigger ?? <InfoIcon />}
      </button>
      <span
        role="tooltip"
        id={id}
        style={{ width }}
        className={`absolute top-full z-50 mt-2 flex-col gap-2 rounded-[10px] border border-pop-line bg-pop px-4 py-3.5 text-left text-[13px] font-normal leading-normal text-mono shadow-[0_12px_32px_rgba(0,0,0,0.5)] ${pos} ${open ? 'flex' : 'hidden'}`}
      >
        {title && <span className="font-semibold text-ink">{title}</span>}
        {children}
      </span>
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  size = 'md',
  prefix,
}: {
  options: Array<{ value: T; label: ReactNode; activeClass?: string }>
  value: T
  onChange: (v: T) => void
  label: string
  size?: 'sm' | 'md'
  prefix?: ReactNode
}) {
  const h = size === 'sm' ? 'h-7 px-3 text-xs' : 'h-[30px] px-3.5 text-[13px]'
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1 rounded-[9px] border border-line bg-canvas p-[3px]">
      {prefix && <span className="ml-2 mr-1 text-xs text-muted">{prefix}</span>}
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={`${h} rounded-md border-0 font-medium transition-colors ${
              on ? (o.activeClass ?? 'bg-chip text-ink') : 'bg-transparent text-dim hover:text-ink'
            }`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function BuySellToggle({
  side,
  onChange,
  size = 'md',
}: {
  side: 'buy' | 'sell'
  onChange: (s: 'buy' | 'sell') => void
  size?: 'sm' | 'md'
}) {
  const h = size === 'sm' ? 'h-7 px-3 text-xs' : 'h-[30px] px-4 text-[13px]'
  return (
    <div role="group" aria-label="Trade side" className="flex gap-[3px] rounded-[9px] border border-line bg-canvas p-[3px]">
      <button
        type="button"
        aria-pressed={side === 'buy'}
        onClick={() => onChange('buy')}
        className={`${h} rounded-md border-0 font-semibold ${side === 'buy' ? 'bg-up-bg text-up' : 'bg-transparent text-dim hover:text-ink'}`}
      >
        Buy
      </button>
      <button
        type="button"
        aria-pressed={side === 'sell'}
        onClick={() => onChange('sell')}
        className={`${h} rounded-md border-0 font-semibold ${side === 'sell' ? 'bg-down-bg text-down' : 'bg-transparent text-dim hover:text-ink'}`}
      >
        Sell
      </button>
    </div>
  )
}

export function Switch({
  on,
  onChange,
  children,
}: {
  on: boolean
  onChange: (v: boolean) => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="flex h-9 items-center gap-2 rounded-lg border border-edge bg-canvas px-3 text-[13px] text-ink"
    >
      <span className={`relative inline-block h-4 w-7 rounded-full transition-colors ${on ? 'bg-ink' : 'bg-strong'}`}>
        <span
          className="absolute top-0.5 h-3 w-3 rounded-full bg-canvas transition-[left]"
          style={{ left: on ? 14 : 2 }}
        />
      </span>
      {children}
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Chain identity                                                      */
/* ------------------------------------------------------------------ */

export function ChainDot({ id, size = 7, opacity = 1 }: { id: string; size?: number; opacity?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: chain(id).color, opacity }}
    />
  )
}

/** Dot plus chain name in the chain's light colour. */
export function ChainLabel({ id, short = true, className = '' }: { id: string; short?: boolean; className?: string }) {
  const m = chain(id)
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${className}`}>
      <ChainDot id={id} />
      <span style={{ color: m.light }}>{short ? m.short : m.name}</span>
    </span>
  )
}

/** Tinted pill in the chain's colour. */
export function ChainPill({
  id,
  children,
  size = 'md',
  short = true,
}: {
  id: string
  children?: ReactNode
  size?: 'sm' | 'md'
  short?: boolean
}) {
  const m = chain(id)
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border font-medium ${
        size === 'sm' ? 'h-5 px-[7px] text-[11px]' : 'h-[22px] px-2 text-xs'
      }`}
      style={{ background: m.tint, borderColor: m.tintLine, color: m.light }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: m.color }} />
      {children ?? (short ? m.short : m.name)}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Bars                                                                */
/* ------------------------------------------------------------------ */

export function Meter({
  value,
  max,
  color = '#A3ADBB',
  height = 6,
  opacity = 1,
  className = '',
}: {
  value: number
  max: number
  color?: string
  height?: number
  opacity?: number
  className?: string
}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0
  return (
    <span
      className={`block overflow-hidden rounded-full bg-row ${className}`}
      style={{ height }}
      aria-hidden="true"
    >
      <span className="block h-full" style={{ width: `${pct}%`, background: color, opacity }} />
    </span>
  )
}

/**
 * One small vertical bar per chain, scaled to the stock's deepest chain.
 * Hover or focus a bar to read its value and share.
 */
export function ChainBars({
  chainIds,
  values,
  total,
  highlight,
  height = 28,
  barWidth = 14,
  gap = 5,
  label,
}: {
  chainIds: string[]
  values: Record<string, number>
  total: number
  /** Chains drawn at full strength; the rest dim. Empty means all. */
  highlight?: string[]
  height?: number
  barWidth?: number
  gap?: number
  label: string
}) {
  const max = Math.max(0, ...chainIds.map((c) => values[c] ?? 0))
  return (
    <span role="img" aria-label={label} className="flex items-end" style={{ height, gap }}>
      {chainIds.map((id) => {
        const v = values[id] ?? 0
        const m = chain(id)
        const h = v > 0 && max > 0 ? Math.max(2, Math.round((v / max) * height)) : 1
        const on = !highlight || highlight.length === 0 || highlight.includes(id)
        return (
          <span key={id} className="bar-wrap" style={{ width: barWidth }}>
            <span
              className="block rounded-t-[2px]"
              style={{ width: barWidth, height: h, background: v > 0 ? m.color : '#2A3240', opacity: on ? 1 : 0.22 }}
            />
            <span className="bar-tip pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-30 -translate-x-1/2 items-center gap-[7px] whitespace-nowrap rounded-lg border border-pop-line bg-pop px-2.5 py-[7px] text-xs shadow-[0_8px_24px_rgba(0,0,0,0.5)]">
              <ChainDot id={id} />
              <span className="font-medium text-ink">{m.short}</span>
              <span className="num text-ink">{v > 0 ? formatUsd(v) : 'No pools'}</span>
              {v > 0 && total > 0 && <span className="num text-muted">{Math.round((v / total) * 100)}%</span>}
            </span>
          </span>
        )
      })}
    </span>
  )
}

/** Header row of dots that labels a ChainBars column. */
export function ChainSlotDots({
  chainIds,
  highlight,
  barWidth = 14,
  gap = 5,
}: {
  chainIds: string[]
  highlight?: string[]
  barWidth?: number
  gap?: number
}) {
  return (
    <span className="flex" style={{ gap }} aria-hidden="true">
      {chainIds.map((id) => (
        <span key={id} title={chain(id).short} className="flex justify-center" style={{ width: barWidth }}>
          <ChainDot id={id} size={6} opacity={!highlight || highlight.length === 0 || highlight.includes(id) ? 1 : 0.3} />
        </span>
      ))}
    </span>
  )
}

/** Proportional strip split by chain, e.g. issuer TVL. */
export function SegmentStrip({
  segments,
  scale,
  height = 5,
}: {
  segments: Array<{ id: string; value: number }>
  /** Value that fills the whole strip. Shared across cards so strips compare. */
  scale: number
  height?: number
}) {
  return (
    <span className="flex overflow-hidden rounded-full bg-row" style={{ height }}>
      {segments
        .filter((s) => s.value > 0)
        .map((s) => (
          <span
            key={s.id}
            title={`${chain(s.id).short} · ${formatUsd(s.value)}`}
            className="block h-full"
            style={{ width: `${scale > 0 ? (s.value / scale) * 100 : 0}%`, background: chain(s.id).color }}
          />
        ))}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

export function Card({
  children,
  className = '',
  as: As = 'section',
  label,
}: {
  children: ReactNode
  className?: string
  as?: 'section' | 'div' | 'aside' | 'article'
  label?: string
}) {
  return (
    <As aria-label={label} className={`rounded-xl border border-line bg-surface ${className}`}>
      {children}
    </As>
  )
}

export function PageHeader({
  title,
  intro,
  children,
}: {
  title: ReactNode
  intro?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-5">
      <div className="min-w-0 flex-[1_1_420px]">
        <h1 className="m-0 text-[24px] font-semibold leading-tight tracking-[-0.02em] sm:text-[28px]">{title}</h1>
        {intro && <p className="mt-1.5 max-w-[760px] text-sm text-dim">{intro}</p>}
      </div>
      {children}
    </div>
  )
}

export function Kpi({
  label,
  value,
  sub,
  tip,
  size = 'md',
}: {
  label: ReactNode
  value: ReactNode
  sub?: ReactNode
  tip?: ReactNode
  size?: 'sm' | 'md' | 'lg'
}) {
  const v = size === 'lg' ? 'text-[22px]' : size === 'sm' ? 'text-base' : 'text-xl'
  return (
    <div>
      <dt className="flex items-center gap-1 text-xs text-muted">
        {label}
        {tip}
      </dt>
      <dd className={`num m-0 mt-0.5 font-semibold tracking-[-0.01em] ${v}`}>{value}</dd>
      {sub && <dd className="num m-0 mt-0.5 text-xs text-dim">{sub}</dd>}
    </div>
  )
}

export function Notice({
  tone = 'warn',
  children,
}: {
  tone?: 'warn' | 'info'
  children: ReactNode
}) {
  if (tone === 'info') {
    return (
      <div className="flex items-start gap-2.5 rounded-lg border border-dashed border-strong px-3.5 py-3 text-[13px] text-dim">
        <span className="mt-0.5 shrink-0">
          <InfoIcon size={15} />
        </span>
        <span>{children}</span>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2 rounded-lg border border-warn-line bg-warn-bg px-3 py-2.5 text-xs text-warn-soft">
      <span className="mt-px">
        <WarnIcon />
      </span>
      <span>{children}</span>
    </div>
  )
}

export function StatusPill({ tone, children }: { tone: 'live' | 'new' | 'external'; children: ReactNode }) {
  const cls =
    tone === 'live'
      ? 'border-up-line bg-[#0F2419] text-up'
      : tone === 'new'
        ? 'border-warn-line bg-warn-bg text-warn'
        : 'border-strong bg-transparent text-dim'
  return (
    <span className={`inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-xs font-medium ${cls}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {children}
    </span>
  )
}

/** Monogram used when a stock or issuer has no logo file. */
export function Monogram({ text, size = 32, dashed = false }: { text: string; size?: number; dashed?: boolean }) {
  return (
    <span
      className={`grid shrink-0 place-items-center rounded-lg border bg-[#1A1F29] font-semibold text-mono ${dashed ? 'border-dashed border-pop-line' : 'border-[#262D39]'}`}
      style={{ width: size, height: size, fontSize: size >= 44 ? 14 : 11 }}
      aria-hidden="true"
    >
      {text}
    </span>
  )
}

export function listJoin(items: string[], last = 'and'): string {
  if (items.length <= 1) return items.join('')
  if (items.length === 2) return `${items[0]} ${last} ${items[1]}`
  return `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`
}

export function pct(part: number, whole: number, digits = 1): string {
  if (!(whole > 0)) return '0%'
  return `${((part / whole) * 100).toFixed(digits)}%`
}
