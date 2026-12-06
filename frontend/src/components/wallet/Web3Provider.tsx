import { createContext, useCallback, useContext, useState } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'

interface WalletModalContextValue {
  isOpen: boolean
  openModal: () => void
  closeModal: () => void
  web3Active: boolean
  activateWeb3: () => void
}

const WalletModalContext = createContext<WalletModalContextValue>({
  isOpen: false,
  openModal: () => {},
  closeModal: () => {},
  web3Active: false,
  activateWeb3: () => {},
})

export function useWalletModal() {
  return useContext(WalletModalContext)
}

/**
 * Lightweight root provider with zero wagmi/viem imports so read-only SEO routes
 * (Explorer, Chains, Issuers, Compare, Methodology, Agents) never download the
 * ~375 kB Web3/wallet bundle until a user connects a wallet or visits a swap page.
 */
export function Web3Provider({
  queryClient,
  children,
}: {
  queryClient: QueryClient
  children: React.ReactNode
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [web3Active, setWeb3Active] = useState(false)

  const activateWeb3 = useCallback(() => setWeb3Active(true), [])
  const openModal = useCallback(() => {
    setWeb3Active(true)
    setIsOpen(true)
  }, [])
  const closeModal = useCallback(() => setIsOpen(false), [])

  return (
    <QueryClientProvider client={queryClient}>
      <WalletModalContext.Provider
        value={{
          isOpen,
          openModal,
          closeModal,
          web3Active,
          activateWeb3,
        }}
      >
        {children}
      </WalletModalContext.Provider>
    </QueryClientProvider>
  )
}
