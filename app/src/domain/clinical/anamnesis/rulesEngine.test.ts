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

  it('no produce falsos positivos por subcadenas en palabras cortas o con espacio final', () => {
    const preg = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!
    const pregRes = orderAnamnesisWithRules(
      ['Paciente niega dolor.', 'Segundo embarazo.'],
      preg.anamnesis_sections,
      'pregnancy',
    )
    expect(pregRes.segments[0].sectionKey).not.toBe('motivo_eg')
    expect(pregRes.segments[1].sectionKey).not.toBe('motivo_eg')

    const acute = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'acute')!
    const acuteRes = orderAnamnesisWithRules(
      ['Sin síntomas de alarma.', 'Causa probable viral.'],
      acute.anamnesis_sections,
      'acute',
    )
    expect(acuteRes.segments[0].sectionKey).not.toBe('farmacos_alergias')
    expect(acuteRes.segments[1].sectionKey).not.toBe('farmacos_alergias')

    const chronic = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'chronic')!
    const chronicRes = orderAnamnesisWithRules(
      ['Sin síntomas de alarma.', 'Causa probable viral.'],
      chronic.anamnesis_sections,
      'chronic',
    )
    expect(chronicRes.segments[0].sectionKey).not.toBe('farmacos_alergias')
    expect(chronicRes.segments[1].sectionKey).not.toBe('farmacos_alergias')
  })

  it('prioriza keywords propias en los primeros 10 canonical hints sin contaminación cruzada', () => {
    const acute = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'acute')!
    const chronic = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'chronic')!
    const preg = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!

    const adherence = chronic.anamnesis_sections.find((s) => s.key === 'adherencia_automonitoreo')!
    const pregAlarm = preg.anamnesis_sections.find((s) => s.key === 'sintomas_obstetricos')!
    const pregFormula = preg.anamnesis_sections.find((s) => s.key === 'formula_obstetrica')!
    const pregRps = preg.anamnesis_sections.find((s) => s.key === 'revision_sistemas')!
    const acuteMotivo = acute.anamnesis_sections.find((s) => s.key === 'motivo_consulta')!

    expect(buildSectionCanonicalHints(adherence).slice(0, 10)).toEqual(
      expect.arrayContaining(['adherenc', 'automonitoreo', 'glicemia capilar']),
    )
    expect(buildSectionCanonicalHints(pregAlarm).slice(0, 10)).toEqual(
      expect.arrayContaining(['metrorragia', 'perdida de liquido', 'movimientos fetales']),
    )
    expect(buildSectionCanonicalHints(pregFormula).slice(0, 10)).toEqual(
      expect.arrayContaining(['formula obstetrica', 'gesta', 'cesarea']),
    )
    expect(buildSectionCanonicalHints(pregRps).slice(0, 10)).toEqual(
      expect.arrayContaining(['niega', 'revision por sistemas', 'diuresis']),
    )
    const acuteMotivoTop10 = buildSectionCanonicalHints(acuteMotivo).slice(0, 10)
    expect(acuteMotivoTop10).toContain('consulta por')
    expect(acuteMotivoTop10).not.toContain('dolor')
    expect(acuteMotivoTop10).not.toContain('hace')

    const tamizajes = chronic.anamnesis_sections.find((s) => s.key === 'tamizajes_pendientes')!
    expect(buildSectionCanonicalHints(tamizajes)).not.toContain('consulta por')
  })

  it('desambigua claves farmacos_* personalizadas y soporta g1p0 sin colisión', () => {
    const custom = orderAnamnesisWithRules(
      ['Toma enalapril 10 mg al día.'],
      [
        { id: 'a', key: 'adherencia_trat', label: 'Adherencia farmacológica' },
        { id: 'b', key: 'farmacos_actuales', label: 'Tratamiento actual' },
      ],
      'chronic',
    )
    expect(custom.segments[0].sectionKey).toBe('farmacos_actuales')

    const preg = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!
    const fo = orderAnamnesisWithRules(['G1P0 actual.'], preg.anamnesis_sections, 'pregnancy')
    expect(fo.segments[0].sectionKey).toBe('formula_obstetrica')
  })
})
