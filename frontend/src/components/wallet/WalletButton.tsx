import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  useAccount,
  useBalance,
  useConnect,
  useConnectors,
  useDisconnect,
  useSwitchChain,
} from 'wagmi'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  LogOut,
  Wallet,
  X,
} from 'lucide-react'
import { shortenAddress } from '~/lib/format'
import {
  EVM_ID_TO_CHAIN_SLUG,
  SUPPORTED_EVM_CHAINS,
  explorerAddressUrl,
  formatTokenUnits,
  isSupportedEvmChainId,
  robinhoodChain,
  type SupportedEvmChainId,
} from '~/lib/web3'
import { chainMeta } from '~/components/chips/Badges'
import { useWalletModal } from './Web3Provider'

export function WalletButton() {
  const [mounted, setMounted] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const { address, chainId, connector, isConnected } = useAccount()
  const { data: nativeBalance } = useBalance({
    address,
    chainId: isSupportedEvmChainId(chainId) ? chainId : undefined,
    query: { enabled: Boolean(address && isSupportedEvmChainId(chainId)) },
  })
  const { disconnect } = useDisconnect()
  const { switchChain, isPending: isSwitching, error: switchError } = useSwitchChain()
  const { isOpen: modalOpen, openModal, closeModal } = useWalletModal()

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false)
        closeModal()
      }
    }
    document.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [closeModal])

  const handleSwitchChain = (targetId: SupportedEvmChainId) => {
    if (targetId === robinhoodChain.id) {
      switchChain({
        chainId: targetId,
        addEthereumChainParameter: {
          chainName: robinhoodChain.name,
          nativeCurrency: robinhoodChain.nativeCurrency,
          rpcUrls: [...robinhoodChain.rpcUrls.default.http],
          blockExplorerUrls: [robinhoodChain.blockExplorers.default.url],
        },
      })
    } else {
      switchChain({ chainId: targetId })
    }
  }

  const copyAddress = () => {
    if (!address) return
    navigator.clipboard?.writeText(address)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  if (!mounted || !isConnected || !address) {
    return (
      <>
        <button
          type="button"
          onClick={openModal}
          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:border-emerald-400/60 hover:bg-emerald-500/25 sm:text-sm"
        >
          <Wallet className="h-4 w-4" />
          <span>Connect</span>
          <span className="hidden sm:inline">Wallet</span>
        </button>
        {modalOpen && <ConnectWalletModal onClose={closeModal} />}
      </>
    )
  }

  const supported = isSupportedEvmChainId(chainId)
  const activeSlug = supported ? EVM_ID_TO_CHAIN_SLUG[chainId] : null
  const activeMeta = activeSlug ? chainMeta(activeSlug) : null

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        className={`inline-flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition sm:px-3 ${
          supported
            ? 'border-slate-700 bg-slate-900/95 text-slate-100 hover:border-slate-600'
            : 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
        }`}
      >
        {supported && activeMeta ? (
          <span className="inline-flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${activeMeta.dot}`} />
            <span className="hidden text-slate-300 lg:inline">{activeMeta.short}</span>
          </span>
        ) : (
          <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
        )}

        <span className="font-mono text-xs font-semibold text-white">
          {shortenAddress(address)}
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>

      {menuOpen && (
        <div className="absolute right-0 mt-2 w-72 overflow-hidden rounded-2xl border border-slate-700/80 bg-[#101822] shadow-2xl z-50">
          {/* Account Header */}
          <div className="border-b border-slate-800 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                {connector?.name || 'Connected Wallet'}
              </span>
              {nativeBalance && (
                <span className="font-mono text-xs text-emerald-300 tabular-nums">
                  {formatTokenUnits(nativeBalance.value, nativeBalance.decimals, 4)}{' '}
                  {nativeBalance.symbol}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="font-mono text-sm font-bold text-white">
                {shortenAddress(address)}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={copyAddress}
                  title="Copy wallet address"
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
                {supported && (
                  <a
                    href={explorerAddressUrl(chainId, address)}
                    target="_blank"
                    rel="noreferrer"
                    title="View on block explorer"
                    className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
          </div>

          {/* Network Switcher */}
          <div className="border-b border-slate-800 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                Switch Trading Network
              </span>
              {isSwitching && <span className="text-[10px] text-sky-300">Switching…</span>}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {SUPPORTED_EVM_CHAINS.map((c) => {
                const slug = EVM_ID_TO_CHAIN_SLUG[c.id]
                const m = chainMeta(slug)
                const isActive = chainId === c.id
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={isSwitching}
                    onClick={() => handleSwitchChain(c.id)}
                    className={`flex items-center justify-between gap-1.5 rounded-xl border px-2.5 py-2 text-left text-xs font-medium transition ${
                      isActive
                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-800 bg-[#0b1117] text-slate-300 hover:border-slate-700 hover:text-white'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${m.dot}`} />
                      <span className="truncate">{m.short}</span>
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">{c.id}</span>
                  </button>
                )
              })}
            </div>
            {switchError && (
              <p className="mt-2 text-[11px] text-amber-300">
                {switchError.message.split('\n')[0]}
              </p>
            )}
          </div>

          {/* Disconnect */}
          <div className="p-2">
            <button
              type="button"
              onClick={() => {
                disconnect()
                setMenuOpen(false)
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-rose-300 transition hover:bg-rose-500/10"
            >
              <LogOut className="h-3.5 w-3.5" />
              Disconnect Wallet
            </button>
          </div>
        </div>
      )}

      {modalOpen && <ConnectWalletModal onClose={closeModal} />}
    </div>
  )
}

function ConnectWalletModal({ onClose }: { onClose: () => void }) {
  const connectors = useConnectors()
  const { connect, isPending, error } = useConnect({
    mutation: {
      onSuccess: () => onClose(),
    },
  })

  if (typeof document === 'undefined') return null

  // Deduplicate generic 'injected' connector when specific EIP-6963 wallets are detected
  const eip6963Connectors = connectors.filter((c) => c.id !== 'injected')
  const displayConnectors =
    eip6963Connectors.length > 0 ? eip6963Connectors : connectors

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connect EVM Wallet"
        className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-[#101822] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-300">
              <Wallet className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Connect EVM Wallet</h2>
              <p className="text-[11px] text-slate-400">
                Trade tokenized stocks via Uniswap v4, v3 &amp; Trading API
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close wallet modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable wallet list so many EIP-6963 extensions never overflow the viewport */}
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 py-4">
          {displayConnectors.map((connector) => (
            <button
              key={connector.uid}
              type="button"
              disabled={isPending}
              onClick={() => connect({ connector })}
              className="flex w-full items-center justify-between rounded-xl border border-slate-800 bg-[#0b1117] px-4 py-3 text-left transition hover:border-emerald-500/40 hover:bg-slate-900 disabled:opacity-50"
            >
              <div className="flex min-w-0 items-center gap-3">
                {connector.icon ? (
                  <img
                    src={connector.icon}
                    alt={connector.name}
                    className="h-7 w-7 shrink-0 rounded-lg object-contain"
                  />
                ) : (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-300">
                    <Wallet className="h-4 w-4" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-white">
                    {connector.id === 'injected' ? 'Browser Wallet (Injected)' : connector.name}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {connector.id === 'injected'
                      ? 'MetaMask, Rabby, Coinbase Wallet, Phantom EVM'
                      : 'Detected via EIP-6963'}
                  </div>
                </div>
              </div>
              <span className="ml-2 shrink-0 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                {isPending ? 'Connecting…' : 'Connect'}
              </span>
            </button>
          ))}

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error.message.includes('Provider not found')
                ? 'No EVM browser wallet extension detected. Install MetaMask, Rabby, or Coinbase Wallet and refresh.'
                : error.message.split('\n')[0]}
            </div>
          )}
        </div>

        {/* Fixed Modal Footer */}
        <div className="shrink-0 space-y-2.5 border-t border-slate-800 bg-[#0d141c] px-5 py-3.5">
          <div className="rounded-xl border border-slate-800/80 bg-[#0b1117]/70 p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Supported Uniswap Networks
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SUPPORTED_EVM_CHAINS.map((c) => {
                const m = chainMeta(EVM_ID_TO_CHAIN_SLUG[c.id])
                return (
                  <span
                    key={c.id}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${m.pill}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                    {m.short} ({c.id})
                  </span>
                )
              })}
            </div>
          </div>

          <div className="text-center text-[11px] text-slate-500">
            Non-custodial swaps routed through official Uniswap Universal Router v2.1.2 &amp; Permit2.
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
