import { useEffect, useState } from 'react'
import { WagmiProvider } from 'wagmi'
import { getWagmiConfig } from '~/lib/web3'
import { SwapOperationProvider } from '~/components/wallet/SwapOperation'
import { useWalletModal } from '~/components/wallet/Web3Provider'
import { UniswapSwapWidget, type UniswapSwapWidgetProps } from '~/components/trade/UniswapSwapWidget'

export default function EvmSwapIsland(props: UniswapSwapWidgetProps) {
  const [wagmiConfig] = useState(() => getWagmiConfig())
  const { activateWeb3 } = useWalletModal()

  useEffect(() => {
    activateWeb3()
  }, [activateWeb3])

  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <SwapOperationProvider>
        <UniswapSwapWidget {...props} />
      </SwapOperationProvider>
    </WagmiProvider>
  )
}
