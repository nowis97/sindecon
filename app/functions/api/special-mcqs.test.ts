import { describe, it, expect } from 'vitest'
import worker from '../../worker'
import { createAuthCookieHeader } from './auth/_session'
import type { DecksDb } from './decks'
import type { CfPagesContext } from './oauth/_shared'
import {
  createTurnstilePassCookie,
  decodeZeroWidthWatermark,
  deriveSpecialHmacSecret,
} from './special/_security'
import { DAILY_SPECIAL_QUOTA, onRequest, type SpecialMcqsEnv } from './special-mcqs'

const SECRET = 'cookie-secret-123'
const ALLOWED = 'doc@eunacom.cl'

interface McqRow {
  id: number
  area_id: number
  area: string
  sub_area_id: number
  sub_area: string
  question_title: string
  vignette: string
  options_json: string
  correct_option: string
  explanation_correct: string
  option_explanations_json: string
}

function makeSampleQuestions(count = 25): McqRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: 1000 + i,
    area_id: 1,
    area: 'Medicina interna',
    sub_area_id: i < 22 ? 1 : 2,
    sub_area: i < 22 ? 'Cardiología' : 'Endocrinología',
    question_title: `Caso clínico ${i}`,
    vignette: `Paciente de ${40 + i} años acude al CESFAM por cuadro clínico ${i}.`,
    options_json: JSON.stringify(['Opción A', 'Opción B', 'Opción C', 'Opción D', 'Opción E']),
    correct_option: 'c',
    explanation_correct: `Fundamento fisiopatológico del caso ${i}.`,
    option_explanations_json: JSON.stringify({
      a: 'Distractor A',
      b: 'Distractor B',
      c: 'Correcta C',
      d: 'Distractor D',
      e: 'Distractor E',
    }),
  }))
}

function createMockDb(questions: McqRow[]) {
  const attempts = new Map<
    string,
    {
      user_email: string
      question_id: number
      attempts_count: number
      last_chosen: string
      is_correct: number
      last_answered_at: string
    }
  >()
  const dailyViews = new Set<string>()
  const rateCounts = new Map<string, number>()

  const db = {
    prepare(sql: string) {
      const exec = (binds: unknown[]) => {
        const all = async <T = Record<string, unknown>>() => {
          if (sql.includes('FROM special_mcqs m') && sql.includes('GROUP BY')) {
            const email = String(binds[0] ?? '')
            const grouped = new Map<
              number,
              {
                area_id: number
                area: string
                sub_area_id: number
                sub_area: string
                total: number
                answered: number
                correct: number
              }
            >()
            for (const q of questions) {
              const prev = grouped.get(q.sub_area_id) ?? {
                area_id: q.area_id,
                area: q.area,
                sub_area_id: q.sub_area_id,
                sub_area: q.sub_area,
                total: 0,
                answered: 0,
                correct: 0,
              }
              prev.total += 1
              const att = attempts.get(`${email}:${q.id}`)
              if (att) {
                prev.answered += 1
                if (att.is_correct === 1) prev.correct += 1
              }
              grouped.set(q.sub_area_id, prev)
            }
            return { results: Array.from(grouped.values()) as unknown as T[] }
          }

          if (sql.includes('FROM special_mcqs m') && sql.includes('WHERE m.sub_area_id = ?')) {
            const [dayKey, emailViews, emailAtt, subAreaId] = binds as [string, string, string, number]
            const rows = questions
              .filter((q) => q.sub_area_id === Number(subAreaId))
              .map((q) => {
                const att = attempts.get(`${emailAtt}:${q.id}`)
                const viewedToday = dailyViews.has(`${dayKey}:${emailViews}:${q.id}`) ? 1 : 0
                return {
                  id: q.id,
                  area_id: q.area_id,
                  area: q.area,
                  sub_area_id: q.sub_area_id,
                  sub_area: q.sub_area,
                  question_title: q.question_title,
                  vignette: q.vignette,
                  options_json: q.options_json,
                  viewed_today: viewedToday,
                  answered: att ? 1 : 0,
                  is_correct: att?.is_correct ?? null,
                  last_answered_at: att?.last_answered_at ?? null,
                }
              })
            return { results: rows as unknown as T[] }
          }

          return { results: [] as T[] }
        }

        const first = async <T = Record<string, unknown>>() => {
          if (sql.includes('INTO rate_limits')) {
            const bucket = String(binds[0])
            const windowStart = String(binds[1] ?? '')
            const key = `${bucket}:${windowStart}`
            const count = (rateCounts.get(key) ?? 0) + 1
            rateCounts.set(key, count)
            return { count } as unknown as T
          }
          if (sql.includes('COUNT(*) AS cnt FROM special_daily_views')) {
            const [dayKey, email] = binds as [string, string]
            const prefix = `${dayKey}:${email}:`
            const cnt = Array.from(dailyViews).filter((k) => k.startsWith(prefix)).length
            return { cnt } as unknown as T
          }
          if (sql.includes('SELECT 1 AS ok FROM special_daily_views')) {
            const [dayKey, email, qid] = binds as [string, string, number]
            return (dailyViews.has(`${dayKey}:${email}:${qid}`) ? { ok: 1 } : null) as T | null
          }
          if (sql.includes('SELECT correct_option, explanation_correct, option_explanations_json')) {
            const qid = Number(binds[0])
            const q = questions.find((item) => item.id === qid) ?? null
            return q as unknown as T | null
          }
          return null
        }

        const run = async () => {
          if (sql.includes('INSERT OR IGNORE INTO special_daily_views')) {
            if (sql.includes('WHERE (SELECT COUNT(*) FROM special_daily_views')) {
              const [dayKey, email, qid, , countDayKey, countEmail, limit] = binds as [
                string,
                string,
                number,
                string,
                string,
                string,
                number,
              ]
              const prefix = `${countDayKey}:${countEmail}:`
              const cnt = Array.from(dailyViews).filter((k) => k.startsWith(prefix)).length
              if (cnt < Number(limit)) {
                dailyViews.add(`${dayKey}:${email}:${qid}`)
              }
            } else {
              const [dayKey, email, qid] = binds as [string, string, number]
              dailyViews.add(`${dayKey}:${email}:${qid}`)
            }
          } else if (sql.includes('INSERT INTO special_attempts')) {
            const [email, qid, chosen, isCorrect, firstAt, lastAt] = binds as [
              string,
              number,
              string,
              number,
              string,
              string,
            ]
            const key = `${email}:${qid}`
            const prev = attempts.get(key)
            attempts.set(key, {
              user_email: email,
              question_id: qid,
              attempts_count: (prev?.attempts_count ?? 0) + 1,
              last_chosen: chosen,
              is_correct: isCorrect,
              last_answered_at: lastAt || firstAt,
            })
          }
          return { success: true }
        }

        return { all, first, run }
      }

      return {
        bind: (...values: unknown[]) => exec(values),
        all: () => exec([]).all(),
        first: () => exec([]).first(),
      }
    },
  }

  return { db: db as unknown as DecksDb, dailyViews, attempts, rateCounts }
}

async function authCookie(email = ALLOWED): Promise<string> {
  const header = await createAuthCookieHeader(
    { sub: 'u1', email, name: 'Dr. Test', method: 'google' },
    SECRET,
    'https://app.test/api/auth/session',
  )
  return header.split(';')[0]!
}

function makeCtx(
  url: string,
  opts: {
    method?: string
    origin?: string | null
    cookie?: string
    body?: unknown
    rawBody?: string
    db?: DecksDb
    allowlist?: string
    cookieSecret?: string
    specialTokenSecret?: string
    turnstileSecret?: string
  } = {},
): CfPagesContext {
  const headers: Record<string, string> = {}
  if (opts.origin !== null) {
    headers.Origin = opts.origin ?? 'https://app.test'
  }
  if (opts.cookie) headers.cookie = opts.cookie
  if (opts.body !== undefined || opts.rawBody !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const bodyInit =
    opts.rawBody !== undefined
      ? opts.rawBody
      : opts.body !== undefined
        ? JSON.stringify(opts.body)
        : undefined
  return {
    request: new Request(`https://app.test${url}`, {
      method: opts.method ?? 'GET',
      headers,
      body: bodyInit,
    }),
    env: {
      DECKS_DB: opts.db,
      OAUTH_COOKIE_SECRET: 'cookieSecret' in opts ? opts.cookieSecret : SECRET,
      SPECIAL_ALLOWED_EMAILS: opts.allowlist,
      SPECIAL_TOKEN_SECRET: opts.specialTokenSecret,
      TURNSTILE_SECRET_KEY: opts.turnstileSecret,
    } as SpecialMcqsEnv as CfPagesContext['env'],
  } as CfPagesContext
}

describe('API protegida /api/special-mcqs/*', () => {
  it('devuelve 503 sin D1 y 500 server_not_configured si falta OAUTH_COOKIE_SECRET incluso con SPECIAL_TOKEN_SECRET', async () => {
    const { db } = createMockDb(makeSampleQuestions(5))
    const cookie = await authCookie()

    const r503 = await onRequest(makeCtx('/api/special-mcqs/catalog', { cookie, allowlist: ALLOWED }))
    expect(r503.status).toBe(503)
    expect(r503.headers.get('Cache-Control')).toBe('no-store, private')

    const r500 = await onRequest(
      makeCtx('/api/special-mcqs/catalog', {
        db,
        cookie,
        allowlist: ALLOWED,
        cookieSecret: '   ',
        specialTokenSecret: 'explicit-secret',
      }),
    )
    expect(r500.status).toBe(500)
    expect(((await r500.json()) as { error: string }).error).toBe('server_not_configured')
    expect(r500.headers.get('Cache-Control')).toBe('no-store, private')
  })

  it('rechaza 401 sin sesión y 403 si allowlist vacía o correo no autorizado', async () => {
    const { db } = createMockDb(makeSampleQuestions(5))
    const r401 = await onRequest(makeCtx('/api/special-mcqs/catalog', { db, allowlist: ALLOWED }))
    expect(r401.status).toBe(401)
    expect(r401.headers.get('Cache-Control')).toBe('no-store, private')

    const badCookie = await authCookie('intruder@test.cl')
    const r403 = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie: badCookie, allowlist: ALLOWED }),
    )
    expect(r403.status).toBe(403)
    expect(r403.headers.get('Cache-Control')).toBe('no-store, private')

    const okCookie = await authCookie(ALLOWED)
    const rEmpty = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie: okCookie, allowlist: '' }),
    )
    expect(rEmpty.status).toBe(403)

    const rMissing = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie: okCookie }),
    )
    expect(rMissing.status).toBe(403)

    // Con SPECIAL_ALLOWED_EMAILS="*" cualquier usuario logueado accede, pero sin sesión sigue siendo 401
    const rWildcardAnon = await onRequest(makeCtx('/api/special-mcqs/catalog', { db, allowlist: '*' }))
    expect(rWildcardAnon.status).toBe(401)
    const rWildcardAuth = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie: badCookie, allowlist: '*' }),
    )
    expect(rWildcardAuth.status).toBe(200)
  })

  it('GET /catalog entrega conteo por área/subárea y cuota sin filtrar preguntas ni claves', async () => {
    const { db } = createMockDb(makeSampleQuestions(25))
    const cookie = await authCookie()
    const res = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie, allowlist: ALLOWED }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store, private')
    expect(res.headers.get('Vary')).toBe('Cookie')
    const data = (await res.json()) as {
      areas: Array<{ area: string; subareas: Array<{ subAreaId: number; total: number }> }>
      quota: { limit: number; remainingToday: number }
      turnstileRequired: boolean
      hasTurnstilePass: boolean
    }
    expect(data.quota.limit).toBe(DAILY_SPECIAL_QUOTA)
    expect(data.quota.remainingToday).toBe(20)
    expect(data.turnstileRequired).toBe(false)
    expect(data.hasTurnstilePass).toBe(true)
    expect(data.areas[0]?.subareas.map((s) => s.total)).toEqual([22, 3])
    const serialized = JSON.stringify(data)
    expect(serialized).not.toContain('CESFAM')
    expect(serialized).not.toContain('correct_option')
    expect(serialized).not.toContain('correctOption')
    expect(serialized).not.toContain('explanation')
  })

  it('POST /next entrega 1 caso con watermark sin clave y POST /answer valida HMAC y guarda intento', async () => {
    const { db, attempts } = createMockDb(makeSampleQuestions(5))
    const cookie = await authCookie()
    const nextRes = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1 },
      }),
    )
    expect(nextRes.status).toBe(200)
    expect(nextRes.headers.get('Cache-Control')).toBe('no-store, private')
    const nextJson = (await nextRes.json()) as {
      case: { id: number; vignette: string; options: Record<string, string>; watermarkLabel: string }
      attemptToken: string
      quota: { usedToday: number; remainingToday: number }
    }
    expect(nextJson.quota.usedToday).toBe(1)
    expect(nextJson.quota.remainingToday).toBe(19)
    expect(Object.keys(nextJson.case.options)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(decodeZeroWidthWatermark(nextJson.case.vignette)).toContain(ALLOWED)
    const nextSerialized = JSON.stringify(nextJson)
    expect(nextSerialized).not.toContain('correctOption')
    expect(nextSerialized).not.toContain('correct_option')
    expect(nextSerialized).not.toContain('explanationCorrect')
    expect(nextSerialized).not.toContain('optionExplanations')

    // Token de otro usuario falla 403
    const otherCookie = await authCookie('otro@eunacom.cl')
    const crossRes = await onRequest(
      makeCtx('/api/special-mcqs/answer', {
        method: 'POST',
        cookie: otherCookie,
        db,
        allowlist: `${ALLOWED}, otro@eunacom.cl`,
        body: { attemptToken: nextJson.attemptToken, chosenOption: 'c' },
      }),
    )
    expect(crossRes.status).toBe(403)
    expect(((await crossRes.json()) as { error: string }).error).toBe('invalid_attempt_token')

    // Usuario dueño responde y recibe clave + explicaciones con watermark
    const ansRes = await onRequest(
      makeCtx('/api/special-mcqs/answer', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { attemptToken: nextJson.attemptToken, chosenOption: 'c' },
      }),
    )
    expect(ansRes.status).toBe(200)
    expect(ansRes.headers.get('Cache-Control')).toBe('no-store, private')
    const ansJson = (await ansRes.json()) as {
      isCorrect: boolean
      correctOption: string
      explanationCorrect: string
      optionExplanations: Record<string, string>
    }
    expect(ansJson.isCorrect).toBe(true)
    expect(ansJson.correctOption).toBe('c')
    expect(decodeZeroWidthWatermark(ansJson.explanationCorrect)).toContain(ALLOWED)
    expect(Object.keys(ansJson.optionExplanations)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(attempts.size).toBe(1)
  })

  it('aplica cuota diaria de 20 casos nuevos, 429 al excederla y cicla casos de hoy con reviewTodayOnly aun si excludeIds cubre todos los de hoy', async () => {
    // Subárea 1 tiene 22 casos: al ver 20 hoy quedan 2 no vistos hoy (1020, 1021)
    const { db } = createMockDb(makeSampleQuestions(25))
    const cookie = await authCookie()
    const seen: number[] = []
    for (let i = 0; i < 20; i += 1) {
      const r = await onRequest(
        makeCtx('/api/special-mcqs/next', {
          method: 'POST',
          cookie,
          db,
          allowlist: ALLOWED,
          body: { subAreaId: 1, excludeIds: seen },
        }),
      )
      expect(r.status).toBe(200)
      const body = (await r.json()) as { case: { id: number } }
      seen.push(body.case.id)
    }
    expect(seen).toHaveLength(20)

    // Caso 21 nuevo en otra subárea devuelve 429 daily_quota_reached
    const over = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 2 },
      }),
    )
    expect(over.status).toBe(429)
    expect(((await over.json()) as { error: string }).error).toBe('daily_quota_reached')

    // Re-revisar en subárea 1 con reviewTodayOnly pasando TODOS los 20 vistos en excludeIds
    // (pese a existir 2 no vistos hoy en subárea 1) hace fallback a todayAll y cicla sin fallar
    const replayAllExcluded = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1, reviewTodayOnly: true, excludeIds: seen },
      }),
    )
    expect(replayAllExcluded.status).toBe(200)
    const replayJson = (await replayAllExcluded.json()) as {
      case: { id: number }
      quota: { usedToday: number; remainingToday: number }
    }
    expect(seen).toContain(replayJson.case.id)
    expect(replayJson.case.id).toBe(seen[0])
    expect(replayJson.quota.usedToday).toBe(20)
    expect(replayJson.quota.remainingToday).toBe(0)

    // En la siguiente iteración con seen[0] re-agregado al final, cicla al siguiente (seen[1])
    const replayNext = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1, reviewTodayOnly: true, excludeIds: [...seen, seen[0]] },
      }),
    )
    expect(replayNext.status).toBe(200)
    expect(((await replayNext.json()) as { case: { id: number } }).case.id).toBe(seen[1])

    // Si excluye solo 19 de los 20 vistos hoy, prefiere el único visto hoy no excluido
    const replayPartial = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1, reviewTodayOnly: true, excludeIds: seen.slice(0, 19) },
      }),
    )
    expect(replayPartial.status).toBe(200)
    expect(((await replayPartial.json()) as { case: { id: number } }).case.id).toBe(seen[19])

    // Subárea 2 sin casos vistos hoy devuelve 404 no_today_cases_in_subarea
    const noToday = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 2, reviewTodayOnly: true },
      }),
    )
    expect(noToday.status).toBe(404)
    expect(((await noToday.json()) as { error: string }).error).toBe('no_today_cases_in_subarea')
  })

  it('prioriza sin responder -> incorrectas -> correctas en POST /next', async () => {
    const questions = makeSampleQuestions(3)
    const { db, attempts } = createMockDb(questions)
    const cookie = await authCookie()

    // 1000 correcta, 1001 incorrecta, 1002 sin responder
    attempts.set(`${ALLOWED}:1000`, {
      user_email: ALLOWED,
      question_id: 1000,
      attempts_count: 1,
      last_chosen: 'c',
      is_correct: 1,
      last_answered_at: '2026-12-17T10:00:00Z',
    })
    attempts.set(`${ALLOWED}:1001`, {
      user_email: ALLOWED,
      question_id: 1001,
      attempts_count: 1,
      last_chosen: 'a',
      is_correct: 0,
      last_answered_at: '2026-12-17T10:05:00Z',
    })

    const r1 = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1 },
      }),
    )
    expect(((await r1.json()) as { case: { id: number } }).case.id).toBe(1002)

    const r2 = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1, excludeIds: [1002] },
      }),
    )
    expect(((await r2.json()) as { case: { id: number } }).case.id).toBe(1001)

    const r3 = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1, excludeIds: [1002, 1001] },
      }),
    )
    expect(((await r3.json()) as { case: { id: number } }).case.id).toBe(1000)
  })

  it('exige Turnstile solo cuando TURNSTILE_SECRET_KEY está configurada y emite cookie de pase', async () => {
    const { db } = createMockDb(makeSampleQuestions(5))
    const cookie = await authCookie()

    // Sin token ni cookie de pase -> 403 turnstile_required
    const blocked = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 1 },
      }),
    )
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as { error: string }).error).toBe('turnstile_required')

    // Con token Turnstile válido -> 200 y Set-Cookie de pase + Cache-Control no-store
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ success: true }), { status: 200 })) as unknown as typeof fetch
    const unlocked = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 1, turnstileToken: 'ok-token' },
      }),
      { fetchFn: fakeFetch },
    )
    expect(unlocked.status).toBe(200)
    expect(unlocked.headers.get('Cache-Control')).toBe('no-store, private')
    const setPass = unlocked.headers.get('Set-Cookie') ?? ''
    expect(setPass).toContain('sindecon_special_ts=')

    // Con cookie de pase previa ya no pide nuevo token
    const tsCookie = await createTurnstilePassCookie(
      ALLOWED,
      deriveSpecialHmacSecret({ OAUTH_COOKIE_SECRET: SECRET }),
      'https://app.test/api/special-mcqs/next',
    )
    const withPass = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie: `${cookie}; ${tsCookie.split(';')[0]}`,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 1 },
      }),
    )
    expect(withPass.status).toBe(200)

    // Si Turnstile se verifica y luego sale 404 (subárea inexistente / sin casos hoy), conserva Set-Cookie
    const notFoundAfterTs = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 999, turnstileToken: 'ok-token' },
      }),
      { fetchFn: fakeFetch },
    )
    expect(notFoundAfterTs.status).toBe(404)
    expect(notFoundAfterTs.headers.get('Set-Cookie') ?? '').toContain('sindecon_special_ts=')

    const noTodayAfterTs = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 2, reviewTodayOnly: true, turnstileToken: 'ok-token' },
      }),
      { fetchFn: fakeFetch },
    )
    expect(noTodayAfterTs.status).toBe(404)
    expect(noTodayAfterTs.headers.get('Set-Cookie') ?? '').toContain('sindecon_special_ts=')

    // Si Turnstile se verifica cuando la cuota diaria ya está llena (429), conserva Set-Cookie
    const quotaDb = createMockDb(makeSampleQuestions(25))
    for (let i = 0; i < DAILY_SPECIAL_QUOTA; i += 1) {
      await onRequest(
        makeCtx('/api/special-mcqs/next', {
          method: 'POST',
          cookie,
          db: quotaDb.db,
          allowlist: ALLOWED,
          body: { subAreaId: 1, excludeIds: Array.from({ length: i }, (_, j) => 1000 + j) },
        }),
      )
    }
    const quota429AfterTs = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db: quotaDb.db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 2, turnstileToken: 'ok-token' },
      }),
      { fetchFn: fakeFetch },
    )
    expect(quota429AfterTs.status).toBe(429)
    expect(((await quota429AfterTs.json()) as { error: string }).error).toBe('daily_quota_reached')
    expect(quota429AfterTs.headers.get('Set-Cookie') ?? '').toContain('sindecon_special_ts=')
  })

  it('enforce atomicidad de cuota ante ráfaga concurrente (25 POST /next paralelos -> 20 OK, 5 429)', async () => {
    const questions = Array.from({ length: 25 }, (_, i) => ({
      id: 2000 + i,
      area_id: 1,
      area: 'Medicina interna',
      sub_area_id: 1,
      sub_area: 'Cardiología',
      question_title: `Caso concurrente ${i}`,
      vignette: `Paciente ${i} con cuadro clínico.`,
      options_json: JSON.stringify(['A', 'B', 'C', 'D', 'E']),
      correct_option: 'a',
      explanation_correct: `Explicación ${i}`,
      option_explanations_json: JSON.stringify({ a: '1', b: '2', c: '3', d: '4', e: '5' }),
    }))
    const { db: baseDb, dailyViews } = createMockDb(questions)
    const cookie = await authCookie()
    const allIds = questions.map((q) => q.id)

    // Barrera que alinea las 25 lecturas de candidatos para forzar la ventana TOCTOU real
    let arrived = 0
    let releaseBarrier!: () => void
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })
    const syncDb: DecksDb = {
      prepare(sql: string) {
        const stmt = baseDb.prepare(sql)
        if (!sql.includes('WHERE m.sub_area_id = ?')) return stmt
        return {
          bind: (...values: unknown[]) => {
            const bound = stmt.bind(...values)
            return {
              ...bound,
              all: async <T = Record<string, unknown>>() => {
                const res = await bound.all<T>()
                arrived += 1
                if (arrived === 25) releaseBarrier()
                await barrier
                return res
              },
            }
          },
          all: stmt.all,
        }
      },
    }

    const responses = await Promise.all(
      allIds.map((targetId) =>
        onRequest(
          makeCtx('/api/special-mcqs/next', {
            method: 'POST',
            cookie,
            db: syncDb,
            allowlist: ALLOWED,
            body: {
              subAreaId: 1,
              excludeIds: allIds.filter((id) => id !== targetId),
            },
          }),
        ),
      ),
    )

    const statuses = responses.map((r) => r.status)
    const okCount = statuses.filter((s) => s === 200).length
    const rate429 = responses.filter((r) => r.status === 429)
    expect(okCount).toBe(20)
    expect(rate429).toHaveLength(5)
    expect(dailyViews.size).toBe(20)
    for (const res of rate429) {
      const payload = (await res.json()) as { error: string }
      expect(payload.error).toBe('daily_quota_reached')
    }
  })

  it('valida métodos HTTP, CSRF Origin, payloads JSON, rate limit y rutas desconocidas', async () => {
    const { db, rateCounts } = createMockDb(makeSampleQuestions(5))
    const cookie = await authCookie()

    const badCatalogMethod = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { method: 'POST', cookie, db, allowlist: ALLOWED }),
    )
    expect(badCatalogMethod.status).toBe(405)
    expect(badCatalogMethod.headers.get('Allow')).toBe('GET')

    const badNextMethod = await onRequest(
      makeCtx('/api/special-mcqs/next', { method: 'GET', cookie, db, allowlist: ALLOWED }),
    )
    expect(badNextMethod.status).toBe(405)

    const crossOrigin = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        origin: 'https://evil.example',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1 },
      }),
    )
    expect(crossOrigin.status).toBe(403)
    expect(((await crossOrigin.json()) as { error: string }).error).toBe('forbidden_origin')

    const badJson = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        rawBody: '{bad',
      }),
    )
    expect(badJson.status).toBe(400)

    const badSubArea = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 0 },
      }),
    )
    expect(badSubArea.status).toBe(400)

    const badOption = await onRequest(
      makeCtx('/api/special-mcqs/answer', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { attemptToken: 'x.y', chosenOption: 'z' },
      }),
    )
    expect(badOption.status).toBe(400)

    const unknownAction = await onRequest(
      makeCtx('/api/special-mcqs/unknown', { cookie, db, allowlist: ALLOWED }),
    )
    expect(unknownAction.status).toBe(404)

    // Rate limit (> 60 en la misma ventana)
    const nowMs = 1_700_000_015_000
    const windowStart = Math.floor(nowMs / 1000 / 60) * 60
    rateCounts.set(`special:m:${ALLOWED}:${windowStart}`, 60)
    const limited = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { cookie, db, allowlist: ALLOWED }),
      { nowMs: () => nowMs },
    )
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBeTruthy()
    expect(limited.headers.get('Cache-Control')).toBe('no-store, private')
  })

  it('enruta /api/special-mcqs/* desde worker.ts', async () => {
    const { db } = createMockDb(makeSampleQuestions(5))
    const cookie = await authCookie()

    const catalogRes = await worker.fetch(
      new Request('https://app.test/api/special-mcqs/catalog', {
        method: 'GET',
        headers: { cookie },
      }),
      {
        DECKS_DB: db,
        OAUTH_COOKIE_SECRET: SECRET,
        SPECIAL_ALLOWED_EMAILS: ALLOWED,
      },
    )
    expect(catalogRes.status).toBe(200)
    expect(catalogRes.headers.get('Cache-Control')).toBe('no-store, private')

    const nextRes = await worker.fetch(
      new Request('https://app.test/api/special-mcqs/next', {
        method: 'POST',
        headers: {
          cookie,
          Origin: 'https://app.test',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ subAreaId: 1 }),
      }),
      {
        DECKS_DB: db,
        OAUTH_COOKIE_SECRET: SECRET,
        SPECIAL_ALLOWED_EMAILS: ALLOWED,
      },
    )
    expect(nextRes.status).toBe(200)
  })

  it('devuelve 500 corrupt_question_data si options_json u option_explanations_json están corruptos en D1 sin consumir cuota ni registrar intento', async () => {
    const badOptionsQ = makeSampleQuestions(1)[0]!
    badOptionsQ.options_json = '{corrupt-json'
    const badNextDb = createMockDb([badOptionsQ])
    const cookie = await authCookie()

    const badNextRes = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db: badNextDb.db,
        allowlist: ALLOWED,
        body: { subAreaId: 1 },
      }),
    )
    expect(badNextRes.status).toBe(500)
    expect(((await badNextRes.json()) as { error: string }).error).toBe('corrupt_question_data')
    expect(badNextDb.dailyViews.size).toBe(0)

    const badExpQ = makeSampleQuestions(1)[0]!
    badExpQ.option_explanations_json = '{corrupt-explanations'
    const badAnsDb = createMockDb([badExpQ])
    const okNext = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db: badAnsDb.db,
        allowlist: ALLOWED,
        body: { subAreaId: 1 },
      }),
    )
    expect(okNext.status).toBe(200)
    const { attemptToken } = (await okNext.json()) as { attemptToken: string }

    const badAnsRes = await onRequest(
      makeCtx('/api/special-mcqs/answer', {
        method: 'POST',
        cookie,
        db: badAnsDb.db,
        allowlist: ALLOWED,
        body: { attemptToken, chosenOption: 'c' },
      }),
    )
    expect(badAnsRes.status).toBe(500)
    expect(((await badAnsRes.json()) as { error: string }).error).toBe('corrupt_question_data')
    expect(badAnsDb.attempts.size).toBe(0)
  })

  it('filtra excludeIds positivos y respeta hasta 100 IDs excluidos (MAX_SESSION_EXCLUDE_IDS)', async () => {
    const questions = makeSampleQuestions(101).map((q, idx) => ({
      ...q,
      id: 3000 + idx,
      sub_area_id: 1,
      sub_area: 'Cardiología',
    }))
    const { db } = createMockDb(questions)
    const cookie = await authCookie()

    // Excluye los primeros 100 (3000..3099) + valores inválidos (-1, 0, 1.5, 'x') -> debe elegir 3100
    const excludeIds = [
      -1,
      0,
      1.5,
      'x',
      ...questions.slice(0, 100).map((q) => q.id),
    ] as unknown as number[]

    const res = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1, excludeIds },
      }),
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { case: { id: number } }).case.id).toBe(3100)
  })
})
