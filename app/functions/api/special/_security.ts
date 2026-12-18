import { buildScopedCookieHeader, readCookieByName } from '../oauth/_shared'
import { fromBase64Url, toBase64Url } from '../../../shared/webauthnCrypto'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const TURNSTILE_PASS_COOKIE_NAME = 'sindecon_special_ts'
export const TURNSTILE_PASS_PATH = '/api/special-mcqs'
export const TURNSTILE_PASS_TTL_SECONDS = 1800

export interface AttemptTokenPayload {
  sub: string
  qid: number
  iat: number
  exp: number
}

interface TurnstileCookiePayload {
  sub: string
  exp: number
}

/** Normaliza un correo electrónico eliminando espacios y pasando a minúsculas. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** Parsea una lista separada por comas, espacios o punto y coma de correos permitidos. */
export function parseAllowedEmails(raw?: string): Set<string> {
  if (!raw) return new Set()
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  )
}

/** Verifica si el correo está autorizado (fail-closed si falta o está vacía; `*` habilita a todo usuario logueado). */
export function isEmailAllowed(email: string, rawAllowlist?: string): boolean {
  const allowed = parseAllowedEmails(rawAllowlist)
  if (allowed.size === 0) return false
  const normalized = normalizeEmail(email)
  if (!normalized) return false
  if (allowed.has('*')) return true
  return allowed.has(normalized)
}

/** Calcula la fecha calendario YYYY-MM-DD en zona horaria America/Santiago. */
export function getChileDayKey(nowMs = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs))
}

const ZW_ZERO = '\u200B'
const ZW_ONE = '\u200C'
const ZW_GUARD = '\u200D'

/** Codifica correo y fecha en una secuencia invisible de caracteres Zero-Width. */
export function encodeZeroWidthWatermark(email: string, dayKey: string): string {
  const bytes = encoder.encode(`${normalizeEmail(email)}|${dayKey}`)
  const bits = Array.from(bytes)
    .map((b) =>
      b
        .toString(2)
        .padStart(8, '0')
        .replace(/0/g, ZW_ZERO)
        .replace(/1/g, ZW_ONE),
    )
    .join('')
  return `${ZW_GUARD}${bits}${ZW_GUARD}`
}

/** Embebe una marca invisible Zero-Width en el primer espacio del texto (o al final). */
export function embedZeroWidthWatermark(text: string, email: string, dayKey: string): string {
  const mark = encodeZeroWidthWatermark(email, dayKey)
  const spaceIdx = text.indexOf(' ')
  if (spaceIdx <= 0) return `${text}${mark}`
  return `${text.slice(0, spaceIdx)}${mark}${text.slice(spaceIdx)}`
}

/** Decodifica la marca invisible Zero-Width desde un texto si es válida. */
export function decodeZeroWidthWatermark(text: string): string | null {
  const match = text.match(/\u200D([\u200B\u200C]+)\u200D/)
  if (!match?.[1]) return null
  const binary = match[1].replace(/\u200B/g, '0').replace(/\u200C/g, '1')
  if (binary.length % 8 !== 0) return null
  const bytes = new Uint8Array(binary.length / 8)
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(binary.slice(i * 8, (i + 1) * 8), 2)
  }
  return decoder.decode(bytes)
}

/** Deriva el secreto HMAC para tokens y cookies de casos especiales. */
export function deriveSpecialHmacSecret(env: {
  SPECIAL_TOKEN_SECRET?: string
  OAUTH_COOKIE_SECRET?: string
}): string {
  const explicit = env.SPECIAL_TOKEN_SECRET?.trim()
  if (explicit) return explicit
  const base = env.OAUTH_COOKIE_SECRET?.trim()
  if (!base) {
    throw new Error('Missing HMAC secret')
  }
  return `special-mcq-v1:${base}`
}

async function importHmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(secret))
  return crypto.subtle.importKey(
    'raw',
    hash,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  )
}

async function signRawToken(dataObj: unknown, secret: string): Promise<string> {
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(dataObj)))
  const key = await importHmacKey(secret, 'sign')
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64))
  return `${payloadB64}.${toBase64Url(new Uint8Array(sig))}`
}

async function verifyRawToken<T>(token: string, secret: string): Promise<T | null> {
  const dot = token.indexOf('.')
  if (dot <= 0) return null
  const payloadB64 = token.slice(0, dot)
  const sigB64 = token.slice(dot + 1)
  const sigBytes = fromBase64Url(sigB64)
  if (!sigBytes || sigBytes.length !== 32 || toBase64Url(sigBytes) !== sigB64) return null
  const key = await importHmacKey(secret, 'verify')
  const ok = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    encoder.encode(payloadB64),
  )
  if (!ok) return null
  const payloadBytes = fromBase64Url(payloadB64)
  if (!payloadBytes) return null
  try {
    return JSON.parse(decoder.decode(payloadBytes)) as T
  } catch {
    return null
  }
}

/** Firma un token de intento HMAC-SHA256 ligado al usuario y pregunta. */
export async function signAttemptToken(payload: AttemptTokenPayload, secret: string): Promise<string> {
  return signRawToken(
    { ...payload, sub: normalizeEmail(payload.sub) },
    secret,
  )
}

/** Verifica firma HMAC, pertenencia al correo esperado y expiración del attemptToken. */
export async function verifyAttemptToken(
  token: string,
  secret: string,
  expectedEmail: string,
  nowMs = Date.now(),
): Promise<AttemptTokenPayload | null> {
  const normalizedExpected = normalizeEmail(expectedEmail)
  if (!token || !normalizedExpected) return null
  const parsed = await verifyRawToken<Partial<AttemptTokenPayload>>(token, secret)
  if (
    !parsed ||
    typeof parsed.sub !== 'string' ||
    typeof parsed.qid !== 'number' ||
    !Number.isInteger(parsed.qid) ||
    typeof parsed.iat !== 'number' ||
    !Number.isFinite(parsed.iat) ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp)
  ) {
    return null
  }
  if (parsed.sub !== normalizedExpected) return null
  if (parsed.exp <= nowMs) return null
  return parsed as AttemptTokenPayload
}

/** Crea la cabecera Set-Cookie HttpOnly para el pase temporal de Turnstile. */
export async function createTurnstilePassCookie(
  email: string,
  secret: string,
  requestUrl: string,
  nowMs = Date.now(),
): Promise<string> {
  const token = await signRawToken(
    { sub: normalizeEmail(email), exp: nowMs + TURNSTILE_PASS_TTL_SECONDS * 1000 },
    secret,
  )
  return buildScopedCookieHeader({
    name: TURNSTILE_PASS_COOKIE_NAME,
    value: token,
    path: TURNSTILE_PASS_PATH,
    maxAgeSeconds: TURNSTILE_PASS_TTL_SECONDS,
    requestUrl,
  })
}

/** Valida si la petición incluye una cookie de pase Turnstile vigente para el usuario. */
export async function hasValidTurnstilePassCookie(
  request: Request,
  secret: string,
  email: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const normalizedEmail = normalizeEmail(email)
  if (!normalizedEmail) return false
  const raw = readCookieByName(request, TURNSTILE_PASS_COOKIE_NAME)
  if (!raw) return false
  const parsed = await verifyRawToken<Partial<TurnstileCookiePayload>>(raw, secret)
  if (
    !parsed ||
    typeof parsed.sub !== 'string' ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp)
  ) {
    return false
  }
  return parsed.sub === normalizedEmail && parsed.exp > nowMs
}

/** Verifica un token de Cloudflare Turnstile contra el endpoint siteverify. */
export async function verifyTurnstileToken(
  token: string,
  secretKey: string,
  remoteIp?: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const clean = token.trim()
  if (!clean || !secretKey.trim()) return false
  const body = new URLSearchParams({ secret: secretKey.trim(), response: clean })
  if (remoteIp?.trim()) body.set('remoteip', remoteIp.trim())
  try {
    const res = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal:
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(5000)
          : undefined,
    })
    if (!res.ok) return false
    const json = (await res.json()) as { success?: unknown }
    return json.success === true
  } catch {
    return false
  }
}
