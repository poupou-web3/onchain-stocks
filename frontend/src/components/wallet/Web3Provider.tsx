import { SwapOperationProvider } from './SwapOperation'
import { createContext, useContext, useState } from 'react'
import { WagmiProvider } from 'wagmi'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { getWagmiConfig } from '~/lib/web3'

interface WalletModalContextValue {
  isOpen: boolean
  openModal: () => void
  closeModal: () => void
}

const WalletModalContext = createContext<WalletModalContextValue>({
  isOpen: false,
  openModal: () => {},
  closeModal: () => {},
})

export function useWalletModal() {
  return useContext(WalletModalContext)
}

export function Web3Provider({
  queryClient,
  children,
}: {
  queryClient: QueryClient
  children: React.ReactNode
}) {
  const [wagmiConfig] = useState(() => getWagmiConfig())
  const [isOpen, setIsOpen] = useState(false)

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <WalletModalContext.Provider
          value={{
            isOpen,
            openModal: () => setIsOpen(true),
            closeModal: () => setIsOpen(false),
          }}
        >
          <SwapOperationProvider>{children}</SwapOperationProvider>
        </WalletModalContext.Provider>
      </QueryClientProvider>
    </WagmiProvider>
  )
}
