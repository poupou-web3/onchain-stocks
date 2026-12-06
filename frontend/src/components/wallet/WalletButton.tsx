import { useEffect, useState, type ComponentType } from 'react'
import { useWalletModal } from './Web3Provider'

let loadedButton: ComponentType<{ compact?: boolean }> | null = null
let loadingPromise: Promise<ComponentType<{ compact?: boolean }>> | null = null

function loadWalletButton(): Promise<ComponentType<{ compact?: boolean }>> {
  if (loadedButton) return Promise.resolve(loadedButton)
  if (!loadingPromise) {
    loadingPromise = import('./WalletButtonInner').then((m) => {
      loadedButton = m.default
      return loadedButton
    })
  }
  return loadingPromise
}

function hasSavedWalletSession(): boolean {
  try {
    return Boolean(window.localStorage.getItem('wagmi.recentConnectorId'))
  } catch {
    return false
  }
}

export function WalletButton({ compact = false }: { compact?: boolean }) {
  const { web3Active, openModal, activateWeb3 } = useWalletModal()
  const [Inner, setInner] = useState<ComponentType<{ compact?: boolean }> | null>(() => loadedButton)

  useEffect(() => {
    if (!web3Active && hasSavedWalletSession()) {
      activateWeb3()
    }
  }, [web3Active, activateWeb3])

  useEffect(() => {
    if (!web3Active || Inner) return
    let cancelled = false
    void loadWalletButton().then((Comp) => {
      if (!cancelled) setInner(() => Comp)
    })
    return () => {
      cancelled = true
    }
  }, [web3Active, Inner])

  if (Inner) {
    return <Inner compact={compact} />
  }

  return (
    <button
      type="button"
      onClick={openModal}
      className={`h-9 shrink-0 whitespace-nowrap rounded-lg border-0 bg-ink text-[13px] font-semibold text-canvas transition-colors hover:bg-white ${compact ? 'px-3' : 'px-4'}`}
    >
      {compact ? 'Connect' : 'Connect wallet'}
    </button>
  )
}
