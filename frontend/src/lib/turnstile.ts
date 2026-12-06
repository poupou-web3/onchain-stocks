import { getApiBaseUrl } from './api'

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string
      theme?: 'dark' | 'light' | 'auto'
      size?: 'normal' | 'compact' | 'flexible'
      appearance?: 'always' | 'execute' | 'interaction-only'
      callback?: (token: string) => void
      'error-callback'?: (code?: string) => void
      'expired-callback'?: () => void
    },
  ) => string
  remove?: (widgetId: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

interface CachedSession {
  token: string
  expiresAt: number
}

const STORAGE_KEY = 'stockchain_ts_session_v1'
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

let cachedSession: CachedSession | null = null
let inflightSession: Promise<string | null> | null = null
let scriptPromise: Promise<TurnstileApi> | null = null

export function getTurnstileSiteKey(): string {
  return ((import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) || '').trim()
}

export function isTurnstileEnabled(): boolean {
  return typeof window !== 'undefined' && getTurnstileSiteKey().length > 0
}

function readCachedSession(): CachedSession | null {
  const nowSecs = Math.floor(Date.now() / 1000)
  if (cachedSession && cachedSession.expiresAt > nowSecs + 60) {
    return cachedSession
  }
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedSession>
    if (
      typeof parsed.token === 'string' &&
      typeof parsed.expiresAt === 'number' &&
      parsed.expiresAt > nowSecs + 60
    ) {
      cachedSession = { token: parsed.token, expiresAt: parsed.expiresAt }
      return cachedSession
    }
  } catch {
    // Ignore storage errors
  }
  return null
}

function writeCachedSession(session: CachedSession | null): void {
  cachedSession = session
  if (typeof window === 'undefined') return
  try {
    if (session) {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session))
    } else {
      window.sessionStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearTurnstileSession(): void {
  writeCachedSession(null)
}

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Turnstile is browser-only'))
  }
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (scriptPromise) return scriptPromise

  scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
    )
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.turnstile) resolve(window.turnstile)
        else reject(new Error('Turnstile failed to initialize'))
      })
      existing.addEventListener('error', () => reject(new Error('Failed to load Turnstile script')))
      return
    }

    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.defer = true
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile)
      else reject(new Error('Turnstile failed to initialize'))
    }
    script.onerror = () => {
      scriptPromise = null
      reject(new Error('Failed to load Turnstile script'))
    }
    document.head.appendChild(script)
  })

  return scriptPromise
}

async function runTurnstileChallenge(siteKey: string): Promise<string> {
  const api = await loadTurnstileScript()

  return new Promise<string>((resolve, reject) => {
    const host = document.createElement('div')
    host.setAttribute('aria-label', 'Human verification')
    host.style.position = 'fixed'
    host.style.right = '16px'
    host.style.bottom = '16px'
    host.style.zIndex = '9999'
    host.style.borderRadius = '12px'
    host.style.overflow = 'hidden'
    document.body.appendChild(host)

    let widgetId: string | null = null
    let settled = false

    const cleanup = () => {
      if (widgetId && api.remove) {
        try {
          api.remove(widgetId)
        } catch {
          // Ignore cleanup failure
        }
      }
      host.remove()
    }

    const timeout = window.setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('Human verification timed out. Please try again.'))
    }, 45_000)

    try {
      widgetId = api.render(host, {
        sitekey: siteKey,
        theme: 'dark',
        appearance: 'interaction-only',
        callback: (token: string) => {
          if (settled) return
          settled = true
          window.clearTimeout(timeout)
          cleanup()
          resolve(token)
        },
        'error-callback': () => {
          if (settled) return
          settled = true
          window.clearTimeout(timeout)
          cleanup()
          reject(new Error('Human verification failed. Please retry.'))
        },
        'expired-callback': () => {
          if (settled) return
          settled = true
          window.clearTimeout(timeout)
          cleanup()
          reject(new Error('Human verification expired. Please retry.'))
        },
      })
    } catch (err) {
      settled = true
      window.clearTimeout(timeout)
      cleanup()
      reject(err instanceof Error ? err : new Error('Human verification could not start'))
    }
  })
}

async function exchangeTokenForSession(turnstileToken: string): Promise<string | null> {
  const resp = await fetch(`${getApiBaseUrl('/api/v1/turnstile/verify')}/api/v1/turnstile/verify`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token: turnstileToken }),
    signal: AbortSignal.timeout(10_000),
  })
  const data = (await resp.json().catch(() => null)) as {
    verified?: boolean
    enabled?: boolean
    token?: string | null
    expires_at?: number | null
    error?: string
  } | null
  if (!resp.ok || !data?.verified) {
    throw new Error(data?.error || 'Human verification was rejected')
  }
  if (data.token && data.expires_at) {
    writeCachedSession({ token: data.token, expiresAt: data.expires_at })
    return data.token
  }
  return null
}

/**
 * Ensures the browser holds a valid short-lived Turnstile session before calling
 * RPC-heavy swap endpoints. Completely bypassed when VITE_TURNSTILE_SITE_KEY is unset.
 */
export async function ensureTurnstileSession(forceRefresh = false): Promise<string | null> {
  const siteKey = getTurnstileSiteKey()
  if (typeof window === 'undefined' || !siteKey) {
    return null
  }
  if (forceRefresh) {
    clearTurnstileSession()
  }
  const existing = readCachedSession()
  if (existing) return existing.token

  if (!inflightSession) {
    inflightSession = (async () => {
      const challengeToken = await runTurnstileChallenge(siteKey)
      return exchangeTokenForSession(challengeToken)
    })().finally(() => {
      inflightSession = null
    })
  }
  return inflightSession
}
