import { describe, expect, it, vi } from 'vitest'
import {
  ZERO_SHOT_HYPOTHESIS_TEMPLATE,
  ZERO_SHOT_MIN_MARGIN,
  ZERO_SHOT_MIN_SCORE,
  buildUniqueZeroShotLabels,
  orderAnamnesisWithZeroShot,
} from './zeroShotEngine'

describe('orderAnamnesisWithZeroShot', () => {
  it('desambigua labels duplicados y mapea de vuelta a section.key exacto', async () => {
    const sections = [
      { id: '1', key: 'sec_a', label: 'Antecedentes', hint: 'Mórbidos' },
      { id: '2', key: 'sec_b', label: 'Antecedentes', hint: 'Familiares' },
      { id: '3', key: 'sec_c', label: 'Fármacos' },
    ]
    const { labels, labelToKey } = buildUniqueZeroShotLabels(sections)
    expect(new Set(labels).size).toBe(3)
    expect(labelToKey.get(labels[0])).toBe('sec_a')
    expect(labelToKey.get(labels[1])).toBe('sec_b')

    let capturedTemplate = ''
    let capturedMultiLabel: boolean | undefined
    const res = await orderAnamnesisWithZeroShot(
      ['Padre con infarto.', 'Frase dudosa.'],
      sections,
      async (_texts, candidateLabels, opts) => {
        capturedTemplate = opts?.hypothesisTemplate ?? ''
        capturedMultiLabel = opts?.multiLabel
        return [
          {
            sequence: 'Padre con infarto.',
            labels: [candidateLabels[1], candidateLabels[0], candidateLabels[2]],
            scores: [0.72, 0.18, 0.1],
          },
          {
            sequence: 'Frase dudosa.',
            labels: [candidateLabels[0], candidateLabels[1], candidateLabels[2]],
            scores: [0.38, 0.34, 0.28],
          },
        ]
      },
    )

    expect(capturedTemplate).toBe(ZERO_SHOT_HYPOTHESIS_TEMPLATE)
    expect(capturedMultiLabel).toBe(false)
    expect(res.engine).toBe('zero_shot_nli')
    expect(res.warnings).toEqual([])
    expect(res.segments[0]).toEqual({
      id: 'seg-0',
      text: 'Padre con infarto.',
      sectionKey: 'sec_b',
      confidence: 0.72,
      source: 'zero_shot_nli',
    })
    expect(res.segments[1]).toEqual({
      id: 'seg-1',
      text: 'Frase dudosa.',
      sectionKey: null,
      confidence: 0.38,
      source: 'zero_shot_nli',
    })
  })

  it('desambigua labels duplicados sin hint usando índice #', () => {
    const sections = [
      { id: '1', key: 'sec_a', label: 'Antecedentes' },
      { id: '2', key: 'sec_b', label: 'Antecedentes' },
      { id: '3', key: 'sec_c', label: 'antecedentes', hint: 'Mórbidos' },
    ]
    const { labels, labelToKey } = buildUniqueZeroShotLabels(sections)
    expect(labels).toEqual(['Antecedentes', 'Antecedentes #2', 'antecedentes (Mórbidos)'])
    expect(labelToKey.get(labels[0])).toBe('sec_a')
    expect(labelToKey.get(labels[1])).toBe('sec_b')
    expect(labelToKey.get(labels[2])).toBe('sec_c')
  })

  it('evita colisión cuando ya existe una etiqueta literal con sufijo #', () => {
    const sections = [
      { id: '1', key: 'sec_a', label: 'Motivo' },
      { id: '2', key: 'sec_b', label: 'Motivo #3' },
      { id: '3', key: 'sec_c', label: 'Motivo' },
    ]
    const { labels, labelToKey } = buildUniqueZeroShotLabels(sections)
    expect(new Set(labels).size).toBe(3)
    expect(labelToKey.get(labels[0])).toBe('sec_a')
    expect(labelToKey.get(labels[1])).toBe('sec_b')
    expect(labelToKey.get(labels[2])).toBe('sec_c')
  })

  it('retorna resultado vacío sin invocar classify cuando segments o sections están vacíos', async () => {
    const classify = vi.fn()
    const emptySegments = await orderAnamnesisWithZeroShot([], [{ id: '1', key: 'k', label: 'Motivo' }], classify)
    const emptySections = await orderAnamnesisWithZeroShot(['Hola'], [], classify)

    expect(classify).not.toHaveBeenCalled()
    expect(emptySegments).toEqual({ engine: 'zero_shot_nli', segments: [], warnings: [] })
    expect(emptySections).toEqual({ engine: 'zero_shot_nli', segments: [], warnings: [] })
  })

  it('aplica margen solo con 3 o más secciones y respeta score mínimo', async () => {
    const twoSections = [
      { id: '1', key: 'motivo', label: 'Motivo' },
      { id: '2', key: 'historia', label: 'Historia' },
    ]

    const res = await orderAnamnesisWithZeroShot(
      ['Cefalea intensa.', 'Texto ambiguo.'],
      twoSections,
      async (_texts, candidateLabels) => [
        {
          sequence: 'Cefalea intensa.',
          labels: [candidateLabels[0], candidateLabels[1]],
          scores: [ZERO_SHOT_MIN_SCORE, ZERO_SHOT_MIN_SCORE - 0.01],
        },
        {
          sequence: 'Texto ambiguo.',
          labels: [candidateLabels[1], candidateLabels[0]],
          scores: [ZERO_SHOT_MIN_SCORE - 0.01, 0.2],
        },
      ],
    )

    expect(ZERO_SHOT_MIN_SCORE).toBe(0.35)
    expect(ZERO_SHOT_MIN_MARGIN).toBe(0.08)
    expect(res.segments[0].sectionKey).toBe('motivo')
    expect(res.segments[1].sectionKey).toBeNull()
  })
})
