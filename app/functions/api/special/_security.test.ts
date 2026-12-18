import { describe, it, expect } from 'vitest'
import {
  createTurnstilePassCookie,
  decodeZeroWidthWatermark,
  deriveSpecialHmacSecret,
  embedZeroWidthWatermark,
  getChileDayKey,
  hasValidTurnstilePassCookie,
  isEmailAllowed,
  signAttemptToken,
  verifyAttemptToken,
  verifyTurnstileToken,
} from './_security'

describe('special MCQs security primitives', () => {
  it('allowlist es fail-closed, normaliza mayúsculas/espacios y soporta comodín * para cualquier usuario autenticado', () => {
    expect(isEmailAllowed('user@test.cl', undefined)).toBe(false)
    expect(isEmailAllowed('user@test.cl', '   ')).toBe(false)
    expect(isEmailAllowed('other@test.cl', 'user@test.cl, admin@test.cl')).toBe(false)
    expect(isEmailAllowed('USER@Test.cl ', ' a@b.cl, user@test.cl ')).toBe(true)
    expect(isEmailAllowed('cualquiera@gmail.com', '*')).toBe(true)
    expect(isEmailAllowed('   ', '*')).toBe(false)
  })

  it('embebe y decodifica watermark Zero-Width sin alterar lectura visual', () => {
    const original = 'Varón de 59 años consulta por disnea.'
    const watermarked = embedZeroWidthWatermark(original, 'doc@eunacom.cl', '2026-12-17')
    expect(watermarked).not.toBe(original)
    expect(watermarked.replace(/[\u200B\u200C\u200D]/g, '')).toBe(original)
    expect(decodeZeroWidthWatermark(watermarked)).toBe('doc@eunacom.cl|2026-12-17')
  })

  it('firma y verifica attemptToken ligado a email y expiración', async () => {
    const secret = deriveSpecialHmacSecret({ OAUTH_COOKIE_SECRET: 'cookie-secret' })
    const now = 1_700_000_000_000
    const token = await signAttemptToken(
      { sub: 'doc@eunacom.cl', qid: 10145, iat: now, exp: now + 60_000 },
      secret,
    )

    const valid = await verifyAttemptToken(token, secret, 'doc@eunacom.cl', now + 5_000)
    expect(valid?.qid).toBe(10145)

    expect(await verifyAttemptToken(token, secret, 'otro@eunacom.cl', now + 5_000)).toBeNull()
    expect(await verifyAttemptToken(token, secret, 'doc@eunacom.cl', now + 61_000)).toBeNull()
    const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`
    expect(await verifyAttemptToken(tampered, secret, 'doc@eunacom.cl', now + 5_000)).toBeNull()
  })

  it('cookie de pase Turnstile solo acepta mismo correo y vigencia', async () => {
    const secret = 'ts-secret'
    const header = await createTurnstilePassCookie(
      'doc@eunacom.cl',
      secret,
      'https://app.test/api/special-mcqs/next',
      1_700_000_000_000,
    )
    expect(header).toContain('Path=/api/special-mcqs')
    expect(header).toContain('HttpOnly')
    const cookie = header.split(';')[0]!
    const req = new Request('https://app.test/api/special-mcqs/next', { headers: { cookie } })

    expect(await hasValidTurnstilePassCookie(req, secret, 'doc@eunacom.cl', 1_700_000_010_000)).toBe(true)
    expect(await hasValidTurnstilePassCookie(req, secret, 'otro@eunacom.cl', 1_700_000_010_000)).toBe(false)
    expect(await hasValidTurnstilePassCookie(req, secret, 'doc@eunacom.cl', 1_700_002_000_000)).toBe(false)
  })

  it('getChileDayKey calcula YYYY-MM-DD en America/Santiago', () => {
    // 2026-12-18 01:30Z corresponde a 2026-12-17 22:30 CLT (UTC-3)
    const utcMs = Date.UTC(2026, 11, 18, 1, 30, 0)
    expect(getChileDayKey(utcMs)).toBe('2026-12-17')
  })

  it('verifyTurnstileToken consulta siteverify, adjunta AbortSignal y respeta HTTP ok + success booleano', async () => {
    let seenInit: RequestInit | undefined
    const okFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      seenInit = init
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    }) as unknown as typeof fetch
    const failFetch = (async () =>
      new Response(JSON.stringify({ success: false }), { status: 200 })) as unknown as typeof fetch
    const http500Fetch = (async () =>
      new Response(JSON.stringify({ success: true }), { status: 500 })) as unknown as typeof fetch

    expect(await verifyTurnstileToken('tok', 'sec', '1.2.3.4', okFetch)).toBe(true)
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal)
    expect(await verifyTurnstileToken('tok', 'sec', '1.2.3.4', failFetch)).toBe(false)
    expect(await verifyTurnstileToken('tok', 'sec', '1.2.3.4', http500Fetch)).toBe(false)
    expect(await verifyTurnstileToken('', 'sec', '1.2.3.4', okFetch)).toBe(false)
  })

  it('deriveSpecialHmacSecret lanza error si ambos secretos faltan o son espacios', () => {
    expect(() => deriveSpecialHmacSecret({})).toThrow('Missing HMAC secret')
    expect(() =>
      deriveSpecialHmacSecret({ SPECIAL_TOKEN_SECRET: '   ', OAUTH_COOKIE_SECRET: '  ' }),
    ).toThrow('Missing HMAC secret')
    expect(
      deriveSpecialHmacSecret({ SPECIAL_TOKEN_SECRET: ' explicit-sec ', OAUTH_COOKIE_SECRET: 'cookie' }),
    ).toBe('explicit-sec')
    expect(deriveSpecialHmacSecret({ OAUTH_COOKIE_SECRET: ' cookie-sec ' })).toBe(
      'special-mcq-v1:cookie-sec',
    )
  })

  it('normaliza sub en signAttemptToken y rechaza expectedEmail vacío en verifyAttemptToken / cookie Turnstile', async () => {
    const secret = deriveSpecialHmacSecret({ OAUTH_COOKIE_SECRET: 'cookie-secret' })
    const now = 1_700_000_000_000
    const mixedToken = await signAttemptToken(
      { sub: '  DOC@Eunacom.CL ', qid: 10145, iat: now, exp: now + 60_000 },
      secret,
    )

    const verifiedLower = await verifyAttemptToken(mixedToken, secret, 'doc@eunacom.cl', now + 1000)
    expect(verifiedLower?.sub).toBe('doc@eunacom.cl')
    expect(
      (await verifyAttemptToken(mixedToken, secret, '  DOC@Eunacom.CL ', now + 1000))?.qid,
    ).toBe(10145)
    expect(await verifyAttemptToken(mixedToken, secret, '', now + 1000)).toBeNull()
    expect(await verifyAttemptToken(mixedToken, secret, '   ', now + 1000)).toBeNull()

    const header = await createTurnstilePassCookie(
      'DOC@Eunacom.CL',
      secret,
      'https://app.test/api/special-mcqs/next',
      now,
    )
    const cookie = header.split(';')[0]!
    const req = new Request('https://app.test/api/special-mcqs/next', { headers: { cookie } })
    expect(await hasValidTurnstilePassCookie(req, secret, '', now + 1000)).toBe(false)
    expect(await hasValidTurnstilePassCookie(req, secret, '   ', now + 1000)).toBe(false)
  })
})
