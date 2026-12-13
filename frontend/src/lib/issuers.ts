/** Issuer display helpers shared by every page. */

export const ISSUER_ORDER = ['robinhood', 'binance', 'xstocks', 'ondo', 'backpack', 'coinbase', 'reality', 'dinari', 'sodax']

const SHORT: Record<string, string> = {
  coinbase: 'Coinbase',
  robinhood: 'Robinhood',
  binance: 'Binance',
  reality: 'Reality',
  dinari: 'Dinari',
  xstocks: 'xStocks',
  ondo: 'Ondo',
  backpack: 'Backpack',
  sodax: 'SODAX',
  swarmx: 'SwarmX',
}

export function issuerName(id: string, fallback?: string): string {
  return SHORT[id] ?? fallback ?? id
}

/**
 * Official logo files, taken from each issuer's own website and stored in public/issuers/.
 * An issuer without an entry shows a monogram instead.
 */
const LOGOS: Record<string, string> = {
  robinhood: '/issuers/robinhood.png',
  xstocks: '/issuers/xstocks.png',
  ondo: '/issuers/ondo.svg',
  backpack: '/issuers/backpack.svg',
  coinbase: '/issuers/coinbase.png',
  dinari: '/issuers/dinari.png',
  sodax: '/issuers/sodax.png',
}

export function issuerLogo(id: string): string | undefined {
  return LOGOS[id]
}

export function issuerRank(id: string): number {
  const i = ISSUER_ORDER.indexOf(id)
  return i === -1 ? ISSUER_ORDER.length : i
}

/** Short dividend treatment used in tables. */
export function dividendShort(mode: string): string {
  switch (mode) {
    case 'cash_stablecoin_kyc':
      return 'Cash, in USD+'
    case 'terminated':
      return 'Programme ended'
    case 'auto_reinvest_wrapper':
      return 'Reinvested in the wrapper'
    case 'auto_reinvest_rebase':
      return 'Reinvested, balance rebases'
    case 'auto_reinvest_backing':
      return 'Reinvested in the backing'
    default:
      return 'Reinvested, balance multiplier'
  }
}

export function accessLabel(type: string): string {
  switch (type) {
    case 'ap_only':
      return 'Authorised participants only'
    case 'kyc_retail_and_inst':
      return 'Retail and institutions, after KYC'
    case 'kyc_non_us':
      return 'Non-US customers, after KYC'
    case 'terminated':
      return 'Closed'
    default:
      return type.replace(/_/g, ' ')
  }
}
