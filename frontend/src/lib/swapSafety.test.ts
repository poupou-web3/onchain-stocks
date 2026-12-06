import { describe, it, expect, vi } from 'vitest'
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters, zeroAddress, type Address, type Hex, type PublicClient } from 'viem'
import { attachPermit, checkQuote, exactPermit, verifySwap, type SwapIntent } from './swapSafety'
import { PERMIT2_ADDRESS, UNISWAP_CONTRACTS_BY_CHAIN } from './web3'
import type { EncodedSwapTxResponse, UniswapQuoteResponse } from './uniswapApi'

const account: Address = '0x1111111111111111111111111111111111111111'
const asset: Address = '0x2222222222222222222222222222222222222222'
const stock: Address = '0x3333333333333333333333333333333333333333'
const pool: Address = '0x4444444444444444444444444444444444444444'
const self: Address = '0x0000000000000000000000000000000000000002'
const router = UNISWAP_CONTRACTS_BY_CHAIN[8453].universalRouter
const execute = parseAbi(['function execute(bytes,bytes[],uint256) payable'])
const intent: SwapIntent = {chainId:8453, account, tokenIn:asset, tokenOut:stock, amount:10000n, slippageBps:50, pool:null}
const quote = {chain_id:8453,routing:'CLASSIC',token_in:asset,token_out:stock,amount_in_raw:'10000',
  amount_out_raw:'10000',min_amount_out_raw:'9950',slippage_bps:50,interface_fee:{active:false}} as UniswapQuoteResponse
const client = {readContract: vi.fn()} as unknown as PublicClient
function envelope(ops: Hex, inputs: Hex[]): EncodedSwapTxResponse {
  return {chain_id:8453,to:router,value:'0',data:encodeFunctionData({abi:execute,functionName:'execute',
    args:[ops,inputs,BigInt(Math.floor(Date.now()/1000)+1200)]})} as EncodedSwapTxResponse
}
function v2(to:Address, input:bigint, min:bigint, a:Address=asset, b:Address=stock) {
  return encodeAbiParameters(parseAbiParameters('address,uint256,uint256,address[],bool,uint256[]'),[to,input,min,[a,b],true,[]])
}
const tx = envelope('0x08',[v2(account,10000n,9950n)])
describe('wallet trade verification', () => {
  it('accepts a matching exact-input swap and locally attaches only its scoped permit', async () => {
    const checked = await verifySwap(tx,quote,intent,client)
    const permit = exactPermit(intent,2,100)
    expect(permit.domain.verifyingContract).toBe(PERMIT2_ADDRESS)
    expect(permit.message).toEqual({details:{token:asset, amount:10000n, expiration:1300, nonce:2},spender:router,sigDeadline:1300n})
    const signed = decodeFunctionData({abi:execute,data:attachPermit(checked.data,permit,'0x1234')})
    expect(signed.args[0]).toBe('0x0a08')
    expect(signed.args[1][1]).toBe(v2(account,10000n,9950n))
  })
  it('rejects a stale quote, an excessive slippage floor reduction, and Permit2 uint160 overflow', () => {
    expect(() => checkQuote(quote,{...intent,amount:1n})).toThrow()
    expect(() => checkQuote({...quote,min_amount_out_raw:'1'},intent)).toThrow()
    const oversized = 1n << 160n
    expect(() => exactPermit({...intent, amount: oversized}, 0, 100)).toThrow('uint160')
    expect(() => checkQuote({...quote, amount_in_raw: oversized.toString()}, {...intent, amount: oversized})).toThrow('uint160')
  })
  it.each([
    {...tx,to:asset}, {...tx,value:'1'}, {...tx,chain_id:1},
    envelope('0x08',[v2(stock,10000n,9950n)]), envelope('0x08',[v2(account,10001n,9950n)]),
    envelope('0x08',[v2(account,10000n,9949n)]), envelope('0x08',[v2(account,10000n,9950n,stock,asset)]),
    envelope('0x88',[v2(account,10000n,9950n)]),
  ])('refuses mismatched destinations, debits and guarantees', async changed => {
    await expect(verifySwap(changed,quote,intent,client)).rejects.toThrow()
  })
  it('checks a pinned v2 address with the factory before signing', async () => {
    const pin = {...quote,pool_id:pool}
    vi.mocked(client.readContract).mockResolvedValueOnce(pool).mockResolvedValueOnce(zeroAddress)
    await expect(verifySwap(tx,pin,{...intent,pool},client)).resolves.toMatchObject({to:router})
    await expect(verifySwap(tx,pin,{...intent,pool},client)).rejects.toThrow('factory pool')
  })
  it('enforces the wallet minimum after an output fee and sweep', async () => {
    const fee = {...quote, interface_fee:{...quote.interface_fee, active:true,bps:1,side:'output' as const,recipient:asset,amount_raw:'1'}}
    const transfer = parseAbiParameters('address,address,uint256')
    const inputs = [v2(self,10000n,9950n),encodeAbiParameters(transfer,[stock,asset,1n]),encodeAbiParameters(transfer,[stock,account,9950n])]
    await expect(verifySwap(envelope('0x080604',inputs),fee,intent,client)).resolves.toMatchObject({to:router})
  })
  it('verifies v4 settlement and output without trusting server-supplied permit data', async () => {
    const swap = encodeAbiParameters(parseAbiParameters('((address,address,uint24,int24,address),bool,uint128,uint128,uint256,bytes)'),[[[asset,stock,500,10,zeroAddress],true,10000n,9950n,0n,'0x']])
    const pair = parseAbiParameters('address,uint256')
    const plan = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'),['0x060c0f',[swap,encodeAbiParameters(pair,[asset,10000n]),encodeAbiParameters(pair,[stock,9950n])]])
    await expect(verifySwap(envelope('0x10',[plan]),quote,intent,client)).resolves.toMatchObject({to:router})
  })
})
