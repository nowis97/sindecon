import {
  SpecialApiError,
  type SpecialAreaGroup,
  type SpecialCatalogResponse,
  type SpecialQuota,
  type SpecialSubarea,
} from '../../domain/specialMcqsApi'
import type { SpecialPracticeTarget } from './DecksModal'

export interface SpecialCatalogErrorState {
  message: string
  code: string
  needsAuth: boolean
  clearCatalog: boolean
}

export interface TurnstileGateState {
  showWidget: boolean
  missingSiteKey: boolean
  disabledPractice: boolean
}

export interface AreaProgressSummary {
  total: number
  answered: number
  correct: number
  pct: number
}

export function mapSpecialCatalogError(error: unknown): SpecialCatalogErrorState {
  if (error instanceof SpecialApiError) {
    const needsAuth = error.status === 401 || error.code === 'unauthorized'
    const clearCatalog = needsAuth || error.code === 'special_access_denied'
    return {
      message: error.message,
      code: error.code,
      needsAuth,
      clearCatalog,
    }
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    return {
      message: error.message,
      code: 'unknown',
      needsAuth: false,
      clearCatalog: false,
    }
  }

  return {
    message: 'No se pudo cargar el catálogo de Casos Especiales.',
    code: 'unknown',
    needsAuth: false,
    clearCatalog: false,
  }
}

export function getDefaultExpandedAreaIds(areas: readonly SpecialAreaGroup[]): Set<number> {
  if (areas.length === 0) return new Set()
  const preferred =
    areas.find((area) => area.area.toLowerCase().includes('medicina interna')) ?? areas[0]
  return new Set([preferred.areaId])
}

export function toggleExpandedAreaId(prev: ReadonlySet<number>, areaId: number): Set<number> {
  const next = new Set(prev)
  if (next.has(areaId)) {
    next.delete(areaId)
  } else {
    next.add(areaId)
  }
  return next
}

export function summarizeAreaStats(area: SpecialAreaGroup): AreaProgressSummary {
  let total = 0
  let answered = 0
  let correct = 0
  for (const sub of area.subareas) {
    total += sub.total
    answered += sub.answered
    correct += sub.correct
  }
  const pct = total > 0 ? Math.min(100, Math.round((answered / total) * 100)) : 0
  return { total, answered, correct, pct }
}

export function evaluateTurnstileGate(
  catalog: SpecialCatalogResponse | null,
  siteKey: string,
  turnstileToken?: string,
): TurnstileGateState {
  const requiresVerification = Boolean(catalog?.turnstileRequired && !catalog.hasTurnstilePass)
  const hasSiteKey = siteKey.trim().length > 0
  const showWidget = requiresVerification && hasSiteKey
  const missingSiteKey = requiresVerification && !hasSiteKey
  const disabledPractice = requiresVerification && (!hasSiteKey || !turnstileToken)
  return { showWidget, missingSiteKey, disabledPractice }
}

export function buildSpecialPracticeTarget(params: {
  area: SpecialAreaGroup
  subarea: SpecialSubarea
  quota: SpecialQuota
  turnstileToken?: string
}): SpecialPracticeTarget {
  return {
    subAreaId: params.subarea.subAreaId,
    subArea: params.subarea.subArea,
    area: params.area.area,
    turnstileToken: params.turnstileToken,
    reviewTodayOnly: params.quota.remainingToday === 0,
  }
}
