import { describe, expect, it } from 'vitest'
import { SYSTEM_CLINICAL_TEMPLATES } from './presets'
import {
  sanitizeClinicalEncounter,
  sanitizeClinicalTemplate,
  validateClinicalTemplateDraft,
} from './validation'

describe('clinical validation & sanitization', () => {
  it('rechaza plantilla sin nombre o sin secciones válidas de anamnesis', () => {
    const emptyTitle = validateClinicalTemplateDraft({
      title: '   ',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'motivo', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    expect(emptyTitle.ok).toBe(false)

    const emptySections = validateClinicalTemplateDraft({
      title: 'Dolor abdominal',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'motivo', label: '   ' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    expect(emptySections.ok).toBe(false)
  })

  it('genera claves únicas si dos secciones tienen el mismo label y limpia tags duplicados', () => {
    const result = validateClinicalTemplateDraft({
      title: '  Cefalea aguda  ',
      description: '  Evaluación inicial  ',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: ['Cefalea', 'cefalea', '  Migraña  ', ''],
      anamnesis_sections: [
        { id: 'sec-1', key: '', label: 'Síntomas' },
        { id: 'sec-2', key: '', label: 'Síntomas' },
      ],
      vital_signs: [
        { id: 'v-1', key: 'pa', label: 'PA', unit: 'mmHg', enabled: true },
        { id: 'v-2', key: 'pa', label: 'PA 2', unit: 'mmHg', enabled: false },
      ],
      physical_exam_segments: [
        { id: 'p-1', key: '', label: 'Neurológico', enabled: true, normal_text: ' Vigil ' },
      ],
      default_exam_suggestions: ['TAC cerebro', 'tac cerebro', '  '],
      default_notes: '  Signos de alarma  ',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.title).toBe('Cefalea aguda')
    expect(result.value.reason_tags).toEqual(['Cefalea', 'Migraña'])
    expect(new Set(result.value.anamnesis_sections.map((s) => s.key)).size).toBe(2)
    expect(new Set(result.value.vital_signs.map((v) => v.key)).size).toBe(2)
    expect(result.value.default_exam_suggestions).toEqual(['TAC cerebro'])
    expect(result.value.default_notes).toBe('Signos de alarma')
  })

  it('sanitiza plantillas y atenciones importadas descartando payloads corruptos', () => {
    expect(sanitizeClinicalTemplate(null)).toBeNull()
    expect(sanitizeClinicalTemplate({ id: 'x', title: '' })).toBeNull()
    expect(sanitizeClinicalEncounter({ id: 'e1' })).toBeNull()

    const tpl = sanitizeClinicalTemplate({
      ...SYSTEM_CLINICAL_TEMPLATES[0],
      id: 'user-tpl-1',
      owner_id: 'doc@cl.cl',
      is_system: false,
      updated_at: 1000,
    })
    expect(tpl?.id).toBe('user-tpl-1')

    const enc = sanitizeClinicalEncounter({
      id: 'enc-1',
      owner_id: 'doc@cl.cl',
      template_id: 'user-tpl-1',
      template_title_snapshot: 'Atención Aguda',
      encounter_type: 'acute',
      status: 'draft',
      alias: 'Control',
      sections_snapshot: {
        title: 'Atención Aguda',
        encounter_type: 'acute',
        age_group: 'adult',
        anamnesis_sections: [{ id: 's1', key: 'motivo', label: 'Motivo' }],
        vital_signs: [],
        physical_exam_segments: [],
      },
      anamnesis_raw_text: '',
      anamnesis_sections_data: { motivo: 'Fiebre', invalid: 123 },
      vital_signs_data: {},
      physical_exam_data: {},
      diagnoses: [{ id: 'd1', label: 'Faringitis', system: 'icd11', code: 'CA02' }],
      pertinent_exams: [{ id: 'ex1', name: 'Hemograma', selected: true }],
      plan_notes: 'Hidratación',
      created_at: 100,
      updated_at: 200,
      deleted_at: null,
    })
    expect(enc?.anamnesis_sections_data).toEqual({ motivo: 'Fiebre' })
    expect(enc?.diagnoses[0]?.code).toBe('CA02')
  })

  it('rechaza plantillas importadas que intenten suplantar sistema', () => {
    const base = {
      ...SYSTEM_CLINICAL_TEMPLATES[0],
      id: 'user-tpl-forged',
      owner_id: 'doc@cl.cl',
      is_system: false,
      updated_at: 1000,
    }

    expect(sanitizeClinicalTemplate({ ...base, is_system: true })).toBeNull()
    expect(sanitizeClinicalTemplate({ ...base, owner_id: 'system', is_system: false })).toBeNull()
    expect(sanitizeClinicalTemplate({ ...base, owner_id: '  SYSTEM  ', is_system: false })).toBeNull()
    expect(
      sanitizeClinicalTemplate({ ...base, id: 'sys-clin-tpl-acute', is_system: false }),
    ).toBeNull()
  })

  it('normaliza owner_id a minúsculas sin espacios al sanitizar plantillas y atenciones', () => {
    const tpl = sanitizeClinicalTemplate({
      ...SYSTEM_CLINICAL_TEMPLATES[0],
      id: 'user-tpl-case',
      owner_id: '  Doc@CL.CL  ',
      is_system: false,
      updated_at: 1000,
    })
    expect(tpl?.owner_id).toBe('doc@cl.cl')

    const enc = sanitizeClinicalEncounter({
      id: 'enc-case',
      owner_id: '  Doc@CL.CL  ',
      template_id: 'user-tpl-case',
      template_title_snapshot: 'Atención Aguda',
      encounter_type: 'acute',
      status: 'draft',
      alias: 'Control',
      sections_snapshot: {
        title: 'Atención Aguda',
        encounter_type: 'acute',
        age_group: 'adult',
        anamnesis_sections: [{ id: 's1', key: 'motivo', label: 'Motivo' }],
        vital_signs: [],
        physical_exam_segments: [],
      },
      anamnesis_raw_text: '',
      anamnesis_sections_data: {},
      vital_signs_data: {},
      physical_exam_data: {},
      diagnoses: [],
      pertinent_exams: [],
      plan_notes: '',
      created_at: 100,
      updated_at: 200,
      deleted_at: null,
    })
    expect(enc?.owner_id).toBe('doc@cl.cl')
  })

  it('rechaza is_system no booleano y recorta/filtra diagnósticos y exámenes vacíos', () => {
    const baseTpl = {
      ...SYSTEM_CLINICAL_TEMPLATES[0],
      id: 'user-tpl-nonbool',
      owner_id: 'doc@cl.cl',
      updated_at: 1000,
    }
    expect(sanitizeClinicalTemplate({ ...baseTpl, is_system: 'true' })).toBeNull()
    expect(sanitizeClinicalTemplate({ ...baseTpl, is_system: 1 })).toBeNull()

    const enc = sanitizeClinicalEncounter({
      id: 'enc-trim',
      owner_id: 'doc@cl.cl',
      template_id: 'user-tpl-1',
      template_title_snapshot: 'Atención Aguda',
      encounter_type: 'acute',
      status: 'draft',
      alias: 'Control',
      sections_snapshot: {
        title: 'Atención Aguda',
        encounter_type: 'acute',
        age_group: 'adult',
        anamnesis_sections: [{ id: 's1', key: 'motivo', label: 'Motivo' }],
        vital_signs: [],
        physical_exam_segments: [],
      },
      anamnesis_raw_text: '',
      anamnesis_sections_data: {},
      vital_signs_data: {},
      physical_exam_data: {},
      diagnoses: [
        { id: 'd1', label: '  Faringitis  ' },
        { id: 'd2', label: '   ' },
      ],
      pertinent_exams: [
        { id: 'e1', name: '  Hemograma  ', selected: true },
        { id: 'e2', name: '   ', selected: false },
      ],
      plan_notes: '',
      created_at: 100,
      updated_at: 200,
      deleted_at: null,
    })
    expect(enc?.diagnoses).toEqual([{ id: 'd1', label: 'Faringitis' }])
    expect(enc?.pertinent_exams).toEqual([{ id: 'e1', name: 'Hemograma', selected: true }])
  })
})
