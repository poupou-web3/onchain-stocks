import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  useAccount,
  useBalance,
  useReadContract,
  useSendTransaction,
  useSignTypedData,
  useConfig,
} from 'wagmi'
import { encodeFunctionData, formatUnits, parseAbi, type Address } from 'viem'
import { getAccount, getPublicClient } from 'wagmi/actions'
import { useSwapOperation } from '~/components/wallet/SwapOperation'
import { attachPermit, checkQuote, exactPermit, verifySwap, type SwapIntent } from '~/lib/swapSafety'
import {
  AlertTriangle,
  ArrowDownUp,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react'
import type { DexPoolView, TokenDeploymentView } from '~/lib/types'
import {
  formatBps,
  formatFeePips,
  formatMultiplier,
  formatPrice,
  shortenAddress,
} from '~/lib/format'
import {
  CHAIN_SLUG_TO_EVM_ID,
  PAY_TOKENS_BY_CHAIN,
  PERMIT2_ADDRESS,
  UNISWAP_CONTRACTS_BY_CHAIN,
  erc20Abi,
  explorerAddressUrl,
  explorerTxUrl,
  formatTokenUnits,
  isEvmAddress,
  isUniswapDexId,
  safeParseUnits,
  type QuoteTokenOption,
  type SupportedEvmChainId,
} from '~/lib/web3'
import {
  buildUniswapSwap,
  fetchUniswapConfig,
  fetchUniswapQuote,

} from '~/lib/uniswapApi'
import { chainMeta, shortProviderName } from '~/components/chips/Badges'
import { useWalletModal } from '~/components/wallet/Web3Provider'
import { useReliableSwitchChain } from '~/components/wallet/useReliableSwitchChain'
import { QuoteTokenPicker, VenuePicker } from './SwapPickers'

const SLIPPAGE_PRESETS_BPS = [10, 50, 100, 200] // 0.1%, 0.5%, 1.0%, 2.0%

export interface SwapSelectionOverride {
  deploymentId?: number | null
  poolId?: string | null
  quoteAddress?: string | null
  side?: 'buy' | 'sell'
  /** Pay amount: stablecoin units on a buy, token units on a sell. */
  amount?: string
}

function protocolBadgeStyle(source: string): { label: string; className: string } {
  switch (source) {
    case 'uniswap_v4':
      return {
        label: 'Uniswap v4',
        className: 'border-pink-500/40 bg-pink-500/15 text-pink-200',
      }
    case 'uniswap_v3':
      return {
        label: 'Uniswap v3',
        className: 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200',
      }
    case 'uniswap_v2':
      return {
        label: 'Uniswap v2',
        className: 'border-violet-500/40 bg-violet-500/15 text-violet-200',
      }
    case 'trading_api':
      return {
        label: 'Uniswap Trading API',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
      }
    default:
      return {
        label: 'Uniswap',
        className: 'border-pink-500/40 bg-pink-500/15 text-pink-200',
      }
  }
}

export interface UniswapSwapWidgetProps {
  ticker: string
  stockName?: string
  deployments: TokenDeploymentView[]
  pools?: DexPoolView[]
  referencePriceUsd?: number | null
  selectionOverride?: SwapSelectionOverride | null
  onClearForcedPool?: () => void
  compact?: boolean
  /** Told when the user flips Buy / Sell inside the panel. */
  onSideChange?: (side: 'buy' | 'sell') => void
  /** Told when the user picks another venue inside the panel. */
  onDeploymentChange?: (deploymentId: number) => void
  /** Rendered between the quote and the main button, e.g. a better-venue hint. */
  belowQuote?: ReactNode
}

export function UniswapSwapWidget({
  ticker,
  stockName,
  deployments,
  pools = [],
  referencePriceUsd,
  selectionOverride,
  onClearForcedPool,
  compact = false,
  onSideChange,
  onDeploymentChange,
  belowQuote,
}: UniswapSwapWidgetProps) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const { address, chainId: walletChainId, isConnected } = useAccount()
  const { openModal } = useWalletModal()
  const {
    switchChain,
    isPending: isSwitchingChain,
    error: switchChainError,
    reset: resetSwitchChainError,
  } = useReliableSwitchChain()
  const { signTypedDataAsync } = useSignTypedData()
  const { sendTransactionAsync } = useSendTransaction()

  const uniswapConfigQuery = useQuery({
    queryKey: ['uniswap-config'],
    queryFn: fetchUniswapConfig,
    staleTime: 300_000,
    enabled: mounted,
  })
  const uniswapConfig = uniswapConfigQuery.data

  // Filter to active EVM deployments supported by Uniswap (Base, Robinhood, Ethereum, BSC)
  const evmDeployments = useMemo(() => {
    const valid = deployments.filter(
      (d) =>
        d.chain_id in CHAIN_SLUG_TO_EVM_ID &&
        isEvmAddress(d.contract_address) &&
        d.status !== 'terminated',
    )
    // Prefer deployments with observed Uniswap pools, then highest TVL
    const uniDeploymentIds = new Set<number>()
    for (const p of pools) {
      if (isUniswapDexId(p.dex_id)) {
        for (const id of p.matched_deployment_ids) uniDeploymentIds.add(id)
      }
    }
    return [...valid].sort((a, b) => {
      const aUni = uniDeploymentIds.has(a.id) ? 1 : 0
      const bUni = uniDeploymentIds.has(b.id) ? 1 : 0
      if (aUni !== bUni) return bUni - aUni
      return b.all_tvl_usd - a.all_tvl_usd
    })
  }, [deployments, pools])

  const [selectedDepId, setSelectedDepId] = useState<number | null>(
    () => evmDeployments[0]?.id ?? null,
  )
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [payTokenAddr, setPayTokenAddr] = useState<string>('')
  const [amountInput, setAmountInput] = useState<string>('100')
  const [debouncedAmount, setDebouncedAmount] = useState<string>('100')
  const [presetBps, setPresetBps] = useState<number>(50)
  const [customSlippage, setCustomSlippage] = useState<string>('')
  const slippageBps = customSlippage ? Math.round(Number(customSlippage) * 100) : presetBps
  const [routingMode, setRoutingMode] = useState<'auto' | 'trading_api' | 'onchain_direct'>('auto')
  const [forcedPoolId, setForcedPoolId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)

  const config = useConfig()
  const { operation, busy: isBusy, run, dismiss } = useSwapOperation()
  const txPhase = operation?.phase
  const txError = operation?.error
  const confirmationUnavailable = Boolean(operation?.confirmationUnavailable)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // Keep selected deployment in sync when ticker / deployments change
  useEffect(() => {
    if (evmDeployments.length === 0) {
      setSelectedDepId(null)
      return
    }
    if (!evmDeployments.some((d) => d.id === selectedDepId)) {
      setSelectedDepId(evmDeployments[0].id)
      setForcedPoolId(null)
    }
  }, [evmDeployments, selectedDepId])

  // Apply each external selection override once (e.g. clicking "Swap" on a pool row)
  // without clobbering manual user changes when background queries refresh `deployments`.
  const appliedOverrideRef = useRef<SwapSelectionOverride | null>(null)
  useEffect(() => {
    if (!selectionOverride) {
      appliedOverrideRef.current = null
      return
    }
    if (appliedOverrideRef.current === selectionOverride) return
    if (
      selectionOverride.deploymentId &&
      !evmDeployments.some((d) => d.id === selectionOverride.deploymentId)
    ) {
      return
    }
    appliedOverrideRef.current = selectionOverride
    if (selectionOverride.deploymentId) {
      setSelectedDepId(selectionOverride.deploymentId)
    }
    if (selectionOverride.side) {
      setSide(selectionOverride.side)
    }
    if (selectionOverride.poolId !== undefined) {
      setForcedPoolId(selectionOverride.poolId ?? null)
    }
    if (selectionOverride.quoteAddress) {
      setPayTokenAddr(selectionOverride.quoteAddress)
    }
    if (selectionOverride.amount !== undefined && /^\d*\.?\d*$/.test(selectionOverride.amount)) {
      setAmountInput(selectionOverride.amount)
    }
  }, [selectionOverride, evmDeployments])

  const selectedDep = useMemo(
    () => evmDeployments.find((d) => d.id === selectedDepId) ?? evmDeployments[0] ?? null,
    [evmDeployments, selectedDepId],
  )

  const targetChainId: SupportedEvmChainId | null = selectedDep
    ? CHAIN_SLUG_TO_EVM_ID[selectedDep.chain_id] ?? null
    : null

  const payTokenOptions: QuoteTokenOption[] = useMemo(
    () => (targetChainId ? PAY_TOKENS_BY_CHAIN[targetChainId] : []),
    [targetChainId],
  )

  // Keep pay token synced with current chain
  useEffect(() => {
    if (payTokenOptions.length === 0) return
    const existing = payTokenOptions.find(
      (t) => t.address.toLowerCase() === payTokenAddr.toLowerCase(),
    )
    if (!existing) {
      setPayTokenAddr(payTokenOptions[0].address)
    }
  }, [payTokenOptions, payTokenAddr])

  const selectedPayToken: QuoteTokenOption | null = useMemo(
    () =>
      payTokenOptions.find((t) => t.address.toLowerCase() === payTokenAddr.toLowerCase()) ??
      payTokenOptions[0] ??
      null,
    [payTokenOptions, payTokenAddr],
  )

  // Debounce quote input
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedAmount(amountInput), 350)
    return () => clearTimeout(timer)
  }, [amountInput])

  // Derive input / output token descriptors
  const tokenIn = useMemo(() => {
    if (!selectedDep || !selectedPayToken) return null
    return side === 'buy'
      ? {
          symbol: selectedPayToken.symbol,
          address: selectedPayToken.address,
          decimals: selectedPayToken.decimals,
          isNative: selectedPayToken.isNative,
        }
      : {
          symbol: selectedDep.token_symbol,
          address: selectedDep.contract_address as Address,
          decimals: selectedDep.decimals,
          isNative: false,
        }
  }, [side, selectedDep, selectedPayToken])

  const tokenOut = useMemo(() => {
    if (!selectedDep || !selectedPayToken) return null
    return side === 'buy'
      ? {
          symbol: selectedDep.token_symbol,
          address: selectedDep.contract_address as Address,
          decimals: selectedDep.decimals,
          isNative: false,
        }
      : {
          symbol: selectedPayToken.symbol,
          address: selectedPayToken.address,
          decimals: selectedPayToken.decimals,
          isNative: selectedPayToken.isNative,
        }
  }, [side, selectedDep, selectedPayToken])

  const amountInRawBigInt = useMemo(
    () => (tokenIn ? safeParseUnits(amountInput, tokenIn.decimals) : null),
    [amountInput, tokenIn],
  )

  const slippageValid = customSlippage === '' || (/^\d*\.?\d{0,2}$/.test(customSlippage)
    && Number(customSlippage) >= 0.05 && Number(customSlippage) <= 25)
  const amountPrecise = !tokenIn || !(amountInput.split('.')[1] ?? '').slice(tokenIn.decimals).match(/[1-9]/)
  const formReady = amountInput === debouncedAmount && slippageValid && amountPrecise
  // Live wallet balances for input token
  const { data: nativeBal } = useBalance({
    address,
    chainId: targetChainId ?? undefined,
    query: {
      enabled: Boolean(mounted && isConnected && address && targetChainId && tokenIn?.isNative),
    },
  })

  const { data: erc20Bal } = useReadContract({
    address: tokenIn && !tokenIn.isNative ? tokenIn.address : undefined,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: targetChainId ?? undefined,
    query: {
      enabled: Boolean(
        mounted && isConnected && address && targetChainId && tokenIn && !tokenIn.isNative,
      ),
    },
  })

  const inputBalanceRaw: bigint | null = useMemo(() => {
    if (!mounted || !isConnected || !tokenIn) return null
    if (tokenIn.isNative) return nativeBal?.value ?? null
    return typeof erc20Bal === 'bigint' ? erc20Bal : null
  }, [mounted, isConnected, tokenIn, nativeBal, erc20Bal])

  const insufficientBalance =
    inputBalanceRaw !== null && amountInRawBigInt !== null && amountInRawBigInt > inputBalanceRaw

  // Live Uniswap Quote query (hybrid Trading API + on-chain V4/V3/V2 quoter)
  const quoteQuery = useQuery({
    queryKey: [
      'uniswap-quote',
      tokenIn?.decimals, tokenOut?.decimals,
      targetChainId,
      tokenIn?.address,
      tokenOut?.address,
      amountInRawBigInt?.toString(),
      slippageBps,
      address ?? null,
      routingMode,
      forcedPoolId,
    ],
    queryFn: ({ signal }) => {
      if (!targetChainId || !tokenIn || !tokenOut || !amountInRawBigInt) {
        throw new Error('Missing quote parameters')
      }
      return fetchUniswapQuote(
        {
          chain_id: targetChainId,
          token_in: tokenIn.address,
          token_out: tokenOut.address,
          token_in_decimals: tokenIn.decimals,
          token_out_decimals: tokenOut.decimals,
          amount_in_raw: amountInRawBigInt.toString(),
          slippage_bps: slippageBps,
          wallet_address: address,
          routing_mode: routingMode,
          pool_id: forcedPoolId ?? undefined,
        },
        signal,
      )
    },
    enabled: Boolean(
      mounted && formReady && targetChainId && tokenIn && tokenOut && amountInRawBigInt && amountInRawBigInt > 0n,
    ),
    staleTime: 12_000,
    refetchInterval: 25_000,
    retry: false,
  })

  const quote = formReady && !quoteQuery.isError ? quoteQuery.data : undefined
  const intent: SwapIntent | null = targetChainId && address && tokenIn && tokenOut && amountInRawBigInt
    ? {account:address, chainId:targetChainId, tokenIn:tokenIn.address, tokenOut:tokenOut.address,
       amount:amountInRawBigInt, slippageBps, pool:forcedPoolId} : null
  const formKey = [address, targetChainId, tokenIn?.address, tokenOut?.address, amountInput,
    slippageBps, customSlippage, routingMode, forcedPoolId].join('|')
  const latestForm = useRef(formKey)
  latestForm.current = formKey
  function checkWallet() {
    const current = getAccount(config)
    if (!alive.current || latestForm.current !== formKey || current.address !== address || current.chainId !== targetChainId) {
      throw new Error('Trade, account or network changed. Review the current quote.')
    }
  }
  const wrongNetwork = Boolean(mounted && isConnected && targetChainId && walletChainId !== targetChainId)

  useEffect(() => {
    resetSwitchChainError()
  }, [targetChainId, resetSwitchChainError])

  const handleSwitchToTargetChain = () => {
    if (!targetChainId) return
    void switchChain(targetChainId)
  }

  const handleFlipSide = () => {
    onSideChange?.(side === 'buy' ? 'sell' : 'buy')
    setSide((prev) => (prev === 'buy' ? 'sell' : 'buy'))
    setAmountInput((prev) => {
      if (side === 'buy' && prev === '100') return '1'
      if (side === 'sell' && prev === '1') return '100'
      return prev
    })
  }

  const applyBalanceFraction = (fraction: number) => {
    if (!inputBalanceRaw || !tokenIn) return
    // Keep a small native gas buffer when clicking MAX on ETH/BNB
    let usable = inputBalanceRaw
    if (tokenIn.isNative && fraction >= 1) {
      const gasReserve = targetChainId === 1 ? 3_000_000_000_000_000n : 200_000_000_000_000n
      usable = inputBalanceRaw > gasReserve ? inputBalanceRaw - gasReserve : 0n
    }
    const scaled =
      fraction >= 1 ? usable : (usable * BigInt(Math.round(fraction * 1000))) / 1000n
    setAmountInput(formatUnits(scaled, tokenIn.decimals))
  }

  const approval = quote?.approval
  const allowanceKnown = tokenIn?.isNative || Boolean(approval && approval.chain_id === targetChainId
    && approval.token_in.toLowerCase() === tokenIn?.address.toLowerCase()
    && /^\d+$/.test(approval.erc20_allowance_permit2_raw))
  const needsApproval = Boolean(!tokenIn?.isNative && approval && allowanceKnown && intent
    && BigInt(approval.erc20_allowance_permit2_raw) < intent.amount)
  const reset = needsApproval && approval?.erc20_allowance_permit2_raw !== '0'

  async function submit(kind: 'swap'|'approval') {
    if (!intent || !quote || !allowanceKnown || wrongNetwork || insufficientBalance || isBusy
      || (kind === 'approval') !== needsApproval) return
    const client = getPublicClient(config, {chainId:intent.chainId})
    if (!client) return
    const label = kind === 'approval' ? `${reset ? 'Reset' : 'Approve'} ${tokenIn?.symbol}`
      : `${amountInput} ${tokenIn?.symbol} → ${tokenOut?.symbol}`
    await run({kind, chainId:intent.chainId, account:intent.account, label}, async phase => {
      checkWallet()
      checkQuote(quote, intent)
      if (!uniswapConfig || quote.interface_fee.active !== uniswapConfig.interface_fee_active ||
        (quote.interface_fee.active && (quote.interface_fee.bps !== uniswapConfig.interface_fee_bps ||
        quote.interface_fee.recipient?.toLowerCase() !== uniswapConfig.interface_fee_recipient?.toLowerCase()))) {
        throw new Error('Interface fee configuration changed. Refresh the quote before continuing.')
      }
      if (!tokenIn?.isNative) {
        const allowance = await client.readContract({address:intent.tokenIn, abi:erc20Abi,
          functionName:'allowance', args:[intent.account, PERMIT2_ADDRESS]})
        if (kind === 'approval') {
          if (allowance >= intent.amount || (allowance > 0n) !== reset) {
            void quoteQuery.refetch()
            throw new Error('Allowance changed. Review the refreshed quote.')
          }
          checkWallet()
          return sendTransactionAsync({account:intent.account, chainId:intent.chainId, to:intent.tokenIn, value:0n,
            data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[PERMIT2_ADDRESS,reset ? 0n : intent.amount]})})
        }
        if (allowance < intent.amount) {
          void quoteQuery.refetch()
          throw new Error('Insufficient allowance. Refreshing approval requirements.')
        }
      }
      const built = quote.source === 'trading_api' && quote.trading_api_quote
        ? quote.trading_api_swap ?? await buildUniswapSwap({source:'trading_api', chain_id:intent.chainId, quote:quote.trading_api_quote})
        : await buildUniswapSwap({source:'onchain_direct', chain_id:intent.chainId,
          token_in:intent.tokenIn, token_out:intent.tokenOut, amount_in_raw:intent.amount.toString(),
          min_amount_out_raw:quote.min_amount_out_raw, direct_route:quote.direct_route!})
      const tx = await verifySwap(built, quote, intent, client)
      if (!tokenIn?.isNative) {
        const [amount, expiration, nonce] = await client.readContract({address:PERMIT2_ADDRESS,
          abi:parseAbi(['function allowance(address,address,address) view returns (uint160,uint48,uint48)']),
          functionName:'allowance', args:[intent.account,intent.tokenIn,UNISWAP_CONTRACTS_BY_CHAIN[intent.chainId].universalRouter]})
        const now = Math.floor(Date.now()/1000)
        if (amount < intent.amount || expiration <= now + 300) {
          checkWallet()
          phase('signing_permit')
          const permit = exactPermit(intent,nonce,now)
          const signature = await signTypedDataAsync({...permit,account:intent.account})
          tx.data = attachPermit(tx.data,permit,signature)
        }
      }
      checkWallet()
      phase('swapping')
      return sendTransactionAsync(tx)
    })
  }

  // Empty state if stock only exists on Solana / non-EVM
  if (evmDeployments.length === 0 || !selectedDep || !targetChainId || !tokenIn || !tokenOut) {
    return (
      <section className="rounded-[14px] border border-line bg-surface p-4">
        <h2 className="m-0 text-sm font-semibold">In-app swap unavailable</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-dim">
          {ticker} has no EVM token yet. In-app swaps run on Base, Robinhood Chain, Ethereum and BSC.
        </p>
      </section>
    )
  }

  const badge = quote ? protocolBadgeStyle(quote.source) : null
  const activeChainMeta = chainMeta(selectedDep.chain_id)
  const verifiedRouter = UNISWAP_CONTRACTS_BY_CHAIN[targetChainId].universalRouter
  const needsPermit2 = Boolean(
    mounted &&
      isConnected &&
      !tokenIn.isNative &&
      (quote?.permit_data || quote?.approval?.needs_permit2_signature),
  )
  const effectiveRefPrice = quote?.reference_price_usd ?? referencePriceUsd ?? selectedDep.reference_token_price_usd
  const uniPoolsForDep = pools.filter(
    (p) =>
      p.chain_id === selectedDep.chain_id &&
      isUniswapDexId(p.dex_id) &&
      p.matched_deployment_ids.includes(selectedDep.id),
  )

  const configuredFeeBps = quote ? (quote.interface_fee.active ? quote.interface_fee.bps : 0) : (uniswapConfig?.interface_fee_active ? uniswapConfig.interface_fee_bps : 0)
  const configuredFeePct = `${(configuredFeeBps / 100).toFixed(2).replace(/\.?0+$/, '')}%`
  const feeTokenSymbol =
    quote?.interface_fee.side === 'input' ? tokenIn.symbol : tokenOut.symbol
  const feeTokenDecimals =
    quote?.interface_fee.side === 'input' ? tokenIn.decimals : tokenOut.decimals
  const hasNonUnitMultiplier = Math.abs(selectedDep.ui_multiplier - 1) > 0.0001

  const selectDeployment = (depId: number) => {
    setSelectedDepId(depId)
    setForcedPoolId(null)
    onClearForcedPool?.()
    onDeploymentChange?.(depId)
  }

  const ctaBase =
    'flex h-[46px] w-full items-center justify-center gap-2 rounded-[10px] px-4 text-sm font-semibold transition-colors'
  const ctaPrimary = `${ctaBase} border-0 bg-ink text-canvas hover:bg-white disabled:opacity-60`
  const ctaMuted = `${ctaBase} border border-edge bg-raised text-muted`
  const ctaWarn = `${ctaBase} border border-warn-line bg-warn-bg text-warn-soft hover:border-warn disabled:opacity-60`

  return (
    <section
      id="uniswap-swap-panel"
      aria-label={`Swap ${ticker}${stockName && !compact ? `, ${stockName}` : ''}`}
      className="flex flex-col gap-2.5 rounded-[14px] border border-line bg-surface p-4"
    >
      {/* Header: Buy / Sell, refresh, slippage */}
      <div className="flex items-center justify-between gap-2">
        <div role="group" aria-label="Trade side" className="flex gap-1 rounded-[9px] border border-line bg-canvas p-[3px]">
          <button
            type="button"
            aria-pressed={side === 'buy'}
            onClick={() => {
              if (side !== 'buy') handleFlipSide()
            }}
            className={`h-[30px] rounded-md border-0 px-4 text-[13px] font-semibold ${
              side === 'buy' ? 'bg-up-bg text-up' : 'bg-transparent text-dim hover:text-ink'
            }`}
          >
            Buy
          </button>
          <button
            type="button"
            aria-pressed={side === 'sell'}
            onClick={() => {
              if (side !== 'sell') handleFlipSide()
            }}
            className={`h-[30px] rounded-md border-0 px-4 text-[13px] font-semibold ${
              side === 'sell' ? 'bg-down-bg text-down' : 'bg-transparent text-dim hover:text-ink'
            }`}
          >
            Sell
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => quoteQuery.refetch()}
            disabled={quoteQuery.isFetching}
            title="Refresh the live quote"
            aria-label="Refresh the live quote"
            className="grid h-[30px] w-[30px] place-items-center rounded-[7px] border border-edge bg-transparent text-dim hover:text-ink disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${quoteQuery.isFetching ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            title="Slippage and routing settings"
            aria-expanded={settingsOpen}
            className={`flex h-[30px] items-center gap-1.5 rounded-[7px] border px-2.5 text-xs ${
              !slippageValid
                ? 'border-warn-line bg-warn-bg text-warn'
                : settingsOpen
                  ? 'border-focus bg-chip text-ink'
                  : 'border-edge bg-transparent text-dim hover:text-ink'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span className="num">
              {slippageValid
                ? `${(slippageBps / 100).toFixed(2).replace(/\.?0+$/, '')}%`
                : 'Invalid'}
            </span>
          </button>
        </div>
      </div>

      {/* Settings drawer */}
      {settingsOpen && (
        <div className="space-y-2.5 rounded-[10px] border border-edge bg-canvas p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted">Slippage</span>
            <div className="flex flex-wrap items-center gap-1">
              {SLIPPAGE_PRESETS_BPS.map((bps) => (
                <button
                  key={bps}
                  type="button"
                  aria-pressed={slippageBps === bps && !customSlippage}
                  onClick={() => {
                    setPresetBps(bps)
                    setCustomSlippage('')
                  }}
                  className={`num h-6 rounded-md border px-2 text-xs ${
                    slippageBps === bps && !customSlippage
                      ? 'border-focus bg-chip text-ink'
                      : 'border-edge bg-transparent text-dim hover:text-ink'
                  }`}
                >
                  {(bps / 100).toFixed(1)}%
                </button>
              ))}
              <div
                className={`flex h-6 items-center rounded-md border px-1.5 ${
                  !slippageValid ? 'border-warn' : 'border-edge'
                }`}
              >
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Custom slippage in percent"
                  value={customSlippage}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v === '' || /^\d*\.?\d*$/.test(v)) {
                      setCustomSlippage(v)
                    }
                  }}
                  placeholder="Custom"
                  className="num w-12 bg-transparent text-xs text-ink outline-none placeholder:text-muted"
                />
                <span className="text-xs text-muted">%</span>
              </div>
            </div>
          </div>

          {!slippageValid && (
            <p className="m-0 text-xs text-warn">
              Allowed range: 0.05–25% (up to 2 decimal places). Execution is disabled until corrected.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-row pt-2">
            <span className="text-muted">Router</span>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'onchain_direct', label: 'On-chain' },
                  { id: 'trading_api', label: 'Trading API' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={routingMode === opt.id}
                  disabled={opt.id === 'trading_api' && !uniswapConfig?.trading_api_enabled}
                  onClick={() => setRoutingMode(opt.id)}
                  title={
                    opt.id === 'trading_api' && !uniswapConfig?.trading_api_enabled
                      ? 'Set UNISWAP_API_KEY on the server to enable the Trading API'
                      : undefined
                  }
                  className={`h-6 rounded-md border px-2 text-xs font-medium disabled:opacity-40 ${
                    routingMode === opt.id
                      ? 'border-focus bg-chip text-ink'
                      : 'border-edge bg-transparent text-dim hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Venue */}
      <VenuePicker deployments={evmDeployments} selected={selectedDep} onSelect={selectDeployment} />

      {/* Pinned pool (from the pools table) */}
      {forcedPoolId && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-focus bg-raised px-2.5 py-1.5 text-xs text-dim">
          <span>
            Pinned pool <span className="font-mono text-ink">{shortenAddress(forcedPoolId)}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setForcedPoolId(null)
              onClearForcedPool?.()
            }}
            className="inline-flex items-center gap-0.5 text-ink hover:text-white"
          >
            Auto <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Pay → receive */}
      <div className="relative flex flex-col gap-1">
        <div className="rounded-[10px] bg-raised p-3.5">
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <span>{side === 'buy' ? 'You pay' : 'You sell'}</span>
            <div className="flex items-center gap-1.5">
              {mounted && isConnected && inputBalanceRaw !== null ? (
                <>
                  <span className="num">
                    {formatTokenUnits(inputBalanceRaw, tokenIn.decimals, 4)} {tokenIn.symbol}
                  </span>
                  <button
                    type="button"
                    onClick={() => applyBalanceFraction(0.5)}
                    className="rounded border-0 bg-chip px-1.5 py-px text-[11px] text-dim hover:text-ink"
                  >
                    50%
                  </button>
                  <button
                    type="button"
                    onClick={() => applyBalanceFraction(1)}
                    className="rounded border-0 bg-chip px-1.5 py-px text-[11px] font-semibold text-ink hover:bg-strong"
                  >
                    MAX
                  </button>
                </>
              ) : (
                <span style={{ color: activeChainMeta.light }}>on {activeChainMeta.name}</span>
              )}
            </div>
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-2.5">
            <input
              type="text"
              inputMode="decimal"
              aria-label={side === 'buy' ? 'Amount to pay' : 'Amount to sell'}
              value={amountInput}
              onChange={(e) => {
                const raw = e.target.value.replace(/,/g, '')
                if (raw === '' || /^\d*\.?\d*$/.test(raw)) {
                  setAmountInput(raw)
                }
              }}
              placeholder="0.00"
              className="num w-full min-w-0 bg-transparent text-[28px] font-medium text-ink outline-none placeholder:text-faint"
            />

            {side === 'buy' ? (
              <QuoteTokenPicker
                ariaLabel="Select pay token"
                options={payTokenOptions}
                selected={selectedPayToken}
                onSelect={(addr) => {
                  setPayTokenAddr(addr)
                  setForcedPoolId(null)
                }}
              />
            ) : (
              <span className="shrink-0 rounded-full bg-chip px-2.5 py-1.5 text-[13px] font-semibold">
                {selectedDep.token_symbol}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handleFlipSide}
          aria-label="Switch direction"
          className="absolute left-1/2 top-1/2 z-10 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-lg border-[3px] border-surface bg-chip text-ink hover:bg-strong"
        >
          <ArrowDownUp className="h-3.5 w-3.5" />
        </button>

        <div className="rounded-[10px] bg-raised p-3.5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>You receive (estimate)</span>
            {hasNonUnitMultiplier && (
              <span className="num" title="Shares per token after reinvested dividends">
                {formatMultiplier(selectedDep.ui_multiplier)} shares per token
              </span>
            )}
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-2.5">
            <div className="num min-w-0 flex-1 text-[28px] font-medium">
              {quoteQuery.isFetching && !quote ? (
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Quoting…
                </span>
              ) : quote ? (
                <span className="text-ink">{formatTokenUnits(quote.amount_out_raw, tokenOut.decimals, 6)}</span>
              ) : (
                <span className="text-faint">0.00</span>
              )}
            </div>

            {side === 'sell' ? (
              <QuoteTokenPicker
                ariaLabel="Select receive token"
                options={payTokenOptions}
                selected={selectedPayToken}
                onSelect={(addr) => {
                  setPayTokenAddr(addr)
                  setForcedPoolId(null)
                }}
              />
            ) : (
              <span className="shrink-0 rounded-full bg-chip px-2.5 py-1.5 text-[13px] font-semibold">
                {selectedDep.token_symbol}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Quote error */}
      {quoteQuery.isError && amountInRawBigInt && (
        <div className="flex items-start gap-2 rounded-lg border border-warn-line bg-warn-bg px-3 py-2.5 text-xs text-warn-soft">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div>
            <span className="font-semibold">No Uniswap route found.</span>{' '}
            <span>
              {quoteQuery.error instanceof Error
                ? quoteQuery.error.message
                : 'Try another venue or quote asset.'}
            </span>
            {uniPoolsForDep.length === 0 && (
              <span className="mt-0.5 block">
                Try {payTokenOptions.map((p) => p.symbol).join(' / ')} or another venue.
              </span>
            )}
          </div>
        </div>
      )}

      {/* Quote summary */}
      {quote && (
        <div className="flex flex-col gap-2">
          <dl className="m-0 mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-[13px]">
            <dt className="text-muted">Route</dt>
            <dd className="m-0 flex items-center justify-end gap-1.5 text-right">
              {badge && <span>{badge.label}</span>}
              {quote.fee_pips !== null && (
                <span className="num text-dim">· {formatFeePips(quote.fee_pips, quote.fee_is_dynamic)} pool</span>
              )}
            </dd>
            <dt className="text-muted">Execution price</dt>
            <dd className="num m-0 text-right">
              {quote.execution_price_usd ? formatPrice(quote.execution_price_usd) : '—'}
              {quote.price_vs_reference_bps !== null && (
                <span
                  className={`ml-1.5 ${Math.abs(quote.price_vs_reference_bps) <= 100 ? 'text-dim' : 'text-warn-soft'}`}
                  title="Difference from the reference price"
                >
                  ({formatBps(quote.price_vs_reference_bps)})
                </span>
              )}
            </dd>
            {configuredFeeBps > 0 && (
              <>
                <dt
                  className="text-muted"
                  title="Stocks 0nchain interface fee, settled in the same transaction by the Uniswap Universal Router. Amounts shown are net of it."
                >
                  Interface fee
                </dt>
                <dd className="num m-0 text-right">
                  {configuredFeePct} ({configuredFeeBps} bps)
                  {quote.interface_fee.active && (
                    <span className="ml-1 text-muted">
                      · {formatTokenUnits(quote.interface_fee.amount_raw, feeTokenDecimals, 5)} {feeTokenSymbol}
                    </span>
                  )}
                </dd>
              </>
            )}
            <dt className="text-muted">Minimum received</dt>
            <dd className="num m-0 text-right">
              {formatTokenUnits(quote.min_amount_out_raw, tokenOut.decimals, tokenOut.decimals)} {tokenOut.symbol}
            </dd>
          </dl>

          {quote.price_vs_reference_bps !== null && Math.abs(quote.price_vs_reference_bps) > 200 && (
            <div className="flex items-start gap-2 rounded-lg border border-warn-line bg-warn-bg px-3 py-2.5 text-xs text-warn-soft">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {formatBps(quote.price_vs_reference_bps)} from the reference price ({formatPrice(effectiveRefPrice)}).
                Check the pool depth before you swap.
              </span>
            </div>
          )}

          {needsPermit2 && !needsApproval && (
            <div className="flex items-start gap-2 rounded-lg border border-edge bg-canvas px-3 py-2.5 text-xs leading-relaxed text-dim">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-up" />
              <span>
                Permit2 signs exact{' '}
                <span className="num font-semibold text-ink">
                  {formatTokenUnits(quote.amount_in_raw, tokenIn.decimals, tokenIn.decimals)} {tokenIn.symbol}
                </span>{' '}
                for the verified{' '}
                <a
                  href={explorerAddressUrl(targetChainId, verifiedRouter)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-ink underline underline-offset-2"
                >
                  UniversalRouter {shortenAddress(verifiedRouter)}
                </a>
                , with a <span className="font-semibold text-ink">20-min</span> allowance and signature expiry. The
                signature is attached in your browser and never sent to the server.
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            aria-expanded={detailsOpen}
            className="inline-flex items-center gap-1 self-start border-0 bg-transparent p-0 text-xs text-muted hover:text-ink"
          >
            Route details
            {detailsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>

          {detailsOpen && (
            <div className="space-y-1.5 rounded-lg border border-edge bg-canvas p-3 text-xs text-muted">
              <div className="flex items-center justify-between gap-2">
                <span>Path</span>
                <span className="truncate font-mono text-dim">{quote.route_label}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <a
                  href={explorerAddressUrl(targetChainId, quote.universal_router)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-dim hover:text-ink"
                >
                  UniversalRouter {shortenAddress(quote.universal_router)}
                  <ExternalLink className="h-3 w-3" />
                </a>
                <div className="flex items-center gap-2">
                  {quote.hooks && (
                    <a
                      href={explorerAddressUrl(targetChainId, quote.hooks)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 font-mono text-dim hover:text-ink"
                    >
                      Hook {shortenAddress(quote.hooks)}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {quote.gas_estimate && (
                    <span className="num">~{quote.gas_estimate.toLocaleString()} gas</span>
                  )}
                </div>
              </div>

              {quote.candidates.length > 1 && (
                <div className="space-y-1 border-t border-row pt-1.5">
                  <div>Quoted pools ({quote.candidates.length})</div>
                  {quote.candidates.map((c, idx) => (
                    <div
                      key={`${c.protocol}-${c.route_label}-${idx}`}
                      className="flex items-center justify-between gap-2 font-mono"
                    >
                      <span className={idx === 0 ? 'text-ink' : ''}>
                        {idx === 0 ? 'Best · ' : ''}
                        {c.route_label}
                      </span>
                      <span className={idx === 0 ? 'text-ink' : ''}>
                        {formatTokenUnits(c.amount_out_raw, tokenOut.decimals, 5)} {tokenOut.symbol}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {quote.fallback_reason && (
                <div className="flex items-start gap-1.5">
                  <Info className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{quote.fallback_reason}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {belowQuote}

      {/* Primary action */}
      <div className="mt-1">
        {!mounted || !isConnected ? (
          <button type="button" onClick={openModal} className={ctaPrimary}>
            Connect EVM wallet
          </button>
        ) : wrongNetwork ? (
          <button type="button" disabled={isSwitchingChain} onClick={handleSwitchToTargetChain} className={ctaWarn}>
            {isSwitchingChain && <Loader2 className="h-4 w-4 animate-spin" />}
            Switch to {activeChainMeta.name}
          </button>
        ) : !slippageValid ? (
          <button type="button" disabled className={ctaWarn}>
            Enter 0.05–25% slippage, with up to two decimals
          </button>
        ) : !amountPrecise ? (
          <button type="button" disabled className={ctaWarn}>
            Use up to {tokenIn.decimals} decimal places
          </button>
        ) : !amountInRawBigInt ? (
          <button type="button" disabled className={ctaMuted}>
            Enter an amount
          </button>
        ) : insufficientBalance ? (
          <button type="button" disabled className={`${ctaBase} border border-[#4A1E22] bg-down-bg text-down`}>
            Not enough {tokenIn.symbol}
          </button>
        ) : quoteQuery.isFetching && !quote ? (
          <button type="button" disabled className={ctaMuted}>
            <Loader2 className="h-4 w-4 animate-spin" />
            Fetching quote…
          </button>
        ) : !quote ? (
          <button type="button" disabled className={ctaMuted}>
            {quoteQuery.isError ? 'Quote unavailable · refresh to retry' : 'Waiting for quote…'}
          </button>
        ) : !allowanceKnown ? (
          <button type="button" onClick={() => void quoteQuery.refetch()} className={ctaWarn}>
            <RefreshCw className="h-3.5 w-3.5" />
            Allowance unavailable · Retry
          </button>
        ) : !uniswapConfig ? (
          <button
            type="button"
            disabled={uniswapConfigQuery.isFetching}
            onClick={() => void uniswapConfigQuery.refetch()}
            className={ctaWarn}
          >
            {uniswapConfigQuery.isFetching ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading router config…
              </>
            ) : (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                Router config unavailable · Retry
              </>
            )}
          </button>
        ) : needsApproval ? (
          <button
            type="button"
            disabled={isBusy || !uniswapConfig}
            onClick={() => void submit('approval')}
            className={ctaPrimary}
          >
            {txPhase === 'approving' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming Approval…' : 'Approve in Wallet…'}
              </>
            ) : isBusy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming pending transaction…' : 'Transaction in progress…'}
              </>
            ) : (
              <>
                {reset ? 'Reset allowance for' : 'Approve'} {tokenIn.symbol} {reset ? 'to zero' : 'for this trade'}
              </>
            )}
          </button>
        ) : (
          <button
            type="button"
            disabled={isBusy || !uniswapConfig}
            onClick={() => void submit('swap')}
            className={ctaPrimary}
          >
            {txPhase === 'signing_permit' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sign Permit2 in wallet…
              </>
            ) : txPhase === 'building_tx' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Preparing swap…
              </>
            ) : txPhase === 'swapping' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming on-chain…' : 'Confirm in wallet…'}
              </>
            ) : txPhase === 'approving' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming Approval…' : 'Approve in Wallet…'}
              </>
            ) : isBusy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Transaction in progress…
              </>
            ) : needsPermit2 ? (
              `Sign & Swap ${tokenIn.symbol} → ${tokenOut.symbol}`
            ) : (
              `Swap ${tokenIn.symbol} → ${tokenOut.symbol}`
            )}
          </button>
        )}
      </div>

      {wrongNetwork && switchChainError && (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-warn-line bg-warn-bg px-3 py-2.5 text-xs text-warn-soft">
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{switchChainError}</span>
          </div>
          <button
            type="button"
            onClick={resetSwitchChainError}
            className="shrink-0 rounded-md border border-current bg-transparent px-2 py-0.5 text-xs font-medium"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Transaction status */}
      {txError && (
        <div
          className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs ${
            confirmationUnavailable
              ? 'border-warn-line bg-warn-bg text-warn-soft'
              : 'border-[#4A1E22] bg-down-bg text-down'
          }`}
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0">
              <span className="break-words">{txError}</span>
              {confirmationUnavailable && (
                <span className="mt-0.5 block">
                  Still checking for confirmation. Verify on the explorer before dismissing.
                </span>
              )}
            </div>
          </div>
          {(confirmationUnavailable || txPhase === 'error') && (
            <button
              type="button"
              onClick={dismiss}
              className="shrink-0 rounded-md border border-current bg-transparent px-2 py-0.5 text-xs font-medium"
            >
              {confirmationUnavailable ? 'Dismiss & unlock' : 'Dismiss'}
            </button>
          )}
        </div>
      )}

      {operation?.hash && (
        <div
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
            txPhase === 'confirmed'
              ? 'border-up-line bg-[#0F2419] text-up'
              : txPhase === 'error'
                ? 'border-[#4A1E22] bg-down-bg text-down'
                : confirmationUnavailable
                  ? 'border-warn-line bg-warn-bg text-warn-soft'
                  : 'border-edge bg-canvas text-dim'
          }`}
        >
          <span className="truncate">
            {operation.label} ·{' '}
            {txPhase === 'confirmed'
              ? 'Confirmed'
              : txPhase === 'error'
                ? 'Failed'
                : confirmationUnavailable
                  ? 'Confirmation unavailable'
                  : 'Pending'}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={explorerTxUrl(operation.chainId, operation.hash)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 font-mono underline underline-offset-2"
            >
              {shortenAddress(operation.hash)}
              <ExternalLink className="h-3 w-3" />
            </a>
            {txPhase === 'confirmed' && (
              <button
                type="button"
                onClick={dismiss}
                aria-label="Dismiss transaction status"
                className="rounded border-0 bg-transparent p-0.5 hover:bg-up-bg"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center gap-1.5 text-xs text-muted">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-up" />
        Official Uniswap contracts · Universal Router 2.1.2 · Permit2
      </div>

      {selectedDep.dividend_mode === 'cash_stablecoin_kyc' && (
        <p className="m-0 text-xs leading-relaxed text-warn-soft">
          Standard {shortProviderName(selectedDep.issuer_id)} dShares pay USD+ cash dividends only to KYC-linked
          wallets.
        </p>
      )}
    </section>
  )
}
