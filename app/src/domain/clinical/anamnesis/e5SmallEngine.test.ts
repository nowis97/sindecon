import { describe, expect, it, vi } from 'vitest'
import {
  E5_MIN_MARGIN,
  E5_MIN_SCORE,
  orderAnamnesisWithE5Small,
} from './e5SmallEngine'

const sections = [
  { id: 's1', key: 'motivo_consulta', label: 'Motivo de consulta', hint: 'Razón principal' },
  { id: 's2', key: 'farmacos_alergias', label: 'Fármacos y alergias' },
  { id: 's3', key: 'antecedentes', label: 'Antecedentes' },
]

describe('orderAnamnesisWithE5Small', () => {
  it('asigna por similitud coseno, desempata con reglas y envía baja confianza a Sin clasificar', async () => {
    const fakeEmbed = vi.fn(async (texts: string[], prefix: 'query: ' | 'passage: ') => {
      if (prefix === 'passage: ') {
        // Prototipos semánticamente cercanos (no ortogonales) para permitir empates >= E5_MIN_SCORE
        return [
          [1, 0.4, 0],
          [0.4, 1, 0],
          [0, 0, 1],
        ]
      }
      return texts.map((t) => {
        if (t.includes('alta confianza')) return [1, 0, 0] // cos(motivo)=0.928, cos(farmacos)=0.371
        if (t.includes('alergia')) return [0.85, 0.84, 0] // cos(motivo)=0.921, cos(farmacos)=0.917 -> empate
        return [0.2, 0.2, 0.2] // max cos=0.750 < 0.78 -> null
      })
    })

    const res = await orderAnamnesisWithE5Small(
      ['Dolor alta confianza', 'Tiene alergia a penicilina', 'Texto raro'],
      sections,
      'acute',
      fakeEmbed,
    )

    expect(res.engine).toBe('e5_small')
    expect(res.warnings).toEqual([])
    expect(res.segments[0].sectionKey).toBe('motivo_consulta')
    expect(res.segments[0].confidence).toBeGreaterThanOrEqual(E5_MIN_SCORE)
    expect(res.segments[0].source).toBe('e5_small')
    expect(res.segments[1].sectionKey).toBe('farmacos_alergias')
    expect(res.segments[2].sectionKey).toBeNull()
    expect(res.segments[2].confidence).toBeLessThan(E5_MIN_SCORE)

    expect(fakeEmbed).toHaveBeenCalledTimes(2)
    expect(fakeEmbed.mock.calls[0][1]).toBe('passage: ')
    expect(fakeEmbed.mock.calls[0][0][0]).toContain('Motivo de consulta')
    expect(fakeEmbed.mock.calls[0][0][0]).toContain('Razón principal')
    expect(fakeEmbed.mock.calls[1][1]).toBe('query: ')
  })

  it('envía empate a Sin clasificar si rulesEngine elige una sección fuera de las empatadas o null', async () => {
    const fakeEmbed = async (texts: string[], prefix: 'query: ' | 'passage: ') => {
      if (prefix === 'passage: ') {
        return [
          [1, 0.4, 0], // motivo_consulta
          [0, 0, 1], // farmacos_alergias (lejos)
          [0.4, 1, 0], // antecedentes
        ]
      }
      // Empate entre motivo_consulta y antecedentes (~0.92), mientras rulesEngine apunta a farmacos_alergias
      return texts.map(() => [0.85, 0.84, 0])
    }

    const res = await orderAnamnesisWithE5Small(
      ['Tiene alergia a penicilina', 'Texto completamente ambiguo'],
      sections,
      'acute',
      fakeEmbed,
    )

    expect(res.segments[0].sectionKey).toBeNull()
    expect(res.segments[1].sectionKey).toBeNull()
  })

  it('retorna resultado vacío sin invocar embed cuando no hay fragmentos o secciones', async () => {
    const fakeEmbed = vi.fn()

    const emptySegments = await orderAnamnesisWithE5Small([], sections, 'acute', fakeEmbed)
    const emptySections = await orderAnamnesisWithE5Small(['Hola'], [], 'acute', fakeEmbed)

    expect(emptySegments).toEqual({ engine: 'e5_small', segments: [], warnings: [] })
    expect(emptySections).toEqual({ engine: 'e5_small', segments: [], warnings: [] })
    expect(fakeEmbed).not.toHaveBeenCalled()
    expect(E5_MIN_SCORE).toBe(0.78)
    expect(E5_MIN_MARGIN).toBe(0.03)
  })
})
