import 'fake-indexeddb/auto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  SpecialApiError,
  type SpecialAreaGroup,
  type SpecialCatalogResponse,
  type SpecialQuota,
} from '../../domain/specialMcqsApi'
import { DecksModal, type SpecialPracticeTarget } from './DecksModal'
import {
  buildSpecialPracticeTarget,
  evaluateTurnstileGate,
  getDefaultExpandedAreaIds,
  mapSpecialCatalogError,
  summarizeAreaStats,
  toggleExpandedAreaId,
} from './specialDecksHelpers'

const SAMPLE_QUOTA: SpecialQuota = {
  limit: 20,
  usedToday: 4,
  remainingToday: 16,
  dayKey: '2026-12-17',
  timeZone: 'America/Santiago',
}

const SAMPLE_AREAS: SpecialAreaGroup[] = [
  {
    areaId: 1,
    area: 'Medicina interna',
    subareas: [
      { subAreaId: 1, subArea: 'Cardiología', total: 20, answered: 6, correct: 5 },
      { subAreaId: 2, subArea: 'Respiratorio', total: 20, answered: 4, correct: 3 },
    ],
  },
  {
    areaId: 2,
    area: 'Pediatría',
    subareas: [{ subAreaId: 10, subArea: 'Neonatología', total: 20, answered: 0, correct: 0 }],
  },
]

describe('DecksModal Component Contract', () => {
  it('no renderiza markup cuando isOpen es false', () => {
    const html = renderToStaticMarkup(
      createElement(DecksModal, {
        isOpen: false,
        onClose: () => {},
      }),
    )
    expect(html).toBe('')
  })

  it('renderiza pestañas Mazos Clásicos y Casos Especiales y conserva la descripción clásica', () => {
    let practiced: SpecialPracticeTarget | null = null
    const html = renderToStaticMarkup(
      createElement(DecksModal, {
        isOpen: true,
        onClose: () => {},
        onPracticeSpecialSubarea: (target) => {
          practiced = target
        },
        specialRefreshKey: 1,
      }),
    )

    expect(html).toContain('Mazos de estudio')
    expect(html).toContain('data-testid="decks-tab-classic"')
    expect(html).toContain('Mazos Clásicos')
    expect(html).toContain('data-testid="decks-tab-special"')
    expect(html).toContain('Casos Especiales')
    expect(html).toContain('Descarga los bloques que quieras estudiar.')
    expect(practiced).toBeNull()
  })
})

describe('specialDecksHelpers', () => {
  it('mapSpecialCatalogError distingue 401, 403 special_access_denied, 429 y errores genéricos', () => {
    const authErr = mapSpecialCatalogError(
      new SpecialApiError(
        401,
        'unauthorized',
        'Inicia sesión con tu cuenta autorizada para acceder a los Casos Especiales.',
      ),
    )
    expect(authErr).toEqual({
      message: 'Inicia sesión con tu cuenta autorizada para acceder a los Casos Especiales.',
      code: 'unauthorized',
      needsAuth: true,
      clearCatalog: true,
    })

    const deniedErr = mapSpecialCatalogError(
      new SpecialApiError(
        403,
        'special_access_denied',
        'Tu cuenta no está habilitada para los Casos Especiales EUNACOM.',
      ),
    )
    expect(deniedErr).toEqual({
      message: 'Tu cuenta no está habilitada para los Casos Especiales EUNACOM.',
      code: 'special_access_denied',
      needsAuth: false,
      clearCatalog: true,
    })

    const rateErr = mapSpecialCatalogError(
      new SpecialApiError(
        429,
        'rate_limited',
        'Demasiadas solicitudes seguidas. Espera un momento e intenta de nuevo.',
      ),
    )
    expect(rateErr).toEqual({
      message: 'Demasiadas solicitudes seguidas. Espera un momento e intenta de nuevo.',
      code: 'rate_limited',
      needsAuth: false,
      clearCatalog: false,
    })

    const unknownErr = mapSpecialCatalogError('unexpected')
    expect(unknownErr).toEqual({
      message: 'No se pudo cargar el catálogo de Casos Especiales.',
      code: 'unknown',
      needsAuth: false,
      clearCatalog: false,
    })
  })

  it('getDefaultExpandedAreaIds expande Medicina interna / primera área por defecto y toggleExpandedAreaId no muta', () => {
    const expanded = getDefaultExpandedAreaIds(SAMPLE_AREAS)
    expect(Array.from(expanded)).toEqual([1])

    const emptyExpanded = getDefaultExpandedAreaIds([])
    expect(emptyExpanded.size).toBe(0)

    const withPediatria = toggleExpandedAreaId(expanded, 2)
    expect(Array.from(expanded)).toEqual([1])
    expect(Array.from(withPediatria).sort((a, b) => a - b)).toEqual([1, 2])

    const collapsedMedicina = toggleExpandedAreaId(withPediatria, 1)
    expect(Array.from(collapsedMedicina)).toEqual([2])
  })

  it('summarizeAreaStats agrega totales, aciertos y porcentaje sin dividir por cero', () => {
    expect(summarizeAreaStats(SAMPLE_AREAS[0])).toEqual({
      total: 40,
      answered: 10,
      correct: 8,
      pct: 25,
    })

    expect(
      summarizeAreaStats({
        areaId: 9,
        area: 'Vacía',
        subareas: [{ subAreaId: 99, subArea: 'Sin casos', total: 0, answered: 0, correct: 0 }],
      }),
    ).toEqual({
      total: 0,
      answered: 0,
      correct: 0,
      pct: 0,
    })
  })

  it('evaluateTurnstileGate bloquea Practicar cuando turnstileRequired && !hasTurnstilePass y falta siteKey o token', () => {
    const baseCatalog: SpecialCatalogResponse = {
      areas: SAMPLE_AREAS,
      quota: SAMPLE_QUOTA,
      turnstileRequired: false,
      hasTurnstilePass: true,
    }

    expect(evaluateTurnstileGate(baseCatalog, 'site-key-123', undefined)).toEqual({
      showWidget: false,
      missingSiteKey: false,
      disabledPractice: false,
    })

    const gatedCatalog: SpecialCatalogResponse = {
      ...baseCatalog,
      turnstileRequired: true,
      hasTurnstilePass: false,
    }

    expect(evaluateTurnstileGate(gatedCatalog, 'site-key-123', undefined)).toEqual({
      showWidget: true,
      missingSiteKey: false,
      disabledPractice: true,
    })

    expect(evaluateTurnstileGate(gatedCatalog, 'site-key-123', 'ts-token-ok')).toEqual({
      showWidget: true,
      missingSiteKey: false,
      disabledPractice: false,
    })

    expect(evaluateTurnstileGate(gatedCatalog, '   ', undefined)).toEqual({
      showWidget: false,
      missingSiteKey: true,
      disabledPractice: true,
    })

    expect(evaluateTurnstileGate(gatedCatalog, '   ', 'ts-token-ok')).toEqual({
      showWidget: false,
      missingSiteKey: true,
      disabledPractice: true,
    })
  })

  it('buildSpecialPracticeTarget calcula reviewTodayOnly según remainingToday === 0', () => {
    const subarea = SAMPLE_AREAS[0].subareas[0]
    expect(
      buildSpecialPracticeTarget({
        area: SAMPLE_AREAS[0],
        subarea,
        quota: SAMPLE_QUOTA,
        turnstileToken: 'tok-1',
      }),
    ).toEqual({
      subAreaId: 1,
      subArea: 'Cardiología',
      area: 'Medicina interna',
      turnstileToken: 'tok-1',
      reviewTodayOnly: false,
    })

    expect(
      buildSpecialPracticeTarget({
        area: SAMPLE_AREAS[0],
        subarea,
        quota: { ...SAMPLE_QUOTA, usedToday: 20, remainingToday: 0 },
      }),
    ).toEqual({
      subAreaId: 1,
      subArea: 'Cardiología',
      area: 'Medicina interna',
      turnstileToken: undefined,
      reviewTodayOnly: true,
    })
  })
})
