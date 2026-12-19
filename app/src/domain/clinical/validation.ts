import {
  buildUniqueKey,
  type AgeGroup,
  type AnamnesisSectionDef,
  type ClinicalEncounterRow,
  type ClinicalTemplateRow,
  type EncounterDiagnosisItem,
  type EncounterExamItem,
  type EncounterTemplateSnapshot,
  type EncounterType,
  type PhysicalExamSegmentDef,
  type VitalSignDef,
} from './types'

const VALID_ENCOUNTER_TYPES = new Set<EncounterType>(['acute', 'chronic', 'pregnancy'])
const VALID_AGE_GROUPS = new Set<AgeGroup>([
  'any',
  'neonate_infant',
  'pediatric',
  'adolescent',
  'adult',
  'older_adult',
  'pregnant',
])

export interface ClinicalTemplateDraftInput {
  title: string
  description?: string
  encounter_type: EncounterType
  age_group: AgeGroup
  reason_tags: string[]
  anamnesis_sections: AnamnesisSectionDef[]
  vital_signs: VitalSignDef[]
  physical_exam_segments: PhysicalExamSegmentDef[]
  default_exam_suggestions: string[]
  default_notes?: string
}

export interface NormalizedClinicalTemplateDraft {
  title: string
  description: string
  encounter_type: EncounterType
  age_group: AgeGroup
  reason_tags: string[]
  anamnesis_sections: AnamnesisSectionDef[]
  vital_signs: VitalSignDef[]
  physical_exam_segments: PhysicalExamSegmentDef[]
  default_exam_suggestions: string[]
  default_notes?: string
}

export type ClinicalTemplateValidationResult =
  | { ok: true; value: NormalizedClinicalTemplateDraft }
  | { ok: false; error: string }

function dedupeTrimmedStrings(items: unknown[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    const lower = trimmed.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(trimmed)
  }
  return out
}

function normalizeAnamnesisSections(sections: AnamnesisSectionDef[]): AnamnesisSectionDef[] {
  const used = new Set<string>()
  const out: AnamnesisSectionDef[] = []
  for (const sec of sections) {
    const label = sec.label.trim()
    if (!label) continue
    const id = sec.id.trim() || `sec-${out.length + 1}`
    const key = buildUniqueKey(sec.key.trim() || label, id, used)
    used.add(key)
    const hint = sec.hint?.trim()
    out.push({
      id,
      key,
      label,
      ...(hint ? { hint } : {}),
      ...(sec.required ? { required: true } : {}),
    })
  }
  return out
}

function normalizeVitalSigns(items: VitalSignDef[]): VitalSignDef[] {
  const used = new Set<string>()
  const out: VitalSignDef[] = []
  for (const item of items) {
    const label = item.label.trim()
    if (!label) continue
    const id = item.id.trim() || `vs-${out.length + 1}`
    const key = buildUniqueKey(item.key.trim() || label, id, used)
    used.add(key)
    const unit = item.unit?.trim()
    const normalHint = item.normal_hint?.trim()
    out.push({
      id,
      key,
      label,
      ...(unit ? { unit } : {}),
      enabled: Boolean(item.enabled),
      ...(normalHint ? { normal_hint: normalHint } : {}),
    })
  }
  return out
}

function normalizeSegments(items: PhysicalExamSegmentDef[]): PhysicalExamSegmentDef[] {
  const used = new Set<string>()
  const out: PhysicalExamSegmentDef[] = []
  for (const item of items) {
    const label = item.label.trim()
    if (!label) continue
    const id = item.id.trim() || `pe-${out.length + 1}`
    const key = buildUniqueKey(item.key.trim() || label, id, used)
    used.add(key)
    const normalText = item.normal_text?.trim()
    out.push({
      id,
      key,
      label,
      enabled: Boolean(item.enabled),
      ...(normalText ? { normal_text: normalText } : {}),
    })
  }
  return out
}

export function validateClinicalTemplateDraft(
  input: ClinicalTemplateDraftInput,
): ClinicalTemplateValidationResult {
  const title = input.title.trim()
  if (!title) {
    return { ok: false, error: 'El nombre de la plantilla es obligatorio.' }
  }
  if (!VALID_ENCOUNTER_TYPES.has(input.encounter_type)) {
    return { ok: false, error: 'Tipo de anamnesis inválido.' }
  }
  if (!VALID_AGE_GROUPS.has(input.age_group)) {
    return { ok: false, error: 'Grupo etario inválido.' }
  }

  const anamnesis_sections = normalizeAnamnesisSections(input.anamnesis_sections)
  if (anamnesis_sections.length === 0) {
    return { ok: false, error: 'Agrega al menos una sección de anamnesis con nombre.' }
  }

  const defaultNotes = input.default_notes?.trim()
  return {
    ok: true,
    value: {
      title,
      description: input.description?.trim() ?? '',
      encounter_type: input.encounter_type,
      age_group: input.age_group,
      reason_tags: dedupeTrimmedStrings(input.reason_tags),
      anamnesis_sections,
      vital_signs: normalizeVitalSigns(input.vital_signs),
      physical_exam_segments: normalizeSegments(input.physical_exam_segments),
      default_exam_suggestions: dedupeTrimmedStrings(input.default_exam_suggestions),
      ...(defaultNotes ? { default_notes: defaultNotes } : {}),
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeStringRecord(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function sanitizeAnamnesisArray(raw: unknown): AnamnesisSectionDef[] {
  if (!Array.isArray(raw)) return []
  const items: AnamnesisSectionDef[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.label !== 'string') continue
    items.push({
      id: typeof entry.id === 'string' ? entry.id : '',
      key: typeof entry.key === 'string' ? entry.key : '',
      label: entry.label,
      hint: typeof entry.hint === 'string' ? entry.hint : undefined,
      required: typeof entry.required === 'boolean' ? entry.required : undefined,
    })
  }
  return normalizeAnamnesisSections(items)
}

function sanitizeVitalArray(raw: unknown): VitalSignDef[] {
  if (!Array.isArray(raw)) return []
  const items: VitalSignDef[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.label !== 'string') continue
    items.push({
      id: typeof entry.id === 'string' ? entry.id : '',
      key: typeof entry.key === 'string' ? entry.key : '',
      label: entry.label,
      unit: typeof entry.unit === 'string' ? entry.unit : undefined,
      enabled: entry.enabled !== false,
      normal_hint: typeof entry.normal_hint === 'string' ? entry.normal_hint : undefined,
    })
  }
  return normalizeVitalSigns(items)
}

function sanitizeSegmentArray(raw: unknown): PhysicalExamSegmentDef[] {
  if (!Array.isArray(raw)) return []
  const items: PhysicalExamSegmentDef[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.label !== 'string') continue
    items.push({
      id: typeof entry.id === 'string' ? entry.id : '',
      key: typeof entry.key === 'string' ? entry.key : '',
      label: entry.label,
      enabled: entry.enabled !== false,
      normal_text: typeof entry.normal_text === 'string' ? entry.normal_text : undefined,
    })
  }
  return normalizeSegments(items)
}

export function sanitizeClinicalTemplate(raw: unknown): ClinicalTemplateRow | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null
  if (typeof raw.owner_id !== 'string' || !raw.owner_id.trim()) return null
  if (typeof raw.title !== 'string' || !raw.title.trim()) return null
  if (typeof raw.updated_at !== 'number' || !Number.isFinite(raw.updated_at)) return null

  const id = raw.id.trim()
  const ownerId = raw.owner_id.trim().toLowerCase()
  if (raw.is_system !== undefined && typeof raw.is_system !== 'boolean') {
    return null
  }
  if (raw.is_system === true || ownerId === 'system' || id.startsWith('sys-clin-tpl-')) {
    return null
  }

  const encounterType = raw.encounter_type as EncounterType
  const ageGroup = raw.age_group as AgeGroup
  if (!VALID_ENCOUNTER_TYPES.has(encounterType)) return null
  if (!VALID_AGE_GROUPS.has(ageGroup)) return null

  const deletedAt = typeof raw.deleted_at === 'number' && Number.isFinite(raw.deleted_at) ? raw.deleted_at : null
  const anamnesis = sanitizeAnamnesisArray(raw.anamnesis_sections)
  if (deletedAt === null && anamnesis.length === 0) return null

  const defaultNotes = typeof raw.default_notes === 'string' ? raw.default_notes.trim() : ''
  const createdAt = typeof raw.created_at === 'number' && Number.isFinite(raw.created_at) ? raw.created_at : raw.updated_at

  return {
    id,
    owner_id: ownerId,
    is_system: false,
    title: raw.title.trim(),
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    encounter_type: encounterType,
    age_group: ageGroup,
    reason_tags: Array.isArray(raw.reason_tags) ? dedupeTrimmedStrings(raw.reason_tags) : [],
    anamnesis_sections: anamnesis,
    vital_signs: sanitizeVitalArray(raw.vital_signs),
    physical_exam_segments: sanitizeSegmentArray(raw.physical_exam_segments),
    default_exam_suggestions: Array.isArray(raw.default_exam_suggestions)
      ? dedupeTrimmedStrings(raw.default_exam_suggestions)
      : [],
    ...(defaultNotes ? { default_notes: defaultNotes } : {}),
    created_at: createdAt,
    updated_at: raw.updated_at,
    deleted_at: deletedAt,
  }
}

function sanitizeSnapshot(raw: unknown): EncounterTemplateSnapshot | null {
  if (!isRecord(raw)) return null
  if (typeof raw.title !== 'string') return null
  const encounterType = raw.encounter_type as EncounterType
  const ageGroup = raw.age_group as AgeGroup
  if (!VALID_ENCOUNTER_TYPES.has(encounterType)) return null
  if (!VALID_AGE_GROUPS.has(ageGroup)) return null
  return {
    title: raw.title,
    encounter_type: encounterType,
    age_group: ageGroup,
    anamnesis_sections: sanitizeAnamnesisArray(raw.anamnesis_sections),
    vital_signs: sanitizeVitalArray(raw.vital_signs),
    physical_exam_segments: sanitizeSegmentArray(raw.physical_exam_segments),
  }
}

function sanitizeDiagnoses(raw: unknown): EncounterDiagnosisItem[] {
  if (!Array.isArray(raw)) return []
  const out: EncounterDiagnosisItem[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.label !== 'string') continue
    const label = entry.label.trim()
    if (!label) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `dx-${out.length + 1}`
    out.push({
      id,
      label,
      ...(typeof entry.code === 'string' && entry.code.trim() ? { code: entry.code.trim() } : {}),
      ...(entry.system === 'icd11' ? { system: 'icd11' } : {}),
    })
  }
  return out
}

function sanitizeExams(raw: unknown): EncounterExamItem[] {
  if (!Array.isArray(raw)) return []
  const out: EncounterExamItem[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue
    const name = entry.name.trim()
    if (!name) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `ex-${out.length + 1}`
    out.push({
      id,
      name,
      selected: Boolean(entry.selected),
      ...(typeof entry.notes === 'string' && entry.notes.trim() ? { notes: entry.notes.trim() } : {}),
    })
  }
  return out
}

export function sanitizeClinicalEncounter(raw: unknown): ClinicalEncounterRow | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null
  if (typeof raw.owner_id !== 'string' || !raw.owner_id.trim()) return null
  if (typeof raw.template_id !== 'string' || !raw.template_id.trim()) return null
  if (typeof raw.updated_at !== 'number' || !Number.isFinite(raw.updated_at)) return null

  const encounterType = raw.encounter_type as EncounterType
  if (!VALID_ENCOUNTER_TYPES.has(encounterType)) return null
  const status = raw.status
  if (status !== 'draft' && status !== 'completed') return null

  const snapshot = sanitizeSnapshot(raw.sections_snapshot)
  if (!snapshot) return null

  const deletedAt = typeof raw.deleted_at === 'number' && Number.isFinite(raw.deleted_at) ? raw.deleted_at : null
  const createdAt = typeof raw.created_at === 'number' && Number.isFinite(raw.created_at) ? raw.created_at : raw.updated_at

  return {
    id: raw.id.trim(),
    owner_id: raw.owner_id.trim().toLowerCase(),
    template_id: raw.template_id.trim(),
    template_title_snapshot:
      typeof raw.template_title_snapshot === 'string' ? raw.template_title_snapshot : snapshot.title,
    encounter_type: encounterType,
    status,
    alias: typeof raw.alias === 'string' ? raw.alias : '',
    sections_snapshot: snapshot,
    anamnesis_raw_text: typeof raw.anamnesis_raw_text === 'string' ? raw.anamnesis_raw_text : '',
    anamnesis_sections_data: sanitizeStringRecord(raw.anamnesis_sections_data),
    vital_signs_data: sanitizeStringRecord(raw.vital_signs_data),
    physical_exam_data: sanitizeStringRecord(raw.physical_exam_data),
    diagnoses: sanitizeDiagnoses(raw.diagnoses),
    pertinent_exams: sanitizeExams(raw.pertinent_exams),
    plan_notes: typeof raw.plan_notes === 'string' ? raw.plan_notes : '',
    created_at: createdAt,
    updated_at: raw.updated_at,
    deleted_at: deletedAt,
  }
}
