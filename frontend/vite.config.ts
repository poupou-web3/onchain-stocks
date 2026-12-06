import { defineConfig } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

const apiTarget = process.env.API_INTERNAL_URL || 'http://127.0.0.1:8080'
const isCloudflareTarget = process.env.BUILD_TARGET === 'cloudflare'

export default defineConfig({
  server: {
    proxy: {
      '^/api/v1/(?!admin/)': apiTarget,
      '^/mcp$': apiTarget,
      '^/openapi\\.json$': apiTarget,
      '^/\\.well-known/(x402|agent-card)\\.json$': apiTarget,
    },
  },
  resolve: {
    alias: {
      '~': path.resolve(import.meta.dirname, './src'),
    },
  },
  plugins: [
    ...(isCloudflareTarget
      ? [cloudflare({ viteEnvironment: { name: 'ssr' } })]
      : []),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})
