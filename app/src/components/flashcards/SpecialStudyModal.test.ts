import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  SpecialApiError,
  type SpecialAnswerResponse,
  type SpecialCasePayload,
  type SpecialQuota,
} from '../../domain/specialMcqsApi'
import type { SpecialPracticeTarget } from '../decks/DecksModal'
import { SpecialStudyModal, SpecialStudyModalView } from './SpecialStudyModal'
import {
  appendExcludedCaseId,
  formatSpecialQuotaLabel,
  getSpecialOptionVisualState,
  groupSpecialJustifications,
  mapSpecialStudyError,
} from './specialStudyHelpers'

const SAMPLE_TARGET: SpecialPracticeTarget = {
  subAreaId: 1,
  subArea: 'Cardiología',
  area: 'Medicina interna',
  turnstileToken: 'ts-tok-1',
  reviewTodayOnly: false,
}

const SAMPLE_QUOTA: SpecialQuota = {
  limit: 20,
  usedToday: 5,
  remainingToday: 15,
  dayKey: '2026-12-17',
  timeZone: 'America/Santiago',
}

const SAMPLE_CASE: SpecialCasePayload = {
  id: 10145,
  area: 'Medicina interna',
  subArea: 'Cardiología',
  title: 'Dolor torácico opresivo en urgencias',
  vignette:
    'Hombre de 62 años consulta por dolor retroesternal opresivo de 45 minutos.\u200B ECG con supradesnivel ST en V1-V4.',
  options: {
    a: 'Angioplastia coronaria primaria inmediata',
    b: 'Alta con AINEs y control ambulatorio',
    c: 'Solicitar ecocardiograma diferido en 72 horas',
    d: 'Iniciar betabloqueador oral aislado sin reperfusión',
    e: 'Realizar prueba de esfuerzo en cinta',
  },
  watermarkLabel: 'docente@eunacom.cl · 2026-12-17',
  subareaProgress: { answered: 4, total: 20 },
}

const SAMPLE_CORRECT_ANSWER: SpecialAnswerResponse = {
  questionId: 10145,
  isCorrect: true,
  chosenOption: 'a',
  correctOption: 'a',
  explanationCorrect:
    'El IAM con supradesnivel del ST requiere reperfusión urgente mediante angioplastia primaria.',
  optionExplanations: {
    a: 'Correcta: la angioplastia coronaria primaria dentro de ventana reduce mortalidad.',
    b: 'Incorrecta B: los AINEs están contraindicados en fase aguda.',
    c: 'Incorrecta C: diferir conducta retrasa la reperfusión miocárdica.',
    d: 'Incorrecta D: no sustituye la terapia de reperfusión.',
    e: 'Incorrecta E: el test de esfuerzo está contraindicado en SCA agudo.',
  },
}

const SAMPLE_WRONG_ANSWER: SpecialAnswerResponse = {
  ...SAMPLE_CORRECT_ANSWER,
  isCorrect: false,
  chosenOption: 'b',
}

describe('specialStudyHelpers', () => {
  it('appendExcludedCaseId agrega IDs sin duplicar, mantiene orden LRU y acota a 100', () => {
    expect(appendExcludedCaseId([], 10)).toEqual([10])
    expect(appendExcludedCaseId([10, 20], 30)).toEqual([10, 20, 30])
    expect(appendExcludedCaseId([10, 20, 30], 10)).toEqual([20, 30, 10])

    const seed = Array.from({ length: 100 }, (_, i) => i + 1)
    const next = appendExcludedCaseId(seed, 101)
    expect(next).toHaveLength(100)
    expect(next[0]).toBe(2)
    expect(next[99]).toBe(101)
  })

  it('groupSpecialJustifications agrupa opción correcta, error elegido y distractores restantes', () => {
    const correctGroup = groupSpecialJustifications(SAMPLE_CASE, SAMPLE_CORRECT_ANSWER)
    expect(correctGroup.correctItem.letter).toBe('a')
    expect(correctGroup.chosenWrongItem).toBeNull()
    expect(correctGroup.otherDistractors.map((d) => d.letter)).toEqual(['b', 'c', 'd', 'e'])
    expect(correctGroup.synthesis).toBe(SAMPLE_CORRECT_ANSWER.explanationCorrect)

    const wrongGroup = groupSpecialJustifications(SAMPLE_CASE, SAMPLE_WRONG_ANSWER)
    expect(wrongGroup.correctItem.letter).toBe('a')
    expect(wrongGroup.chosenWrongItem).toEqual({
      letter: 'b',
      optionText: SAMPLE_CASE.options.b,
      explanation: SAMPLE_WRONG_ANSWER.optionExplanations.b,
    })
    expect(wrongGroup.otherDistractors.map((d) => d.letter)).toEqual(['c', 'd', 'e'])
  })

  it('getSpecialOptionVisualState distingue default, correct, wrong y muted', () => {
    expect(getSpecialOptionVisualState('a', null)).toBe('default')
    expect(getSpecialOptionVisualState('a', SAMPLE_CORRECT_ANSWER)).toBe('correct')
    expect(getSpecialOptionVisualState('b', SAMPLE_CORRECT_ANSWER)).toBe('muted')
    expect(getSpecialOptionVisualState('a', SAMPLE_WRONG_ANSWER)).toBe('correct')
    expect(getSpecialOptionVisualState('b', SAMPLE_WRONG_ANSWER)).toBe('wrong')
    expect(getSpecialOptionVisualState('c', SAMPLE_WRONG_ANSWER)).toBe('muted')
  })

  it('mapSpecialStudyError mapea 429 daily_quota_reached, 401, 403 turnstile_required, 404 y errores de red', () => {
    const quotaErr = mapSpecialStudyError(
      new SpecialApiError(
        429,
        'daily_quota_reached',
        'Alcanzaste tu cuota de 20 casos nuevos hoy.',
        { ...SAMPLE_QUOTA, usedToday: 20, remainingToday: 0 },
      ),
    )
    expect(quotaErr).toMatchObject({
      code: 'daily_quota_reached',
      status: 429,
      canReviewToday: true,
      canBackToCatalog: true,
      canLogin: false,
      canRetryNext: false,
      quota: { usedToday: 20, remainingToday: 0 },
    })

    const authErr = mapSpecialStudyError(
      new SpecialApiError(401, 'unauthorized', 'Inicia sesión para continuar.'),
    )
    expect(authErr).toMatchObject({
      code: 'unauthorized',
      status: 401,
      canLogin: true,
      canBackToCatalog: true,
      canReviewToday: false,
    })

    const turnstileErr = mapSpecialStudyError(
      new SpecialApiError(403, 'turnstile_required', 'Completa la verificación anti-bot.'),
    )
    expect(turnstileErr).toMatchObject({
      code: 'turnstile_required',
      status: 403,
      canBackToCatalog: true,
      canReviewToday: false,
      canLogin: false,
    })

    const noTodayErr = mapSpecialStudyError(
      new SpecialApiError(404, 'no_today_cases_in_subarea', 'Fallback'),
    )
    expect(noTodayErr).toMatchObject({
      code: 'no_today_cases_in_subarea',
      status: 404,
      canBackToCatalog: true,
      canRetryNext: false,
    })
    expect(noTodayErr.message).toMatch(/subárea/i)

    const tokenErr = mapSpecialStudyError(
      new SpecialApiError(403, 'invalid_attempt_token', 'Fallback'),
    )
    expect(tokenErr).toMatchObject({
      code: 'invalid_attempt_token',
      canRetryNext: true,
      canBackToCatalog: true,
    })

    const networkErr = mapSpecialStudyError(new TypeError('Network failure'))
    expect(networkErr).toMatchObject({
      code: 'unknown',
      canRetryNext: true,
      canBackToCatalog: true,
    })
  })

  it('formatSpecialQuotaLabel formatea cuota restante/límite o null', () => {
    expect(formatSpecialQuotaLabel(SAMPLE_QUOTA)).toBe('15 / 20 hoy')
    expect(formatSpecialQuotaLabel(null)).toBeNull()
  })
})

describe('SpecialStudyModal Component Contract (Opción A)', () => {
  it('retorna markup vacío cuando target es null', () => {
    const html = renderToStaticMarkup(
      createElement(SpecialStudyModal, {
        target: null,
        onClose: () => {},
      }),
    )
    expect(html).toBe('')
  })

  it('renderiza la envolvente protegida cuando target está activo y no incluye giro 3D ni SM-2', () => {
    const html = renderToStaticMarkup(
      createElement(SpecialStudyModal, {
        target: SAMPLE_TARGET,
        onClose: () => {},
        onBackToCatalog: () => {},
        onLogin: () => {},
      }),
    )
    expect(html).toContain('special-mcq-protected')
    expect(html).toContain('select-none')
    expect(html).toContain('Medicina interna · Cardiología')
    expect(html).not.toContain('flashcard-3d-wrapper')
    expect(html).not.toContain('Otra vez')
    expect(html).not.toContain('Difícil')
    expect(html).not.toContain('Bueno')
    expect(html).not.toContain('Fácil')
  })

  it('renderiza caso clínico en estado pregunta con watermark y 5 opciones sin revelar respuestas', () => {
    const html = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: SAMPLE_TARGET,
        currentCase: SAMPLE_CASE,
        answer: null,
        quota: SAMPLE_QUOTA,
        reviewTodayOnly: false,
        loading: false,
        submitting: false,
        submittingOption: null,
        error: null,
        submitError: null,
        onClose: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
      }),
    )

    expect(html).toContain('special-mcq-protected')
    expect(html).toContain('select-none')
    expect(html).toContain('15 / 20 hoy')
    expect(html).toContain('docente@eunacom.cl · 2026-12-17')
    expect(html).toContain('pointer-events-none select-none opacity-45 text-[11px] font-mono')
    expect(html).toContain('Dolor torácico opresivo en urgencias')
    expect(html).toContain('Hombre de 62 años consulta por dolor retroesternal opresivo')
    expect(html).toContain('Angioplastia coronaria primaria inmediata')
    expect(html).toContain('Realizar prueba de esfuerzo en cinta')
    expect(html).not.toContain('Ver los otros distractores y síntesis clínica')
    expect(html).not.toContain('Siguiente caso →')
  })

  it('tras respuesta correcta abre solo justificación correcta y colapsa los 4 distractores + síntesis', () => {
    const html = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: SAMPLE_TARGET,
        currentCase: SAMPLE_CASE,
        answer: SAMPLE_CORRECT_ANSWER,
        quota: SAMPLE_QUOTA,
        reviewTodayOnly: false,
        loading: false,
        submitting: false,
        submittingOption: null,
        error: null,
        submitError: null,
        onClose: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
      }),
    )

    expect(html).toContain('border-emerald-500 bg-emerald-500/12')
    expect(html).not.toContain('border-red-500 bg-red-500/12')
    expect(html).toContain('Opción correcta')
    expect(html).toContain(SAMPLE_CORRECT_ANSWER.optionExplanations.a)
    expect(html).not.toContain('Por qué no aplica tu elección')
    expect(html).toContain('<details')
    expect(html).not.toMatch(/<details[^>]*\sopen(?=[\s>])/)
    expect(html).toContain('Ver los otros distractores y síntesis clínica')
    expect(html).toContain(SAMPLE_CORRECT_ANSWER.explanationCorrect)
    expect(html).toContain(SAMPLE_CORRECT_ANSWER.optionExplanations.b)
    expect(html).toContain(SAMPLE_CORRECT_ANSWER.optionExplanations.e)
    expect(html).toContain('Siguiente caso →')
  })

  it('tras respuesta incorrecta marca verde/rojo, abre ambas tarjetas y colapsa los 3 distractores restantes', () => {
    const html = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: SAMPLE_TARGET,
        currentCase: SAMPLE_CASE,
        answer: SAMPLE_WRONG_ANSWER,
        quota: SAMPLE_QUOTA,
        reviewTodayOnly: false,
        loading: false,
        submitting: false,
        submittingOption: null,
        error: null,
        submitError: null,
        onClose: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
      }),
    )

    expect(html).toContain('border-emerald-500 bg-emerald-500/12')
    expect(html).toContain('border-red-500 bg-red-500/12')
    expect(html).toContain('text-[var(--ch-text-primary)]')
    expect(html).toContain('Opción correcta')
    expect(html).toContain('Por qué no aplica tu elección')
    expect(html).toContain(SAMPLE_WRONG_ANSWER.optionExplanations.a)
    expect(html).toContain(SAMPLE_WRONG_ANSWER.optionExplanations.b)
    expect(html).toContain('Ver los otros distractores y síntesis clínica')
    expect(html).toContain(SAMPLE_WRONG_ANSWER.optionExplanations.c)
    expect(html).toContain(SAMPLE_WRONG_ANSWER.optionExplanations.d)
    expect(html).toContain(SAMPLE_WRONG_ANSWER.optionExplanations.e)
    expect(html).toContain('Siguiente caso →')
  })

  it('renderiza banners limpios para 429 daily_quota_reached, 401 unauthorized y 403 turnstile_required', () => {
    const quotaHtml = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: SAMPLE_TARGET,
        currentCase: null,
        answer: null,
        quota: { ...SAMPLE_QUOTA, usedToday: 20, remainingToday: 0 },
        reviewTodayOnly: false,
        loading: false,
        submitting: false,
        submittingOption: null,
        error: mapSpecialStudyError(
          new SpecialApiError(
            429,
            'daily_quota_reached',
            'Alcanzaste tu cuota de 20 casos nuevos hoy. Puedes repasar los casos ya abiertos hoy.',
            { ...SAMPLE_QUOTA, usedToday: 20, remainingToday: 0 },
          ),
        ),
        submitError: null,
        onClose: () => {},
        onBackToCatalog: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
        onReviewToday: () => {},
      }),
    )
    expect(quotaHtml).toContain('0 / 20 hoy')
    expect(quotaHtml).toContain('Repasar casos ya vistos hoy')
    expect(quotaHtml).toContain('Volver al catálogo')

    const authHtml = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: SAMPLE_TARGET,
        currentCase: null,
        answer: null,
        quota: null,
        reviewTodayOnly: false,
        loading: false,
        submitting: false,
        submittingOption: null,
        error: mapSpecialStudyError(
          new SpecialApiError(401, 'unauthorized', 'Inicia sesión con tu cuenta autorizada.'),
        ),
        submitError: null,
        onClose: () => {},
        onBackToCatalog: () => {},
        onLogin: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
      }),
    )
    expect(authHtml).toContain('Iniciar sesión con Google')
    expect(authHtml).toContain('Volver al catálogo')

    const turnstileHtml = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: SAMPLE_TARGET,
        currentCase: null,
        answer: null,
        quota: null,
        reviewTodayOnly: false,
        loading: false,
        submitting: false,
        submittingOption: null,
        error: mapSpecialStudyError(
          new SpecialApiError(
            403,
            'turnstile_required',
            'Completa la verificación anti-bot para continuar.',
          ),
        ),
        submitError: null,
        onClose: () => {},
        onBackToCatalog: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
      }),
    )
    expect(turnstileHtml).toContain('Completa la verificación anti-bot para continuar.')
    expect(turnstileHtml).toContain('Volver al catálogo')

    const noTodayHtml = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: { ...SAMPLE_TARGET, reviewTodayOnly: true },
        currentCase: null,
        answer: null,
        quota: { ...SAMPLE_QUOTA, usedToday: 20, remainingToday: 0 },
        reviewTodayOnly: true,
        loading: false,
        submitting: false,
        submittingOption: null,
        error: mapSpecialStudyError(
          new SpecialApiError(404, 'no_today_cases_in_subarea', 'Fallback'),
        ),
        submitError: null,
        onClose: () => {},
        onBackToCatalog: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
      }),
    )
    expect(noTodayHtml).toContain('Aún no tienes casos abiertos hoy en esta subárea para repasar.')
    expect(noTodayHtml).toContain('Volver al catálogo')
  })

  it('deshabilita opciones y muestra indicador de envío mientras submitting es true', () => {
    const submittingHtml = renderToStaticMarkup(
      createElement(SpecialStudyModalView, {
        target: { ...SAMPLE_TARGET, reviewTodayOnly: true },
        currentCase: SAMPLE_CASE,
        answer: null,
        quota: SAMPLE_QUOTA,
        reviewTodayOnly: true,
        loading: false,
        submitting: true,
        submittingOption: 'c',
        error: null,
        submitError: null,
        onClose: () => {},
        onSelectOption: () => {},
        onNextCase: () => {},
      }),
    )

    expect(submittingHtml).toContain('Repaso hoy')
    expect(submittingHtml).toContain('animate-spin')
    expect(submittingHtml).toContain('data-testid="special-option-c" disabled=""')
  })
})
