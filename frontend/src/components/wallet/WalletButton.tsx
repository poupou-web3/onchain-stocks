import { useEffect, useState, type ComponentType } from 'react'
import { useWalletModal } from './Web3Provider'

let loadedButton: ComponentType | null = null
let loadingPromise: Promise<ComponentType> | null = null

function loadWalletButton(): Promise<ComponentType> {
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
    const raw = window.localStorage.getItem('wagmi.recentConnectorId')
    if (!raw) return false
    let id = raw
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed === 'string') id = parsed
    } catch {
      id = raw
    }
    if (window.localStorage.getItem(`wagmi.${id}.disconnected`) === 'true') {
      return false
    }
    return true
  } catch {
    return false
  }
}

export function WalletButton() {
  const { web3Active, openModal, activateWeb3 } = useWalletModal()
  const [Inner, setInner] = useState<ComponentType | null>(() => loadedButton)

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
    return <Inner />
  }

  return (
    <button
      type="button"
      onClick={openModal}
      className="h-9 shrink-0 whitespace-nowrap rounded-lg border-0 bg-ink px-3 text-[13px] font-semibold text-canvas transition-colors hover:bg-white md:px-4"
    >
      Connect<span className="hidden md:inline"> wallet</span>
    </button>
  )
}
