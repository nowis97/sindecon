import { describe, it, expect } from 'vitest'
import {
  SpecialApiError,
  fetchNextSpecialCase,
  fetchSpecialCatalog,
  submitSpecialAnswer,
} from './specialMcqsApi'

describe('specialMcqsApi client', () => {
  it('fetchSpecialCatalog envía credentials same-origin y cache no-store', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const mockFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(url)
      seenInit = init
      return new Response(
        JSON.stringify({
          areas: [],
          quota: {
            limit: 20,
            usedToday: 0,
            remainingToday: 20,
            dayKey: '2026-12-17',
            timeZone: 'America/Santiago',
          },
          turnstileRequired: false,
          hasTurnstilePass: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const res = await fetchSpecialCatalog(mockFetch)
    expect(seenUrl).toBe('/api/special-mcqs/catalog')
    expect(seenInit?.method).toBe('GET')
    expect(seenInit?.credentials).toBe('same-origin')
    expect(seenInit?.cache).toBe('no-store')
    expect(res.quota.limit).toBe(20)
  })

  it('envuelve errores 403/429 con código estructurado en SpecialApiError', async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'daily_quota_reached',
          quota: {
            limit: 20,
            usedToday: 20,
            remainingToday: 0,
            dayKey: '2026-12-17',
            timeZone: 'America/Santiago',
          },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch

    await expect(fetchNextSpecialCase({ subAreaId: 1 }, mockFetch)).rejects.toMatchObject({
      name: 'SpecialApiError',
      status: 429,
      code: 'daily_quota_reached',
      quota: {
        limit: 20,
        usedToday: 20,
        remainingToday: 0,
        dayKey: '2026-12-17',
        timeZone: 'America/Santiago',
      },
    } satisfies Partial<SpecialApiError>)
  })

  it('submitSpecialAnswer envía attemptToken y chosenOption por POST JSON', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const mockFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(url)
      seenInit = init
      return new Response(
        JSON.stringify({
          questionId: 10145,
          isCorrect: true,
          chosenOption: 'a',
          correctOption: 'a',
          explanationCorrect: 'Síntesis',
          optionExplanations: { a: '1', b: '2', c: '3', d: '4', e: '5' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const ans = await submitSpecialAnswer({ attemptToken: 'tok', chosenOption: 'a' }, mockFetch)
    expect(seenUrl).toBe('/api/special-mcqs/answer')
    expect(seenInit?.method).toBe('POST')
    expect(seenInit?.credentials).toBe('same-origin')
    expect(seenInit?.cache).toBe('no-store')
    expect(JSON.parse(String(seenInit?.body ?? ''))).toEqual({
      attemptToken: 'tok',
      chosenOption: 'a',
    })
    expect(ans.isCorrect).toBe(true)
  })

  it('rechaza respuesta HTML de SPA fallback con SpecialApiError invalid_response', async () => {
    const mockFetch = (async () =>
      new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })) as unknown as typeof fetch

    await expect(fetchSpecialCatalog(mockFetch)).rejects.toMatchObject({
      name: 'SpecialApiError',
      status: 200,
      code: 'invalid_response',
    } satisfies Partial<SpecialApiError>)
  })

  it('mapea mensajes amigables para 401 y 403 (special_access_denied y turnstile_required)', async () => {
    const makeFetch = (status: number, error: string) =>
      (async () =>
        new Response(JSON.stringify({ error }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })) as unknown as typeof fetch

    await expect(fetchSpecialCatalog(makeFetch(401, 'unauthorized'))).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
      message: expect.stringMatching(/sesión/i),
    })

    await expect(
      fetchSpecialCatalog(makeFetch(403, 'special_access_denied')),
    ).rejects.toMatchObject({
      status: 403,
      code: 'special_access_denied',
      message: expect.stringMatching(/habilitada/i),
    })

    await expect(
      fetchNextSpecialCase({ subAreaId: 2 }, makeFetch(403, 'turnstile_required')),
    ).rejects.toMatchObject({
      status: 403,
      code: 'turnstile_required',
      message: expect.stringMatching(/anti-bot/i),
    })

    await expect(
      submitSpecialAnswer({ attemptToken: 'expired', chosenOption: 'a' }, makeFetch(403, 'invalid_attempt_token')),
    ).rejects.toMatchObject({
      status: 403,
      code: 'invalid_attempt_token',
      message: expect.stringMatching(/expiró|inactividad/i),
    })
  })

  it('fetchNextSpecialCase reenvía reviewTodayOnly, turnstileToken y excludeIds', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const mockFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(url)
      seenInit = init
      return new Response(
        JSON.stringify({
          case: {
            id: 10145,
            area: 'Psiquiatría',
            subArea: 'Trastornos del ánimo',
            title: 'Caso 1',
            vignette: 'Texto',
            options: { a: 'A', b: 'B', c: 'C', d: 'D', e: 'E' },
            watermarkLabel: 'user@example.com · 2026-12-17',
            subareaProgress: { answered: 1, total: 10 },
          },
          attemptToken: 'signed.token',
          quota: {
            limit: 20,
            usedToday: 1,
            remainingToday: 19,
            dayKey: '2026-12-17',
            timeZone: 'America/Santiago',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const res = await fetchNextSpecialCase(
      {
        subAreaId: 7,
        excludeIds: [11, 22],
        turnstileToken: 'cf-turnstile-tok',
        reviewTodayOnly: true,
      },
      mockFetch,
    )

    expect(seenUrl).toBe('/api/special-mcqs/next')
    expect(seenInit?.method).toBe('POST')
    expect(seenInit?.credentials).toBe('same-origin')
    expect(seenInit?.cache).toBe('no-store')
    expect(JSON.parse(String(seenInit?.body ?? ''))).toEqual({
      subAreaId: 7,
      excludeIds: [11, 22],
      turnstileToken: 'cf-turnstile-tok',
      reviewTodayOnly: true,
    })
    expect(res.attemptToken).toBe('signed.token')
  })

  it('maneja respuestas non-ok sin JSON o con JSON inválido y propaga fallos de red', async () => {
    const empty502Fetch = (async () =>
      new Response('', { status: 502 })) as unknown as typeof fetch
    await expect(fetchSpecialCatalog(empty502Fetch)).rejects.toMatchObject({
      name: 'SpecialApiError',
      status: 502,
      code: 'invalid_response',
    })

    const brokenJsonFetch = (async () =>
      new Response('{not-json', {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch
    await expect(fetchSpecialCatalog(brokenJsonFetch)).rejects.toMatchObject({
      name: 'SpecialApiError',
      status: 500,
      code: 'invalid_response',
    })

    const jsonWithoutCodeFetch = (async () =>
      new Response(JSON.stringify({ detail: 'missing' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch
    await expect(fetchSpecialCatalog(jsonWithoutCodeFetch)).rejects.toMatchObject({
      name: 'SpecialApiError',
      status: 404,
      code: 'http_404',
    })

    const networkFailFetch = (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    await expect(fetchSpecialCatalog(networkFailFetch)).rejects.toThrow('Failed to fetch')
  })

  it('rechaza payloads 200 OK que no sean un objeto JSON plano (array, null o primitivo)', async () => {
    for (const payload of [[], null, 'ok', 42]) {
      const mockFetch = (async () =>
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as unknown as typeof fetch

      await expect(fetchSpecialCatalog(mockFetch)).rejects.toMatchObject({
        name: 'SpecialApiError',
        status: 200,
        code: 'invalid_response',
      } satisfies Partial<SpecialApiError>)
    }
  })
})
