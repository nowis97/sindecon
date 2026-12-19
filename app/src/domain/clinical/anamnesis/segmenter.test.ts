import { describe, expect, it } from 'vitest'
import { MAX_ANAMNESIS_SEGMENTS, segmentClinicalAnamnesis } from './segmenter'

describe('segmentClinicalAnamnesis', () => {
  it('devuelve vacío para texto blanco o solo puntuación', () => {
    expect(segmentClinicalAnamnesis('   \n ... ; - ').segments).toEqual([])
  })

  it('divide por saltos de línea, punto seguido y punto y coma protegiendo abreviaciones y decimales', () => {
    const raw = [
      '- Paciente refiere fiebre 38.5 °C desde ayer. Consulta por tos.',
      'Toma losartán 50 mg. cada día; p.ej. en ayunas.',
      'Fue visto por Dr. Pérez aprox. 1.2 hrs. antes.',
    ].join('\r\n')

    const { segments, warnings } = segmentClinicalAnamnesis(raw)
    expect(warnings).toEqual([])
    expect(segments).toEqual([
      'Paciente refiere fiebre 38.5 °C desde ayer.',
      'Consulta por tos.',
      'Toma losartán 50 mg. cada día',
      'p.ej. en ayunas.',
      'Fue visto por Dr. Pérez aprox. 1.2 hrs. antes.',
    ])
  })

  it('genera advertencia y trunca cuando enforceLimits está activo y supera MAX_ANAMNESIS_SEGMENTS', () => {
    const raw = Array.from({ length: MAX_ANAMNESIS_SEGMENTS + 10 }, (_, i) => `Frase ${i + 1}`).join('\n')
    const limited = segmentClinicalAnamnesis(raw, { enforceLimits: true })
    expect(limited.segments).toHaveLength(MAX_ANAMNESIS_SEGMENTS)
    expect(limited.warnings.length).toBeGreaterThan(0)

    const full = segmentClinicalAnamnesis(raw, { enforceLimits: false })
    expect(full.segments).toHaveLength(MAX_ANAMNESIS_SEGMENTS + 10)
    expect(full.warnings.length).toBeGreaterThan(0)
  })

  it('protege unidades pegadas a dígitos y trunca por MAX_ANAMNESIS_CHARS', () => {
    expect(segmentClinicalAnamnesis('Amoxicilina 500mg. cada 8 hrs.').segments).toEqual([
      'Amoxicilina 500mg. cada 8 hrs.',
    ])
    const huge = 'a'.repeat(12_500)
    const res = segmentClinicalAnamnesis(huge, { enforceLimits: true })
    expect(res.segments[0]).toHaveLength(12_000)
    expect(res.warnings.length).toBeGreaterThan(0)
  })
})
