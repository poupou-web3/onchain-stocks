import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { fetchHealth, fetchStocks } from '~/lib/api'
import { formatPrice, formatUsd } from '~/lib/format'
import { chain, sortChainIds } from '~/lib/chains'
import { cleanStockName } from '~/lib/market'
import { StockAvatar } from '~/components/chips/Badges'
import { WalletButton } from '~/components/wallet/WalletButton'
import { ChainDot, Logo, SearchIcon } from '~/components/ui/primitives'

type NavKey = 'explorer' | 'trade' | 'compare' | 'chains' | 'issuers' | 'agents'

const NAV: Array<{ key: NavKey; to: string; label: string; icon: ReactNode }> = [
  {
    key: 'explorer',
    to: '/',
    label: 'Explorer',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 17l6-6 4 4 8-8" />
        <path d="M15 7h6v6" />
      </svg>
    ),
  },
  {
    key: 'trade',
    to: '/trade',
    label: 'Trade',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" />
      </svg>
    ),
  },
  {
    key: 'compare',
    to: '/compare',
    label: 'Compare',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M6 20V10M12 20V4M18 20v-7" />
      </svg>
    ),
  },
  {
    key: 'chains',
    to: '/chains',
    label: 'Chains',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l9 5-9 5-9-5z" />
        <path d="M3 13l9 5 9-5" />
      </svg>
    ),
  },
  {
    key: 'issuers',
    to: '/issuers',
    label: 'Issuers',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 5h6a2 2 0 012 2v13a2 2 0 00-2-2H4zM20 5h-6a2 2 0 00-2 2v13a2 2 0 012-2h6z" />
      </svg>
    ),
  },
  {
    key: 'agents',
    to: '/agents',
    label: 'Agents',
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 8V4H8" />
        <rect x="4" y="8" width="16" height="12" rx="2" />
        <path d="M2 14h2M20 14h2M15 13v2M9 13v2" />
      </svg>
    ),
  },
]

function activeKey(pathname: string): NavKey | null {
  if (pathname === '/' || pathname.startsWith('/stocks')) return 'explorer'
  if (pathname.startsWith('/trade')) return 'trade'
  if (pathname.startsWith('/compare')) return 'compare'
  if (pathname.startsWith('/chains')) return 'chains'
  if (pathname.startsWith('/issuers')) return 'issuers'
  if (pathname.startsWith('/agents')) return 'agents'
  return null
}

export function AppShell({ children }: { children: ReactNode }) {
  const [searchOpen, setSearchOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const active = activeKey(pathname)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((v) => !v)
      } else if (e.key === 'Escape') {
        setSearchOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-ink focus:px-3 focus:py-2 focus:text-canvas"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-40 border-b border-row bg-canvas/95 pt-safe backdrop-blur">
        <div className="mx-auto flex min-h-14 max-w-[1280px] items-center gap-3 px-4 sm:px-6 md:min-h-[60px] md:gap-7">
          <Link to="/" className="flex shrink-0 items-center gap-2.5 whitespace-nowrap text-[15px] font-semibold tracking-[-0.01em] text-ink" aria-label="Stocks 0nchain home">
            <Logo />
            <span>Stocks 0nchain</span>
          </Link>

          <nav aria-label="Main" className="hidden self-stretch md:flex md:gap-[22px]">
            {NAV.map((item) => {
              const on = item.key === active
              return (
                <Link
                  key={item.key}
                  to={item.to}
                  aria-current={on ? 'page' : undefined}
                  className={`flex items-center border-b-2 pt-0.5 text-sm font-medium transition-colors ${
                    on ? 'border-ink text-ink' : 'border-transparent text-dim hover:text-ink'
                  }`}
                >
                  {item.label}
                </Link>
              )
            })}
          </nav>

          <div className="flex-1" />

          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Search stocks (⌘K)"
            className="hidden h-9 w-[300px] max-w-full items-center gap-2 whitespace-nowrap rounded-lg border border-edge bg-surface px-2.5 text-[13px] text-muted hover:border-strong xl:flex"
          >
            <SearchIcon />
            <span className="flex-1 text-left">Search ticker, ISIN or 0x address</span>
            <kbd className="rounded border border-strong px-[5px] py-px font-sans text-[11px] text-dim">⌘K</kbd>
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Search stocks"
            className="grid h-11 w-11 place-items-center rounded-lg text-ink xl:hidden"
          >
            <SearchIcon size={20} />
          </button>

          <LiveIndicator />

          <div className="hidden md:block">
            <WalletButton />
          </div>
          <div className="md:hidden">
            <WalletButton compact />
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-[1280px] px-4 pb-28 pt-5 sm:px-6 md:pb-16 md:pt-7">
        {children}
      </main>

      <SiteFooter />

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 border-t border-line bg-[#0D1015] pb-safe md:hidden"
      >
        {NAV.map((item) => {
          const on = item.key === active
          return (
            <Link
              key={item.key}
              to={item.to}
              aria-current={on ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-1 pt-2.5 text-[11px] ${on ? 'font-semibold text-ink' : 'font-medium text-muted'}`}
            >
              {item.icon}
              {item.label}
            </Link>
          )
        })}
      </nav>

      {searchOpen && <QuickSearchModal onClose={() => setSearchOpen(false)} />}
    </div>
  )
}

function LiveIndicator() {
  const { data: health, isError } = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    staleTime: 60_000,
  })
  const entries = health ? Object.entries(health.rpc) : []
  const healthy = entries.filter(([, r]) => r.healthy).length
  const ok = !isError && (entries.length === 0 || healthy === entries.length)
  const tip = health
    ? `RPC ${healthy}/${entries.length} healthy · ` +
      entries.map(([cid, r]) => `${chain(cid).short}: ${r.healthy ? `${r.latency_ms} ms` : 'error'}`).join(' · ')
    : isError
      ? 'Status unavailable'
      : 'Checking data feeds'
  return (
    <span title={tip} className="hidden items-center gap-1.5 text-xs text-dim xl:flex">
      <span className="h-[7px] w-[7px] rounded-full" style={{ background: ok ? '#34D399' : '#FF9F5A' }} />
      {ok ? 'Live' : 'Degraded'}
      <span className="sr-only">{tip}</span>
    </span>
  )
}

function SiteFooter() {
  return (
    <footer className="border-t border-row pb-24 md:pb-0">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-6 px-4 py-8 text-[13px] text-muted sm:px-6 md:flex-row md:justify-between">
        <div className="max-w-[560px]">
          <div className="flex items-center gap-2 font-semibold text-ink">
            <Logo size={20} />
            Stocks 0nchain
          </div>
          <p className="mt-2 leading-relaxed">
            Stocks 0nchain tracks tokenized stocks on every chain: pool liquidity and 24-hour volume from DEX Screener, token
            facts from each issuer’s documents, and supply and dividend multipliers read on-chain. Liquidity is counted per
            issuer and chain, never blended. Information only, not investment advice.
          </p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-10 gap-y-2 sm:grid-cols-3">
          <Link to="/" className="hover:text-ink">Explorer</Link>
          <Link to="/trade" className="hover:text-ink">Trade</Link>
          <Link to="/compare" className="hover:text-ink">Compare chains</Link>
          <Link to="/chains" className="hover:text-ink">Chains</Link>
          <Link to="/issuers" className="hover:text-ink">Issuers</Link>
          <Link to="/guides/how-to-trade-stocks-on-chain" className="hover:text-ink">Guide</Link>
          <Link to="/methodology" className="hover:text-ink">Methodology</Link>
          <a href="/sitemap.xml" className="hover:text-ink">Sitemap</a>
          <a href="/llms.txt" className="hover:text-ink">llms.txt</a>
        </nav>
      </div>
    </footer>
  )
}

function QuickSearchModal({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const navigate = useNavigate()

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 150)
    return () => clearTimeout(t)
  }, [q])

  const { data, isFetching } = useQuery({
    queryKey: ['quick-search', debounced],
    queryFn: () => fetchStocks({ q: debounced || undefined, limit: 10, sort: 'tvl' }),
    staleTime: 15_000,
  })

  const go = (ticker: string) => {
    onClose()
    void navigate({ to: '/stocks/$ticker', params: { ticker } })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-4 pt-16 sm:pt-24" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search tokenized stocks"
        className="w-full max-w-xl overflow-hidden rounded-[14px] border border-pop-line bg-surface shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-row px-4 py-3 text-muted">
          <SearchIcon size={18} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && data?.items[0]) go(data.items[0].ticker)
            }}
            placeholder="Search ticker, company, ISIN or 0x address"
            aria-label="Search"
            className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted"
          />
          <button type="button" onClick={onClose} aria-label="Close search" className="rounded-md p-1 hover:bg-chip hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto">
          {isFetching && !data && <div className="p-6 text-center text-sm text-muted">Searching…</div>}
          {data?.items.length === 0 && (
            <div className="p-6 text-center text-sm text-muted">No tokenized stock matches “{q}”.</div>
          )}
          {data?.items.map((item) => (
            <button
              key={item.ticker}
              type="button"
              onClick={() => go(item.ticker)}
              className="flex w-full items-center justify-between gap-3 border-t border-row px-4 py-3 text-left first:border-t-0 hover:bg-hover"
            >
              <span className="flex min-w-0 items-center gap-3">
                <StockAvatar ticker={item.ticker} logoUrl={item.logo_url} size="sm" />
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{item.ticker}</span>
                    <span className="truncate text-[13px] text-muted">{cleanStockName(item.name)}</span>
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                    {sortChainIds(Object.keys(item.by_chain))
                      .filter((cid) => (item.by_chain[cid]?.observed_pool_count ?? 0) > 0)
                      .map((cid) => (
                        <span key={cid} className="inline-flex items-center gap-1" style={{ color: chain(cid).light }}>
                          <ChainDot id={cid} size={6} />
                          {chain(cid).short}
                        </span>
                      ))}
                  </span>
                </span>
              </span>
              <span className="num shrink-0 text-right text-[13px]">
                <span className="block font-medium">{formatPrice(item.reference_price_usd)}</span>
                <span className="block text-xs text-muted">{formatUsd(item.total_all_tvl_usd)} TVL</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
