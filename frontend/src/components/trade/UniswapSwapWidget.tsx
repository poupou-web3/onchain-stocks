import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  useAccount,
  useBalance,
  useReadContract,
  useSendTransaction,
  useSignTypedData,
  useSwitchChain,
  useWaitForTransactionReceipt,
} from 'wagmi'
import type { Address, Hex } from 'viem'
import {
  AlertTriangle,
  ArrowDownUp,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react'
import type { DexPoolView, TokenDeploymentView } from '~/lib/types'
import {
  formatBps,
  formatFeePips,
  formatMultiplier,
  formatPrice,
  formatUsd,
  shortenAddress,
} from '~/lib/format'
import {
  CHAIN_SLUG_TO_EVM_ID,
  NATIVE_TOKEN_ADDRESS,
  PAY_TOKENS_BY_CHAIN,
  erc20Abi,
  explorerAddressUrl,
  explorerTxUrl,
  formatTokenUnits,
  isEvmAddress,
  isUniswapDexId,
  robinhoodChain,
  safeParseUnits,
  type QuoteTokenOption,
  type SupportedEvmChainId,
} from '~/lib/web3'
import {
  buildUniswapSwap,
  fetchUniswapConfig,
  fetchUniswapQuote,
  submitUniswapOrder,
  type PermitSingleSignedPayload,
  type PermitTypedData,
} from '~/lib/uniswapApi'
import { ChainBadge, chainMeta } from '~/components/chips/Badges'
import { useWalletModal } from '~/components/wallet/Web3Provider'

const SLIPPAGE_PRESETS_BPS = [10, 50, 100, 200] // 0.1%, 0.5%, 1.0%, 2.0%

export interface SwapSelectionOverride {
  deploymentId?: number | null
  poolId?: string | null
  quoteAddress?: string | null
  side?: 'buy' | 'sell'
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

function sanitizePermitTypes(types: Record<string, Array<{ name: string; type: string }>>) {
  const cleaned: Record<string, Array<{ name: string; type: string }>> = {}
  for (const [k, v] of Object.entries(types)) {
    if (k !== 'EIP712Domain') {
      cleaned[k] = v
    }
  }
  return cleaned
}

function inferPrimaryType(permitData: PermitTypedData): string {
  if (permitData.primaryType) return permitData.primaryType
  if (permitData.types.PermitSingle) return 'PermitSingle'
  if (permitData.types.PermitBatch) return 'PermitBatch'
  const firstKey = Object.keys(permitData.types).find((k) => k !== 'EIP712Domain')
  return firstKey || 'PermitSingle'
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
}: {
  ticker: string
  stockName?: string
  deployments: TokenDeploymentView[]
  pools?: DexPoolView[]
  referencePriceUsd?: number | null
  selectionOverride?: SwapSelectionOverride | null
  onClearForcedPool?: () => void
  compact?: boolean
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const { address, chainId: walletChainId, isConnected } = useAccount()
  const { openModal } = useWalletModal()
  const { switchChain, isPending: isSwitchingChain } = useSwitchChain()
  const { signTypedDataAsync } = useSignTypedData()
  const { sendTransactionAsync } = useSendTransaction()

  const { data: uniswapConfig } = useQuery({
    queryKey: ['uniswap-config'],
    queryFn: fetchUniswapConfig,
    staleTime: 300_000,
    enabled: mounted,
  })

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
  const [slippageBps, setSlippageBps] = useState<number>(50)
  const [customSlippage, setCustomSlippage] = useState<string>('')
  const [routingMode, setRoutingMode] = useState<'auto' | 'trading_api' | 'onchain_direct'>('auto')
  const [forcedPoolId, setForcedPoolId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [showCandidates, setShowCandidates] = useState(false)

  // Transaction lifecycle state
  const [txPhase, setTxPhase] = useState<
    'idle' | 'approving' | 'signing_permit' | 'building_tx' | 'swapping' | 'submitted_order' | 'confirmed' | 'error'
  >('idle')
  const [txError, setTxError] = useState<string | null>(null)
  const [approvalTxHash, setApprovalTxHash] = useState<Hex | undefined>(undefined)
  const [swapTxHash, setSwapTxHash] = useState<Hex | undefined>(undefined)
  const [orderId, setOrderId] = useState<string | null>(null)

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

  // Apply external selection override (e.g. clicking "Swap" on a pool row or deployment card)
  useEffect(() => {
    if (!selectionOverride) return
    if (selectionOverride.deploymentId && evmDeployments.some((d) => d.id === selectionOverride.deploymentId)) {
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
    setTxPhase('idle')
    setTxError(null)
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
    () => (tokenIn ? safeParseUnits(debouncedAmount, tokenIn.decimals) : null),
    [debouncedAmount, tokenIn],
  )

  // Live wallet balances for input token
  const { data: nativeBal, refetch: refetchNativeBal } = useBalance({
    address,
    chainId: targetChainId ?? undefined,
    query: {
      enabled: Boolean(mounted && isConnected && address && targetChainId && tokenIn?.isNative),
    },
  })

  const { data: erc20Bal, refetch: refetchErc20Bal } = useReadContract({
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
      mounted && targetChainId && tokenIn && tokenOut && amountInRawBigInt && amountInRawBigInt > 0n,
    ),
    staleTime: 12_000,
    refetchInterval: 25_000,
    retry: false,
  })

  // Track ERC-20 Permit2 approval confirmation
  const approvalReceipt = useWaitForTransactionReceipt({
    hash: approvalTxHash,
    chainId: targetChainId ?? undefined,
    query: { enabled: Boolean(approvalTxHash && targetChainId) },
  })

  useEffect(() => {
    if (approvalReceipt.isSuccess && txPhase === 'approving') {
      setTxPhase('idle')
      setApprovalTxHash(undefined)
      void quoteQuery.refetch()
    }
  }, [approvalReceipt.isSuccess, txPhase, quoteQuery])

  // Track Universal Router swap confirmation
  const swapReceipt = useWaitForTransactionReceipt({
    hash: swapTxHash,
    chainId: targetChainId ?? undefined,
    query: { enabled: Boolean(swapTxHash && targetChainId) },
  })

  useEffect(() => {
    if (swapReceipt.isSuccess && txPhase === 'swapping') {
      setTxPhase('confirmed')
      void refetchNativeBal()
      void refetchErc20Bal()
      void quoteQuery.refetch()
    } else if (swapReceipt.isError && txPhase === 'swapping') {
      setTxPhase('error')
      setTxError('Swap transaction reverted on-chain. Check slippage or pool liquidity.')
    }
  }, [swapReceipt.isSuccess, swapReceipt.isError, txPhase, refetchNativeBal, refetchErc20Bal, quoteQuery])

  const quote = quoteQuery.data ?? null
  const wrongNetwork = Boolean(mounted && isConnected && targetChainId && walletChainId !== targetChainId)

  const handleSwitchToTargetChain = () => {
    if (!targetChainId) return
    if (targetChainId === robinhoodChain.id) {
      switchChain({
        chainId: targetChainId,
        addEthereumChainParameter: {
          chainName: robinhoodChain.name,
          nativeCurrency: robinhoodChain.nativeCurrency,
          rpcUrls: [...robinhoodChain.rpcUrls.default.http],
          blockExplorerUrls: [robinhoodChain.blockExplorers.default.url],
        },
      })
    } else {
      switchChain({ chainId: targetChainId })
    }
  }

  const handleFlipSide = () => {
    setSide((prev) => (prev === 'buy' ? 'sell' : 'buy'))
    setAmountInput((prev) => (prev === '100' && side === 'buy' ? '1' : '100'))
    setTxPhase('idle')
    setTxError(null)
    setSwapTxHash(undefined)
    setOrderId(null)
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
    const formatted = formatTokenUnits(scaled, tokenIn.decimals, 6).replace(/,/g, '')
    setAmountInput(formatted)
  }

  const handleApprovePermit2 = async () => {
    if (!quote?.approval?.erc20_approval_tx || !targetChainId) return
    setTxError(null)
    setTxPhase('approving')
    try {
      const tx = quote.approval.erc20_approval_tx
      const hash = await sendTransactionAsync({
        chainId: targetChainId,
        to: tx.to as Address,
        data: tx.data as Hex,
        value: BigInt(tx.value || '0'),
      })
      setApprovalTxHash(hash)
    } catch (err) {
      setTxPhase('error')
      setTxError(err instanceof Error ? err.message.split('\n')[0] : 'Approval rejected')
    }
  }

  const handleExecuteSwap = async () => {
    if (!quote || !targetChainId) return
    setTxError(null)
    setSwapTxHash(undefined)
    setOrderId(null)

    try {
      // 1. Optional EIP-712 Permit2 gasless signature
      let signature: string | undefined
      let permit2Signed: PermitSingleSignedPayload | undefined

      if (quote.permit_data) {
        setTxPhase('signing_permit')
        const pd = quote.permit_data
        const primaryType = inferPrimaryType(pd)
        const types = sanitizePermitTypes(pd.types)

        signature = await signTypedDataAsync({
          domain: pd.domain,
          types,
          primaryType,
          message: pd.values,
        })

        // For direct Universal Router encoding, pack the exact PermitSingle fields
        if (quote.source !== 'trading_api') {
          const vals = pd.values as {
            details: { token: string; amount: string; expiration: number; nonce: number }
            spender: string
            sigDeadline: number
          }
          permit2Signed = {
            token: vals.details.token,
            amount: String(vals.details.amount),
            expiration: Number(vals.details.expiration),
            nonce: Number(vals.details.nonce),
            spender: vals.spender,
            sig_deadline: Number(vals.sigDeadline),
            signature,
          }
        }
      }

      // 2. If Trading API returned a gasless UniswapX order (DUTCH_V2 / DUTCH_V3 / PRIORITY)
      if (
        quote.source === 'trading_api' &&
        ['DUTCH_V2', 'DUTCH_V3', 'PRIORITY'].includes(quote.routing) &&
        quote.trading_api_quote &&
        signature
      ) {
        setTxPhase('building_tx')
        const orderResp = await submitUniswapOrder({
          quote: quote.trading_api_quote,
          signature,
          routing: quote.routing,
        })
        setOrderId(String(orderResp.orderId || orderResp.hash || 'submitted'))
        setTxPhase('submitted_order')
        return
      }

      // 3. Build executable Universal Router v2.1.2 calldata
      setTxPhase('building_tx')
      const builtTx =
        quote.source === 'trading_api' && quote.trading_api_quote
          ? await buildUniswapSwap({
              source: 'trading_api',
              chain_id: targetChainId,
              quote: quote.trading_api_quote,
              permit_data: quote.permit_data,
              signature,
            })
          : await buildUniswapSwap({
              source: 'onchain_direct',
              chain_id: targetChainId,
              token_in: quote.token_in,
              token_out: quote.token_out,
              direct_route: quote.direct_route!,
              amount_in_raw: quote.amount_in_raw,
              min_amount_out_raw: quote.min_amount_out_raw,
              permit2_signed: permit2Signed,
            })

      // 4. Broadcast transaction via connected wallet
      setTxPhase('swapping')
      const hash = await sendTransactionAsync({
        chainId: targetChainId,
        to: builtTx.to,
        data: builtTx.data,
        value: BigInt(builtTx.value || '0'),
        gas: builtTx.gas_limit ? BigInt(builtTx.gas_limit) : undefined,
      })
      setSwapTxHash(hash)
    } catch (err) {
      setTxPhase('error')
      setTxError(err instanceof Error ? err.message.split('\n')[0] : 'Swap failed or rejected')
    }
  }

  // Empty state if stock only exists on Solana / non-EVM
  if (evmDeployments.length === 0 || !selectedDep || !targetChainId || !tokenIn || !tokenOut) {
    return (
      <section className="rounded-2xl border border-slate-800 bg-[#101822] p-5">
        <div className="flex items-center gap-2 text-pink-300">
          <Sparkles className="h-4 w-4" />
          <span className="text-xs font-semibold uppercase tracking-wider">
            Uniswap On-Chain Swap
          </span>
        </div>
        <h2 className="mt-1 text-base font-bold text-white">
          No EVM Deployment Available for {ticker}
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
          {ticker} is currently listed only on non-EVM networks (such as Solana). Uniswap v4/v3 and
          Trading API swaps are available for tokenized stock deployments on Base (8453), Robinhood
          Chain (4663), Ethereum (1), and BNB Smart Chain (56).
        </p>
      </section>
    )
  }

  const badge = quote ? protocolBadgeStyle(quote.source) : null
  const activeChainMeta = chainMeta(selectedDep.chain_id)
  const needsApproval = Boolean(mounted && isConnected && quote?.approval?.needs_erc20_approval)
  const needsPermit2 = Boolean(mounted && isConnected && quote?.permit_data)
  const isBusy =
    txPhase === 'approving' ||
    txPhase === 'signing_permit' ||
    txPhase === 'building_tx' ||
    txPhase === 'swapping'

  const effectiveRefPrice = quote?.reference_price_usd ?? referencePriceUsd ?? selectedDep.reference_token_price_usd
  const uniPoolsForDep = pools.filter(
    (p) =>
      p.chain_id === selectedDep.chain_id &&
      isUniswapDexId(p.dex_id) &&
      p.matched_deployment_ids.includes(selectedDep.id),
  )

  const configuredFeeBps = quote?.interface_fee.bps ?? uniswapConfig?.interface_fee_bps ?? 1
  const configuredFeePct = `${(configuredFeeBps / 100).toFixed(2).replace(/\.?0+$/, '')}%`
  const feeTokenSymbol =
    quote?.interface_fee.side === 'input' ? tokenIn.symbol : tokenOut.symbol
  const feeTokenDecimals =
    quote?.interface_fee.side === 'input' ? tokenIn.decimals : tokenOut.decimals

  return (
    <section
      id="uniswap-swap-panel"
      className="rounded-2xl border border-slate-800 bg-[#101822] p-4 sm:p-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-pink-500/35 bg-pink-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-pink-200">
              <Sparkles className="h-3 w-3" />
              Powered by Uniswap
            </span>
            <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
              Universal Router v2.1.2 · Permit2
            </span>
            {configuredFeeBps > 0 && (
              <span
                title="StockChain charges a transparent interface fee settled atomically via Uniswap Universal Router in addition to LP pool fees."
                className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-200"
              >
                {configuredFeePct} ({configuredFeeBps} bps) fee
              </span>
            )}
            {uniswapConfig?.trading_api_enabled && (
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                Trading API Live
              </span>
            )}
          </div>
          <h2 className="mt-1.5 text-lg font-bold text-white sm:text-xl">
            Trade {ticker} {stockName && !compact ? <span className="font-normal text-slate-400">· {stockName}</span> : null}
          </h2>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => quoteQuery.refetch()}
            disabled={quoteQuery.isFetching}
            title="Refresh live Uniswap quote"
            className="rounded-lg border border-slate-800 bg-[#0b1117] p-2 text-slate-400 transition hover:border-slate-700 hover:text-white disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${quoteQuery.isFetching ? 'animate-spin text-emerald-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            title="Slippage & routing settings"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              settingsOpen
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-800 bg-[#0b1117] text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span className="font-mono">{(slippageBps / 100).toFixed(2).replace(/\.?0+$/, '')}%</span>
          </button>
        </div>
      </div>

      {/* Collapsible Settings Drawer */}
      {settingsOpen && (
        <div className="mt-3 rounded-xl border border-slate-800 bg-[#0b1117] p-3.5 text-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-300">Max Slippage Tolerance</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {SLIPPAGE_PRESETS_BPS.map((bps) => (
                <button
                  key={bps}
                  type="button"
                  onClick={() => {
                    setSlippageBps(bps)
                    setCustomSlippage('')
                  }}
                  className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                    slippageBps === bps && !customSlippage
                      ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  {(bps / 100).toFixed(1)}%
                </button>
              ))}
              <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900 px-2 py-0.5">
                <input
                  type="text"
                  inputMode="decimal"
                  value={customSlippage}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v === '' || /^\d*\.?\d*$/.test(v)) {
                      setCustomSlippage(v)
                      const num = Number(v)
                      if (Number.isFinite(num) && num >= 0.05 && num <= 25) {
                        setSlippageBps(Math.round(num * 100))
                      }
                    }
                  }}
                  placeholder="Custom"
                  className="w-14 bg-transparent font-mono text-[11px] text-white placeholder-slate-500 outline-none"
                />
                <span className="text-[11px] text-slate-500">%</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
            <span className="font-medium text-slate-300">Uniswap Routing Engine</span>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'auto', label: 'Auto (Best)' },
                  { id: 'onchain_direct', label: 'On-Chain v4/v3/v2' },
                  { id: 'trading_api', label: 'Trading API' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={opt.id === 'trading_api' && !uniswapConfig?.trading_api_enabled}
                  onClick={() => setRoutingMode(opt.id)}
                  title={
                    opt.id === 'trading_api' && !uniswapConfig?.trading_api_enabled
                      ? 'Set UNISWAP_API_KEY in .env to enable Trading API mode'
                      : undefined
                  }
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    routingMode === opt.id
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Deployment / Provider x Chain Selector */}
      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span className="font-medium uppercase tracking-wider text-slate-400">
            Select Tokenized Stock Venue ({evmDeployments.length} EVM)
          </span>
          <span className="font-mono text-slate-500">
            Multiplier {formatMultiplier(selectedDep.ui_multiplier)}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {evmDeployments.map((dep) => {
            const m = chainMeta(dep.chain_id)
            const active = dep.id === selectedDep.id
            return (
              <button
                key={dep.id}
                type="button"
                onClick={() => {
                  setSelectedDepId(dep.id)
                  setForcedPoolId(null)
                  onClearForcedPool?.()
                  setTxPhase('idle')
                  setTxError(null)
                  setSwapTxHash(undefined)
                }}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition ${
                  active
                    ? 'border-emerald-500/45 bg-emerald-500/12 text-white'
                    : 'border-slate-800 bg-[#0b1117] text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${m.dot}`} />
                <span className="font-mono font-bold">{dep.token_symbol}</span>
                <span className="text-[11px] text-slate-400">
                  {dep.issuer_name.split(' ')[0]} · {m.short}
                </span>
                {dep.all_tvl_usd > 0 && (
                  <span className="font-mono text-[10px] text-emerald-300">
                    {formatUsd(dep.all_tvl_usd)}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Pinned Pool Banner (if triggered from AllPairsTable) */}
      {forcedPoolId && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-pink-500/35 bg-pink-500/10 px-3 py-2 text-xs text-pink-200">
          <span>
            Quoting pinned Uniswap pool{' '}
            <span className="font-mono font-semibold">{shortenAddress(forcedPoolId)}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setForcedPoolId(null)
              onClearForcedPool?.()
            }}
            className="inline-flex items-center gap-1 rounded-md border border-pink-400/30 px-2 py-0.5 text-[11px] hover:bg-pink-500/20"
          >
            Auto-route <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Buy / Sell Tabs */}
      <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-xl border border-slate-800 bg-[#0b1117] p-1">
        <button
          type="button"
          onClick={() => {
            if (side !== 'buy') handleFlipSide()
          }}
          className={`rounded-lg py-2 text-xs font-semibold transition ${
            side === 'buy'
              ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Buy {selectedDep.token_symbol}
        </button>
        <button
          type="button"
          onClick={() => {
            if (side !== 'sell') handleFlipSide()
          }}
          className={`rounded-lg py-2 text-xs font-semibold transition ${
            side === 'sell'
              ? 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/40'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Sell {selectedDep.token_symbol}
        </button>
      </div>

      {/* Swap Form: Pay -> Flip -> Receive */}
      <div className="mt-3 space-y-2">
        {/* Input Box */}
        <div className="rounded-xl border border-slate-800 bg-[#0b1117] p-3.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>You Pay</span>
            <div className="flex items-center gap-1.5 font-mono">
              {mounted && isConnected && inputBalanceRaw !== null ? (
                <>
                  <span>
                    Bal: {formatTokenUnits(inputBalanceRaw, tokenIn.decimals, 4)} {tokenIn.symbol}
                  </span>
                  <button
                    type="button"
                    onClick={() => applyBalanceFraction(0.5)}
                    className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white"
                  >
                    50%
                  </button>
                  <button
                    type="button"
                    onClick={() => applyBalanceFraction(1)}
                    className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/25"
                  >
                    MAX
                  </button>
                </>
              ) : (
                <span>{activeChainMeta.name}</span>
              )}
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between gap-3">
            <input
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => {
                const raw = e.target.value.replace(/,/g, '')
                if (raw === '' || /^\d*\.?\d*$/.test(raw)) {
                  setAmountInput(raw)
                  setTxPhase('idle')
                  setTxError(null)
                }
              }}
              placeholder="0.00"
              className="w-full min-w-0 bg-transparent font-mono text-2xl font-bold tabular-nums text-white placeholder-slate-600 outline-none"
            />

            {side === 'buy' ? (
              <div className="relative shrink-0">
                <select
                  aria-label="Select pay token"
                  value={selectedPayToken?.address ?? ''}
                  onChange={(e) => {
                    setPayTokenAddr(e.target.value)
                    setForcedPoolId(null)
                  }}
                  className="appearance-none rounded-xl border border-slate-700 bg-slate-900 py-2 pl-3 pr-8 font-mono text-sm font-bold text-white outline-none transition hover:border-slate-600"
                >
                  {payTokenOptions.map((opt) => (
                    <option key={opt.address} value={opt.address}>
                      {opt.symbol}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              </div>
            ) : (
              <div className="shrink-0 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm font-bold text-white">
                {selectedDep.token_symbol}
              </div>
            )}
          </div>
        </div>

        {/* Center Flip Button */}
        <div className="relative flex justify-center -my-3 z-10">
          <button
            type="button"
            onClick={handleFlipSide}
            aria-label="Flip buy and sell direction"
            className="rounded-xl border border-slate-700 bg-[#101822] p-2 text-slate-300 shadow-md transition hover:border-emerald-500/50 hover:text-emerald-300"
          >
            <ArrowDownUp className="h-4 w-4" />
          </button>
        </div>

        {/* Output Box */}
        <div className="rounded-xl border border-slate-800 bg-[#0b1117] p-3.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>You Receive (Estimated)</span>
            <ChainBadge chainId={selectedDep.chain_id} compact />
          </div>

          <div className="mt-2 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1 font-mono text-2xl font-bold tabular-nums">
              {quoteQuery.isFetching && !quote ? (
                <span className="inline-flex items-center gap-2 text-base font-medium text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                  Quoting Uniswap…
                </span>
              ) : quote ? (
                <span className="text-emerald-300">
                  {formatTokenUnits(quote.amount_out_raw, tokenOut.decimals, 6)}
                </span>
              ) : (
                <span className="text-slate-600">0.00</span>
              )}
            </div>

            {side === 'sell' ? (
              <div className="relative shrink-0">
                <select
                  aria-label="Select receive token"
                  value={selectedPayToken?.address ?? ''}
                  onChange={(e) => {
                    setPayTokenAddr(e.target.value)
                    setForcedPoolId(null)
                  }}
                  className="appearance-none rounded-xl border border-slate-700 bg-slate-900 py-2 pl-3 pr-8 font-mono text-sm font-bold text-white outline-none transition hover:border-slate-600"
                >
                  {payTokenOptions.map((opt) => (
                    <option key={opt.address} value={opt.address}>
                      {opt.symbol}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              </div>
            ) : (
              <div className="shrink-0 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm font-bold text-white">
                {selectedDep.token_symbol}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Quote Error */}
      {quoteQuery.isError && amountInRawBigInt && (
        <div className="mt-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <div className="font-semibold">No Uniswap Route Found for This Pair</div>
              <p className="mt-0.5 text-amber-200/85">
                {quoteQuery.error instanceof Error
                  ? quoteQuery.error.message
                  : 'Unable to fetch a live Uniswap quote.'}
              </p>
              {uniPoolsForDep.length === 0 && (
                <p className="mt-1 text-[11px] text-amber-300/80">
                  Tip: Try switching to a different EVM deployment above or another quote asset (e.g.{' '}
                  {payTokenOptions.map((p) => p.symbol).join(' / ')}).
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Quote Diagnostics Card */}
      {quote && (
        <div className="mt-3 rounded-xl border border-slate-800/90 bg-[#0d141c] p-3.5 text-xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {badge && (
                <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}>
                  {badge.label}
                </span>
              )}
              <span className="text-slate-300">{quote.route_label}</span>
            </div>
            {quote.fee_pips !== null && (
              <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                Fee {formatFeePips(quote.fee_pips, quote.fee_is_dynamic)}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-slate-800/70 pt-2.5 font-mono text-[11px] sm:grid-cols-4">
            <div>
              <div className="font-sans text-[10px] text-slate-500">Min Received (Net)</div>
              <div className="font-semibold text-white tabular-nums">
                {formatTokenUnits(quote.min_amount_out_raw, tokenOut.decimals, 5)} {tokenOut.symbol}
              </div>
            </div>
            <div>
              <div className="font-sans text-[10px] text-slate-500">Interface Fee</div>
              <div className="font-semibold text-sky-200 tabular-nums">
                {quote.interface_fee.bps > 0 ? (
                  quote.interface_fee.active ? (
                    <>
                      {configuredFeePct}{' '}
                      <span className="text-[10px] text-slate-400">
                        ({formatTokenUnits(quote.interface_fee.amount_raw, feeTokenDecimals, 6)}{' '}
                        {feeTokenSymbol})
                      </span>
                    </>
                  ) : (
                    <span title="Set SWAP_FEE_RECIPIENT in server .env to activate on-chain fee collection.">
                      {configuredFeePct} ({quote.interface_fee.bps} bps)
                    </span>
                  )
                ) : (
                  '0%'
                )}
              </div>
            </div>
            <div>
              <div className="font-sans text-[10px] text-slate-500">Implied Execution</div>
              <div className="font-semibold text-white tabular-nums">
                {quote.execution_price_usd ? formatPrice(quote.execution_price_usd) : '—'}
              </div>
            </div>
            <div>
              <div className="font-sans text-[10px] text-slate-500">vs Ref / NAV</div>
              <div
                className={`font-semibold tabular-nums ${
                  quote.price_vs_reference_bps === null
                    ? 'text-slate-400'
                    : Math.abs(quote.price_vs_reference_bps) <= 100
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                }`}
              >
                {quote.price_vs_reference_bps !== null
                  ? formatBps(quote.price_vs_reference_bps)
                  : effectiveRefPrice
                    ? `Ref ${formatPrice(effectiveRefPrice)}`
                    : '—'}
              </div>
            </div>
          </div>

          {/* Wide deviation warning */}
          {quote.price_vs_reference_bps !== null && Math.abs(quote.price_vs_reference_bps) > 200 && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                Quoted execution deviates {formatBps(quote.price_vs_reference_bps)} from the latest
                reference/NAV price ({formatPrice(effectiveRefPrice)}). Verify pool depth before
                submitting.
              </span>
            </div>
          )}

          {/* Hooks / Router Audit Links */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2 text-[11px] text-slate-400">
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={explorerAddressUrl(targetChainId, quote.universal_router)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-sky-300 hover:underline"
              >
                Router {shortenAddress(quote.universal_router)}
                <ExternalLink className="h-3 w-3" />
              </a>
              {quote.hooks && (
                <a
                  href={explorerAddressUrl(targetChainId, quote.hooks)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] text-violet-300 hover:underline"
                >
                  v4 Hook {shortenAddress(quote.hooks)}
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
              {quote.gas_estimate && (
                <span className="font-mono text-slate-500">
                  ~{quote.gas_estimate.toLocaleString()} gas
                </span>
              )}
            </div>

            {quote.candidates.length > 1 && (
              <button
                type="button"
                onClick={() => setShowCandidates((v) => !v)}
                className="text-sky-300 hover:underline"
              >
                {showCandidates ? 'Hide' : `Compare ${quote.candidates.length} Uniswap pools`}
              </button>
            )}
          </div>

          {showCandidates && quote.candidates.length > 1 && (
            <div className="space-y-1 rounded-lg border border-slate-800 bg-[#0b1117] p-2.5">
              {quote.candidates.map((c, idx) => (
                <div
                  key={`${c.protocol}-${c.route_label}-${idx}`}
                  className="flex items-center justify-between gap-2 font-mono text-[11px]"
                >
                  <span className={idx === 0 ? 'font-semibold text-emerald-300' : 'text-slate-400'}>
                    {idx === 0 ? '★ ' : ''}
                    {c.route_label}
                  </span>
                  <span className={idx === 0 ? 'font-bold text-white' : 'text-slate-400'}>
                    {formatTokenUnits(c.amount_out_raw, tokenOut.decimals, 5)} {tokenOut.symbol}
                  </span>
                </div>
              ))}
            </div>
          )}

          {quote.fallback_reason && (
            <div className="flex items-start gap-1.5 text-[11px] text-slate-400">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
              <span>{quote.fallback_reason}</span>
            </div>
          )}
        </div>
      )}

      {/* Primary Action Button */}
      <div className="mt-4">
        {!mounted || !isConnected ? (
          <button
            type="button"
            onClick={openModal}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-400"
          >
            <Wallet className="h-4 w-4" />
            Connect Wallet to Trade on Uniswap
          </button>
        ) : wrongNetwork ? (
          <button
            type="button"
            disabled={isSwitchingChain}
            onClick={handleSwitchToTargetChain}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-500/45 bg-amber-500/20 px-4 py-3 text-sm font-bold text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-50"
          >
            {isSwitchingChain ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-300" />
            )}
            Switch Network to {activeChainMeta.name} ({targetChainId})
          </button>
        ) : !amountInRawBigInt ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm font-semibold text-slate-500"
          >
            Enter an Amount
          </button>
        ) : insufficientBalance ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm font-semibold text-rose-300"
          >
            Insufficient {tokenIn.symbol} Balance
          </button>
        ) : quoteQuery.isFetching && !quote ? (
          <button
            type="button"
            disabled
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm font-semibold text-slate-300"
          >
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            Fetching Best Uniswap Route…
          </button>
        ) : !quote ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm font-semibold text-slate-500"
          >
            Quote Unavailable
          </button>
        ) : needsApproval ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={handleApprovePermit2}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-3 text-sm font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
          >
            {txPhase === 'approving' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {approvalTxHash ? 'Confirming Permit2 Approval…' : 'Approve in Wallet…'}
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4" />
                Step 1/2: Approve {tokenIn.symbol} for Uniswap Permit2
              </>
            )}
          </button>
        ) : (
          <button
            type="button"
            disabled={isBusy}
            onClick={handleExecuteSwap}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
          >
            {txPhase === 'signing_permit' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sign Permit2 Message in Wallet…
              </>
            ) : txPhase === 'building_tx' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Encoding Universal Router Calldata…
              </>
            ) : txPhase === 'swapping' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {swapTxHash ? 'Confirming Swap On-Chain…' : 'Confirm Swap in Wallet…'}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {needsPermit2
                  ? `Sign Permit2 & Swap ${tokenIn.symbol} → ${tokenOut.symbol}`
                  : `Swap ${tokenIn.symbol} → ${tokenOut.symbol} on Uniswap`}
              </>
            )}
          </button>
        )}
      </div>

      {/* Transaction Status / Error Feedback */}
      {txError && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span className="break-words">{txError}</span>
        </div>
      )}

      {approvalTxHash && txPhase === 'approving' && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-200">
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Permit2 approval pending confirmation…
          </span>
          <a
            href={explorerTxUrl(targetChainId, approvalTxHash)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono underline"
          >
            {shortenAddress(approvalTxHash)} <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}

      {swapTxHash && (
        <div
          className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-xs ${
            txPhase === 'confirmed'
              ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-200'
              : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
          }`}
        >
          <span className="inline-flex items-center gap-2 font-medium">
            {txPhase === 'confirmed' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <Loader2 className="h-4 w-4 animate-spin" />
            )}
            {txPhase === 'confirmed'
              ? `Swap confirmed on ${activeChainMeta.name}!`
              : 'Swap broadcasted to Universal Router…'}
          </span>
          <a
            href={explorerTxUrl(targetChainId, swapTxHash)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono font-semibold underline"
          >
            View Tx {shortenAddress(swapTxHash)} <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}

      {txPhase === 'submitted_order' && orderId && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/12 p-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>
            Gasless UniswapX order submitted! Order ID:{' '}
            <span className="font-mono font-semibold">{shortenAddress(orderId)}</span>
          </span>
        </div>
      )}

      {/* Transparent Interface Fee Disclosure */}
      {configuredFeeBps > 0 && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-slate-800/80 bg-[#0b1117]/70 px-3 py-2 text-[11px] text-slate-400">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span>
            A transparent <span className="font-mono font-semibold text-slate-200">{configuredFeePct} ({configuredFeeBps} bps)</span>{' '}
            StockChain interface fee applies to swaps (settled atomically via Uniswap Universal Router
            in the quote asset, in addition to Uniswap LP pool fees and network gas). Displayed output
            and minimum received are net of interface fees.
          </span>
        </div>
      )}

      {/* Issuer / Dividend Compliance Footer */}
      {selectedDep.dividend_mode === 'cash_stablecoin_kyc' && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-[11px] text-amber-200/90">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span>
            {selectedDep.issuer_name} standard dShares pay cash USD+ dividends only to KYC-linked
            wallets. Consider wrapped or ERC-8056 auto-reinvesting deployments for permissionless
            DeFi custody.
          </span>
        </div>
      )}
    </section>
  )
}
