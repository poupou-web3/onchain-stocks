import { useEffect, type ReactNode } from 'react'
import { WagmiContext, type Config } from 'wagmi'
import { ensureWagmiReconnected } from '~/lib/web3'

/**
 * Provides the shared wagmi config without mounting wagmi's `<Hydrate>` component.
 * `<WagmiProvider reconnectOnMount={false}>` wipes `config.state.connections` on
 * every mount, which disconnected wallets when navigating to `/trade` or switching
 * between EVM and non-EVM venues.
 */
export function WagmiIslandProvider({
  config,
  children,
}: {
  config: Config
  children: ReactNode
}) {
  useEffect(() => {
    ensureWagmiReconnected(config)
  }, [config])

  return <WagmiContext.Provider value={config}>{children}</WagmiContext.Provider>
}
