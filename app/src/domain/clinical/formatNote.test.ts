import { describe, expect, it } from 'vitest'
import { formatEncounterNote } from './formatNote'
import type { ClinicalEncounterRow } from './types'

const baseEncounter: ClinicalEncounterRow = {
  id: 'e1',
  owner_id: 'doc@cl.cl',
  template_id: 'sys-clin-tpl-acute',
  template_title_snapshot: 'Atención Aguda',
  encounter_type: 'acute',
  status: 'draft',
  alias: 'Control fiebre 32a',
  sections_snapshot: {
    title: 'Atención Aguda',
    encounter_type: 'acute',
    age_group: 'adult',
    anamnesis_sections: [
      { id: 's1', key: 'motivo', label: 'Motivo de consulta' },
      { id: 's2', key: 'ap', label: 'Anamnesis próxima' },
      { id: 's3', key: 'vacia', label: 'Sección vacía' },
    ],
    vital_signs: [
      { id: 'v1', key: 'pa', label: 'PA', unit: 'mmHg', enabled: true },
      { id: 'v2', key: 'fc', label: 'FC', unit: 'lpm', enabled: true },
      { id: 'v3', key: 'fr', label: 'FR', unit: 'rpm', enabled: true },
    ],
    physical_exam_segments: [
      { id: 'p1', key: 'gen', label: 'Aspecto general', enabled: true },
      { id: 'p2', key: 'abd', label: 'Abdomen', enabled: true },
    ],
  },
  anamnesis_raw_text: '',
  anamnesis_sections_data: {
    motivo: 'Fiebre de 48 h',
    ap: 'Inicio súbito con odinofagia.',
    vacia: '   ',
  },
  vital_signs_data: { pa: '120/80', fc: '88', fr: '' },
  physical_exam_data: { gen: 'Vigil, hidratado.', abd: '' },
  diagnoses: [
    { id: 'd1', label: 'Faringitis aguda' },
    { id: 'd2', label: 'Amigdalitis estreptocócica', code: 'CA02', system: 'icd11' },
    { id: 'd3', label: '   ' },
  ],
  pertinent_exams: [
    { id: 'ex1', name: 'Test rápido estreptococo', selected: true },
    { id: 'ex2', name: 'Hemograma', selected: false },
  ],
  plan_notes: 'Hidratación y reevaluación en 48 h.',
  created_at: 1,
  updated_at: 2,
  deleted_at: null,
}

describe('formatEncounterNote', () => {
  it('genera nota ordenada omitiendo secciones, vitales, segmentos y exámenes vacíos', () => {
    const note = formatEncounterNote(baseEncounter)
    expect(note).toContain('Control fiebre 32a — Atención Aguda (Agudo)')
    expect(note).toContain('## Anamnesis')
    expect(note).toContain('**Motivo de consulta:** Fiebre de 48 h')
    expect(note).toContain('**Anamnesis próxima:** Inicio súbito con odinofagia.')
    expect(note).not.toContain('Sección vacía')
    expect(note).toContain('PA: 120/80 mmHg · FC: 88 lpm')
    expect(note).not.toContain('FR:')
    expect(note).toContain('**Aspecto general:** Vigil, hidratado.')
    expect(note).not.toContain('Abdomen:')
    expect(note).toContain('- Faringitis aguda')
    expect(note).toContain('- Amigdalitis estreptocócica [CIE-11: CA02]')
    expect(note).toContain('- Test rápido estreptococo')
    expect(note).not.toContain('Hemograma')
    expect(note).toContain('## Plan / Indicaciones\nHidratación y reevaluación en 48 h.')
  })

  it('funciona sin alias ni campos llenos', () => {
    const note = formatEncounterNote({
      ...baseEncounter,
      alias: '',
      anamnesis_sections_data: {},
      vital_signs_data: {},
      physical_exam_data: {},
      diagnoses: [],
      pertinent_exams: [],
      plan_notes: '',
    })
    expect(note).toBe('# Atención Aguda (Agudo)')
  })
})
