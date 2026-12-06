import { useEffect, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Bot,
  Check,
  Coins,
  Copy,
  ExternalLink,
  FileCode2,
  Loader2,
  Play,
  Receipt,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react'
import {
  fetchHederaLedger,
  fetchMcpTools,
  fetchX402Catalog,
  inspectX402DislocationsChallenge,
  type ChallengeInspectResult,
} from '~/lib/agentApi'
import { shortenAddress } from '~/lib/format'
import { buildSeoHead } from '~/lib/seo'

const SSR_SAFE_DEFAULT_ORIGIN = (
  (import.meta.env.VITE_SITE_URL as string | undefined) || 'http://localhost:3000'
).replace(/\/$/, '')

type AgentTab = 'connectors' | 'x402' | 'ledger'
type ClientId = 'claude-code' | 'codex' | 'claude-web' | 'cursor-vscode' | 'chatgpt'

export const Route = createFileRoute('/agents')({
  head: () =>
    buildSeoHead({
      title: 'AI Agents, MCP Connectors & x402 Paid API',
      description:
        'Connect StockChain to Claude, OpenAI Codex, Cursor, VS Code, and ChatGPT via Streamable HTTP MCP (/mcp), or access paid x402 tokenized-stock intelligence & non-custodial swap preparation on Base USDC and Hedera Blocky402.',
      path: '/agents',
    }),
  component: AgentsHubPage,
})

function buildConnectorSnippets(origin: string): Record<
  ClientId,
  { label: string; subtitle: string; code: string; note: string }
> {
  const mcpUrl = `${origin}/mcp`
  const openApiUrl = `${origin}/openapi.json`
  return {
    'claude-code': {
      label: 'Claude Code',
      subtitle: 'Single-command Streamable HTTP MCP install',
      code: `claude mcp add --transport http stockchain ${mcpUrl}`,
      note: 'Works with user, local, or project (.mcp.json) scopes. Every tool response includes clickable StockChain citation & /trade links.',
    },
    codex: {
      label: 'OpenAI Codex',
      subtitle: 'Codex CLI & ~/.codex/config.toml',
      code: `# CLI\ncodex mcp add stockchain --url ${mcpUrl}\n\n# Or add directly to ~/.codex/config.toml\n[mcp_servers.stockchain]\nurl = "${mcpUrl}"`,
      note: 'Verify installation with `codex mcp list`. No API key required for public MCP research and quote tools.',
    },
    'claude-web': {
      label: 'Claude.ai / Desktop',
      subtitle: 'Remote Custom Connector (or stdio bridge for older desktop versions)',
      code: `# Claude.ai -> Settings -> Connectors -> Add custom connector\nRemote MCP server URL: ${mcpUrl}\n\n# Fallback for stdio-only Claude Desktop configs:\n{\n  "mcpServers": {\n    "stockchain": {\n      "command": "npx",\n      "args": ["-y", "mcp-remote", "${mcpUrl}"]\n    }\n  }\n}`,
      note: 'Public Streamable HTTP requires no OAuth sign-in for read-only tokenized stock research, route verdicts, and Uniswap quotes.',
    },
    'cursor-vscode': {
      label: 'Cursor / VS Code',
      subtitle: '.vscode/mcp.json or ~/.cursor/mcp.json',
      code: `{\n  "servers": {\n    "stockchain": {\n      "type": "http",\n      "url": "${mcpUrl}"\n    }\n  }\n}`,
      note: 'Supports VS Code Copilot Agent Mode, Cursor Agent, and Windsurf native HTTP MCP transport.',
    },
    chatgpt: {
      label: 'ChatGPT / SDKs',
      subtitle: 'Import OpenAPI 3.1 schema for Custom GPT Actions & OpenAI Agents SDK',
      code: `OpenAPI 3.1 Spec: ${openApiUrl}\nLLMs Index:       ${origin}/llms.txt\nAgent Card (A2A): ${origin}/.well-known/agent-card.json\nx402 Catalog:     ${origin}/.well-known/x402.json`,
      note: 'Paste the OpenAPI URL into ChatGPT Custom GPT Actions or feed /llms.txt directly to any LLM research workflow.',
    },
  }
}

const SAMPLE_PROMPTS = [
  'Compare tokenized NVDA liquidity across Base, Robinhood Chain, Solana, and Hedera for a $10,000 non-US no-KYC order, and link me to the best StockChain trade page.',
  'Analyze a $25,000 tokenized stock basket of NVDA, AAPL, TSLA, and SPY across all chains and tell me where the weakest liquidity bottleneck is.',
  'Get a live Uniswap quote for buying $500 of tokenized NVDA on Base, show the spread vs issuer NAV, and give me the StockChain swap link.',
  'Show the biggest current tokenized stock price discounts or premiums vs NAV across all chains.',
]

export function AgentsHubPage() {
  // Deterministic SSR-safe default avoids React hydration mismatch; updated to window.location.origin after mount.
  const [origin, setOrigin] = useState(SSR_SAFE_DEFAULT_ORIGIN)
  const [activeTab, setActiveTab] = useState<AgentTab>('connectors')
  const [clientTab, setClientTab] = useState<ClientId>('claude-code')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [inspectResult, setInspectResult] = useState<ChallengeInspectResult | null>(null)
  const [inspectError, setInspectError] = useState<string | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin)
    }
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const { data: x402Catalog, isError: x402Error } = useQuery({
    queryKey: ['x402-catalog'],
    queryFn: fetchX402Catalog,
    staleTime: 60_000,
  })

  const {
    data: mcpTools = [],
    isLoading: mcpLoading,
    isError: mcpError,
  } = useQuery({
    queryKey: ['mcp-tools'],
    queryFn: fetchMcpTools,
    staleTime: 300_000,
  })

  const { data: hederaLedger, isError: ledgerError } = useQuery({
    queryKey: ['hedera-ledger'],
    queryFn: fetchHederaLedger,
    staleTime: 30_000,
  })

  const snippets = buildConnectorSnippets(origin)
  const activeSnippet = snippets[clientTab]

  const copyText = async (id: string, value: string) => {
    try {
      if (!navigator.clipboard?.writeText) return
      await navigator.clipboard.writeText(value)
      setCopiedId(id)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 1500)
    } catch {
      // Clipboard API unavailable or permission denied (e.g. non-HTTPS origin)
    }
  }

  const runChallengeInspector = async () => {
    setInspecting(true)
    setInspectError(null)
    try {
      const res = await inspectX402DislocationsChallenge()
      setInspectResult(res)
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Request failed')
    } finally {
      setInspecting(false)
    }
  }

  const x402CurlSnippet = `# 1. Request paid endpoint -> receive HTTP 402 + PAYMENT-REQUIRED header (Base USDC & Hedera Blocky402)\ncurl -i "${origin}/api/v1/agent/alpha/dislocations?min_abs_bps=50&min_tvl_usd=10000"\n\n# 2. Or use @x402/fetch in TypeScript (auto-pays Base USDC via EIP-3009)\nimport { wrapFetchWithPayment } from '@x402/fetch'\nconst x402Fetch = wrapFetchWithPayment(fetch, walletClient)\nconst resp = await x402Fetch('${origin}/api/v1/agent/route-and-quote', {\n  method: 'POST',\n  headers: { 'Content-Type': 'application/json' },\n  body: JSON.stringify({ ticker: 'NVDA', side: 'buy', order_size_usd: 1000 })\n})`

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
            <Bot className="h-3.5 w-3.5" />
            Agentic Infrastructure
          </div>
          <h1 className="mt-2 text-xl font-bold tracking-tight text-white sm:text-2xl">
            AI Connectors, MCP &amp; Paid x402 API
          </h1>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-400">
            Give Claude, OpenAI Codex, Cursor, and autonomous agents verified non-blended tokenized
            stock intelligence across 10 chains &amp; 7 issuers, non-custodial Uniswap Universal
            Router v2.1.2 swap preparation, and pay-per-request x402 access on Base USDC &amp;
            Hedera Blocky402.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {[
            { label: '/llms.txt', href: `${origin}/llms.txt` },
            { label: '/openapi.json', href: `${origin}/openapi.json` },
            { label: 'x402.json', href: `${origin}/.well-known/x402.json` },
            { label: 'agent-card.json', href: `${origin}/.well-known/agent-card.json` },
          ].map((doc) => (
            <a
              key={doc.label}
              href={doc.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#101822] px-2.5 py-1 font-mono text-slate-300 transition hover:border-slate-700 hover:text-white"
            >
              <FileCode2 className="h-3 w-3 text-sky-400" />
              {doc.label}
              <ExternalLink className="h-2.5 w-2.5 text-slate-500" />
            </a>
          ))}
        </div>
      </div>

      {/* Tab Strip */}
      <div className="inline-flex flex-wrap gap-1 rounded-xl border border-slate-800/80 bg-[#101822] p-1 text-xs">
        {(
          [
            { id: 'connectors', label: 'AI Connectors (MCP)', icon: Terminal },
            { id: 'x402', label: 'x402 Paid API (Base + Hedera)', icon: Coins },
            { id: 'ledger', label: 'Hedera P&L Ledger', icon: Receipt },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                active
                  ? 'bg-emerald-500/18 text-emerald-200 ring-1 ring-inset ring-emerald-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* TAB 1: AI CONNECTORS (MCP) */}
      {activeTab === 'connectors' && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-12">
          <section className="space-y-4 rounded-2xl border border-slate-800/80 bg-[#101822] p-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-white">Connect in 10 Seconds</h2>
                <p className="text-xs text-slate-400">
                  Streamable HTTP MCP endpoint:{' '}
                  <code className="font-mono text-emerald-300">{origin}/mcp</code>
                </p>
              </div>
              <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                Free · No API Key
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(snippets) as ClientId[]).map((cid) => (
                <button
                  key={cid}
                  type="button"
                  onClick={() => setClientTab(cid)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    clientTab === cid
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                      : 'border-slate-800 bg-[#0b1117] text-slate-400 hover:text-white'
                  }`}
                >
                  {snippets[cid].label}
                </button>
              ))}
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0b1117] p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-400">
                  {activeSnippet.subtitle}
                </span>
                <button
                  type="button"
                  onClick={() => copyText(clientTab, activeSnippet.code)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:border-emerald-500/50 hover:text-white"
                >
                  {copiedId === clientTab ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-emerald-200">
                {activeSnippet.code}
              </pre>
              <p className="mt-2.5 text-[11px] leading-relaxed text-slate-400">
                {activeSnippet.note}
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Try Asking Claude or Codex
              </h3>
              <div className="space-y-1.5">
                {SAMPLE_PROMPTS.map((prompt, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#0b1117] px-3 py-2 text-xs text-slate-300"
                  >
                    <span className="leading-relaxed">“{prompt}”</span>
                    <button
                      type="button"
                      onClick={() => copyText(`prompt-${idx}`, prompt)}
                      title="Copy prompt"
                      className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    >
                      {copiedId === `prompt-${idx}` ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="space-y-3 rounded-2xl border border-slate-800/80 bg-[#101822] p-4 lg:col-span-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white">
                Exposed MCP Tools ({mcpTools.length || 8})
              </h2>
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
                <Sparkles className="h-3 w-3" /> Citations included
              </span>
            </div>
            <div className="space-y-2">
              {mcpTools.map((tool) => (
                <div
                  key={tool.name}
                  className="rounded-xl border border-slate-800/80 bg-[#0b1117] p-3"
                >
                  <div className="font-mono text-xs font-bold text-sky-300">{tool.name}</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    {tool.description}
                  </p>
                </div>
              ))}
              {mcpTools.length === 0 && mcpError && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
                  Unable to reach <code className="font-mono">/mcp</code> right now. Verify the API
                  server is running or retry shortly.
                </div>
              )}
              {mcpTools.length === 0 && !mcpError && (
                <div className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-400">
                  {mcpLoading
                    ? 'Loading live tool manifest from /mcp…'
                    : 'No MCP tools returned.'}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: x402 PAID API */}
      {activeTab === 'x402' && (
        <div className="space-y-4">
          {/* Mode & Rails Banner */}
          <section className="rounded-2xl border border-slate-800/80 bg-[#101822] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-white">
                    Multi-Rail x402 v2 Agent API
                  </h2>
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                      x402Catalog?.enforced
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    Mode: {x402Catalog?.mode ?? 'loading'}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Pay per call with HTTP <code className="font-mono">402 Payment Required</code>{' '}
                  over Base USDC (EIP-3009) or Hedera via Blocky402. Non-custodial: StockChain
                  never holds user/agent private keys and never charges on 4xx/5xx errors.
                </p>
              </div>
              <button
                type="button"
                disabled={inspecting}
                onClick={() => void runChallengeInspector()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                {inspecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Inspect Live 402 Challenge
              </button>
            </div>

            {x402Error && (
              <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                Unable to load <code className="font-mono">/.well-known/x402.json</code> right now.
              </div>
            )}

            {/* Active Payment Rails */}
            {x402Catalog && (
              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {x402Catalog.rails.length > 0 ? (
                  x402Catalog.rails.map((rail) => (
                    <div
                      key={`${rail.rail}-${rail.network}`}
                      className="rounded-xl border border-slate-800 bg-[#0b1117] p-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-white">
                          {rail.rail === 'base'
                            ? 'Base USDC Rail (EIP-3009)'
                            : 'Hedera Rail (Blocky402)'}
                        </span>
                        <span className="font-mono text-[11px] text-sky-300">{rail.network}</span>
                      </div>
                      <div className="mt-1.5 space-y-0.5 font-mono text-[11px] text-slate-400">
                        <div>
                          Asset: <span className="text-slate-200">{rail.symbol}</span> (
                          {rail.asset.startsWith('0x') ? shortenAddress(rail.asset) : rail.asset})
                        </div>
                        <div>
                          Pay To:{' '}
                          <span className="text-slate-200">
                            {rail.pay_to.startsWith('0x')
                              ? shortenAddress(rail.pay_to)
                              : rail.pay_to}
                          </span>
                        </div>
                        <div className="truncate">
                          Facilitator:{' '}
                          <span className="text-slate-300">{rail.facilitator_url}</span>
                        </div>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="rounded-xl border border-dashed border-slate-800 bg-[#0b1117] p-3 text-xs text-slate-400 sm:col-span-2">
                    No payment recipients configured yet (`X402_PAY_TO` / `X402_HEDERA_PAY_TO`).
                    Endpoints currently run in open dev mode (`X402_MODE=disabled`).
                  </div>
                )}
              </div>
            )}

            {/* Live Challenge Inspector Output */}
            {inspectError && (
              <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                {inspectError}
              </div>
            )}
            {inspectResult && (
              <div className="mt-3 rounded-xl border border-slate-700/80 bg-[#0b1117] p-3">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">
                    Live Response — HTTP {inspectResult.status}
                  </span>
                  <span className="font-mono text-[11px] text-emerald-300">
                    {inspectResult.status === 402
                      ? 'Decoded PAYMENT-REQUIRED header'
                      : 'Direct JSON (x402 disabled in local dev)'}
                  </span>
                </div>
                <pre className="max-h-72 overflow-auto font-mono text-[11px] leading-relaxed text-slate-200">
                  {JSON.stringify(
                    inspectResult.headerDecoded ?? inspectResult.body,
                    null,
                    2,
                  )}
                </pre>
              </div>
            )}
          </section>

          {/* Pricing Table */}
          <section className="overflow-hidden rounded-2xl border border-slate-800/80 bg-[#101822]">
            <div className="border-b border-slate-800/80 px-4 py-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                x402 Agent Endpoints &amp; Pricing
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800/70 text-[10px] uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-2.5">Endpoint</th>
                    <th className="px-3 py-2.5 text-right">Price (USD)</th>
                    <th className="px-4 py-2.5">What Agents Get</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {(x402Catalog?.endpoints ?? []).map((ep) => (
                    <tr key={ep.id} className="hover:bg-slate-800/20">
                      <td className="px-4 py-3 font-mono whitespace-nowrap">
                        <span
                          className={`mr-2 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            ep.method === 'POST'
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {ep.method}
                        </span>
                        <span className="text-white">{ep.path}</span>
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-semibold text-emerald-300 whitespace-nowrap">
                        ${ep.price_usd.toFixed(3)}
                      </td>
                      <td className="px-4 py-3 text-slate-300">{ep.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Code Example */}
          <section className="rounded-2xl border border-slate-800/80 bg-[#101822] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Agent Quickstart (`curl` &amp; `@x402/fetch`)
              </h3>
              <button
                type="button"
                onClick={() => copyText('x402-curl', x402CurlSnippet)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/50"
              >
                {copiedId === 'x402-curl' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copy
                  </>
                )}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-[#0b1117] p-3 font-mono text-[11px] leading-relaxed text-sky-200">
              {x402CurlSnippet}
            </pre>
          </section>
        </div>
      )}

      {/* TAB 3: HEDERA SERVICE-AGENT P&L LEDGER */}
      {activeTab === 'ledger' && (
        <div className="space-y-4">
          <section className="rounded-2xl border border-slate-800/80 bg-[#101822] p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  <h2 className="text-sm font-bold text-white">
                    Hedera Service-Agent Revenue &amp; Cost Ledger (Non-Trading)
                  </h2>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Verifiable books for StockChain&apos;s x402 Service Agent on Hedera (
                  <span className="font-mono text-slate-200">
                    {hederaLedger?.network ?? 'testnet'}
                  </span>
                  ). External counterparty revenue is tracked separately from internal wallet
                  activity and published to Hedera Consensus Service (HCS).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {hederaLedger?.account && (
                  <a
                    href={hederaLedger.account.hashscan_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0b1117] px-2.5 py-1 font-mono text-sky-300 hover:underline"
                  >
                    Account {hederaLedger.account.account_id}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {hederaLedger?.hcs_topic && (
                  <a
                    href={hederaLedger.hcs_topic.hashscan_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 font-mono text-emerald-300 hover:underline"
                  >
                    HCS Topic {hederaLedger.hcs_topic.topic_id}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            {ledgerError && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                Unable to load <code className="font-mono">/api/v1/hedera/ledger</code> right now.
              </div>
            )}

            {/* P&L KPI Cards */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-[#0b1117] p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  Counterparty Revenue
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-emerald-300">
                  ${(hederaLedger?.pnl.counterparty_revenue_usd ?? 0).toFixed(4)}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500">
                  {hederaLedger?.counts.counterparty_calls ?? 0} paid calls
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-[#0b1117] p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  Operating Costs
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-amber-300">
                  ${(hederaLedger?.pnl.operating_costs_usd ?? 0).toFixed(4)}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500">
                  {hederaLedger?.counts.cost_events ?? 0} outlay events
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-[#0b1117] p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  Net Profit
                </div>
                <div
                  className={`mt-1 font-mono text-lg font-bold ${
                    (hederaLedger?.pnl.net_profit_usd ?? 0) >= 0
                      ? 'text-white'
                      : 'text-rose-300'
                  }`}
                >
                  ${(hederaLedger?.pnl.net_profit_usd ?? 0).toFixed(4)}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500">
                  {hederaLedger?.pnl.margin_pct !== null &&
                  hederaLedger?.pnl.margin_pct !== undefined
                    ? `${hederaLedger.pnl.margin_pct.toFixed(1)}% margin`
                    : 'Awaiting first settled call'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-[#0b1117] p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  Hedera Balance
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-sky-300">
                  {hederaLedger?.account
                    ? `${hederaLedger.account.hbar_balance.toFixed(2)} HBAR`
                    : 'Not Set'}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500">
                  Pricing {hederaLedger?.pnl.current_price_multiplier ?? 1}x (
                  {hederaLedger?.pnl.adaptive_status ?? 'healthy'})
                </div>
              </div>
            </div>

            {/* HCS Messages */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Recent HCS Consensus Entries ({hederaLedger?.hcs_messages.length ?? 0})
              </h3>
              {hederaLedger && hederaLedger.hcs_messages.length > 0 ? (
                <div className="divide-y divide-slate-800/60 rounded-xl border border-slate-800 bg-[#0b1117]">
                  {hederaLedger.hcs_messages.slice(0, 10).map((msg) => {
                    const txUrl = msg.explorer_url || msg.hashscan_tx_url
                    const txLabel = txUrl?.includes('basescan.org') ? 'BaseScan' : 'HashScan'
                    return (
                    <div
                      key={`${msg.sequence_number}-${msg.consensus_timestamp}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-500">
                          #{msg.sequence_number}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                            msg.kind === 'revenue'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {msg.kind}
                        </span>
                        <span className="text-slate-200">
                          {msg.route || msg.category || msg.memo || 'Ledger event'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 font-mono text-[11px]">
                        {msg.amount_usd !== null && (
                          <span className="text-white">${msg.amount_usd.toFixed(4)}</span>
                        )}
                        {txUrl && (
                          <a
                            href={txUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-sky-300 hover:underline"
                          >
                            {txLabel} <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </div>
                    )
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-800 bg-[#0b1117] p-4 text-xs text-slate-400">
                  Configure <code className="font-mono text-slate-200">HEDERA_AGENT_ACCOUNT_ID</code>{' '}
                  and <code className="font-mono text-slate-200">HEDERA_LEDGER_TOPIC_ID</code> (see{' '}
                  <code className="font-mono text-slate-200">agents/hedera-ledger/README.md</code>)
                  to stream live HCS revenue &amp; cost entries directly from the Hedera Mirror Node.
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
