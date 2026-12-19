import type { AuthUser, DeviceSecurityProfile } from '../auth'

export type EncounterType = 'acute' | 'chronic' | 'pregnancy'

export type AgeGroup =
  | 'any'
  | 'neonate_infant'
  | 'pediatric'
  | 'adolescent'
  | 'adult'
  | 'older_adult'
  | 'pregnant'

export interface AnamnesisSectionDef {
  id: string
  key: string
  label: string
  hint?: string
  required?: boolean
}

export interface VitalSignDef {
  id: string
  key: string
  label: string
  unit?: string
  enabled: boolean
  normal_hint?: string
}

export interface PhysicalExamSegmentDef {
  id: string
  key: string
  label: string
  enabled: boolean
  normal_text?: string
}

export interface ClinicalTemplateRow {
  id: string
  owner_id: string
  is_system: boolean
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
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export interface EncounterDiagnosisItem {
  id: string
  code?: string
  system?: 'icd11'
  label: string
}

export interface EncounterExamItem {
  id: string
  name: string
  selected: boolean
  notes?: string
}

export interface EncounterTemplateSnapshot {
  title: string
  encounter_type: EncounterType
  age_group: AgeGroup
  anamnesis_sections: AnamnesisSectionDef[]
  vital_signs: VitalSignDef[]
  physical_exam_segments: PhysicalExamSegmentDef[]
}

export interface ClinicalEncounterRow {
  id: string
  owner_id: string
  template_id: string
  template_title_snapshot: string
  encounter_type: EncounterType
  status: 'draft' | 'completed'
  alias: string
  sections_snapshot: EncounterTemplateSnapshot
  anamnesis_raw_text: string
  anamnesis_sections_data: Record<string, string>
  vital_signs_data: Record<string, string>
  physical_exam_data: Record<string, string>
  diagnoses: EncounterDiagnosisItem[]
  pertinent_exams: EncounterExamItem[]
  plan_notes: string
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export const ENCOUNTER_TYPE_LABELS: Record<EncounterType, string> = {
  acute: 'Agudo',
  chronic: 'Crónico',
  pregnancy: 'Embarazo',
}

export const AGE_GROUP_LABELS: Record<AgeGroup, string> = {
  any: 'Todas las edades',
  neonate_infant: 'Neonato / Lactante',
  pediatric: 'Pediátrico',
  adolescent: 'Adolescente',
  adult: 'Adulto',
  older_adult: 'Persona mayor',
  pregnant: 'Gestante',
}

export function resolveClinicalOwnerId(
  user: AuthUser | null | undefined,
  securityProfile: Pick<DeviceSecurityProfile, 'ownerEmail'> | null | undefined,
): string {
  const userEmail = user?.email?.trim().toLowerCase()
  if (userEmail) return userEmail
  const profileEmail = securityProfile?.ownerEmail?.trim().toLowerCase()
  if (profileEmail) return profileEmail
  return 'local'
}

function slugifyKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function buildUniqueKey(
  rawCandidate: string,
  fallbackId: string,
  used: ReadonlySet<string>,
): string {
  const base = slugifyKey(rawCandidate) || slugifyKey(fallbackId) || 'item'
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base}_${suffix++}`
  }
  return candidate
}
