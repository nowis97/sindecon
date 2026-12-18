export type McqLetter = 'a' | 'b' | 'c' | 'd' | 'e'

export interface SpecialQuota {
  limit: number
  usedToday: number
  remainingToday: number
  dayKey: string
  timeZone: string
}

export interface SpecialSubarea {
  subAreaId: number
  subArea: string
  total: number
  answered: number
  correct: number
}

export interface SpecialAreaGroup {
  areaId: number
  area: string
  subareas: SpecialSubarea[]
}

export interface SpecialCatalogResponse {
  areas: SpecialAreaGroup[]
  quota: SpecialQuota
  turnstileRequired: boolean
  hasTurnstilePass: boolean
}

export interface SpecialCasePayload {
  id: number
  area: string
  subArea: string
  title: string
  vignette: string
  options: Record<McqLetter, string>
  watermarkLabel: string
  subareaProgress: { answered: number; total: number }
}

export interface SpecialNextResponse {
  case: SpecialCasePayload
  attemptToken: string
  quota: SpecialQuota
}

export interface SpecialAnswerResponse {
  questionId: number
  isCorrect: boolean
  chosenOption: McqLetter
  correctOption: McqLetter
  explanationCorrect: string
  optionExplanations: Record<McqLetter, string>
}

export class SpecialApiError extends Error {
  status: number
  code: string
  quota?: SpecialQuota

  constructor(status: number, code: string, message: string, quota?: SpecialQuota) {
    super(message)
    this.name = 'SpecialApiError'
    this.status = status
    this.code = code
    this.quota = quota
  }
}

function errorMessageFor(status: number, code: string): string {
  if (status === 401 || code === 'unauthorized') {
    return 'Inicia sesión con tu cuenta autorizada para acceder a los Casos Especiales.'
  }
  if (code === 'special_access_denied') {
    return 'Tu cuenta no está habilitada para los Casos Especiales EUNACOM.'
  }
  if (code === 'turnstile_required') {
    return 'Completa la verificación anti-bot para continuar.'
  }
  if (code === 'invalid_attempt_token') {
    return 'Este caso expiró por inactividad. Carga otro caso para continuar.'
  }
  if (code === 'daily_quota_reached') {
    return 'Alcanzaste tu cuota de 20 casos nuevos hoy. Puedes repasar los casos ya abiertos hoy.'
  }
  if (status === 429) {
    return 'Demasiadas solicitudes seguidas. Espera un momento e intenta de nuevo.'
  }
  return 'No se pudo cargar la sesión especial. Intenta nuevamente.'
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<T> {
  const res = await fetchFn(url, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('json')) {
    throw new SpecialApiError(
      res.status,
      'invalid_response',
      errorMessageFor(res.status, 'invalid_response'),
    )
  }

  let parsed: unknown
  try {
    parsed = await res.json()
  } catch {
    throw new SpecialApiError(
      res.status,
      'invalid_response',
      errorMessageFor(res.status, 'invalid_response'),
    )
  }

  const obj =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as { error?: unknown; quota?: SpecialQuota })
      : null

  if (!res.ok) {
    const code = typeof obj?.error === 'string' ? obj.error : `http_${res.status}`
    throw new SpecialApiError(res.status, code, errorMessageFor(res.status, code), obj?.quota)
  }
  if (!obj) {
    throw new SpecialApiError(
      res.status,
      'invalid_response',
      errorMessageFor(res.status, 'invalid_response'),
    )
  }
  return obj as T
}

export function fetchSpecialCatalog(fetchFn: typeof fetch = fetch): Promise<SpecialCatalogResponse> {
  return requestJson<SpecialCatalogResponse>('/api/special-mcqs/catalog', { method: 'GET' }, fetchFn)
}

export function fetchNextSpecialCase(
  params: {
    subAreaId: number
    excludeIds?: number[]
    turnstileToken?: string
    reviewTodayOnly?: boolean
  },
  fetchFn: typeof fetch = fetch,
): Promise<SpecialNextResponse> {
  return requestJson<SpecialNextResponse>(
    '/api/special-mcqs/next',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    fetchFn,
  )
}

export function submitSpecialAnswer(
  params: { attemptToken: string; chosenOption: McqLetter },
  fetchFn: typeof fetch = fetch,
): Promise<SpecialAnswerResponse> {
  return requestJson<SpecialAnswerResponse>(
    '/api/special-mcqs/answer',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    fetchFn,
  )
}
