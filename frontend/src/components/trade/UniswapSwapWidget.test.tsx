// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, erc20Abi, parseAbi, parseAbiParameters, type Address, type Hex } from 'viem'
import { SwapOperationProvider } from '../wallet/SwapOperation'
import { UniswapSwapWidget } from './UniswapSwapWidget'
import { PERMIT2_ADDRESS, UNISWAP_CONTRACTS_BY_CHAIN } from '~/lib/web3'
import type { TokenDeploymentView } from '~/lib/types'
import type { UniswapQuoteRequest } from '~/lib/uniswapApi'

const wallet = vi.hoisted(() => ({
  account: {address:'0x1111111111111111111111111111111111111111',chainId:8453,isConnected:true},
  config:{}, read:vi.fn(), send:vi.fn(), wait:vi.fn(), quote:vi.fn(), build:vi.fn(), sign:vi.fn(),
  fetchConfig:vi.fn(), switchChainAsync:vi.fn(), resetSwitch:vi.fn(),
}))
vi.mock('wagmi',async original => ({
  ...await original<typeof import('wagmi')>(), useAccount:()=>wallet.account, useConfig:()=>wallet.config,
  useReadContract:()=>({data:1000006000n}),useBalance:()=>({}),
  useSwitchChain:()=>({switchChainAsync:wallet.switchChainAsync, reset:wallet.resetSwitch}),
  useSendTransaction:()=>({sendTransactionAsync:wallet.send}),useSignTypedData:()=>({signTypedDataAsync:wallet.sign}),
}))
vi.mock('wagmi/actions',async original => ({
  ...await original<typeof import('wagmi/actions')>(),getAccount:()=>wallet.account,
  getPublicClient:()=>({readContract:wallet.read, waitForTransactionReceipt:wallet.wait}),
}))
vi.mock('~/lib/uniswapApi',async original=>({
  ...await original<typeof import('~/lib/uniswapApi')>(),
  fetchUniswapConfig:wallet.fetchConfig, fetchUniswapQuote:wallet.quote,buildUniswapSwap:wallet.build,
}))
const dep = {id:1,chain_id:'base',issuer_id:'xstocks',issuer_name:'xStocks',token_symbol:'TEST',
  contract_address:'0x2222222222222222222222222222222222222222',status:'active',
  decimals:6,ui_multiplier:1,all_tvl_usd:10000} as TokenDeploymentView
const hash = ('0x'+'ab'.repeat(32)) as Hex
const replacement = ('0x'+'cd'.repeat(32)) as Hex
const pools: [] = []
let root: Root
let cache: QueryClient
let div: HTMLDivElement
let allowance: bigint | null
function button(text:string) {
  return [...div.querySelectorAll('button')].find(b=>b.textContent.includes(text))
}
function edit(input:HTMLInputElement,value:string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value)
  input.dispatchEvent(new Event('input',{bubbles:true}))
}
async function render(deployments=[dep]) {
  await act(async()=>root.render(
    <QueryClientProvider client={cache}><SwapOperationProvider>
      <UniswapSwapWidget ticker="TEST" deployments={deployments} pools={pools} selectionOverride={{deploymentId:1}} />
    </SwapOperationProvider></QueryClientProvider>
  ))
  await act(async()=>{ await new Promise(resolve=>setTimeout(resolve,10)) })
}
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  sessionStorage.clear()
  vi.clearAllMocks()
  wallet.account.chainId = 8453
  wallet.switchChainAsync.mockResolvedValue(undefined)
  div=document.createElement('div')
  document.body.appendChild(div)
  root=createRoot(div)
  cache=new QueryClient({defaultOptions:{queries:{retry:false}}})
  allowance=0n
  wallet.quote.mockImplementation(async(req:UniswapQuoteRequest)=>({
    ...req,routing:'CLASSIC',source:'uniswap_v2',amount_out_raw:'10000',min_amount_out_raw:'9950',
    interface_fee:{active:false,bps:0}, candidates:[],universal_router:'',permit2:'',
    universal_router_version:'2.1.2',price_vs_reference_bps:null,
    approval:allowance === null ? null : {chain_id:req.chain_id,token_in:req.token_in,
      erc20_allowance_permit2_raw:allowance.toString()},
  }))
  wallet.read.mockImplementation(async()=>allowance)
  wallet.send.mockResolvedValue(hash)
  wallet.wait.mockImplementation(()=>new Promise(()=>{}))
  wallet.fetchConfig.mockResolvedValue({interface_fee_active:false})
})
afterEach(async()=>{
  await act(async()=>root.unmount())
  cache.clear()
  div.remove()
  vi.unstubAllGlobals()
})
describe('connected swap widget',()=>{
  it('immediately hides the old quote, rejects invalid slippage, and preserves exact Max units',async()=>{
    await render()
    expect(button('Approve USDC')?.disabled).toBe(false)
    const input=div.querySelector<HTMLInputElement>('input[placeholder="0.00"]')!
    await act(async()=>edit(input,'1'))
    expect(button('Approve USDC')).toBeUndefined()
    expect(button('Waiting for quote')?.disabled).toBe(true)
    await act(async()=>button('MAX')!.click())
    expect(input.value).toBe('1000.006')
    const settings=div.querySelector<HTMLButtonElement>('button[title*="etting"]')!
    await act(async()=>settings.click())
    await act(async()=>edit(div.querySelector('input[placeholder="Custom"]')!,'0.01'))
    expect(button('Enter 0.05')?.disabled).toBe(true)
    expect(wallet.send).not.toHaveBeenCalled()
  })
  it('blocks a connected ERC-20 wallet when allowance is unknown',async()=>{
    allowance=null
    await render()
    expect(button('Allowance unavailable')).toBeDefined()
    expect(button('Swap USDC')).toBeUndefined()
  })
  it('holds one operation across two submissions and refreshed deployments, then handles an approval revert',async()=>{
    allowance=1n
    let finish!: (hash:Hex)=>void
    wallet.send.mockImplementation(()=>new Promise(resolve=>{finish=resolve}))
    await render()
    const reset=button('Reset allowance')!
    await act(async()=>{reset.click();reset.click()})
    await render([{...dep,all_tvl_usd:12345}])
    expect(wallet.send).toHaveBeenCalledTimes(1)
    expect(button('Approve in Wallet')?.disabled).toBe(true)
    const tx=wallet.send.mock.calls[0][0]
    expect(tx.value).toBe(0n)
    expect(decodeFunctionData({abi:erc20Abi,data:tx.data}).args).toEqual([PERMIT2_ADDRESS,0n])
    wallet.wait.mockResolvedValue({status:'reverted',transactionHash:hash})
    await act(async()=>finish(hash))
    expect(div.textContent).toContain('Transaction reverted on-chain')
    expect(button('Reset allowance')?.disabled).toBe(false)
  })
  it.each(['cancelled','replaced','repriced'])('tracks the mined hash for a %s transaction',async reason=>{
    wallet.wait.mockImplementation(async({onReplaced})=>{
      const receipt={status:'success',transactionHash:replacement}
      onReplaced({reason,transactionReceipt:receipt})
      return receipt
    })
    await render()
    await act(async()=>button('Approve USDC')!.click())
    expect(div.querySelector(`a[href$="${replacement}"]`)).not.toBeNull()
    expect(div.textContent).toContain(reason==='repriced'?'Confirmed':'Failed')
    expect(decodeFunctionData({abi:erc20Abi,data:wallet.send.mock.calls[0][0].data}).args)
      .toEqual([PERMIT2_ADDRESS,100000000n])
  })
  it('signs the exact local permit and sends the verified calldata only to the wallet',async()=>{
    allowance=100000000n
    const abi=parseAbi(['function execute(bytes,bytes[],uint256) payable'])
    wallet.read.mockResolvedValueOnce(allowance).mockResolvedValueOnce([0n,0,9])
    wallet.sign.mockResolvedValue('0x1234')
    wallet.build.mockImplementation(async req=>{
      expect(req.permit2_signed).toBeUndefined()
      const command=encodeAbiParameters(parseAbiParameters('address,uint256,uint256,address[],bool,uint256[]'),
        [wallet.account.address as Address,allowance!,9950n,[req.token_in,req.token_out],true,[]])
      return {to:UNISWAP_CONTRACTS_BY_CHAIN[8453].universalRouter, chain_id:8453,value:'0',
        data:encodeFunctionData({abi,functionName:'execute',args:['0x08',[command],BigInt(Math.floor(Date.now()/1000)+1200)]})}
    })
    await render()
    await act(async()=>button('Swap USDC')!.click())
    expect(wallet.build).toHaveBeenCalledTimes(1)
    expect(wallet.sign.mock.calls[0][0].message.details.amount).toBe(100000000n)
    expect(wallet.sign.mock.calls[0][0].domain.verifyingContract).toBe(PERMIT2_ADDRESS)
    expect(wallet.send).toHaveBeenCalledTimes(1)
    expect(decodeFunctionData({abi,data:wallet.send.mock.calls[0][0].data}).args[0]).toBe('0x0a08')
  })
  it('retains the lock and original explorer link on receipt lookup failure, with an explicit dismiss escape hatch',async()=>{
    wallet.wait.mockRejectedValue(new Error('RPC unavailable'))
    await render()
    await act(async()=>button('Approve USDC')!.click())
    expect(div.textContent).toContain('Confirmation unavailable')
    expect(div.textContent).not.toContain('Approve USDC · Pending')
    expect(div.textContent).toContain('Approve USDC · Confirmation unavailable')
    expect(button('Confirming Approval')?.disabled).toBe(true)
    expect(div.querySelector(`a[href$="${hash}"]`)).not.toBeNull()
    expect(sessionStorage.getItem('stockchain-pending-transaction')).not.toBeNull()
    await act(async()=>button('Dismiss & unlock')!.click())
    expect(sessionStorage.getItem('stockchain-pending-transaction')).toBeNull()
    expect(button('Approve USDC')?.disabled).toBe(false)
  })
  it('never displays NaN% for partial custom slippage and shows Permit2 scope and 20-min lifetime before signing',async()=>{
    allowance=100000000n
    wallet.quote.mockImplementation(async(req:UniswapQuoteRequest)=>({
      ...req,routing:'CLASSIC',source:'uniswap_v2',amount_out_raw:'10000',min_amount_out_raw:'9950',
      interface_fee:{active:false,bps:0}, candidates:[],universal_router:UNISWAP_CONTRACTS_BY_CHAIN[8453].universalRouter,
      permit2:PERMIT2_ADDRESS,universal_router_version:'2.1.2',price_vs_reference_bps:null,
      approval:{chain_id:req.chain_id,token_in:req.token_in,
        erc20_allowance_permit2_raw:allowance!.toString(),needs_permit2_signature:true},
    }))
    await render()
    expect(div.textContent).toContain('Permit2 signs exact 100 USDC')
    expect(div.textContent).toContain('20-min')
    expect(div.querySelector(`a[href$="${UNISWAP_CONTRACTS_BY_CHAIN[8453].universalRouter}"]`)).not.toBeNull()
    expect(button('Sign & Swap USDC')).toBeDefined()
    const settings=div.querySelector<HTMLButtonElement>('button[title*="etting"]')!
    await act(async()=>settings.click())
    await act(async()=>edit(div.querySelector('input[placeholder="Custom"]')!,'.'))
    expect(settings.textContent).toContain('Invalid')
    expect(settings.textContent).not.toContain('NaN')
    expect(div.textContent).toContain('Allowed range: 0.05–25%')
    expect(button('Enter 0.05')?.disabled).toBe(true)
  })
  it('still finalizes a mined receipt if query cache invalidation fails',async()=>{
    wallet.wait.mockResolvedValue({status:'success',transactionHash:hash})
    vi.spyOn(cache,'invalidateQueries').mockRejectedValue(new Error('cache boom'))
    await render()
    await act(async()=>button('Approve USDC')!.click())
    expect(div.textContent).toContain('Approve USDC · Confirmed')
    expect(div.textContent).not.toContain('Confirmation unavailable')
    expect(button('Approve USDC')?.disabled).toBe(false)
  })
  it('preserves custom amounts when flipping Buy to Sell and does not snap back after background deployment refreshes',async()=>{
    const dep2 = {...dep, id:2, token_symbol:'TEST2', contract_address:'0x3333333333333333333333333333333333333333'} as TokenDeploymentView
    const override = {deploymentId:1, side:'buy' as const, poolId:'0x4444444444444444444444444444444444444444'}
    const renderWith = async (deps: TokenDeploymentView[]) => {
      await act(async()=>root.render(
        <QueryClientProvider client={cache}><SwapOperationProvider>
          <UniswapSwapWidget ticker="TEST" deployments={deps} pools={pools} selectionOverride={override} />
        </SwapOperationProvider></QueryClientProvider>
      ))
      await act(async()=>{ await new Promise(resolve=>setTimeout(resolve,10)) })
    }
    await renderWith([dep, dep2])
    const input=div.querySelector<HTMLInputElement>('input[placeholder="0.00"]')!
    await act(async()=>edit(input,'25'))
    await act(async()=>button('Sell')!.click())
    expect(input.value).toBe('25')
    // Switch venue from TEST (id 1) to TEST2 (id 2)
    const picker = div.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!
    await act(async()=>picker.click())
    const opt2 = [...div.querySelectorAll<HTMLButtonElement>('button[role="option"]')].find(b=>b.textContent.includes('TEST2'))!
    await act(async()=>opt2.click())
    // Simulate React Query refetch giving a new deployments array identity
    await renderWith([{...dep, all_tvl_usd:99999}, {...dep2, all_tvl_usd:88888}])
    expect(picker.textContent).toContain('TEST2')
    expect(input.value).toBe('25')
    expect(div.textContent).not.toContain('Pinned pool')
  })
  it('surfaces a retry CTA when router config fails to load instead of leaving execution silently disabled',async()=>{
    wallet.fetchConfig.mockRejectedValueOnce(new Error('config down')).mockResolvedValueOnce({interface_fee_active:false})
    await render()
    const retry = button('Router config unavailable')
    expect(retry).toBeDefined()
    expect(retry?.disabled).toBe(false)
    await act(async()=>retry!.click())
    await act(async()=>{ await new Promise(resolve=>setTimeout(resolve,10)) })
    expect(button('Approve USDC')?.disabled).toBe(false)
  })
  it('shows a visible error banner and dismiss button when switching networks is rejected',async()=>{
    wallet.account.chainId = 1
    wallet.switchChainAsync.mockRejectedValueOnce({code:4001, message:'User rejected the request.'})
    await render()
    const switchBtn = button('Switch to Base')
    expect(switchBtn).toBeDefined()
    await act(async()=>switchBtn!.click())
    expect(wallet.switchChainAsync).toHaveBeenCalledTimes(1)
    expect(div.textContent).toContain('Network switch rejected in wallet.')
    const dismissBtn = button('Dismiss')
    expect(dismissBtn).toBeDefined()
    await act(async()=>dismissBtn!.click())
    expect(div.textContent).not.toContain('Network switch rejected in wallet.')
  })
})
