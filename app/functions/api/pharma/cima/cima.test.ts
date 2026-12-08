import { describe, expect, it } from 'vitest'
import { createAuthCookieHeader } from '../../auth/_session'
import type { DecksDb } from '../../decks'
import { handleCimaRequest, type CimaProxyContext } from './[[path]]'

const SECRET = 'test-pharma-secret'

async function validCookie(): Promise<string> {
  const header = await createAuthCookieHeader(
    { sub: 'u-1', email: 'medico@hospital.cl', name: 'Médico', method: 'google' },
    SECRET,
    'https://sindecon.app/api/auth/session',
  )
  return header.split(';')[0]
}

function mockRateDb(count = 1): DecksDb {
  return {
    prepare: () => ({
      bind: () => ({
        all: async () => ({ results: [{ count }] }),
        first: async () => ({ count }),
      }),
      all: async () => ({ results: [{ count }] }),
    }),
  } as unknown as DecksDb
}

function makeCtx(
  url: string,
  options: {
    method?: string
    cookie?: string
    secret?: string
    db?: DecksDb
    fetcher?: typeof fetch
  } = {},
): CimaProxyContext {
  const headers = new Headers()
  if (options.cookie) headers.set('Cookie', options.cookie)
  return {
    request: new Request(url, { method: options.method ?? 'GET', headers }),
    env: {
      OAUTH_COOKIE_SECRET: options.secret ?? SECRET,
      DECKS_DB: options.db,
    },
    fetcher: options.fetcher,
  }
}

describe('GET /api/pharma/cima/[[path]]', () => {
  it('returns 405 for non-GET requests', async () => {
    const cookie = await validCookie()
    const res = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamentos?nombre=tramadol', {
        method: 'POST',
        cookie,
      }),
    )
    expect(res.status).toBe(405)
  })

  it('returns 401 when Google session cookie is missing or invalid', async () => {
    const missing = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamentos?nombre=tramadol'),
    )
    expect(missing.status).toBe(401)

    const forged = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamentos?nombre=tramadol', {
        cookie: 'sindecon_auth=tampered.cookie',
      }),
    )
    expect(forged.status).toBe(401)
  })

  it('returns 400 for disallowed endpoints or invalid parameters (anti-SSRF)', async () => {
    const cookie = await validCookie()

    const badEndpoint = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/admin?nombre=test', { cookie }),
    )
    expect(badEndpoint.status).toBe(400)

    const emptyQuery = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamentos?nombre=%20%20', { cookie }),
    )
    expect(emptyQuery.status).toBe(400)

    const badNreg = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamento?nregistro=../etc/passwd', { cookie }),
    )
    expect(badNreg.status).toBe(400)
  })

  it('enforces D1 rate limiting when DECKS_DB is bound', async () => {
    const cookie = await validCookie()
    const res = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamentos?nombre=tramadol', {
        cookie,
        db: mockRateDb(61),
      }),
    )
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBeTruthy()
  })

  it('forwards allowlisted /medicamentos and /medicamento requests to cima.aemps.es cleanly', async () => {
    const cookie = await validCookie()
    const seenUrls: string[] = []
    const fetcher: typeof fetch = async (input) => {
      seenUrls.push(String(input))
      return new Response(JSON.stringify({ resultados: [{ nregistro: '80259' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const listRes = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamentos?nombre=Pregabalina%2075', {
        cookie,
        fetcher,
      }),
    )
    expect(listRes.status).toBe(200)
    expect(seenUrls[0]).toBe(
      'https://cima.aemps.es/cima/rest/medicamentos?nombre=Pregabalina%2075',
    )

    const detailRes = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamento?nregistro=80259', {
        cookie,
        fetcher,
      }),
    )
    expect(detailRes.status).toBe(200)
    expect(seenUrls[1]).toBe('https://cima.aemps.es/cima/rest/medicamento?nregistro=80259')
    expect(detailRes.headers.get('Cache-Control')).toContain('no-store')
  })

  it('returns 502 when upstream CIMA fails or rejects', async () => {
    const cookie = await validCookie()
    const failingFetch: typeof fetch = async () => {
      throw new Error('ECONNRESET')
    }

    const res = await handleCimaRequest(
      makeCtx('https://sindecon.app/api/pharma/cima/medicamentos?nombre=tramadol', {
        cookie,
        fetcher: failingFetch,
      }),
    )
    expect(res.status).toBe(502)
  })
})
