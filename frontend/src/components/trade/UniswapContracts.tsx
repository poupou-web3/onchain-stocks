import { useState } from 'react'
import { shortenAddress } from '~/lib/format'
import { EVM_ID_TO_CHAIN_SLUG, explorerAddressUrl, SUPPORTED_EVM_CHAIN_IDS, UNISWAP_CONTRACTS_BY_CHAIN } from '~/lib/web3Meta'
import { ChainLabel, ShieldCheckIcon } from '~/components/ui/primitives'

/** The official Uniswap contracts the in-app swap calls, with explorer links. */
export function UniswapContracts() {
  const [open, setOpen] = useState(false)
  return (
    <section className="rounded-xl border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-4 py-3 text-left text-xs text-dim hover:text-ink"
      >
        <span className="flex items-center gap-1.5">
          <span className="text-up">
            <ShieldCheckIcon />
          </span>
          Contracts the swap calls
        </span>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={open ? 'rotate-180' : ''}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="overflow-x-auto border-t border-row px-4 pb-3 pt-2">
          <table className="w-full min-w-[420px] border-collapse text-left text-xs">
            <thead>
              <tr className="text-muted">
                <th scope="col" className="py-1.5 pr-3 font-medium">Chain</th>
                <th scope="col" className="px-2 py-1.5 font-medium">Universal Router</th>
                <th scope="col" className="px-2 py-1.5 font-medium">v4 PoolManager</th>
                <th scope="col" className="py-1.5 pl-2 font-medium">v4 Quoter</th>
              </tr>
            </thead>
            <tbody>
              {SUPPORTED_EVM_CHAIN_IDS.map((chainId) => {
                const k = UNISWAP_CONTRACTS_BY_CHAIN[chainId]
                return (
                  <tr key={chainId} className="border-t border-row">
                    <th scope="row" className="py-2 pr-3 text-left font-normal">
                      <ChainLabel id={EVM_ID_TO_CHAIN_SLUG[chainId]} />
                    </th>
                    {[k.universalRouter, k.v4PoolManager, k.v4Quoter].map((addr, i) => (
                      <td key={i} className={i === 2 ? 'py-2 pl-2' : 'px-2 py-2'}>
                        <a
                          href={explorerAddressUrl(chainId, addr)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-mono no-underline hover:text-ink"
                        >
                          {shortenAddress(addr)}
                        </a>
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="m-0 mt-2 text-[11px] text-muted">Permit2 at 0x0000…8BA3 on every chain. Approvals are exact-amount and expire after 20 minutes.</p>
        </div>
      )}
    </section>
  )
}
