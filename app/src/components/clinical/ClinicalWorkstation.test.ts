import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SYSTEM_CLINICAL_TEMPLATES } from '../../domain/clinical/presets'
import { ClinicalEncounterView } from './ClinicalEncounterView'
import { ClinicalWorkstation } from './ClinicalWorkstation'

describe('ClinicalWorkstation & ClinicalEncounterView', () => {
  it('renderiza la estación Laboral con acciones de nueva atención y nueva plantilla sin duplicar Fármacos', () => {
    const html = renderToStaticMarkup(
      createElement(ClinicalWorkstation, {
        ownerId: 'doc@cl.cl',
        activeEncounterId: null,
        onChangeActiveEncounterId: () => {},
        appMode: 'work',
        onChangeAppMode: () => {},
        onOpenPharmaCheck: () => {},
      }),
    )
    expect(html).toContain('data-testid="clinical-new-encounter-btn"')
    expect(html).toContain('data-testid="clinical-new-template-btn"')
    expect(html).toContain('data-testid="mode-switch-work"')
    expect(html.match(/data-testid="header-pharma-btn"/g)?.length ?? 0).toBe(1)
    expect(html).toContain('aria-label="Buscar plantilla por nombre o motivo"')
  })

  it('renderiza ClinicalEncounterView con aviso de privacidad, notas libres y botones de examen normal', () => {
    const tpl = SYSTEM_CLINICAL_TEMPLATES[0]
    const html = renderToStaticMarkup(
      createElement(ClinicalEncounterView, {
        encounter: {
          id: 'enc-1',
          owner_id: 'doc@cl.cl',
          template_id: tpl.id,
          template_title_snapshot: tpl.title,
          encounter_type: tpl.encounter_type,
          status: 'draft',
          alias: 'Prueba',
          sections_snapshot: {
            title: tpl.title,
            encounter_type: tpl.encounter_type,
            age_group: tpl.age_group,
            anamnesis_sections: tpl.anamnesis_sections,
            vital_signs: tpl.vital_signs,
            physical_exam_segments: tpl.physical_exam_segments,
          },
          anamnesis_raw_text: '',
          anamnesis_sections_data: {},
          vital_signs_data: {},
          physical_exam_data: {},
          diagnoses: [],
          pertinent_exams: [],
          plan_notes: '',
          created_at: 1,
          updated_at: 1,
          deleted_at: null,
        },
        onSave: async (e) => e,
        onBack: () => {},
        onDelete: () => {},
        onNotify: () => {},
      }),
    )
    expect(html).toContain('Google Drive')
    expect(html).toContain('data-testid="encounter-raw-anamnesis"')
    expect(html).toContain('data-testid="encounter-fill-all-normal"')
    expect(html).toContain('data-testid="encounter-copy-note"')
    expect(html).toContain('data-testid="encounter-finish-btn"')
    expect(html).toContain('aria-label="Hipótesis diagnóstica"')
    expect(html).toContain('aria-label="Otro examen pertinente"')
  })

  it('renderiza solo signos y segmentos habilitados, estado finalizado y código CIE-11 cuando existe', () => {
    const html = renderToStaticMarkup(
      createElement(ClinicalEncounterView, {
        encounter: {
          id: 'enc-2',
          owner_id: 'doc@cl.cl',
          template_id: 'tpl-custom',
          template_title_snapshot: 'Control prueba',
          encounter_type: 'chronic',
          status: 'completed',
          alias: 'Box 3',
          sections_snapshot: {
            title: 'Control prueba',
            encounter_type: 'chronic',
            age_group: 'adult',
            anamnesis_sections: [{ id: 'a1', key: 'motivo', label: 'Motivo' }],
            vital_signs: [
              { id: 'v1', key: 'pa', label: 'PA', unit: 'mmHg', enabled: true },
              { id: 'v2', key: 'temp', label: 'Temp', unit: '°C', enabled: false },
            ],
            physical_exam_segments: [
              { id: 'p1', key: 'cp', label: 'Cardiopulmonar', enabled: true, normal_text: 'Normal' },
              { id: 'p2', key: 'piel', label: 'Piel', enabled: false, normal_text: 'Sin lesiones' },
            ],
          },
          anamnesis_raw_text: '',
          anamnesis_sections_data: {},
          vital_signs_data: {},
          physical_exam_data: {},
          diagnoses: [{ id: 'd1', label: 'Hipertensión esencial', system: 'icd11', code: 'BA00' }],
          pertinent_exams: [{ id: 'e1', name: 'ECG', selected: true }],
          plan_notes: 'Control en 3 meses',
          created_at: 1,
          updated_at: 1,
          deleted_at: null,
        },
        onSave: async (e) => e,
        onBack: () => {},
        onDelete: () => {},
      }),
    )
    expect(html).toContain('data-testid="encounter-vs-pa"')
    expect(html).not.toContain('data-testid="encounter-vs-temp"')
    expect(html).toContain('data-testid="encounter-pe-cp"')
    expect(html).not.toContain('data-testid="encounter-pe-piel"')
    expect(html).toContain('Reabrir borrador')
    expect(html).toContain('[CIE-11: BA00]')
  })
})
