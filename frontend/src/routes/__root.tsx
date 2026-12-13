import { useEffect } from 'react'
import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRouteWithContext,
  type ErrorComponentProps,
} from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import { AppShell } from '~/components/layout/AppShell'
import { Web3Provider } from '~/components/wallet/Web3Provider'
import { siteJsonLd } from '~/lib/seo'
import { registerWebMcpTools } from '~/lib/webmcp'
import appCss from '~/styles/app.css?url'

export interface RouterContext {
  queryClient: QueryClient
}

const FONTS =
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap'

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { name: 'theme-color', content: '#0A0C10' },
      { name: 'color-scheme', content: 'dark' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
      { name: 'application-name', content: 'Stocks 0nchain' },
      { title: 'Stocks 0nchain: tokenized stocks on every chain' },
      {
        name: 'description',
        content:
          'See where the liquidity is for tokenized stocks from Robinhood, xStocks, Ondo, Backpack, Coinbase and Dinari on Base, Robinhood Chain, Solana, Ethereum, BSC and Hedera, then trade at the deepest venue.',
      },
    ],
    links: [
      { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
      { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossOrigin: 'anonymous' },
      { rel: 'stylesheet', href: FONTS },
      { rel: 'stylesheet', href: appCss },
      { rel: 'manifest', href: '/manifest.webmanifest' },
      // New URLs for the picked "drop counter" mark, so no browser or service-worker cache serves the old icon.
      { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'icon', href: '/icons/favicon-32.png', type: 'image/png', sizes: '32x32' },
      { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png', sizes: '180x180' },
      { rel: 'alternate', type: 'text/plain', href: '/llms.txt', title: 'llms.txt' },
      { rel: 'service-doc', href: '/agents', title: 'Stocks 0nchain API and agent documentation' },
      {
        rel: 'service-desc',
        type: 'application/vnd.oai.openapi+json',
        href: '/openapi.json',
        title: 'Stocks 0nchain OpenAPI 3.1 specification',
      },
      {
        rel: 'mcp-server-card',
        type: 'application/mcp-server-card+json',
        href: '/.well-known/mcp/server-card.json',
        title: 'Stocks 0nchain MCP Server Card',
      },
    ],
    scripts: [
      ...siteJsonLd().map((schema) => ({
        type: 'application/ld+json',
        children: JSON.stringify(schema),
      })),
      ...((import.meta.env.VITE_CF_WEB_ANALYTICS_TOKEN as string | undefined)?.trim()
        ? [
            {
              defer: true,
              src: 'https://static.cloudflareinsights.com/beacon.min.js',
              'data-cf-beacon': JSON.stringify({
                token: (import.meta.env.VITE_CF_WEB_ANALYTICS_TOKEN as string).trim(),
              }),
            },
          ]
        : []),
    ],
  }),
  component: RootDocument,
  notFoundComponent: NotFound,
  errorComponent: RouteError,
})

function RootDocument() {
  const { queryClient } = Route.useRouteContext()

  useEffect(() => {
    registerWebMcpTools()
    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    }
  }, [])

  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="min-h-screen bg-canvas text-ink antialiased" suppressHydrationWarning>
        <Web3Provider queryClient={queryClient}>
          <AppShell>
            <Outlet />
          </AppShell>
        </Web3Provider>
        <Scripts />
      </body>
    </html>
  )
}

function NotFound() {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <h1 className="text-2xl font-semibold tracking-[-0.02em]">Page not found</h1>
      <p className="mt-2 text-dim">
        This stock, chain or issuer is not in the catalogue. Search for it, or go back to the explorer.
      </p>
      <Link
        to="/"
        className="mt-6 inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-canvas"
      >
        Open the explorer
      </Link>
    </div>
  )
}

function RouteError({ error, reset }: ErrorComponentProps) {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <h1 className="text-2xl font-semibold tracking-[-0.02em]">Data is unavailable right now</h1>
      <p className="mt-2 text-dim">
        The market feed did not answer. Try again in a moment.
      </p>
      <p className="mt-2 font-mono text-xs text-muted">{error instanceof Error ? error.message : String(error)}</p>
      <button
        type="button"
        onClick={reset}
        className="mt-6 inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-canvas"
      >
        Try again
      </button>
    </div>
  )
}
