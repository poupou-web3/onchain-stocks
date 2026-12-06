import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  useAccount,
  useBalance,
  useReadContract,
  useSendTransaction,
  useSignTypedData,
  useSwitchChain,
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
  robinhoodChain,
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
import { QuoteTokenPicker, VenuePicker } from './SwapPickers'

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
      <section className="rounded-2xl border border-slate-800/80 bg-[#101822] p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <Sparkles className="h-3.5 w-3.5 text-pink-400" />
          Uniswap Swap Unavailable
        </div>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">
          {ticker} has no EVM deployment yet. Swaps support Base, Robinhood Chain, Ethereum, and BSC.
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
  }

  return (
    <section
      id="uniswap-swap-panel"
      className="rounded-2xl border border-slate-800/80 bg-[#101822] p-4"
    >
      {/* Compact Header: Buy/Sell Toggle + Title + Refresh/Slippage */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b1117] p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                if (side !== 'buy') handleFlipSide()
              }}
              className={`rounded-md px-2.5 py-1 transition ${
                side === 'buy'
                  ? 'bg-emerald-500/20 text-emerald-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Buy
            </button>
            <button
              type="button"
              onClick={() => {
                if (side !== 'sell') handleFlipSide()
              }}
              className={`rounded-md px-2.5 py-1 transition ${
                side === 'sell'
                  ? 'bg-rose-500/20 text-rose-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sell
            </button>
          </div>

          <div className="min-w-0 truncate">
            <span className="font-mono text-sm font-bold text-white">{ticker}</span>
            {stockName && !compact && (
              <span className="ml-1.5 hidden text-xs text-slate-400 sm:inline">{stockName}</span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => quoteQuery.refetch()}
            disabled={quoteQuery.isFetching}
            title="Refresh live Uniswap quote"
            className="rounded-lg border border-slate-800 bg-[#0b1117] p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-white disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${quoteQuery.isFetching ? 'animate-spin text-emerald-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            title="Slippage & routing settings"
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
              !slippageValid
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                : settingsOpen
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-[#0b1117] text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span className="font-mono">
              {slippageValid
                ? `${(slippageBps / 100).toFixed(2).replace(/\.?0+$/, '')}%`
                : 'Invalid'}
            </span>
          </button>
        </div>
      </div>

      {/* Collapsible Settings Drawer */}
      {settingsOpen && (
        <div className="mt-3 rounded-xl border border-slate-800 bg-[#0b1117] p-3 text-xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-400">Slippage</span>
            <div className="flex flex-wrap items-center gap-1">
              {SLIPPAGE_PRESETS_BPS.map((bps) => (
                <button
                  key={bps}
                  type="button"
                  onClick={() => {
                    setPresetBps(bps)
                    setCustomSlippage('')
                  }}
                  className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition ${
                    slippageBps === bps && !customSlippage
                      ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  {(bps / 100).toFixed(1)}%
                </button>
              ))}
              <div
                className={`flex items-center rounded-md border px-1.5 py-0.5 ${
                  !slippageValid
                    ? 'border-amber-500/60 bg-amber-500/10'
                    : 'border-slate-700 bg-slate-900'
                }`}
              >
                <input
                  type="text"
                  inputMode="decimal"
                  value={customSlippage}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v === '' || /^\d*\.?\d*$/.test(v)) {
                      setCustomSlippage(v)
                    }
                  }}
                  placeholder="Custom"
                  className="w-12 bg-transparent font-mono text-[11px] text-white placeholder-slate-500 outline-none"
                />
                <span className="text-[11px] text-slate-500">%</span>
              </div>
            </div>
          </div>

          {!slippageValid && (
            <p className="text-[11px] text-amber-300">
              Allowed range: 0.05–25% (up to 2 decimal places). Execution is disabled until corrected.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
            <span className="text-slate-400">Router</span>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'onchain_direct', label: 'On-Chain' },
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
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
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

      {/* Custom Venue Selector Popover */}
      <div className="mt-3">
        <VenuePicker
          deployments={evmDeployments}
          selected={selectedDep}
          onSelect={selectDeployment}
        />
      </div>

      {/* Pinned Pool Banner (if triggered from Pools table) */}
      {forcedPoolId && (
        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-pink-500/30 bg-pink-500/10 px-2.5 py-1.5 text-[11px] text-pink-200">
          <span>
            Pinned pool <span className="font-mono font-semibold">{shortenAddress(forcedPoolId)}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setForcedPoolId(null)
              onClearForcedPool?.()
            }}
            className="inline-flex items-center gap-0.5 text-pink-300 hover:text-white"
          >
            Auto <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Swap Form: Pay -> Flip -> Receive */}
      <div className="mt-3 space-y-1.5">
        {/* Input Box */}
        <div className="rounded-xl border border-slate-800/90 bg-[#0b1117] p-3">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>You Pay</span>
            <div className="flex items-center gap-1.5 font-mono">
              {mounted && isConnected && inputBalanceRaw !== null ? (
                <>
                  <span>
                    {formatTokenUnits(inputBalanceRaw, tokenIn.decimals, 4)} {tokenIn.symbol}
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
                <span className={activeChainMeta.text}>{activeChainMeta.short}</span>
              )}
            </div>
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-2.5">
            <input
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => {
                const raw = e.target.value.replace(/,/g, '')
                if (raw === '' || /^\d*\.?\d*$/.test(raw)) {
                  setAmountInput(raw)
                }
              }}
              placeholder="0.00"
              className="w-full min-w-0 bg-transparent font-mono text-xl font-bold tabular-nums text-white placeholder-slate-600 outline-none sm:text-2xl"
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
              <div className="shrink-0 rounded-lg border border-slate-700/90 bg-slate-900 px-2.5 py-1.5 font-mono text-xs font-bold text-white">
                {selectedDep.token_symbol}
              </div>
            )}
          </div>
        </div>

        {/* Center Flip Button */}
        <div className="relative z-10 -my-3 flex justify-center">
          <button
            type="button"
            onClick={handleFlipSide}
            aria-label="Flip buy and sell direction"
            className="rounded-lg border border-slate-700/90 bg-[#101822] p-1.5 text-slate-400 shadow-sm transition hover:border-emerald-500/50 hover:text-emerald-300"
          >
            <ArrowDownUp className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Output Box */}
        <div className="rounded-xl border border-slate-800/90 bg-[#0b1117] p-3">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>You Receive</span>
            {hasNonUnitMultiplier && (
              <span className="font-mono text-[10px] text-emerald-300/90">
                {formatMultiplier(selectedDep.ui_multiplier)} mult
              </span>
            )}
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1 font-mono text-xl font-bold tabular-nums sm:text-2xl">
              {quoteQuery.isFetching && !quote ? (
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                  Quoting…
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
              <div className="shrink-0 rounded-lg border border-slate-700/90 bg-slate-900 px-2.5 py-1.5 font-mono text-xs font-bold text-white">
                {selectedDep.token_symbol}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Quote Error */}
      {quoteQuery.isError && amountInRawBigInt && (
        <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          <div>
            <span className="font-semibold">No Uniswap route found.</span>{' '}
            <span className="text-amber-200/80">
              {quoteQuery.error instanceof Error
                ? quoteQuery.error.message
                : 'Try another venue or quote asset.'}
            </span>
            {uniPoolsForDep.length === 0 && (
              <span className="block mt-0.5 text-[11px] text-amber-300/75">
                Try {payTokenOptions.map((p) => p.symbol).join(' / ')} or another EVM deployment.
              </span>
            )}
          </div>
        </div>
      )}

      {/* Compact Quote Summary (with collapsible Technical Details) */}
      {quote && (
        <div className="mt-2.5 rounded-xl border border-slate-800/80 bg-[#0d141c] px-3 py-2.5 text-[11px] space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {badge && (
                <span className={`inline-flex shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}>
                  {badge.label}
                </span>
              )}
              {quote.fee_pips !== null && (
                <span className="font-mono text-emerald-300">
                  {formatFeePips(quote.fee_pips, quote.fee_is_dynamic)} LP
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setDetailsOpen((v) => !v)}
              className="inline-flex items-center gap-0.5 text-slate-400 hover:text-slate-200"
            >
              Details
              {detailsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          </div>

          <div className="flex items-center justify-between text-slate-400">
            <span>Execution vs Ref</span>
            <span className="font-mono tabular-nums text-slate-200">
              {quote.execution_price_usd ? formatPrice(quote.execution_price_usd) : '—'}
              {quote.price_vs_reference_bps !== null && (
                <span
                  className={`ml-1.5 ${
                    Math.abs(quote.price_vs_reference_bps) <= 100
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                  }`}
                >
                  ({formatBps(quote.price_vs_reference_bps)})
                </span>
              )}
            </span>
          </div>

          <div className="flex items-center justify-between text-slate-400">
            <span>Min Received (Net)</span>
            <span className="font-mono tabular-nums text-white">
              {formatTokenUnits(quote.min_amount_out_raw, tokenOut.decimals, tokenOut.decimals)} {tokenOut.symbol}
            </span>
          </div>

          {configuredFeeBps > 0 && (
            <div
              className="flex items-center justify-between text-slate-400"
              title="Transparent StockChain interface fee settled atomically via Uniswap Universal Router; output and min received are net of fees."
            >
              <span>Interface Fee</span>
              <span className="font-mono tabular-nums text-slate-300">
                {configuredFeePct} ({configuredFeeBps} bps)
                {quote.interface_fee.active && (
                  <span className="ml-1 text-slate-500">
                    · {formatTokenUnits(quote.interface_fee.amount_raw, feeTokenDecimals, 5)} {feeTokenSymbol}
                  </span>
                )}
              </span>
            </div>
          )}

          {/* Wide deviation warning */}
          {quote.price_vs_reference_bps !== null && Math.abs(quote.price_vs_reference_bps) > 200 && (
            <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-amber-200">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
              <span>
                {formatBps(quote.price_vs_reference_bps)} from ref ({formatPrice(effectiveRefPrice)}). Verify pool depth.
              </span>
            </div>
          )}

          {/* Permit2 scope & lifetime disclosure before signing */}
          {needsPermit2 && !needsApproval && (
            <div className="flex items-start gap-1.5 rounded-lg border border-sky-500/25 bg-sky-500/10 px-2 py-1.5 text-[10px] leading-relaxed text-sky-200">
              <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-sky-300" />
              <span>
                Permit2 signs exact{' '}
                <span className="font-mono font-semibold text-white">
                  {formatTokenUnits(quote.amount_in_raw, tokenIn.decimals, tokenIn.decimals)}{' '}
                  {tokenIn.symbol}
                </span>{' '}
                for verified{' '}
                <a
                  href={explorerAddressUrl(targetChainId, verifiedRouter)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono underline hover:text-white"
                >
                  UniversalRouter {shortenAddress(verifiedRouter)}
                </a>{' '}
                with a <span className="font-semibold text-white">20-min</span> allowance &amp;
                signature expiry (attached locally, never sent to server).
              </span>
            </div>
          )}

          {/* Expandable Router / Pools / Hook Details */}
          {detailsOpen && (
            <div className="space-y-1.5 border-t border-slate-800/80 pt-2 text-slate-400">
              <div className="flex items-center justify-between gap-2">
                <span>Route</span>
                <span className="truncate font-mono text-slate-300">{quote.route_label}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <a
                  href={explorerAddressUrl(targetChainId, quote.universal_router)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-sky-300 hover:underline"
                >
                  UniversalRouter {shortenAddress(quote.universal_router)}
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
                <div className="flex items-center gap-2">
                  {quote.hooks && (
                    <a
                      href={explorerAddressUrl(targetChainId, quote.hooks)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 font-mono text-violet-300 hover:underline"
                    >
                      Hook {shortenAddress(quote.hooks)}
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                  {quote.gas_estimate && (
                    <span className="font-mono text-slate-500">
                      ~{quote.gas_estimate.toLocaleString()} gas
                    </span>
                  )}
                </div>
              </div>

              {quote.candidates.length > 1 && (
                <div className="space-y-1 rounded-lg bg-[#0b1117] p-2">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Quoted Pools ({quote.candidates.length})
                  </div>
                  {quote.candidates.map((c, idx) => (
                    <div
                      key={`${c.protocol}-${c.route_label}-${idx}`}
                      className="flex items-center justify-between gap-2 font-mono text-[10px]"
                    >
                      <span className={idx === 0 ? 'font-semibold text-emerald-300' : 'text-slate-400'}>
                        {idx === 0 ? '★ ' : ''}
                        {c.route_label}
                      </span>
                      <span className={idx === 0 ? 'font-semibold text-white' : 'text-slate-400'}>
                        {formatTokenUnits(c.amount_out_raw, tokenOut.decimals, 5)} {tokenOut.symbol}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {quote.fallback_reason && (
                <div className="flex items-start gap-1.5 text-[10px] text-slate-500">
                  <Info className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{quote.fallback_reason}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Primary Action Button */}
      <div className="mt-3">
        {!mounted || !isConnected ? (
          <button
            type="button"
            onClick={openModal}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400"
          >
            <Wallet className="h-4 w-4" />
            Connect Wallet to Swap
          </button>
        ) : wrongNetwork ? (
          <button
            type="button"
            disabled={isSwitchingChain}
            onClick={handleSwitchToTargetChain}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-500/45 bg-amber-500/20 px-4 py-2.5 text-sm font-bold text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-50"
          >
            {isSwitchingChain ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-300" />
            )}
            Switch to {activeChainMeta.short} ({targetChainId})
          </button>
        ) : !slippageValid ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-sm font-semibold text-amber-200"
          >
            Enter 0.05–25% slippage, with up to two decimals
          </button>
        ) : !amountPrecise ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-sm font-semibold text-amber-200"
          >
            Use up to {tokenIn.decimals} decimal places
          </button>
        ) : !amountInRawBigInt ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-500"
          >
            Enter an Amount
          </button>
        ) : insufficientBalance ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-sm font-semibold text-rose-300"
          >
            Insufficient {tokenIn.symbol} Balance
          </button>
        ) : quoteQuery.isFetching && !quote ? (
          <button
            type="button"
            disabled
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-300"
          >
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            Fetching Quote…
          </button>
        ) : !quote ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-500"
          >
            {quoteQuery.isError ? 'Quote unavailable · refresh to retry' : 'Waiting for quote…'}
          </button>
        ) : !allowanceKnown ? (
          <button
            type="button"
            onClick={() => void quoteQuery.refetch()}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-sm font-semibold text-amber-200 transition hover:bg-amber-500/25"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Allowance unavailable · Retry
          </button>
        ) : !uniswapConfig ? (
          <button
            type="button"
            disabled={uniswapConfigQuery.isFetching}
            onClick={() => void uniswapConfigQuery.refetch()}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-sm font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-60"
          >
            {uniswapConfigQuery.isFetching ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading Router Config…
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
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
          >
            {txPhase === 'approving' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming Approval…' : 'Approve in Wallet…'}
              </>
            ) : isBusy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming Pending Tx…' : 'Transaction in Progress…'}
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4" />
                {reset ? 'Reset allowance for' : 'Approve'} {tokenIn.symbol} {reset ? 'to zero' : 'for this trade'}
              </>
            )}
          </button>
        ) : (
          <button
            type="button"
            disabled={isBusy || !uniswapConfig}
            onClick={() => void submit('swap')}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
          >
            {txPhase === 'signing_permit' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sign Permit2 in Wallet…
              </>
            ) : txPhase === 'building_tx' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Preparing Swap…
              </>
            ) : txPhase === 'swapping' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming On-Chain…' : 'Confirm in Wallet…'}
              </>
            ) : txPhase === 'approving' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {operation?.hash ? 'Confirming Approval…' : 'Approve in Wallet…'}
              </>
            ) : isBusy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Transaction in Progress…
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {needsPermit2
                  ? `Sign & Swap ${tokenIn.symbol} → ${tokenOut.symbol}`
                  : `Swap ${tokenIn.symbol} → ${tokenOut.symbol}`}
              </>
            )}
          </button>
        )}
      </div>

      {/* Transaction Status / Error Feedback */}
      {txError && (
        <div
          className={`mt-2.5 flex items-start justify-between gap-2 rounded-xl border p-2.5 text-xs ${
            confirmationUnavailable
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
          }`}
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertTriangle
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                confirmationUnavailable ? 'text-amber-400' : 'text-rose-400'
              }`}
            />
            <div className="min-w-0">
              <span className="break-words">{txError}</span>
              {confirmationUnavailable && (
                <span className="mt-0.5 block text-[11px] text-amber-200/80">
                  Still polling for confirmation. Verify on the explorer before dismissing.
                </span>
              )}
            </div>
          </div>
          {(confirmationUnavailable || txPhase === 'error') && (
            <button
              type="button"
              onClick={dismiss}
              className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                confirmationUnavailable
                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25'
                  : 'border-rose-400/35 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25'
              }`}
            >
              {confirmationUnavailable ? 'Dismiss & unlock' : 'Dismiss'}
            </button>
          )}
        </div>
      )}

      {operation?.hash && (
        <div
          className={`mt-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
            txPhase === 'confirmed'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : txPhase === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                : confirmationUnavailable
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  : 'border-slate-800 bg-[#0b1117] text-slate-300'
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
              className="inline-flex items-center gap-0.5 font-mono underline hover:text-white"
            >
              {shortenAddress(operation.hash)}
              <ExternalLink className="h-3 w-3" />
            </a>
            {txPhase === 'confirmed' && (
              <button
                type="button"
                onClick={dismiss}
                aria-label="Dismiss transaction status"
                className="rounded p-0.5 text-emerald-300/80 hover:bg-emerald-500/20 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Subtle compliance notice only for KYC cash-dividend dShares */}
      {selectedDep.dividend_mode === 'cash_stablecoin_kyc' && (
        <p className="mt-2.5 text-[11px] leading-relaxed text-amber-300/80">
          Note: Standard {shortProviderName(selectedDep.issuer_id)} dShares require a KYC-linked wallet for USD+ cash dividends.
        </p>
      )}
    </section>
  )
}
