#!/usr/bin/env node
/**
 * Zero-dependency Solana RPC vetting script for Stocks 0nchain.
 *
 * Tests candidate Solana RPC URLs against the exact workload used by backend/crates/rpc/src/solana.rs:
 *   1. getHealth
 *   2. getMultipleAccounts(jsonParsed) with 10 real mainnet SPL / Token-2022 mints
 *   3. Burst test: 5 consecutive getMultipleAccounts calls spaced 120ms apart (checks 429 tolerance)
 *
 * Usage:
 *   node scripts/vet-solana-rpc.mjs candidates.txt
 *   cat candidates.txt | node scripts/vet-solana-rpc.mjs
 *   node scripts/vet-solana-rpc.mjs candidates.txt --redact
 *
 * Upload passing free URLs privately to GitHub Secrets (never commit private lists to this public repo):
 *   gh secret set SOLANA_FREE_RPC_URLS --body "https://rpc1,https://rpc2,..."
 */

import fs from 'node:fs'
import process from 'node:process'

// 10 real mainnet Solana mints (mix of SPL tokens & tokenized stocks / Token-2022 mints).
const TEST_MINTS = [
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'So11111111111111111111111111111111111111112',  // Wrapped SOL
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',  // JUP
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD (Token-2022)
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', // BONK
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',  // mSOL
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', // WETH (Wormhole)
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', // WBTC (Wormhole)
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', // RAY
]

const BURST_CALLS = 5
const BURST_DELAY_MS = 120
const TIMEOUT_MS = 8000

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function csvEscape(val) {
  const s = String(val ?? '')
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

function displayUrl(raw, redact) {
  if (!redact) return raw
  try {
    const u = new URL(raw)
    return `${u.protocol}//${u.host}${u.pathname.length > 1 ? '/***' : ''}`
  } catch {
    return '<invalid-url>'
  }
}

async function rpcCall(url, method, params) {
  const started = performance.now()
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const ms = Math.round(performance.now() - started)
    if (resp.status === 429) {
      return { ok: false, status: 429, rateLimited: true, ms, error: 'HTTP 429' }
    }
    if (!resp.ok) {
      return { ok: false, status: resp.status, rateLimited: false, ms, error: `HTTP ${resp.status}` }
    }
    const json = await resp.json()
    if (json?.error) {
      return {
        ok: false,
        status: resp.status,
        rateLimited: false,
        ms,
        error: `RPC ${json.error.code ?? 'error'}`,
      }
    }
    return { ok: true, status: resp.status, rateLimited: false, ms, result: json?.result }
  } catch (err) {
    const ms = Math.round(performance.now() - started)
    return {
      ok: false,
      status: 0,
      rateLimited: false,
      ms,
      error: err?.name === 'TimeoutError' ? 'timeout' : 'network_error',
    }
  }
}

function validParsedAccounts(result) {
  const value = result?.value
  if (!Array.isArray(value) || value.length !== TEST_MINTS.length) return 0
  let valid = 0
  for (const acc of value) {
    const info = acc?.data?.parsed?.info
    if (info && typeof info.decimals === 'number' && typeof info.supply === 'string') {
      valid += 1
    }
  }
  return valid
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

async function vetEndpoint(url) {
  const health = await rpcCall(url, 'getHealth', [])
  const batch = await rpcCall(url, 'getMultipleAccounts', [TEST_MINTS, { encoding: 'jsonParsed' }])
  const parsedCount = batch.ok ? validParsedAccounts(batch.result) : 0
  const batchOk = batch.ok && parsedCount === TEST_MINTS.length

  let burstOk = 0
  let burst429 = 0
  const latencies = []
  if (batch.ok) latencies.push(batch.ms)

  for (let i = 0; i < BURST_CALLS; i += 1) {
    await sleep(BURST_DELAY_MS)
    const r = await rpcCall(url, 'getMultipleAccounts', [TEST_MINTS, { encoding: 'jsonParsed' }])
    if (r.rateLimited) burst429 += 1
    if (r.ok && validParsedAccounts(r.result) === TEST_MINTS.length) {
      burstOk += 1
      latencies.push(r.ms)
    }
  }

  latencies.sort((a, b) => a - b)
  const p50 = percentile(latencies, 50)
  const p95 = percentile(latencies, 95)
  const pass = health.ok && batchOk && burstOk === BURST_CALLS && burst429 === 0
  const notes = [
    !health.ok ? `health:${health.error}` : null,
    !batch.ok ? `batch:${batch.error}` : parsedCount !== TEST_MINTS.length ? `parsed:${parsedCount}/${TEST_MINTS.length}` : null,
    burst429 > 0 ? `burst_429:${burst429}` : null,
  ]
    .filter(Boolean)
    .join('; ')

  return {
    url,
    pass,
    healthOk: health.ok,
    batchOk,
    parsedCount,
    burstOk,
    burst429,
    p50,
    p95,
    notes,
  }
}

async function readCandidates(filePath) {
  const raw = filePath ? fs.readFileSync(filePath, 'utf8') : fs.readFileSync(0, 'utf8')
  const seen = new Set()
  const urls = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      urls.push(trimmed)
    }
  }
  return urls
}

async function main() {
  const args = process.argv.slice(2)
  const redact = args.includes('--redact')
  const filePath = args.find((a) => !a.startsWith('--'))
  if (!filePath && process.stdin.isTTY) {
    console.error('Usage: node scripts/vet-solana-rpc.mjs <candidates.txt> [--redact]')
    process.exit(1)
  }

  const urls = await readCandidates(filePath)
  if (urls.length === 0) {
    console.error('No candidate URLs provided.')
    process.exit(1)
  }

  const results = []
  for (const url of urls) {
    results.push(await vetEndpoint(url))
  }

  results.sort((a, b) => {
    if (a.pass !== b.pass) return a.pass ? -1 : 1
    if (a.burstOk !== b.burstOk) return b.burstOk - a.burstOk
    return (a.p95 || 999999) - (b.p95 || 999999)
  })

  console.log('endpoint,pass,health_ok,batch_parsed,burst_ok,burst_429,p50_ms,p95_ms,notes')
  for (const r of results) {
    console.log(
      [
        displayUrl(r.url, redact),
        r.pass,
        r.healthOk,
        `${r.parsedCount}/${TEST_MINTS.length}`,
        `${r.burstOk}/${BURST_CALLS}`,
        r.burst429,
        r.p50,
        r.p95,
        r.notes,
      ]
        .map(csvEscape)
        .join(','),
    )
  }

  const passing = results.filter((r) => r.pass).map((r) => r.url)
  console.error(`\nPassed ${passing.length}/${results.length} endpoints.`)
  if (passing.length > 0 && !redact) {
    console.error('Set privately in GitHub Secrets with:')
    console.error(`  gh secret set SOLANA_FREE_RPC_URLS --body "${passing.join(',')}"`)
  }
}

main().catch((err) => {
  console.error(err?.message || err)
  process.exit(1)
})
