import { useEffect, useState } from 'react'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  BookOpen,
  Bot,
  GitCompareArrows,
  Layers,
  Search,
  TrendingUp,
  X,
} from 'lucide-react'
import { fetchHealth, fetchStocks } from '~/lib/api'
import { formatUsd } from '~/lib/format'
import { chainMeta, StockAvatar } from '~/components/chips/Badges'
import { WalletButton } from '~/components/wallet/WalletButton'

export function AppShell({ children }: { children: React.ReactNode }) {
  const [searchOpen, setSearchOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  const { data: health } = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    staleTime: 60_000,
  })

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

  const navItems = [
    {
      key: 'explorer',
      to: '/' as const,
      params: undefined,
      label: 'Explorer',
      icon: TrendingUp,
      active: pathname === '/' || pathname.startsWith('/stocks'),
    },
    {
      key: 'trade',
      to: '/trade' as const,
      params: undefined,
      label: 'Trade',
      icon: ArrowLeftRight,
      active: pathname.startsWith('/trade'),
    },
    {
      key: 'compare',
      to: '/compare' as const,
      params: undefined,
      label: 'Compare',
      icon: GitCompareArrows,
      active: pathname.startsWith('/compare'),
    },
    {
      key: 'chains',
      to: '/chains/$slug' as const,
      params: { slug: 'base' },
      label: 'Chains',
      icon: Layers,
      active: pathname.startsWith('/chains'),
    },
    {
      key: 'issuers',
      to: '/issuers' as const,
      params: undefined,
      label: 'Issuers',
      icon: BookOpen,
      active: pathname.startsWith('/issuers'),
    },
    {
      key: 'agents',
      to: '/agents' as const,
      params: undefined,
      label: 'Agents',
      icon: Bot,
      active: pathname.startsWith('/agents'),
    },
  ]

  const rpcEntries = health ? Object.entries(health.rpc) : []
  const healthyRpcCount = rpcEntries.filter(([, r]) => r.healthy).length
  const rpcHealthy = rpcEntries.length === 0 ? true : healthyRpcCount === rpcEntries.length
  const rpcTooltip = health
    ? `RPC ${healthyRpcCount}/${rpcEntries.length} · ` +
      rpcEntries
        .map(([cid, r]) => `${chainMeta(cid).short}: ${r.healthy ? `${r.latency_ms}ms` : 'err'}`)
        .join(' · ')
    : 'Checking RPC health'

  return (
    <div className="min-h-screen bg-[#0b1117] text-slate-100">
      {/* Top navigation bar */}
      <header className="sticky top-0 z-40 border-b border-slate-800/70 bg-[#0b1117]/90 backdrop-blur-md pt-safe">
        <div className="mx-auto flex h-13 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-5">
            <Link to="/" className="flex items-center gap-2 font-semibold tracking-tight text-white">
              <img src="/icons/icon.svg" alt="StockChain" className="h-6 w-6 rounded-md" />
              <span className="text-[15px] font-bold">StockChain</span>
            </Link>

            <nav className="hidden items-center gap-0.5 md:flex">
              {navItems.map((item) => {
                const Icon = item.icon
                return (
                  <Link
                    key={item.key}
                    to={item.to}
                    params={item.params as never}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition ${
                      item.active
                        ? 'bg-slate-800/80 text-white'
                        : 'text-slate-400 hover:bg-slate-800/35 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </Link>
                )
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              title="Quick search (⌘K)"
              className="flex items-center gap-1.5 rounded-lg border border-slate-800/90 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
            >
              <Search className="h-3.5 w-3.5" />
              <kbd className="hidden font-mono text-[10px] text-slate-500 sm:inline">⌘K</kbd>
            </button>

            <span
              title={rpcTooltip}
              aria-label={rpcTooltip}
              className={`hidden h-2 w-2 rounded-full lg:inline-block ${
                rpcHealthy ? 'bg-emerald-400/80' : 'bg-amber-400 animate-pulse'
              }`}
            />

            <WalletButton />
          </div>
        </div>
      </header>

      {/* Main page content (extra bottom padding on mobile for sticky bottom nav) */}
      <main className="mx-auto max-w-7xl px-4 pb-24 pt-5 sm:px-6 md:pb-12">{children}</main>

      {/* Mobile sticky bottom tab bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-800/80 bg-[#0d141c]/95 backdrop-blur-lg pb-safe md:hidden"
      >
        <div className="grid grid-cols-6">
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <Link
                key={item.key}
                to={item.to}
                params={item.params as never}
                className={`flex flex-col items-center justify-center gap-1 py-2 text-[11px] font-medium transition ${
                  item.active ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </Link>
            )
          })}
        </div>
      </nav>

      {searchOpen && <QuickSearchModal onClose={() => setSearchOpen(false)} />}
    </div>
  )
}

function QuickSearchModal({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const navigate = useNavigate()

  const { data, isFetching } = useQuery({
    queryKey: ['quick-search', q],
    queryFn: () => fetchStocks({ q, limit: 10, sort: 'tvl' }),
    staleTime: 15_000,
  })

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-4 pt-16 backdrop-blur-sm sm:pt-24"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-700/80 bg-[#101822] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-slate-800 px-4 py-3">
          <Search className="h-5 w-5 text-slate-400" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search AAPL, NVDA, NKE, SPY, ISIN, or 0x contract..."
            className="w-full bg-transparent text-sm text-white placeholder-slate-500 outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/70">
          {isFetching && !data && (
            <div className="p-6 text-center text-sm text-slate-400">Searching live catalog…</div>
          )}
          {data?.items.length === 0 && (
            <div className="p-6 text-center text-sm text-slate-400">
              No matching tokenized stocks found for “{q}”.
            </div>
          )}
          {data?.items.map((item) => (
            <button
              key={item.ticker}
              type="button"
              onClick={() => {
                onClose()
                navigate({ to: '/stocks/$ticker', params: { ticker: item.ticker } })
              }}
              className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-800/60"
            >
              <div className="flex min-w-0 items-center gap-3">
                <StockAvatar ticker={item.ticker} logoUrl={item.logo_url} size="sm" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-bold text-white">{item.ticker}</span>
                    <span className="truncate text-xs text-slate-400">{item.name}</span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                    {Object.keys(item.by_chain).map((cid) => (
                      <span key={cid} className={chainMeta(cid).text}>
                        {chainMeta(cid).short}
                      </span>
                    ))}
                    <span>{item.total_observed_pools} pairs</span>
                  </div>
                </div>
              </div>
              <div className="text-right font-mono text-xs tabular-nums">
                <div className="font-semibold text-slate-200">{formatUsd(item.total_all_tvl_usd)}</div>
                <div className="text-[11px] text-slate-500">TVL</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
