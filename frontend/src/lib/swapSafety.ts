import {
  concatHex, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData,
  keccak256, parseAbi, parseAbiParameters, zeroAddress, type Address, type Hex, type PublicClient,
  type AbiParameter,
} from 'viem'
import { PAY_TOKENS_BY_CHAIN, PERMIT2_ADDRESS, UNISWAP_CONTRACTS_BY_CHAIN, type SupportedEvmChainId } from './web3'
import type { EncodedSwapTxResponse, UniswapQuoteResponse } from './uniswapApi'

export interface SwapIntent {
  account: Address
  chainId: SupportedEvmChainId
  tokenIn: Address
  tokenOut: Address
  amount: bigint
  slippageBps: number
  pool: string | null
}

function requireMatch(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error(`Cannot verify swap: ${detail}.`)
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const MAX_UINT160 = (1n << 160n) - 1n
const routerSelf = '0x0000000000000000000000000000000000000002'
const sender = '0x0000000000000000000000000000000000000001'
const execute = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable'])
const poolKey = '(address,address,uint24,int24,address)' as const
const v4Single = parseAbiParameters('((address,address,uint24,int24,address),bool,uint128,uint128,uint256,bytes)')
const permitArgs = parseAbiParameters('((address,uint160,uint48,uint48),address,uint256),bytes')
const factories = {
  1: ['0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f', '0x1F98431c8aD98523631AE4a59f267346ea31F984'],
  56: ['0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6', '0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7'],
  8453: ['0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6', '0x33128a8fC17869897dcE68Ed026d694621f6FDfD'],
  4663: ['0x8bcEaA40B9AcdfAedF85AdF4FF01F5Ad6517937f', '0x1f7d7550B1b028f7571E69A784071F0205FD2EfA'],
} as const

export function checkQuote(q: UniswapQuoteResponse, i: SwapIntent) {
  requireMatch(q.chain_id === i.chainId && same(q.token_in, i.tokenIn) && same(q.token_out, i.tokenOut)
    && BigInt(q.amount_in_raw) === i.amount && i.amount > 0n && q.slippage_bps === i.slippageBps,
  'quote does not match the selected trade')
  requireMatch(same(i.tokenIn, zeroAddress) || i.amount <= MAX_UINT160, 'amount exceeds Permit2 uint160 maximum')
  requireMatch(q.routing === 'CLASSIC' && (!i.pool || (q.pool_id && same(q.pool_id, i.pool))), 'route or pinned pool')
  const min = BigInt(q.min_amount_out_raw)
  const out = BigInt(q.amount_out_raw)
  requireMatch(min > 0n && min <= out && min >= out * BigInt(10000 - i.slippageBps) / 10000n, 'minimum received')
  requireMatch(!q.interface_fee.active || (Number.isInteger(q.interface_fee.bps) && q.interface_fee.bps > 0
    && q.interface_fee.bps <= 500 && q.interface_fee.recipient), 'interface fee')
}

export function exactPermit(i: SwapIntent, nonce: number, now: number) {
  requireMatch(i.amount > 0n && i.amount <= MAX_UINT160, 'permit amount exceeds uint160 maximum')
  const expiry = now + 1200
  return {
    domain: { name: 'Permit2', chainId: i.chainId, verifyingContract: PERMIT2_ADDRESS },
    primaryType: 'PermitSingle',
    types: {
      PermitSingle: [{name:'details',type:'PermitDetails'}, {name:'spender',type:'address'}, {name:'sigDeadline',type:'uint256'}],
      PermitDetails: [{name:'token',type:'address'}, {name:'amount',type:'uint160'}, {name:'expiration',type:'uint48'}, {name:'nonce',type:'uint48'}],
    },
    message: { details: {token: i.tokenIn, amount: i.amount, expiration: expiry, nonce},
      spender: UNISWAP_CONTRACTS_BY_CHAIN[i.chainId].universalRouter, sigDeadline: BigInt(expiry) },
  } as const
}

// Add the locally signed permit only after the unsigned commands have passed inspection.
// No signature leaves the wallet flow before the user submits the swap.
export function attachPermit(data: Hex, permit: ReturnType<typeof exactPermit>, signature: Hex) {
  const {args: [commands, inputs, deadline]} = decodeFunctionData({abi: execute, data})
  const {details, spender, sigDeadline} = permit.message
  const input = encodeAbiParameters(permitArgs, [
    [[details.token, details.amount, details.expiration, details.nonce], spender, sigDeadline], signature,
  ])
  return encodeFunctionData({abi: execute, functionName:'execute',
    args:[concatHex(['0x0a', commands]), [input, ...inputs], deadline]})
}

// Check the canonical encoding too. The router uses assembly decoders with fixed offsets.
function unpack<const P extends readonly AbiParameter[]>(params: P, data: Hex) {
  const values = decodeAbiParameters(params, data)
  requireMatch(same(encodeAbiParameters(params, values as Parameters<typeof encodeAbiParameters<P>>[1]), data), 'noncanonical router input')
  return values
}

function opcodes(bytes: Hex, inputs: readonly Hex[]) {
  const ops = bytes.slice(2).match(/../g) ?? []
  requireMatch(ops.length === inputs.length && ops.length > 0, 'router command count')
  return ops
}

export async function verifySwap(tx: EncodedSwapTxResponse, q: UniswapQuoteResponse, i: SwapIntent, client: PublicClient) {
  checkQuote(q, i)
  const router = UNISWAP_CONTRACTS_BY_CHAIN[i.chainId].universalRouter
  const wrapped = PAY_TOKENS_BY_CHAIN[i.chainId].find(t => ['WETH','WBNB'].includes(t.symbol))!.address
  const nativeIn = same(i.tokenIn, zeroAddress)
  const value = BigInt(tx.value)
  requireMatch(tx.chain_id === i.chainId && same(tx.to, router) && value === (nativeIn ? i.amount : 0n), 'router, chain or native value')
  const { args: [commands, inputs, deadline] } = decodeFunctionData({abi: execute, data:tx.data})
  requireMatch(same(tx.data, encodeFunctionData({abi:execute, functionName:'execute', args:[commands, inputs, deadline]})), 'execute calldata')
  const now = BigInt(Math.floor(Date.now()/1000))
  requireMatch(deadline > now && deadline <= now + 3600n, 'transaction deadline')

  let spend = value
  let guaranteed = 0n
  let swaps = 0
  let chargedFee = false
  const isRouter = (addr: string) => same(addr, routerSelf) || same(addr, router)
  const isUser = (addr: string) => same(addr, sender) || same(addr, i.account)
  // Lower bounds on router-held balances produced by this trade. Never
  // count an intermediate minimum as a payment until the user receives it.
  const balances = new Map<string,bigint>()
  const ALL = 1n << 255n
  if (nativeIn) balances.set(zeroAddress,value)
  function consume(token: string, n: bigint) {
    const key = token.toLowerCase()
    const balance = balances.get(key)
    requireMatch(balance !== undefined, 'router funding source')
    if (n === ALL || n === balance) balances.delete(key)
    else balances.set(key, balance > n ? balance - n : 0n)
    return n === ALL ? balance : n
  }
  function receive(token: string, recipient: string, min: bigint) {
    if (isRouter(recipient)) {
      const key = token.toLowerCase()
      balances.set(key,(balances.get(key) ?? 0n) + min)
      return
    }
    requireMatch(isUser(recipient), 'output recipient')
    if (same(token, i.tokenOut)) guaranteed += min
  }
  function debit(token: string, amount: bigint) {
    requireMatch(same(token, i.tokenIn), 'wallet debit token')
    spend += amount
    requireMatch(spend <= i.amount, 'wallet debit exceeds input')
  }
  function fee(token: string, recipient: string, side: 'input'|'output', amount: bigint) {
    const f = q.interface_fee
    requireMatch(!chargedFee && f.active && f.side === side && f.recipient && same(f.recipient, recipient)
      && same(token, side === 'input' ? i.tokenIn : i.tokenOut)
      && amount === (side === 'input' ? i.amount * BigInt(f.bps) / 10000n : BigInt(f.bps)), 'fee transfer')
    chargedFee = true
  }
  const verifiedInputs = [...inputs]
  const ops = opcodes(commands, inputs)
  for (const [index, op] of ops.entries()) {
    const data = inputs[index]
    if (op === '00' || op === '08') {
      let tokens: Address[], feeTier = 0, recipient: Address, amount: bigint, min: bigint, payer: boolean
      if (op === '00') {
        const [to, n, floor, path, user] = unpack(parseAbiParameters('address,uint256,uint256,bytes,bool,uint256[]'), data)
        requireMatch(path.length >= 88 && (path.length - 42) % 46 === 0, 'v3 path')
        tokens = [path.slice(0,42) as Address]
        for (let pos = 42; pos < path.length; pos += 46) {
          feeTier = parseInt(path.slice(pos,pos+6),16)
          tokens.push(('0x'+path.slice(pos+6,pos+46)) as Address)
        }
        recipient = to; amount = n; min = floor; payer = user
      } else {
        const [to, n, floor, path, user] = unpack(parseAbiParameters('address,uint256,uint256,address[],bool,uint256[]'), data)
        requireMatch(path.length >= 2, 'v2 path')
        tokens = [...path]; recipient = to; amount = n; min = floor; payer = user
      }
      if (payer) debit(tokens[0], amount)
      else consume(tokens[0], amount)
      receive(tokens[tokens.length-1], recipient, min)
      if (i.pool) {
        requireMatch(tokens.length === 2, 'pinned route must be single-hop')
        const [a,b] = tokens
        const pair = op === '00'
          ? await client.readContract({address:factories[i.chainId][1], abi:parseAbi(['function getPool(address,address,uint24) view returns (address)']), functionName:'getPool', args:[a,b,feeTier]})
          : await client.readContract({address:factories[i.chainId][0], abi:parseAbi(['function getPair(address,address) view returns (address)']), functionName:'getPair', args:[a,b]})
        requireMatch(same(pair, i.pool) && !same(pair, zeroAddress), 'factory pool address')
      }
      swaps++
    } else if (op === '10') {
      const [actions, params] = unpack(parseAbiParameters('bytes,bytes[]'), data)
      let inputToken: Address | undefined, outputToken: Address | undefined, swapMin = 0n, swapAmount = 0n
      let delivered = false
      let settlement: {token:Address, amount:bigint} | undefined
      const checkedActions = opcodes(actions, params)
      const checkedParams = [...params]
      for (const [j, action] of checkedActions.entries()) {
        const arg = params[j]
        if (action === '06') {
          const [[key, direction, n, floor]] = unpack(v4Single, arg)
          requireMatch(!inputToken, 'multiple v4 swaps in a settlement')
          inputToken = key[direction ? 0 : 1]; outputToken = key[direction ? 1 : 0]
          swapMin = floor; swapAmount = n
          if (i.pool) requireMatch(same(keccak256(encodeAbiParameters(parseAbiParameters(poolKey), [key])), i.pool), 'v4 pool ID')
          swaps++
        } else if (action === '07') {
          const [[token, path, , amount, floor]] = unpack(parseAbiParameters('(address,(address,uint24,int24,address,bytes)[],uint256[],uint128,uint128)'), arg)
          requireMatch(!inputToken && path.length && !i.pool, 'v4 multi-hop route')
          inputToken = token; outputToken = path[path.length-1][0]
          swapMin = floor; swapAmount = amount; swaps++
        } else if (action === '0c' || action === '0b') {
          const [token, limit, user] = action === '0c'
            ? [...unpack(parseAbiParameters('address,uint256'), arg), true] as const
            : unpack(parseAbiParameters('address,uint256,bool'), arg)
          requireMatch(!settlement && (!inputToken || same(inputToken,token)), 'v4 settlement currency')
          // Replace the SDK's open user-funded SETTLE with SETTLE_ALL carrying
          // an explicit debit cap. Cap oversized SETTLE_ALL maxima as well.
          let bound = limit
          if (inputToken && user && (limit === 0n || limit > swapAmount)) {
            requireMatch(swapAmount > 0n, 'v4 input limit')
            bound = swapAmount
            checkedActions[j] = '0c'
            checkedParams[j] = encodeAbiParameters(parseAbiParameters('address,uint256'),[token,bound])
          } else if (action === '0b' && limit === 0n && !user) {
            requireMatch(swapAmount > 0n, 'v4 router-funded input')
            bound = swapAmount
          }
          if (user && !same(token,zeroAddress)) {
            requireMatch(bound > 0n && bound <= i.amount, 'unbounded v4 debit')
            debit(token,bound)
          } else {
            bound = consume(token,bound)
          }
          settlement = {token, amount:bound}
        } else if (action === '10') {
          const [token,to,bps] = unpack(parseAbiParameters('address,address,uint256'), arg)
          fee(token,to,'output',bps)
          swapMin -= swapMin * bps / 10000n
        } else if (action === '0f' || action === '0e') {
          const [token,to,n] = action === '0f'
            ? (([t,m]) => [t,sender,m] as const)(unpack(parseAbiParameters('address,uint256'),arg))
            : unpack(parseAbiParameters('address,address,uint256'),arg)
          requireMatch(outputToken && same(token,outputToken) && !delivered, 'v4 output currency')
          delivered = true
          receive(token,to, action === '0f' ? (n > swapMin ? n : swapMin) : n === 0n ? swapMin : n)
        } else throw new Error('Unsupported v4 action. Select On-Chain Direct for a verified route.')
      }
      requireMatch(inputToken && outputToken && !same(inputToken,outputToken) && settlement &&
        same(inputToken,settlement.token) && delivered, 'unsettled v4 swap')
      verifiedInputs[index] = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'),
        [('0x'+checkedActions.join('')) as Hex,checkedParams])
    } else if (op === '0b' || op === '0c') {
      const [to,n] = unpack(parseAbiParameters('address,uint256'),data)
      if (op === '0b') {
        requireMatch(isRouter(to), 'wrapped input recipient')
        receive(wrapped,to,consume(zeroAddress,n))
      } else {
        const held = consume(wrapped, ALL)
        receive(zeroAddress,to,held > n ? held : n)
      }
    } else if (['04','05','06','07'].includes(op)) {
      const [token,to,n] = unpack(parseAbiParameters('address,address,uint256'),data)
      if (op === '04') {
        const held = balances.has(token.toLowerCase()) ? consume(token,ALL) : 0n
        receive(token,to,held > n ? held : n)
      } else if (op === '06' || op === '07') {
        const unit = op === '07' ? 100000000000000n : 1n
        requireMatch(n % unit === 0n, 'fee precision')
        fee(token,to,'output',n/unit)
        const held = balances.get(token.toLowerCase())
        requireMatch(held !== undefined, 'fee currency')
        balances.set(token.toLowerCase(), held - held * (n/unit) / 10000n)
      } else {
        requireMatch(nativeIn && same(token,zeroAddress), 'native input fee')
        fee(token,to,'input',n)
        consume(token,n)
      }
    } else if (op === '02') {
      const [token,to,n] = unpack(parseAbiParameters('address,address,uint160'),data)
      debit(token,n)
      if (isRouter(to)) receive(token,to,n)
      else fee(token,to,'input',n)
    } else throw new Error('Unsupported router command. Select On-Chain Direct for a verified route.')
  }
  requireMatch(swaps > 0 && (!i.pool || swaps === 1) && spend === i.amount, 'exact input')
  requireMatch([...balances.values()].every(n => n === 0n), 'undelivered router balance')
  requireMatch(!q.interface_fee.active || chargedFee || BigInt(q.interface_fee.amount_raw) === 0n, 'missing quoted fee')
  requireMatch(guaranteed >= BigInt(q.min_amount_out_raw), 'minimum delivered to your account')
  return {account:i.account, chainId:i.chainId, to:router, value,
    data: encodeFunctionData({abi:execute,functionName:'execute',args:[commands,verifiedInputs,deadline]})}
}
