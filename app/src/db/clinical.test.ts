import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './db'
import {
  claimLocalClinicalRecords,
  cloneClinicalTemplate,
  countUnclaimedLocalClinicalRecords,
  createClinicalTemplate,
  createEncounterFromTemplate,
  listVisibleClinicalEncounters,
  listVisibleClinicalTemplates,
  saveClinicalEncounter,
  seedClinicalTemplatesIfNeeded,
  softDeleteClinicalEncounter,
  softDeleteClinicalTemplate,
  updateClinicalTemplate,
} from './clinical'
import { SYSTEM_CLINICAL_TEMPLATE_IDS } from '../domain/clinical/presets'

describe('db/clinical', () => {
  beforeEach(async () => {
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await db.meta.clear()
  })

  it('siembra 3 plantillas maestras de forma idempotente', async () => {
    expect(await seedClinicalTemplatesIfNeeded()).toBe(true)
    expect(await seedClinicalTemplatesIfNeeded()).toBe(false)
    const list = await listVisibleClinicalTemplates('doc1@cl.cl')
    expect(list).toHaveLength(3)
    expect(list.every((t) => t.is_system)).toBe(true)
  })

  it('aísla plantillas y atenciones por owner_id y protege maestras', async () => {
    await seedClinicalTemplatesIfNeeded()
    const cloned = await cloneClinicalTemplate(
      SYSTEM_CLINICAL_TEMPLATE_IDS.acute,
      'doc1@cl.cl',
      'Mi Aguda',
    )
    expect(cloned.is_system).toBe(false)
    expect(cloned.owner_id).toBe('doc1@cl.cl')

    const doc1List = await listVisibleClinicalTemplates('doc1@cl.cl')
    const doc2List = await listVisibleClinicalTemplates('doc2@cl.cl')
    expect(doc1List.map((t) => t.title)).toContain('Mi Aguda')
    expect(doc2List.map((t) => t.title)).not.toContain('Mi Aguda')

    await expect(
      updateClinicalTemplate(SYSTEM_CLINICAL_TEMPLATE_IDS.acute, 'doc1@cl.cl', {
        title: 'Intento',
        encounter_type: 'acute',
        age_group: 'any',
        reason_tags: [],
        anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
        vital_signs: [],
        physical_exam_segments: [],
        default_exam_suggestions: [],
      }),
    ).rejects.toThrow()

    await expect(
      softDeleteClinicalTemplate(SYSTEM_CLINICAL_TEMPLATE_IDS.acute, 'doc1@cl.cl'),
    ).rejects.toThrow()
  })

  it('mantiene snapshot aislado en atenciones si la plantilla se edita o elimina', async () => {
    const tpl = await createClinicalTemplate('doc@cl.cl', {
      title: 'Respiratoria',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: ['Tos'],
      anamnesis_sections: [{ id: 's1', key: 'mc', label: 'Motivo inicial' }],
      vital_signs: [{ id: 'v1', key: 'pa', label: 'PA', unit: 'mmHg', enabled: true }],
      physical_exam_segments: [{ id: 'p1', key: 'cp', label: 'Cardiopulmonar', enabled: true }],
      default_exam_suggestions: ['Rx tórax'],
      default_notes: 'Control si fiebre persistente.',
    })

    const enc = await createEncounterFromTemplate(tpl, 'doc@cl.cl')
    expect(enc.plan_notes).toBe('Control si fiebre persistente.')
    expect(enc.pertinent_exams).toHaveLength(1)

    await updateClinicalTemplate(tpl.id, 'doc@cl.cl', {
      title: 'Respiratoria v2',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's9', key: 'otro', label: 'Otro bloque' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    await softDeleteClinicalTemplate(tpl.id, 'doc@cl.cl')

    const saved = await saveClinicalEncounter({ ...enc, alias: 'Paciente tos' })
    expect(saved.sections_snapshot.anamnesis_sections[0].label).toBe('Motivo inicial')
    expect(await listVisibleClinicalEncounters('doc@cl.cl')).toHaveLength(1)
  })

  it('cuenta e importa registros creados en modo local hacia una cuenta Google', async () => {
    const tpl = await createClinicalTemplate('local', {
      title: 'Local Tpl',
      encounter_type: 'chronic',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    await createEncounterFromTemplate(tpl, 'local')

    expect(await countUnclaimedLocalClinicalRecords()).toEqual({ templates: 1, encounters: 1 })
    expect(await claimLocalClinicalRecords('nuevo@cl.cl')).toEqual({ templates: 1, encounters: 1 })
    expect(await countUnclaimedLocalClinicalRecords()).toEqual({ templates: 0, encounters: 0 })
    expect(await listVisibleClinicalTemplates('nuevo@cl.cl')).toHaveLength(1)
    expect(await listVisibleClinicalEncounters('nuevo@cl.cl')).toHaveLength(1)
  })

  it('protege softDeleteClinicalEncounter por owner_id y oculta atenciones eliminadas', async () => {
    const tpl = await createClinicalTemplate('doc1@cl.cl', {
      title: 'Control',
      encounter_type: 'chronic',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const enc = await createEncounterFromTemplate(tpl, 'doc1@cl.cl')

    await expect(softDeleteClinicalEncounter(enc.id, 'doc2@cl.cl')).rejects.toThrow()
    await softDeleteClinicalEncounter(enc.id, 'doc1@cl.cl')
    expect(await listVisibleClinicalEncounters('doc1@cl.cl')).toHaveLength(0)
  })

  it('limpia default_notes al actualizar una plantilla con notas vacías u omitidas', async () => {
    const tpl = await createClinicalTemplate('doc1@cl.cl', {
      title: 'Con notas',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
      default_notes: 'Indicaciones iniciales',
    })
    expect(tpl.default_notes).toBe('Indicaciones iniciales')

    const clearedWithEmpty = await updateClinicalTemplate(tpl.id, 'doc1@cl.cl', {
      title: 'Con notas',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
      default_notes: '   ',
    })
    expect(clearedWithEmpty.default_notes).toBeUndefined()
    const storedAfterEmpty = await db.clinical_templates.get(tpl.id)
    expect(storedAfterEmpty?.default_notes).toBeUndefined()

    await updateClinicalTemplate(tpl.id, 'doc1@cl.cl', {
      title: 'Con notas',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
      default_notes: 'Nuevas notas',
    })

    const clearedWithOmitted = await updateClinicalTemplate(tpl.id, 'doc1@cl.cl', {
      title: 'Con notas',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    expect(clearedWithOmitted.default_notes).toBeUndefined()
    const storedAfterOmitted = await db.clinical_templates.get(tpl.id)
    expect(storedAfterOmitted?.default_notes).toBeUndefined()
  })

  it('saveClinicalEncounter no resucita una atención eliminada con soft delete', async () => {
    const tpl = await createClinicalTemplate('doc1@cl.cl', {
      title: 'Control',
      encounter_type: 'chronic',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const enc = await createEncounterFromTemplate(tpl, 'doc1@cl.cl')
    await softDeleteClinicalEncounter(enc.id, 'doc1@cl.cl')

    const result = await saveClinicalEncounter({ ...enc, alias: 'Intento tardío', deleted_at: null })
    expect(result.deleted_at).not.toBeNull()

    const stored = await db.clinical_encounters.get(enc.id)
    expect(stored?.deleted_at).not.toBeNull()
    expect(stored?.alias).toBe('')
    expect(await listVisibleClinicalEncounters('doc1@cl.cl')).toHaveLength(0)
  })

  it('rechaza claimLocalClinicalRecords hacia owner_id system', async () => {
    await expect(claimLocalClinicalRecords('system')).rejects.toThrow()
    await expect(claimLocalClinicalRecords('  SYSTEM  ')).rejects.toThrow()
  })

  it('normaliza owner_id a minúsculas sin espacios en operaciones CRUD y consultas', async () => {
    const tpl = await createClinicalTemplate('  Doc@CL.CL  ', {
      title: 'Normalizada',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    expect(tpl.owner_id).toBe('doc@cl.cl')
    expect(await listVisibleClinicalTemplates('doc@cl.cl')).toHaveLength(1)
    expect(await listVisibleClinicalTemplates('DOC@cl.cl')).toHaveLength(1)

    const cloned = await cloneClinicalTemplate(tpl.id, 'Doc@CL.CL', 'Copia normalizada')
    expect(cloned.owner_id).toBe('doc@cl.cl')

    const updated = await updateClinicalTemplate(tpl.id, 'DOC@CL.CL', {
      title: 'Normalizada v2',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    expect(updated.owner_id).toBe('doc@cl.cl')

    const enc = await createEncounterFromTemplate(tpl, '  Doc@CL.CL  ')
    expect(enc.owner_id).toBe('doc@cl.cl')

    const saved = await saveClinicalEncounter({ ...enc, owner_id: '  DOC@CL.CL  ', alias: 'A' })
    expect(saved.owner_id).toBe('doc@cl.cl')
    expect(await listVisibleClinicalEncounters('doc@cl.cl')).toHaveLength(1)

    await softDeleteClinicalEncounter(enc.id, 'DOC@CL.CL')
    expect(await listVisibleClinicalEncounters('doc@cl.cl')).toHaveLength(0)

    await softDeleteClinicalTemplate(tpl.id, 'DOC@CL.CL')
    await softDeleteClinicalTemplate(cloned.id, 'DOC@CL.CL')
    expect(await listVisibleClinicalTemplates('doc@cl.cl')).toHaveLength(0)
  })

  it('saveClinicalEncounter rechaza sobrescribir una atención de otro owner_id', async () => {
    const tpl = await createClinicalTemplate('a@cl.cl', {
      title: 'Tpl A',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const enc = await createEncounterFromTemplate(tpl, 'a@cl.cl')
    await expect(saveClinicalEncounter({ ...enc, owner_id: 'b@cl.cl' })).rejects.toThrow()
    expect((await db.clinical_encounters.get(enc.id))?.owner_id).toBe('a@cl.cl')
  })
})
