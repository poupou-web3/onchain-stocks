import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useConfig } from 'wagmi'
import { getPublicClient } from 'wagmi/actions'
import type { Address, Hex } from 'viem'
import { isSupportedEvmChainId, type SupportedEvmChainId } from '~/lib/web3'

type Phase = 'approving' | 'building_tx' | 'signing_permit' | 'swapping' | 'confirmed' | 'error'
export interface Operation {
  kind: 'approval' | 'swap'
  account: Address
  chainId: SupportedEvmChainId
  label: string
  phase: Phase
  hash?: Hex
  error?: string
  confirmationUnavailable?: boolean
}
type Run = (details: Pick<Operation, 'kind' | 'account' | 'chainId' | 'label'>,
  submit: (phase: (value: Phase) => void) => Promise<Hex>) => Promise<void>
const Context = createContext<{
  operation: Operation | null
  busy: boolean
  run: Run
  dismiss: () => void
} | null>(null)
const storageKey = 'stockchain-pending-transaction'
function remember(op: Operation | null) {
  try {
    if (op) sessionStorage.setItem(storageKey, JSON.stringify(op))
    else sessionStorage.removeItem(storageKey)
  } catch { /* Private browsing can disable storage. */ }
}
function restore(): Operation | null {
  try {
    const op = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
    if (op && isSupportedEvmChainId(op.chainId) && /^0x[0-9a-f]{64}$/i.test(op.hash)
      && /^0x[0-9a-f]{40}$/i.test(op.account) && ['approval','swap'].includes(op.kind)) {
      return {...op, phase: op.kind === 'swap' ? 'swapping' : 'approving', confirmationUnavailable: false}
    }
  } catch { /* No pending transaction in this session. */ }
  return null
}

export function SwapOperationProvider({children}: {children: ReactNode}) {
  const config = useConfig()
  const cache = useQueryClient()
  const [operation, setOperation] = useState<Operation|null>(null)
  const locked = useRef(false)
  const [ready,setReady] = useState(false)
  useEffect(() => {
    const pending = restore()
    locked.current = Boolean(pending)
    setOperation(pending)
    setReady(true)
  }, [])

  const run: Run = async (details, submit) => {
    if (!ready || locked.current) return
    locked.current = true
    let current: Operation = {...details, phase: details.kind === 'approval' ? 'approving' : 'building_tx'}
    const phase = (value: Phase) => {
      current = {...current, phase:value}
      setOperation(current)
    }
    setOperation(current)
    try {
      const hash = await submit(phase)
      current = {...current, hash, confirmationUnavailable: false}
      remember(current)
      setOperation(current)
    } catch (err) {
      locked.current = false
      setOperation({...current, phase:'error', confirmationUnavailable: false, error: err instanceof Error ? err.message.split('\n')[0] : 'Wallet request failed'})
    }
  }

  const dismiss = () => {
    if (!operation) return
    const canDismiss =
      operation.phase === 'confirmed' ||
      operation.phase === 'error' ||
      Boolean(operation.confirmationUnavailable)
    if (!canDismiss) return
    remember(null)
    locked.current = false
    setOperation(null)
  }

  const hash = operation?.hash
  const chainId = operation?.chainId
  const kind = operation?.kind
  const pending = operation?.phase === 'swapping' || operation?.phase === 'approving'
  useEffect(() => {
    if (!hash || !chainId || !pending) return
    const client = getPublicClient(config, {chainId})
    if (!client) {
      setOperation(op => op && op.hash === hash ? {
        ...op,
        confirmationUnavailable: true,
        error: 'Confirmation unavailable. RPC client unavailable for this network.',
      } : op)
      return
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      let minedHash = hash
      let replacement: 'cancelled'|'replaced'|'repriced'|undefined
      try {
        // Use the receipt status directly so a mined revert is distinct from an RPC failure.
        const receipt = await client.waitForTransactionReceipt({
          hash, timeout: 60_000, signal:controller.signal,
          onReplaced(event) { replacement = event.reason; minedHash = event.transactionReceipt.transactionHash },
        })
        if (controller.signal.aborted) return
        const failure = replacement === 'cancelled' ? 'Transaction cancelled in wallet.'
          : replacement === 'replaced' ? 'A different transaction replaced this request.'
          : receipt.status === 'reverted' ? 'Transaction reverted on-chain.' : undefined
        // Finalize receipt state before refreshing caches so a cache rejection cannot
        // fall into the confirmation-unavailable retry branch.
        remember(null)
        locked.current = false
        setOperation(op => op && op.hash === hash ? {
          ...op,
          hash: minedHash,
          phase: failure ? 'error' : 'confirmed',
          error: failure,
          confirmationUnavailable: false,
        } : op)
        void Promise.allSettled(['uniswap-quote', 'balance', 'readContract'].map(key =>
          cache.invalidateQueries({queryKey:[key]})))
      } catch {
        if (controller.signal.aborted) return
        setOperation(op => op && op.hash === hash ? {
          ...op,
          confirmationUnavailable: true,
          error: 'Confirmation unavailable. Checking again…',
        } : op)
        timer = setTimeout(poll, 5000)
      }
    }
    void poll()
    return () => { controller.abort(); if (timer) clearTimeout(timer) }
  }, [hash, chainId, pending, kind, config, cache])

  return <Context.Provider value={{operation, busy: !ready || locked.current, run, dismiss}}>{children}</Context.Provider>
}
export function useSwapOperation() {
  const state = useContext(Context)
  if (!state) throw new Error('Missing swap operation provider')
  return state
}
