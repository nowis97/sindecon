import { readAuthSessionCookie } from './auth/_session'
import type { DecksDb } from './decks'
import {
  jsonResponse,
  validateSameOriginPost,
  type CfPagesContext,
  type OAuthEnv,
} from './oauth/_shared'
import {
  createTurnstilePassCookie,
  deriveSpecialHmacSecret,
  embedZeroWidthWatermark,
  getChileDayKey,
  hasValidTurnstilePassCookie,
  isEmailAllowed,
  normalizeEmail,
  signAttemptToken,
  verifyAttemptToken,
  verifyTurnstileToken,
} from './special/_security'

export const DAILY_SPECIAL_QUOTA = 20
const MAX_SESSION_EXCLUDE_IDS = 100
const MINUTE_LIMIT = 60
const ATTEMPT_TTL_MS = 30 * 60 * 1000
const LETTERS = ['a', 'b', 'c', 'd', 'e'] as const

type Letter = (typeof LETTERS)[number]

export interface SpecialMcqsEnv extends OAuthEnv {
  DECKS_DB?: DecksDb
  SPECIAL_ALLOWED_EMAILS?: string
  SPECIAL_TOKEN_SECRET?: string
  TURNSTILE_SECRET_KEY?: string
}

interface SpecialCatalogRow {
  area_id: number
  area: string
  sub_area_id: number
  sub_area: string
  total: number
  answered: number
  correct: number
}

interface CandidateRow {
  id: number
  area_id: number
  area: string
  sub_area_id: number
  sub_area: string
  question_title: string
  vignette: string
  options_json: string
  viewed_today: number
  answered: number
  is_correct: number | null
  last_answered_at: string | null
}

type DbRunHandle = {
  bind(...values: unknown[]): {
    run?: () => Promise<unknown>
    first<T = Record<string, unknown>>(): Promise<T | null>
    all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  }
}

async function execWrite(db: DecksDb, sql: string, ...values: unknown[]): Promise<void> {
  const stmt = (db as unknown as { prepare(s: string): DbRunHandle }).prepare(sql).bind(...values)
  if (typeof stmt.run === 'function') {
    await stmt.run()
  } else {
    await stmt.first()
  }
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

async function bumpMinuteLimit(db: DecksDb, email: string, nowMs: number): Promise<number | null> {
  const windowStart = Math.floor(nowMs / 1000 / 60) * 60
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start
                      THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(`special:m:${email}`, windowStart)
    .first<{ count: number }>()
  if ((row?.count ?? 1) > MINUTE_LIMIT) {
    return 60 - (Math.floor(nowMs / 1000) % 60)
  }
  return null
}

async function getUsedToday(db: DecksDb, dayKey: string, email: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM special_daily_views WHERE day_key = ? AND user_email = ?')
    .bind(dayKey, email)
    .first<{ cnt: number }>()
  return Number(row?.cnt ?? 0)
}

function buildQuota(usedToday: number, dayKey: string) {
  return {
    limit: DAILY_SPECIAL_QUOTA,
    usedToday,
    remainingToday: Math.max(0, DAILY_SPECIAL_QUOTA - usedToday),
    dayKey,
    timeZone: 'America/Santiago',
  }
}

function toOptionMap(optionsJson: string): Record<Letter, string> | null {
  try {
    const parsed: unknown = JSON.parse(optionsJson)
    if (!Array.isArray(parsed)) return null
    return {
      a: typeof parsed[0] === 'string' ? parsed[0] : '',
      b: typeof parsed[1] === 'string' ? parsed[1] : '',
      c: typeof parsed[2] === 'string' ? parsed[2] : '',
      d: typeof parsed[3] === 'string' ? parsed[3] : '',
      e: typeof parsed[4] === 'string' ? parsed[4] : '',
    }
  } catch {
    return null
  }
}

function toOptionExplanationsMap(explanationsJson: string): Record<Letter, string> | null {
  try {
    const parsed: unknown = JSON.parse(explanationsJson)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<Letter, string>
  } catch {
    return null
  }
}

/** Handler principal de la API protegida 1-a-1 `/api/special-mcqs/*`. */
export async function onRequest(
  context: CfPagesContext,
  deps: { fetchFn?: typeof fetch; nowMs?: () => number } = {},
): Promise<Response> {
  const env = context.env as SpecialMcqsEnv
  const nowMs = (deps.nowMs ?? Date.now)()

  const db = env.DECKS_DB
  if (!db) return jsonResponse({ error: 'decks_not_configured' }, 503)

  const cookieSecret = env.OAUTH_COOKIE_SECRET?.trim()
  if (!cookieSecret) return jsonResponse({ error: 'server_not_configured' }, 500)

  const session = await readAuthSessionCookie(context.request, cookieSecret)
  if (!session) return jsonResponse({ error: 'unauthorized' }, 401)

  const email = normalizeEmail(session.user.email)
  if (!isEmailAllowed(email, env.SPECIAL_ALLOWED_EMAILS)) {
    return jsonResponse({ error: 'special_access_denied' }, 403)
  }

  const hmacSecret = deriveSpecialHmacSecret(env).trim()
  if (!hmacSecret) return jsonResponse({ error: 'server_not_configured' }, 500)

  const retryAfter = await bumpMinuteLimit(db, email, nowMs)
  if (retryAfter !== null) {
    return jsonResponse({ error: 'rate_limited', retry_after: retryAfter }, 429, {
      'Retry-After': String(retryAfter),
    })
  }

  const { pathname } = new URL(context.request.url)
  const action = pathname.replace(/^\/api\/special-mcqs\/?/, '')

  if (action === 'catalog') {
    if (context.request.method !== 'GET') {
      return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
    }
    return handleCatalog(db, context.request, env, hmacSecret, email, nowMs)
  }

  if (action === 'next' || action === 'answer') {
    const postErr = validateSameOriginPost(context.request)
    if (postErr) return postErr
    if (action === 'next') {
      return handleNext(db, context.request, env, hmacSecret, email, nowMs, deps.fetchFn)
    }
    return handleAnswer(db, context.request, hmacSecret, email, nowMs)
  }

  return jsonResponse({ error: 'not_found' }, 404)
}

async function handleCatalog(
  db: DecksDb,
  request: Request,
  env: SpecialMcqsEnv,
  hmacSecret: string,
  email: string,
  nowMs: number,
): Promise<Response> {
  const dayKey = getChileDayKey(nowMs)
  const [rowsRes, usedToday] = await Promise.all([
    db
      .prepare(
        `SELECT m.area_id, m.area, m.sub_area_id, m.sub_area,
                COUNT(*) AS total,
                SUM(CASE WHEN a.question_id IS NOT NULL THEN 1 ELSE 0 END) AS answered,
                SUM(CASE WHEN a.is_correct = 1 THEN 1 ELSE 0 END) AS correct
           FROM special_mcqs m
           LEFT JOIN special_attempts a
             ON a.question_id = m.id AND a.user_email = ?
          GROUP BY m.area_id, m.area, m.sub_area_id, m.sub_area
          ORDER BY m.area_id, m.sub_area_id`,
      )
      .bind(email)
      .all<SpecialCatalogRow>(),
    getUsedToday(db, dayKey, email),
  ])

  const byArea = new Map<
    number,
    {
      areaId: number
      area: string
      subareas: Array<{
        subAreaId: number
        subArea: string
        total: number
        answered: number
        correct: number
      }>
    }
  >()
  for (const row of rowsRes.results) {
    const group = byArea.get(row.area_id) ?? {
      areaId: row.area_id,
      area: row.area,
      subareas: [],
    }
    group.subareas.push({
      subAreaId: Number(row.sub_area_id),
      subArea: row.sub_area,
      total: Number(row.total),
      answered: Number(row.answered ?? 0),
      correct: Number(row.correct ?? 0),
    })
    byArea.set(row.area_id, group)
  }

  const turnstileRequired = Boolean(env.TURNSTILE_SECRET_KEY?.trim())
  const hasTurnstilePass = turnstileRequired
    ? await hasValidTurnstilePassCookie(request, hmacSecret, email, nowMs)
    : true

  return jsonResponse({
    areas: Array.from(byArea.values()),
    quota: buildQuota(usedToday, dayKey),
    turnstileRequired,
    hasTurnstilePass,
  })
}

async function handleNext(
  db: DecksDb,
  request: Request,
  env: SpecialMcqsEnv,
  hmacSecret: string,
  email: string,
  nowMs: number,
  fetchFn?: typeof fetch,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (!body) {
    return jsonResponse({ error: 'invalid_json' }, 400)
  }

  const subAreaId = typeof body.subAreaId === 'number' ? body.subAreaId : Number.NaN
  if (!Number.isInteger(subAreaId) || subAreaId <= 0) {
    return jsonResponse({ error: 'invalid_subarea' }, 400)
  }

  let newTurnstileCookie: string | null = null
  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim()
  if (turnstileSecret) {
    const hasPass = await hasValidTurnstilePassCookie(request, hmacSecret, email, nowMs)
    if (!hasPass) {
      const token = typeof body.turnstileToken === 'string' ? body.turnstileToken : ''
      const ip = request.headers.get('CF-Connecting-IP')
      const ok = await verifyTurnstileToken(token, turnstileSecret, ip, fetchFn)
      if (!ok) {
        return jsonResponse({ error: 'turnstile_required' }, 403)
      }
      newTurnstileCookie = await createTurnstilePassCookie(email, hmacSecret, request.url, nowMs)
    }
  }

  const reply = (data: unknown, status = 200) =>
    jsonResponse(
      data,
      status,
      newTurnstileCookie ? { 'Set-Cookie': newTurnstileCookie } : undefined,
    )

  const dayKey = getChileDayKey(nowMs)
  const usedToday = await getUsedToday(db, dayKey, email)
  const reviewTodayOnly = body.reviewTodayOnly === true
  const excludeList = Array.isArray(body.excludeIds)
    ? body.excludeIds
        .filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0)
        .slice(-MAX_SESSION_EXCLUDE_IDS)
    : []
  const excludeSet = new Set(excludeList)

  const candidatesRes = await db
    .prepare(
      `SELECT m.id, m.area_id, m.area, m.sub_area_id, m.sub_area, m.question_title,
              m.vignette, m.options_json,
              CASE WHEN v.question_id IS NOT NULL THEN 1 ELSE 0 END AS viewed_today,
              CASE WHEN a.question_id IS NOT NULL THEN 1 ELSE 0 END AS answered,
              a.is_correct,
              a.last_answered_at
         FROM special_mcqs m
         LEFT JOIN special_daily_views v
           ON v.question_id = m.id AND v.day_key = ? AND v.user_email = ?
         LEFT JOIN special_attempts a
           ON a.question_id = m.id AND a.user_email = ?
        WHERE m.sub_area_id = ?
        ORDER BY m.id`,
    )
    .bind(dayKey, email, email, subAreaId)
    .all<CandidateRow>()

  const allInSubarea = candidatesRes.results
  if (allInSubarea.length === 0) {
    return reply({ error: 'subarea_not_found' }, 404)
  }

  let chosen: CandidateRow | undefined
  if (reviewTodayOnly) {
    const todayAll = allInSubarea.filter((c) => c.viewed_today === 1)
    if (todayAll.length === 0) {
      return reply(
        { error: 'no_today_cases_in_subarea', quota: buildQuota(usedToday, dayKey) },
        404,
      )
    }
    const todayUnseen = todayAll.filter((c) => !excludeSet.has(c.id))
    if (todayUnseen.length > 0) {
      chosen = todayUnseen[0]
    } else {
      // Fallback LRU sobre todayAll cuando excludeSet ya cubre todos los vistos hoy
      chosen = [...todayAll].sort(
        (x, y) => excludeList.lastIndexOf(x.id) - excludeList.lastIndexOf(y.id),
      )[0]
    }
  } else if (usedToday >= DAILY_SPECIAL_QUOTA) {
    return reply({ error: 'daily_quota_reached', quota: buildQuota(usedToday, dayKey) }, 429)
  } else {
    const freshOrReplay = allInSubarea.filter((c) => !excludeSet.has(c.id))
    const poolBase = freshOrReplay.length > 0 ? freshOrReplay : allInSubarea
    const ranked = [...poolBase].sort((x, y) => {
      const rank = (r: CandidateRow) => (r.answered === 0 ? 0 : r.is_correct === 0 ? 1 : 2)
      const diff = rank(x) - rank(y)
      if (diff !== 0) return diff
      if (x.last_answered_at && y.last_answered_at && x.last_answered_at !== y.last_answered_at) {
        return x.last_answered_at.localeCompare(y.last_answered_at)
      }
      return x.id - y.id
    })
    chosen = ranked[0]
  }

  if (!chosen) {
    return reply({ error: 'not_found' }, 404)
  }

  const options = toOptionMap(chosen.options_json)
  if (!options) {
    return reply({ error: 'corrupt_question_data' }, 500)
  }

  let updatedUsed = usedToday
  if (chosen.viewed_today === 0) {
    const nowIso = new Date(nowMs).toISOString()
    await execWrite(
      db,
      `INSERT OR IGNORE INTO special_daily_views (day_key, user_email, question_id, viewed_at)
       SELECT ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM special_daily_views WHERE day_key = ? AND user_email = ?) < ?`,
      dayKey,
      email,
      chosen.id,
      nowIso,
      dayKey,
      email,
      DAILY_SPECIAL_QUOTA,
    )
    const [persisted, actualUsed] = await Promise.all([
      db
        .prepare(
          'SELECT 1 AS ok FROM special_daily_views WHERE day_key = ? AND user_email = ? AND question_id = ?',
        )
        .bind(dayKey, email, chosen.id)
        .first<{ ok: number }>(),
      getUsedToday(db, dayKey, email),
    ])
    if (!persisted) {
      return reply({ error: 'daily_quota_reached', quota: buildQuota(actualUsed, dayKey) }, 429)
    }
    updatedUsed = actualUsed
  }

  const attemptToken = await signAttemptToken(
    { sub: email, qid: chosen.id, iat: nowMs, exp: nowMs + ATTEMPT_TTL_MS },
    hmacSecret,
  )
  const answeredCount = allInSubarea.filter((c) => c.answered === 1).length

  return reply(
    {
      case: {
        id: chosen.id,
        area: chosen.area,
        subArea: chosen.sub_area,
        title: chosen.question_title,
        vignette: embedZeroWidthWatermark(chosen.vignette, email, dayKey),
        options,
        watermarkLabel: `${email} · ${dayKey}`,
        subareaProgress: { answered: answeredCount, total: allInSubarea.length },
      },
      attemptToken,
      quota: buildQuota(updatedUsed, dayKey),
    },
    200,
  )
}

async function handleAnswer(
  db: DecksDb,
  request: Request,
  hmacSecret: string,
  email: string,
  nowMs: number,
): Promise<Response> {
  const body = await readJsonObject(request)
  if (!body) {
    return jsonResponse({ error: 'invalid_json' }, 400)
  }

  const token = typeof body.attemptToken === 'string' ? body.attemptToken : ''
  const chosenRaw =
    typeof body.chosenOption === 'string' ? body.chosenOption.trim().toLowerCase() : ''
  if (!LETTERS.includes(chosenRaw as Letter)) {
    return jsonResponse({ error: 'invalid_option' }, 400)
  }

  const payload = await verifyAttemptToken(token, hmacSecret, email, nowMs)
  if (!payload) {
    return jsonResponse({ error: 'invalid_attempt_token' }, 403)
  }

  const row = await db
    .prepare(
      'SELECT correct_option, explanation_correct, option_explanations_json FROM special_mcqs WHERE id = ?',
    )
    .bind(payload.qid)
    .first<{
      correct_option: string
      explanation_correct: string
      option_explanations_json: string
    }>()

  if (!row) {
    return jsonResponse({ error: 'question_not_found' }, 404)
  }

  const optionExplanations = toOptionExplanationsMap(row.option_explanations_json)
  if (!optionExplanations) {
    return jsonResponse({ error: 'corrupt_question_data' }, 500)
  }

  const correctOption = row.correct_option.trim().toLowerCase()
  const isCorrect = chosenRaw === correctOption
  const nowIso = new Date(nowMs).toISOString()
  const dayKey = getChileDayKey(nowMs)

  await execWrite(
    db,
    `INSERT INTO special_attempts (
       user_email, question_id, attempts_count, last_chosen, is_correct, first_answered_at, last_answered_at
     ) VALUES (?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT(user_email, question_id) DO UPDATE SET
       attempts_count = special_attempts.attempts_count + 1,
       last_chosen = excluded.last_chosen,
       is_correct = excluded.is_correct,
       last_answered_at = excluded.last_answered_at`,
    email,
    payload.qid,
    chosenRaw,
    isCorrect ? 1 : 0,
    nowIso,
    nowIso,
  )

  return jsonResponse({
    questionId: payload.qid,
    isCorrect,
    chosenOption: chosenRaw,
    correctOption,
    explanationCorrect: embedZeroWidthWatermark(row.explanation_correct, email, dayKey),
    optionExplanations,
  })
}
