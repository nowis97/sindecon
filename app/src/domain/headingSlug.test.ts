import { describe, it, expect } from 'vitest'
import { buildSectionAnchorId, slugifyHeading } from './headingSlug'
import { cosineSimilarityDense, normalizeVector } from './ai/vectorMath'

describe('headingSlug & vectorMath', () => {
  it('normaliza acentos y genera el mismo anchorId que ArticleReader', () => {
    expect(slugifyHeading('Diagnóstico y Criterios')).toBe('diagnostico-y-criterios')
    expect(buildSectionAnchorId('## Tratamiento inicial')).toBe('reader-sec-tratamiento-inicial')
    expect(buildSectionAnchorId('Manejo agudo (Parte 2)')).toBe('reader-sec-manejo-agudo')
  })

  it('calcula similitud coseno segura sobre vectores densos', () => {
    const a = normalizeVector([3, 4])
    const b = normalizeVector([6, 8])
    const c = normalizeVector([-4, 3])
    expect(cosineSimilarityDense(a, b)).toBeCloseTo(1, 5)
    expect(cosineSimilarityDense(a, c)).toBeCloseTo(0, 5)
    expect(cosineSimilarityDense([], [1, 0])).toBe(0)
  })
})
