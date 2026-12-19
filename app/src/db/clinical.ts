import { db } from './db'
import { newId } from './nodes'
import { SYSTEM_CLINICAL_TEMPLATES } from '../domain/clinical/presets'
import type {
  ClinicalEncounterRow,
  ClinicalTemplateRow,
} from '../domain/clinical/types'
import {
  validateClinicalTemplateDraft,
  type ClinicalTemplateDraftInput,
} from '../domain/clinical/validation'

export const CLINICAL_TEMPLATES_SEED_KEY = 'seeded_clinical_templates_v1'

function normalizeOwnerId(ownerId: string): string {
  return ownerId.trim().toLowerCase()
}

export async function seedClinicalTemplatesIfNeeded(): Promise<boolean> {
  const marker = await db.meta.get(CLINICAL_TEMPLATES_SEED_KEY)
  if (marker?.value) {
    const existingCount = await db.clinical_templates.filter((t) => t.is_system).count()
    if (existingCount === SYSTEM_CLINICAL_TEMPLATES.length) {
      return false
    }
  }

  let anyInserted = false
  await db.transaction('rw', [db.clinical_templates, db.meta], async () => {
    for (const preset of SYSTEM_CLINICAL_TEMPLATES) {
      const existing = await db.clinical_templates.get(preset.id)
      if (!existing) {
        await db.clinical_templates.put(structuredClone(preset))
        anyInserted = true
      }
    }
    await db.meta.put({ key: CLINICAL_TEMPLATES_SEED_KEY, value: true })
  })
  return anyInserted
}

export async function listVisibleClinicalTemplates(
  ownerId: string,
): Promise<ClinicalTemplateRow[]> {
  const normalized = normalizeOwnerId(ownerId)
  const all = await db.clinical_templates
    .filter((t) => t.deleted_at === null && (t.owner_id === 'system' || t.owner_id === normalized))
    .toArray()
  return all.sort((a, b) => {
    if (a.is_system !== b.is_system) return a.is_system ? -1 : 1
    if (a.is_system && b.is_system) return a.title.localeCompare(b.title, 'es')
    return b.updated_at - a.updated_at
  })
}

export async function listVisibleClinicalEncounters(
  ownerId: string,
): Promise<ClinicalEncounterRow[]> {
  const normalized = normalizeOwnerId(ownerId)
  const all = await db.clinical_encounters
    .filter((e) => e.deleted_at === null && e.owner_id === normalized)
    .toArray()
  return all.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'draft' ? -1 : 1
    return b.updated_at - a.updated_at
  })
}

export async function countUnclaimedLocalClinicalRecords(): Promise<{
  templates: number
  encounters: number
}> {
  const [templates, encounters] = await Promise.all([
    db.clinical_templates
      .filter((t) => !t.is_system && t.deleted_at === null && t.owner_id === 'local')
      .count(),
    db.clinical_encounters
      .filter((e) => e.deleted_at === null && e.owner_id === 'local')
      .count(),
  ])
  return { templates, encounters }
}

export async function claimLocalClinicalRecords(
  targetOwnerId: string,
): Promise<{ templates: number; encounters: number }> {
  const normalized = normalizeOwnerId(targetOwnerId)
  if (!normalized || normalized === 'local' || normalized === 'system') {
    throw new Error('Se requiere una cuenta válida para importar registros locales.')
  }
  const now = Date.now()
  let templates = 0
  let encounters = 0

  await db.transaction('rw', [db.clinical_templates, db.clinical_encounters], async () => {
    const localTemplates = await db.clinical_templates
      .filter((t) => !t.is_system && t.deleted_at === null && t.owner_id === 'local')
      .toArray()
    for (const tpl of localTemplates) {
      await db.clinical_templates.put({ ...tpl, owner_id: normalized, updated_at: now })
      templates++
    }
    const localEncounters = await db.clinical_encounters
      .filter((e) => e.deleted_at === null && e.owner_id === 'local')
      .toArray()
    for (const enc of localEncounters) {
      await db.clinical_encounters.put({ ...enc, owner_id: normalized, updated_at: now })
      encounters++
    }
  })

  return { templates, encounters }
}

export async function createClinicalTemplate(
  ownerId: string,
  draft: ClinicalTemplateDraftInput,
): Promise<ClinicalTemplateRow> {
  const checked = validateClinicalTemplateDraft(draft)
  if (!checked.ok) throw new Error(checked.error)
  const now = Date.now()
  const row: ClinicalTemplateRow = {
    id: newId(),
    owner_id: normalizeOwnerId(ownerId),
    is_system: false,
    ...checked.value,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }
  await db.clinical_templates.put(row)
  return row
}

export async function updateClinicalTemplate(
  id: string,
  ownerId: string,
  draft: ClinicalTemplateDraftInput,
): Promise<ClinicalTemplateRow> {
  const normalized = normalizeOwnerId(ownerId)
  const existing = await db.clinical_templates.get(id)
  if (!existing || existing.deleted_at !== null) {
    throw new Error('La plantilla no existe.')
  }
  if (existing.is_system) {
    throw new Error('Las plantillas maestras no se pueden editar; duplícala para personalizarla.')
  }
  if (existing.owner_id !== normalized) {
    throw new Error('No tienes permiso para editar esta plantilla.')
  }
  const checked = validateClinicalTemplateDraft(draft)
  if (!checked.ok) throw new Error(checked.error)
  const rest: ClinicalTemplateRow = { ...existing }
  delete rest.default_notes
  const updated: ClinicalTemplateRow = {
    ...rest,
    ...checked.value,
    updated_at: Date.now(),
  }
  await db.clinical_templates.put(updated)
  return updated
}

export async function cloneClinicalTemplate(
  sourceId: string,
  ownerId: string,
  customTitle?: string,
): Promise<ClinicalTemplateRow> {
  const normalized = normalizeOwnerId(ownerId)
  const source = await db.clinical_templates.get(sourceId)
  if (!source || source.deleted_at !== null) {
    throw new Error('La plantilla origen no existe.')
  }
  if (!source.is_system && source.owner_id !== normalized) {
    throw new Error('No tienes permiso para duplicar esta plantilla.')
  }
  const now = Date.now()
  const row: ClinicalTemplateRow = {
    ...structuredClone(source),
    id: newId(),
    owner_id: normalized,
    is_system: false,
    title: (customTitle?.trim() || `${source.title} (copia)`).trim(),
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }
  await db.clinical_templates.put(row)
  return row
}

export async function softDeleteClinicalTemplate(id: string, ownerId: string): Promise<void> {
  const normalized = normalizeOwnerId(ownerId)
  const existing = await db.clinical_templates.get(id)
  if (!existing || existing.deleted_at !== null) return
  if (existing.is_system) {
    throw new Error('Las plantillas maestras no se pueden eliminar.')
  }
  if (existing.owner_id !== normalized) {
    throw new Error('No tienes permiso para eliminar esta plantilla.')
  }
  const now = Date.now()
  await db.clinical_templates.put({
    ...existing,
    deleted_at: now,
    updated_at: now,
  })
}

export async function createEncounterFromTemplate(
  template: ClinicalTemplateRow,
  ownerId: string,
): Promise<ClinicalEncounterRow> {
  const now = Date.now()
  const encounter: ClinicalEncounterRow = {
    id: newId(),
    owner_id: normalizeOwnerId(ownerId),
    template_id: template.id,
    template_title_snapshot: template.title,
    encounter_type: template.encounter_type,
    status: 'draft',
    alias: '',
    sections_snapshot: {
      title: template.title,
      encounter_type: template.encounter_type,
      age_group: template.age_group,
      anamnesis_sections: structuredClone(template.anamnesis_sections),
      vital_signs: structuredClone(template.vital_signs),
      physical_exam_segments: structuredClone(template.physical_exam_segments),
    },
    anamnesis_raw_text: '',
    anamnesis_sections_data: {},
    vital_signs_data: {},
    physical_exam_data: {},
    diagnoses: [],
    pertinent_exams: template.default_exam_suggestions.map((name) => ({
      id: newId(),
      name,
      selected: false,
    })),
    plan_notes: template.default_notes ?? '',
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }
  await db.clinical_encounters.put(encounter)
  return encounter
}

export async function saveClinicalEncounter(
  encounter: ClinicalEncounterRow,
): Promise<ClinicalEncounterRow> {
  const normalizedOwner = normalizeOwnerId(encounter.owner_id)
  return db.transaction('rw', db.clinical_encounters, async () => {
    const existing = await db.clinical_encounters.get(encounter.id)
    if (existing && existing.deleted_at !== null) {
      return existing
    }
    if (existing && existing.owner_id !== normalizedOwner) {
      throw new Error('No tienes permiso para modificar esta atención.')
    }
    const updated: ClinicalEncounterRow = {
      ...encounter,
      owner_id: normalizedOwner,
      updated_at: Date.now(),
    }
    await db.clinical_encounters.put(updated)
    return updated
  })
}

export async function softDeleteClinicalEncounter(id: string, ownerId: string): Promise<void> {
  const normalized = normalizeOwnerId(ownerId)
  await db.transaction('rw', db.clinical_encounters, async () => {
    const existing = await db.clinical_encounters.get(id)
    if (!existing || existing.deleted_at !== null) return
    if (existing.owner_id !== normalized) {
      throw new Error('No tienes permiso para eliminar esta atención.')
    }
    const now = Date.now()
    await db.clinical_encounters.put({
      ...existing,
      deleted_at: now,
      updated_at: now,
    })
  })
}
