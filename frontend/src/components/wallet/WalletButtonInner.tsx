import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  WagmiProvider,
  useAccount,
  useBalance,
  useConnect,
  useConnectors,
  useDisconnect,
  useSwitchChain,
} from 'wagmi'
import { Check, ChevronDown, Copy, ExternalLink, LogOut, Wallet, X } from 'lucide-react'
import { shortenAddress } from '~/lib/format'
import {
  EVM_ID_TO_CHAIN_SLUG,
  SUPPORTED_EVM_CHAINS,
  explorerAddressUrl,
  formatTokenUnits,
  getWagmiConfig,
  isSupportedEvmChainId,
  robinhoodChain,
  type SupportedEvmChainId,
} from '~/lib/web3'
import { chain } from '~/lib/chains'
import { ChainDot, WarnIcon } from '~/components/ui/primitives'
import { useWalletModal } from './Web3Provider'

export default function WalletButtonInner({ compact = false }: { compact?: boolean }) {
  const [wagmiConfig] = useState(() => getWagmiConfig())
  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={!compact}>
      <WalletButtonContent compact={compact} />
    </WagmiProvider>
  )
}

function WalletButtonContent({ compact = false }: { compact?: boolean }) {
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
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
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
          className={`h-9 shrink-0 whitespace-nowrap rounded-lg border-0 bg-ink text-[13px] font-semibold text-canvas transition-colors hover:bg-white ${compact ? 'px-3' : 'px-4'}`}
        >
          {compact ? 'Connect' : 'Connect wallet'}
        </button>
        {!compact && modalOpen && <ConnectWalletModal onClose={closeModal} />}
      </>
    )
  }

  const supported = isSupportedEvmChainId(chainId)
  const activeSlug = supported ? EVM_ID_TO_CHAIN_SLUG[chainId] : null

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        aria-expanded={menuOpen}
        className={`inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-[13px] font-medium ${
          supported ? 'border-strong bg-surface text-ink hover:border-focus' : 'border-warn-line bg-warn-bg text-warn'
        }`}
      >
        {supported && activeSlug ? (
          <span className="inline-flex items-center gap-1.5">
            <ChainDot id={activeSlug} size={8} />
            <span className="hidden text-dim lg:inline">{chain(activeSlug).short}</span>
          </span>
        ) : (
          <WarnIcon />
        )}
        <span className="font-mono text-xs font-medium">{shortenAddress(address)}</span>
        <ChevronDown className="h-3.5 w-3.5 text-muted" />
      </button>

      {menuOpen && (
        <div className="absolute right-0 z-50 mt-2 w-72 overflow-hidden rounded-xl border border-pop-line bg-pop shadow-[0_16px_40px_rgba(0,0,0,0.5)]">
          <div className="border-b border-row px-4 py-3">
            <div className="flex items-center justify-between gap-2 text-xs text-muted">
              <span>{connector?.name || 'Connected wallet'}</span>
              {nativeBalance && (
                <span className="num text-dim">
                  {formatTokenUnits(nativeBalance.value, nativeBalance.decimals, 4)} {nativeBalance.symbol}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="font-mono text-sm font-medium text-ink">{shortenAddress(address)}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={copyAddress}
                  aria-label="Copy wallet address"
                  className="rounded-md p-1.5 text-muted hover:bg-chip hover:text-ink"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-up" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
                {supported && (
                  <a
                    href={explorerAddressUrl(chainId, address)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="View on block explorer"
                    className="rounded-md p-1.5 text-muted hover:bg-chip hover:text-ink"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
          </div>

          <div className="border-b border-row p-3">
            <div className="mb-2 flex items-center justify-between text-xs text-muted">
              <span>Network</span>
              {isSwitching && <span className="text-dim">Switching…</span>}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {SUPPORTED_EVM_CHAINS.map((c) => {
                const slug = EVM_ID_TO_CHAIN_SLUG[c.id]
                const m = chain(slug)
                const isActive = chainId === c.id
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={isSwitching}
                    onClick={() => handleSwitchChain(c.id)}
                    aria-pressed={isActive}
                    className="flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs font-medium"
                    style={
                      isActive
                        ? { background: m.tint, borderColor: m.tintLine, color: m.light }
                        : { borderColor: '#232A35', color: '#E8ECF1' }
                    }
                  >
                    <ChainDot id={slug} />
                    {m.short}
                  </button>
                )
              })}
            </div>
            {switchError && <p className="mt-2 text-xs text-warn">{switchError.message.split('\n')[0]}</p>}
          </div>

          <div className="p-2">
            <button
              type="button"
              onClick={() => {
                disconnect()
                setMenuOpen(false)
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-down hover:bg-down-bg"
            >
              <LogOut className="h-3.5 w-3.5" />
              Disconnect
            </button>
          </div>
        </div>
      )}

      {!compact && modalOpen && <ConnectWalletModal onClose={closeModal} />}
    </div>
  )
}

function ConnectWalletModal({ onClose }: { onClose: () => void }) {
  const connectors = useConnectors()
  const { connect, isPending, error } = useConnect({
    mutation: { onSuccess: () => onClose() },
  })

  if (typeof document === 'undefined') return null

  // Hide the generic injected connector when EIP-6963 wallets are detected.
  const eip6963Connectors = connectors.filter((c) => c.id !== 'injected')
  const displayConnectors = eip6963Connectors.length > 0 ? eip6963Connectors : connectors

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-wallet-title"
        className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-[0_16px_40px_rgba(0,0,0,0.5)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-row px-5 py-4">
          <div>
            <h2 id="connect-wallet-title" className="m-0 text-base font-semibold">
              Connect an EVM wallet
            </h2>
            <p className="mt-1 text-[13px] text-dim">
              Swaps on Base, Robinhood Chain, Ethereum and BSC go through the official Uniswap contracts. Your wallet
              signs every trade.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1.5 text-muted hover:bg-chip hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 py-4">
          {displayConnectors.map((connector) => (
            <button
              key={connector.uid}
              type="button"
              disabled={isPending}
              onClick={() => connect({ connector })}
              className="flex w-full items-center justify-between gap-3 rounded-[10px] border border-edge bg-canvas px-4 py-3 text-left hover:border-focus disabled:opacity-50"
            >
              <span className="flex min-w-0 items-center gap-3">
                {connector.icon ? (
                  <img src={connector.icon} alt="" className="h-7 w-7 shrink-0 rounded-md object-contain" />
                ) : (
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-strong text-dim">
                    <Wallet className="h-4 w-4" />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">
                    {connector.id === 'injected' ? 'Browser wallet' : connector.name}
                  </span>
                  <span className="block text-xs text-muted">
                    {connector.id === 'injected' ? 'MetaMask, Rabby, Coinbase Wallet, Phantom (EVM)' : 'Detected in this browser'}
                  </span>
                </span>
              </span>
              <span className="shrink-0 text-xs font-medium text-dim">{isPending ? 'Connecting…' : 'Connect'}</span>
            </button>
          ))}

          {error && (
            <div className="rounded-lg border border-[#4A1E22] bg-down-bg px-3.5 py-2.5 text-xs text-down">
              {error.message.includes('Provider not found')
                ? 'No EVM wallet extension found. Install MetaMask, Rabby or Coinbase Wallet, then reload.'
                : error.message.split('\n')[0]}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-row px-5 py-3 text-xs text-muted">
          {SUPPORTED_EVM_CHAINS.map((c) => {
            const slug = EVM_ID_TO_CHAIN_SLUG[c.id]
            return (
              <span key={c.id} className="inline-flex items-center gap-1.5">
                <ChainDot id={slug} />
                <span style={{ color: chain(slug).light }}>{chain(slug).short}</span>
              </span>
            )
          })}
          <span>· Solana trades open in Jupiter</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
