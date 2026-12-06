import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { IssuerRecord, TokenDeploymentView } from '~/lib/types'
import { accessLabel, issuerName, issuerRank } from '~/lib/issuers'
import { chain, CHAIN_ORDER } from '~/lib/chains'
import { formatUsd, shortenAddress } from '~/lib/format'
import { CHAIN_SLUG_TO_EVM_ID, explorerAddressUrl } from '~/lib/web3Meta'
import { ArrowUpRightIcon, ChainPill } from '~/components/ui/primitives'

function bps(v: number | null) {
  if (v == null) return null
  return v === 0 ? 'None' : `${(v / 100).toFixed(2)}%`
}

/** Minting, redemption and legal terms for each issuer that has a token of this stock. */
export function IssuerRules({ issuers, deployments }: { issuers: IssuerRecord[]; deployments: TokenDeploymentView[] }) {
  const present = new Set(deployments.map((d) => d.issuer_id))
  const list = issuers.filter((i) => present.has(i.id)).sort((a, b) => issuerRank(a.id) - issuerRank(b.id))

  return (
    <ul className="m-0 grid list-none gap-3 p-0 lg:grid-cols-2">
      {list.map((i) => {
        const facts: Array<[string, string | null]> = [
          ['Who can mint', accessLabel(i.primary_access_type)],
          ['Minimum', i.primary_min_usd != null ? formatUsd(i.primary_min_usd, false) : null],
          ['Mint fee', bps(i.creation_fee_bps)],
          ['Redeem fee', bps(i.redemption_fee_bps)],
          ['Trading hours', i.trading_hours_summary || null],
          ['Legal claim', i.legal_claim_type || null],
          ['Voting rights', i.voting_rights || null],
          ['Custodian', i.custodian || null],
          ['Restricted in', i.geographic_restrictions || null],
        ]
        return (
          <li key={i.id} className="flex flex-col gap-2.5 rounded-lg border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <Link to="/issuers/$id" params={{ id: i.id }} className="text-[15px] font-semibold text-ink no-underline hover:underline">
                {issuerName(i.id, i.name)}
              </Link>
              <span className="text-xs text-muted">{i.legal_entity}</span>
            </div>
            {i.status === 'terminated' && i.termination_notice && (
              <p className="m-0 rounded-md border border-warn-line bg-warn-bg px-2.5 py-1.5 text-xs text-warn-soft">{i.termination_notice}</p>
            )}
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
              {facts
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted">{k}</dt>
                    <dd className="m-0 text-ink">{v}</dd>
                  </div>
                ))}
            </dl>
            {(i.buying_minting_summary || i.selling_redemption_summary) && (
              <div className="flex flex-col gap-1 text-[13px] text-dim">
                {i.buying_minting_summary && (
                  <p className="m-0">
                    <span className="text-muted">Buying: </span>
                    {i.buying_minting_summary}
                  </p>
                )}
                {i.selling_redemption_summary && (
                  <p className="m-0">
                    <span className="text-muted">Selling: </span>
                    {i.selling_redemption_summary}
                  </p>
                )}
              </div>
            )}
            {i.source_links.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {i.source_links.slice(0, 4).map((s) => (
                  <a
                    key={s.url}
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-dim no-underline hover:text-ink"
                  >
                    {s.label}
                    <ArrowUpRightIcon size={11} />
                  </a>
                ))}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Every token address for this stock, with an explorer link and copy button. */
export function TokenContracts({ deployments }: { deployments: TokenDeploymentView[] }) {
  const [copied, setCopied] = useState<string | null>(null)
  const chainRank = (c: string) => {
    const i = CHAIN_ORDER.indexOf(c)
    return i === -1 ? CHAIN_ORDER.length : i
  }
  const sorted = [...deployments].sort(
    (a, b) => chainRank(a.chain_id) - chainRank(b.chain_id) || issuerRank(a.issuer_id) - issuerRank(b.issuer_id),
  )
  const copy = async (addr: string) => {
    try {
      await navigator.clipboard.writeText(addr)
      setCopied(addr)
      window.setTimeout(() => setCopied((c) => (c === addr ? null : c)), 1500)
    } catch {
      /* clipboard unavailable */
    }
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
        <thead>
          <tr className="text-xs text-muted">
            <th scope="col" className="py-2 pr-3 font-medium">Token</th>
            <th scope="col" className="px-3 py-2 font-medium">Chain</th>
            <th scope="col" className="px-3 py-2 font-medium">Contract</th>
            <th scope="col" className="py-2 pl-3 text-right font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((d) => {
            const evm = CHAIN_SLUG_TO_EVM_ID[d.chain_id]
            const href = evm
              ? explorerAddressUrl(evm, d.contract_address)
              : d.chain_explorer_base_url
                ? `${d.chain_explorer_base_url.replace(/\/$/, '')}/${chain(d.chain_id).vm === 'SVM' ? 'token' : 'address'}/${d.contract_address}`
                : null
            return (
              <tr key={d.id} className="border-t border-row">
                <th scope="row" className="py-2.5 pr-3 text-left font-normal">
                  <span className="font-medium">{issuerName(d.issuer_id, d.issuer_name)}</span>{' '}
                  <span className="font-mono text-xs text-muted">{d.token_symbol}</span>
                  {d.is_wrapped && <span className="ml-1.5 text-xs text-dim">wrapped</span>}
                </th>
                <td className="px-3 py-2.5">
                  <ChainPill id={d.chain_id} size="sm" />
                </td>
                <td className="px-3 py-2.5">
                  <span className="inline-flex items-center gap-2">
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" className="font-mono text-xs text-mono no-underline hover:text-ink">
                        {shortenAddress(d.contract_address)}
                      </a>
                    ) : (
                      <span className="font-mono text-xs text-mono">{shortenAddress(d.contract_address)}</span>
                    )}
                    <button
                      type="button"
                      onClick={() => copy(d.contract_address)}
                      className="h-6 rounded border border-edge bg-transparent px-1.5 text-[11px] text-dim hover:text-ink"
                      aria-label={`Copy ${d.token_symbol} address on ${chain(d.chain_id).name}`}
                    >
                      {copied === d.contract_address ? 'Copied' : 'Copy'}
                    </button>
                  </span>
                </td>
                <td className="py-2.5 pl-3 text-right text-xs text-dim">
                  {d.status === 'terminated'
                    ? 'Terminated'
                    : d.is_trading_halted
                      ? 'Trading halted'
                      : d.redeem_paused
                        ? 'Redemptions paused'
                        : d.observed_pool_count > 0
                          ? `${d.observed_pool_count} pool${d.observed_pool_count === 1 ? '' : 's'}`
                          : 'No pools yet'}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
