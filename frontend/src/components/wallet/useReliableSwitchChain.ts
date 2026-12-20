import { useCallback, useEffect, useRef, useState } from 'react'
import { useAccount, useConfig, useSwitchChain } from 'wagmi'
import {
  ADD_CHAIN_PARAMETERS,
  formatSwitchChainError,
  switchEvmChain,
  type SupportedEvmChainId,
} from '~/lib/web3'

export function useReliableSwitchChain() {
  const config = useConfig()
  const { chainId: walletChainId } = useAccount()
  const wagmiSwitch = useSwitchChain()
  const wagmiSwitchRef = useRef(wagmiSwitch)
  wagmiSwitchRef.current = wagmiSwitch

  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setError(null)
  }, [walletChainId])

  const reset = useCallback(() => {
    setError(null)
    wagmiSwitchRef.current.reset?.()
  }, [])

  const switchChain = useCallback(
    async (targetChainId: SupportedEvmChainId) => {
      if (walletChainId === targetChainId) {
        setError(null)
        return
      }
      setError(null)
      setIsPending(true)
      try {
        const hasLiveConfig = Boolean(
          config && typeof config === 'object' && 'state' in config && (config as { state?: unknown }).state,
        )
        if (hasLiveConfig) {
          await switchEvmChain(config, targetChainId)
        } else if (typeof wagmiSwitchRef.current.switchChainAsync === 'function') {
          await wagmiSwitchRef.current.switchChainAsync({
            chainId: targetChainId,
            addEthereumChainParameter: ADD_CHAIN_PARAMETERS[targetChainId],
          })
        } else {
          wagmiSwitchRef.current.switchChain?.({
            chainId: targetChainId,
            addEthereumChainParameter: ADD_CHAIN_PARAMETERS[targetChainId],
          })
        }
      } catch (err) {
        setError(formatSwitchChainError(err))
      } finally {
        setIsPending(false)
      }
    },
    [config, walletChainId],
  )

  return {
    switchChain,
    isPending: isPending || Boolean(wagmiSwitch.isPending),
    error: error ?? (wagmiSwitch.error ? formatSwitchChainError(wagmiSwitch.error) : null),
    reset,
  }
}
