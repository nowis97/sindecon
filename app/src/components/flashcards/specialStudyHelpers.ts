import {
  SpecialApiError,
  type McqLetter,
  type SpecialAnswerResponse,
  type SpecialCasePayload,
  type SpecialQuota,
} from '../../domain/specialMcqsApi'

export const MCQ_LETTERS: readonly McqLetter[] = ['a', 'b', 'c', 'd', 'e']

const MAX_SESSION_EXCLUDE_IDS = 100

export type SpecialOptionVisualState = 'default' | 'correct' | 'wrong' | 'muted'

export interface SpecialJustificationItem {
  letter: McqLetter
  optionText: string
  explanation: string
}

export interface SpecialJustificationBreakdown {
  correctItem: SpecialJustificationItem
  chosenWrongItem: SpecialJustificationItem | null
  otherDistractors: SpecialJustificationItem[]
  synthesis: string
}

export interface SpecialStudyErrorState {
  code: string
  status: number
  message: string
  canReviewToday: boolean
  canLogin: boolean
  canBackToCatalog: boolean
  canRetryNext: boolean
  quota?: SpecialQuota
}

/**
 * Mantiene los IDs vistos en memoria en orden LRU acotado a 100 para `/next`.
 */
export function appendExcludedCaseId(prev: readonly number[], caseId: number): number[] {
  const deduped = prev.filter((id) => id !== caseId)
  deduped.push(caseId)
  if (deduped.length <= MAX_SESSION_EXCLUDE_IDS) return deduped
  return deduped.slice(-MAX_SESSION_EXCLUDE_IDS)
}

/**
 * Separa las justificaciones abiertas de inmediato (correcta + error elegido) de los distractores colapsados.
 */
export function groupSpecialJustifications(
  currentCase: SpecialCasePayload,
  answer: SpecialAnswerResponse,
): SpecialJustificationBreakdown {
  const buildItem = (letter: McqLetter): SpecialJustificationItem => ({
    letter,
    optionText: currentCase.options[letter] ?? '',
    explanation: answer.optionExplanations[letter] ?? '',
  })

  const correctItem = buildItem(answer.correctOption)
  const chosenWrongItem =
    !answer.isCorrect && answer.chosenOption !== answer.correctOption
      ? buildItem(answer.chosenOption)
      : null

  const excluded = new Set<McqLetter>([answer.correctOption])
  if (chosenWrongItem) {
    excluded.add(chosenWrongItem.letter)
  }

  const otherDistractors = MCQ_LETTERS.filter((letter) => !excluded.has(letter)).map(buildItem)

  return {
    correctItem,
    chosenWrongItem,
    otherDistractors,
    synthesis: answer.explanationCorrect,
  }
}

/**
 * Calcula el estado visual de cada opción `a`–`e` según si ya se respondió el caso.
 */
export function getSpecialOptionVisualState(
  letter: McqLetter,
  answer: SpecialAnswerResponse | null,
): SpecialOptionVisualState {
  if (!answer) return 'default'
  if (letter === answer.correctOption) return 'correct'
  if (!answer.isCorrect && letter === answer.chosenOption) return 'wrong'
  return 'muted'
}

/**
 * Traduce errores de `/api/special-mcqs/*` en acciones seguras para el usuario.
 */
export function mapSpecialStudyError(error: unknown): SpecialStudyErrorState {
  if (error instanceof SpecialApiError) {
    if (error.status === 401 || error.code === 'unauthorized') {
      return {
        code: error.code,
        status: error.status,
        message: error.message,
        canReviewToday: false,
        canLogin: true,
        canBackToCatalog: true,
        canRetryNext: false,
        quota: error.quota,
      }
    }

    if (error.code === 'daily_quota_reached') {
      return {
        code: error.code,
        status: error.status,
        message: error.message,
        canReviewToday: true,
        canLogin: false,
        canBackToCatalog: true,
        canRetryNext: false,
        quota: error.quota,
      }
    }

    if (error.code === 'turnstile_required' || error.code === 'special_access_denied') {
      return {
        code: error.code,
        status: error.status,
        message: error.message,
        canReviewToday: false,
        canLogin: false,
        canBackToCatalog: true,
        canRetryNext: false,
        quota: error.quota,
      }
    }

    if (error.code === 'no_today_cases_in_subarea') {
      return {
        code: error.code,
        status: error.status,
        message: 'Aún no tienes casos abiertos hoy en esta subárea para repasar.',
        canReviewToday: false,
        canLogin: false,
        canBackToCatalog: true,
        canRetryNext: false,
        quota: error.quota,
      }
    }

    if (error.code === 'subarea_not_found') {
      return {
        code: error.code,
        status: error.status,
        message: 'No hay casos disponibles en esta subárea.',
        canReviewToday: false,
        canLogin: false,
        canBackToCatalog: true,
        canRetryNext: false,
        quota: error.quota,
      }
    }

    if (error.code === 'invalid_attempt_token') {
      return {
        code: error.code,
        status: error.status,
        message: 'Este caso expiró por inactividad. Carga otro caso para continuar.',
        canReviewToday: false,
        canLogin: false,
        canBackToCatalog: true,
        canRetryNext: true,
        quota: error.quota,
      }
    }

    return {
      code: error.code,
      status: error.status,
      message: error.message,
      canReviewToday: false,
      canLogin: false,
      canBackToCatalog: true,
      canRetryNext: true,
      quota: error.quota,
    }
  }

  const fallbackMessage =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : 'No se pudo cargar el caso clínico. Verifica tu conexión e intenta nuevamente.'

  return {
    code: 'unknown',
    status: 0,
    message: fallbackMessage,
    canReviewToday: false,
    canLogin: false,
    canBackToCatalog: true,
    canRetryNext: true,
  }
}

/**
 * Formatea la etiqueta compacta de cuota diaria en cabecera.
 */
export function formatSpecialQuotaLabel(quota: SpecialQuota | null): string | null {
  if (!quota) return null
  return `${quota.remainingToday} / ${quota.limit} hoy`
}
