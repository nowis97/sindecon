import { describe, expect, it } from 'vitest'
import { SYSTEM_CLINICAL_TEMPLATES } from '../presets'
import { buildSectionCanonicalHints, orderAnamnesisWithRules } from './rulesEngine'

describe('orderAnamnesisWithRules', () => {
  it('clasifica relato desordenado de Atención Aguda y deja ambiguo sin clasificar', () => {
    const acute = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'acute')!
    const res = orderAnamnesisWithRules(
      [
        'Alérgica a penicilina y toma losartán 50 mg.',
        'Consulta por dolor abdominal.',
        'Comenzó hace 2 días y empeora al comer.',
        'Operada de vesícula en 2018.',
        'Niega fiebre y disuria.',
        'Vino acompañada de su vecina.',
      ],
      acute.anamnesis_sections,
      'acute',
    )

    expect(res.engine).toBe('rules')
    const map = new Map(res.segments.map((s) => [s.text, s.sectionKey]))
    expect(map.get('Alérgica a penicilina y toma losartán 50 mg.')).toBe('farmacos_alergias')
    expect(map.get('Consulta por dolor abdominal.')).toBe('motivo_consulta')
    expect(map.get('Comenzó hace 2 días y empeora al comer.')).toBe('anamnesis_proxima')
    expect(map.get('Operada de vesícula en 2018.')).toBe('antecedentes')
    expect(map.get('Niega fiebre y disuria.')).toBe('revision_sistemas')
    expect(map.get('Vino acompañada de su vecina.')).toBeNull()
  })

  it('clasifica relato obstétrico (Embarazo) y secciones personalizadas por palabras del label', () => {
    const preg = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!
    const res = orderAnamnesisWithRules(
      ['G2P1A0, cesárea previa en 2021.', 'FUR 10 marzo, EG 28 semanas.', 'Toma ácido fólico y hierro.'],
      preg.anamnesis_sections,
      'pregnancy',
    )
    const map = new Map(res.segments.map((s) => [s.text, s.sectionKey]))
    expect(map.get('G2P1A0, cesárea previa en 2021.')).toBe('formula_obstetrica')
    expect(map.get('FUR 10 marzo, EG 28 semanas.')).toBe('motivo_eg')
    expect(map.get('Toma ácido fólico y hierro.')).toBe('farmacos_suplementos')

    const custom = orderAnamnesisWithRules(
      ['Presenta síntomas de inmunizaciones al día.'],
      [
        { id: 'c1', key: 'motivo', label: 'Motivo' },
        { id: 'c2', key: 'vacunas', label: 'Inmunizaciones y vacunas' },
      ],
      'chronic',
    )
    expect(custom.segments[0].sectionKey).toBe('vacunas')
  })

  it('clasifica relato de Control Crónico, alarma obstétrica y genera canonical hints', () => {
    const chronic = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'chronic')!
    const res = orderAnamnesisWithRules(
      [
        '   ',
        'Control por hipertensión arterial.',
        'Desde hace una semana presenta tos.',
        'Olvida dosis y sin automonitoreo de glicemia capilar.',
        'Toma metformina 850 mg.',
        'Fuma 5 cigarros al día y poco ejercicio.',
      ],
      chronic.anamnesis_sections,
      'chronic',
    )
    expect(res.segments).toHaveLength(5)
    const map = new Map(res.segments.map((s) => [s.text, s.sectionKey]))
    expect(map.get('Control por hipertensión arterial.')).toBe('motivo_control')
    expect(map.get('Desde hace una semana presenta tos.')).toBe('evolucion_control')
    expect(map.get('Olvida dosis y sin automonitoreo de glicemia capilar.')).toBe('adherencia_automonitoreo')
    expect(map.get('Toma metformina 850 mg.')).toBe('farmacos_alergias')
    expect(map.get('Fuma 5 cigarros al día y poco ejercicio.')).toBe('habitos_frcv')

    const preg = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!
    const alarma = orderAnamnesisWithRules(
      ['Metrorragia y pérdida de líquido desde ayer.'],
      preg.anamnesis_sections,
      'pregnancy',
    )
    expect(alarma.segments[0].sectionKey).toBe('sintomas_obstetricos')

    const hints = buildSectionCanonicalHints(chronic.anamnesis_sections[2])
    expect(hints).toContain('adherenc')
    expect(hints).toContain('glicemia capilar')
  })
})
