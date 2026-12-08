import { readAuthSessionCookie } from '../../auth/_session'
import type { DecksDb } from '../../decks'
import { jsonResponse, type CfPagesContext, type OAuthEnv } from '../../oauth/_shared'

const CIMA_UPSTREAM_BASE = 'https://cima.aemps.es/cima/rest'
const UPSTREAM_TIMEOUT_MS = 8000
const RATE_LIMITS = { minute: 60, hour: 600 }
const NREGISTRO_REGEX = /^[A-Za-z0-9_-]{1,32}$/

export interface CimaProxyEnv extends OAuthEnv {
  DECKS_DB?: DecksDb
}

export interface CimaProxyContext extends Omit<CfPagesContext, 'env'> {
  env: CimaProxyEnv
  fetcher?: typeof fetch
}

async function bumpWindow(
  db: DecksDb,
  bucket: string,
  windowSeconds: number,
  nowMs: number,
): Promise<number> {
  const windowStart = Math.floor(nowMs / 1000 / windowSeconds) * windowSeconds
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start
                      THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(bucket, windowStart)
    .first<{ count: number }>()
  return row?.count ?? 1
}

async function checkRateLimit(
  db: DecksDb,
  email: string,
  nowMs = Date.now(),
): Promise<number | null> {
  const perMinute = await bumpWindow(db, `cima:m:${email}`, 60, nowMs)
  if (perMinute > RATE_LIMITS.minute) {
    return 60 - (Math.floor(nowMs / 1000) % 60)
  }
  const perHour = await bumpWindow(db, `cima:h:${email}`, 3600, nowMs)
  if (perHour > RATE_LIMITS.hour) {
    return 3600 - (Math.floor(nowMs / 1000) % 3600)
  }
  return null
}

function buildAllowedUpstreamUrl(requestUrl: string): string | null {
  const url = new URL(requestUrl)
  const subpath = url.pathname.replace(/^\/api\/pharma\/cima\/?/, '').replace(/\/+$/, '')

  if (subpath === 'medicamentos') {
    const nombre = url.searchParams.get('nombre')?.trim() ?? ''
    if (nombre.length === 0 || nombre.length > 120) return null
    return `${CIMA_UPSTREAM_BASE}/medicamentos?nombre=${encodeURIComponent(nombre)}`
  }

  if (subpath === 'medicamento') {
    const nregistro = url.searchParams.get('nregistro')?.trim() ?? ''
    if (!NREGISTRO_REGEX.test(nregistro)) return null
    return `${CIMA_UPSTREAM_BASE}/medicamento?nregistro=${encodeURIComponent(nregistro)}`
  }

  return null
}

/**
 * Handler del proxy CORS autenticado hacia la API pública de CIMA AEMPS.
 */
export async function handleCimaRequest(context: CimaProxyContext): Promise<Response> {
  if (context.request.method !== 'GET') {
    return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
  }

  const secret = context.env.OAUTH_COOKIE_SECRET?.trim()
  if (!secret) {
    return jsonResponse({ error: 'server_not_configured' }, 500)
  }

  const session = await readAuthSessionCookie(context.request, secret)
  if (!session) {
    return jsonResponse({ error: 'unauthorized' }, 401)
  }

  if (context.env.DECKS_DB) {
    const retryAfter = await checkRateLimit(context.env.DECKS_DB, session.user.email)
    if (retryAfter !== null) {
      return jsonResponse(
        { error: 'rate_limited', retry_after: retryAfter },
        429,
        { 'Retry-After': String(retryAfter) },
      )
    }
  }

  const upstreamUrl = buildAllowedUpstreamUrl(context.request.url)
  if (!upstreamUrl) {
    return jsonResponse({ error: 'invalid_cima_request' }, 400)
  }

  const fetcher = context.fetcher ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)

  try {
    const upstreamRes = await fetcher(upstreamUrl, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!upstreamRes.ok) {
      return jsonResponse(
        { error: 'cima_upstream_error', status: upstreamRes.status },
        upstreamRes.status >= 500 ? 502 : upstreamRes.status,
      )
    }
    const payload: unknown = await upstreamRes.json()
    return jsonResponse(payload, 200)
  } catch {
    return jsonResponse({ error: 'cima_upstream_unreachable' }, 502)
  } finally {
    clearTimeout(timer)
  }
}

export async function onRequest(context: CfPagesContext): Promise<Response> {
  return handleCimaRequest(context as CimaProxyContext)
}
