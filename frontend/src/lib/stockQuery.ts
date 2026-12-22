import { queryOptions } from '@tanstack/react-query'
import { fetchIssuers, fetchStockDetail } from './api'

/** One stock's deployments, pools and issuers. Shared by the trade page and its loader. */
export const stockDetailQuery = (ticker: string) =>
  queryOptions({
    queryKey: ['stock-detail', ticker.toUpperCase()],
    queryFn: () => fetchStockDetail(ticker),
    staleTime: 5 * 60_000,
  })

/** Every issuer's published terms. Small, so pages load it whole. */
export const issuersQuery = queryOptions({
  queryKey: ['issuers'],
  queryFn: () => fetchIssuers(),
  staleTime: 30 * 60_000,
})
