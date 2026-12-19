# Estudio / Laboral y Plantillas de Atención Clínica — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dividir SINDECON en los modos `Estudio` y `Laboral`, añadir plantillas de atención clínica por usuario (con 3 maestras base: *Agudo*, *Crónico*, *Embarazo*), crear el flujo de *Nueva atención* con borrador autoguardado y nota clínica copiable, y sincronizar ambos registros con Google Drive / ZIP sin mezclar cuentas ni romper backups previos.

**Architecture:** Enfoque A sin router: un hook `useAppMode` (`'study' | 'work'`) controla desde `App.tsx` si se renderiza el flujo actual de estudio o `ClinicalWorkstation` / `ClinicalEncounterView`. Los datos clínicos viven en dos tablas nuevas de Dexie v8 (`clinical_templates` y `clinical_encounters`), aisladas de `nodes`/`articles`/`search_chunks`, con `owner_id` resuelto desde email Google o `'local'`. La portabilidad y Google Drive Sync reutilizan `buildExportZip` / `importFromZip` con dos archivos JSON opcionales (`_clinical_templates.json`, `_clinical_encounters.json`) fusionados mediante LWW + tombstones.

**Tech Stack:** React 19, TypeScript 6, Vite 8, Tailwind CSS v4, Dexie 4 (IndexedDB), JSZip, Lucide React, Vitest 4 (`fake-indexeddb`), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-estudio-laboral-plantillas-atencion-design.md`

## Global Constraints

- Cero dependencias npm nuevas (no drag-and-drop externo; reordenamiento con botones `↑` / `↓`).
- `EXPORT_FORMAT_VERSION` permanece en `1` para retrocompatibilidad bidireccional de backups ZIP.
- Las 3 plantillas maestras (`sys-clin-tpl-acute`, `sys-clin-tpl-chronic`, `sys-clin-tpl-pregnancy`) usan `owner_id: 'system'` e `is_system: true`; son inmutables (solo clonables) y jamás se suben a Drive ni se sobrescriben en importación.
- `SEED_KEY = 'seeded_clinical_templates_v1'` en `db.meta`.
- `Fármacos` (`PharmaCheckModal`) vive únicamente en `ClinicalStationHeader` en ambos modos (sin duplicar botón en `ClinicalWorkstation`); `Mazos` se muestra solo en `Estudio`.
- Cuando Drive Sync exporta o calcula `getLocalMaxTimestamp`, filtra `clinical_templates` (excluyendo `is_system: true`) y `clinical_encounters` por `clinicalOwnerId` activo; el backup ZIP manual local respalda todo el equipo.
- Autoguardado con debounce de `400 ms`, más flush inmediato antes de cambiar de modo, copiar nota o finalizar atención.
- Todos los textos de UI y mensajes de error en español. Usar tokens CSS existentes (`--cl-*`, `--ch-*`), `BaseModal`, `ConfirmDialog`, `PILL_BTN_PRIMARY`, `PILL_BTN_SECONDARY`, `PILL_BTN_DANGER`, `CLINICAL_FIELD_CLASS` y `MedicalErrorBoundary`.
- Mantener los tests existentes pasando (en `app/`, ejecutar `npm test`, `npm run lint`, `npm run build` y E2E Playwright).

---

### Mapa de archivos

| Acción | Archivo | Responsabilidad |
| :--- | :--- | :--- |
| Create | `app/src/domain/clinical/types.ts` | Tipos puros, labels de `EncounterType` / `AgeGroup`, `resolveClinicalOwnerId`, `buildUniqueSectionKey`. |
| Create | `app/src/domain/clinical/presets.ts` | Definiciones puras de las 3 plantillas maestras (`Agudo`, `Crónico`, `Embarazo`). |
| Create | `app/src/domain/clinical/validation.ts` | Validación del editor y sanitización defensiva de filas JSON importadas. |
| Create | `app/src/domain/clinical/formatNote.ts` | Generador puro de texto clínico/Markdown (`formatEncounterNote`). |
| Create | `app/src/domain/clinical/merge.ts` | `mergeClinicalByIdLww` puro con tombstones y protección de `is_system`. |
| Modify | `app/src/db/db.ts` | Dexie v8 con tablas `clinical_templates` y `clinical_encounters`. |
| Create | `app/src/db/clinical.ts` | Seeding idempotente, CRUD, clonación, snapshot de atención y migración `'local' → email`. |
| Modify | `app/src/db/exportImport.ts` | Export/import opcional de `_clinical_templates.json` y `_clinical_encounters.json`. |
| Modify | `app/src/pwa/syncEngine.ts` | `getLocalMaxTimestamp({ clinicalOwnerId })` y `performGoogleDriveSync(..., { clinicalOwnerId })`. |
| Modify | `app/src/hooks/useGoogleSync.ts` | Aceptar `options?: { clinicalOwnerId?: string }` y propagarlo a `getLocalMaxTimestamp` y `performGoogleDriveSync`. |
| Create | `app/src/hooks/useAppMode.ts` | Estado `'study' | 'work'` persistido en `localStorage` (`sindecon_app_mode`). |
| Create | `app/src/components/clinical/ModeSwitcher.tsx` | Selector segmentado accesible `Estudio \| Laboral`. |
| Modify | `app/src/components/common/ClinicalStationHeader.tsx` | Props `appMode` y `onChangeAppMode`; renderizar `ModeSwitcher`; ocultar `Mazos` cuando `appMode === 'work'`. |
| Create | `app/src/components/clinical/ClinicalNoteCopyModal.tsx` | Modal de copia manual con `<textarea>` preseleccionado si falla el portapapeles. |
| Create | `app/src/components/clinical/ClinicalTemplateEditorModal.tsx` | Editor/clonador de plantillas con `↑` / `↓`, toggles y exámenes base. |
| Create | `app/src/components/clinical/ClinicalWorkstation.tsx` | Estación `Laboral`: banner migración `'local'`, borradores/atenciones recientes, plantillas filtrables y acciones. |
| Create | `app/src/components/clinical/ClinicalEncounterView.tsx` | Atención activa con autoguardado `400 ms`, aviso de privacidad, `"Rellenar normal"`, hipótesis, exámenes, plan y copia. |
| Modify | `app/src/components/dashboard/Dashboard.tsx` | Reenviar `appMode` y `onChangeAppMode` a `ClinicalStationHeader`. |
| Modify | `app/src/components/tree/FolderExplorerView.tsx` | Reenviar `appMode`, `onChangeAppMode` y `onOpenPharmaCheck` a `ClinicalStationHeader`. |
| Modify | `app/src/App.tsx` | Mover `useAuth` antes de `useGoogleSync`, sembrar plantillas clínicas, cablear `useAppMode`, montar `ClinicalWorkstation` / `ClinicalEncounterView` bajo `MedicalErrorBoundary`. |
| Test | `app/src/domain/clinical/*.test.ts`, `app/src/db/clinical.test.ts`, `app/src/db/exportImport.test.ts`, `app/src/pwa/syncEngine.test.ts`, `app/src/hooks/useAppMode.test.ts`, `app/src/components/clinical/*.test.ts`, `app/src/components/dashboard/Dashboard.test.ts`, `app/e2e/clinical-workstation.spec.ts` | Cobertura unitaria, integración y E2E. |

---

### Task 1: Dominio clínico base (`types.ts`, `presets.ts`, `validation.ts`)

**Files:**
- Create: `app/src/domain/clinical/types.ts`
- Create: `app/src/domain/clinical/presets.ts`
- Create: `app/src/domain/clinical/validation.ts`
- Test: `app/src/domain/clinical/presets.test.ts`
- Test: `app/src/domain/clinical/validation.test.ts`

**Interfaces:**
- Consumes: `AuthUser`, `DeviceSecurityProfile` from `../auth`.
- Produces:
  - `EncounterType = 'acute' | 'chronic' | 'pregnancy'`
  - `AgeGroup = 'any' | 'neonate_infant' | 'pediatric' | 'adolescent' | 'adult' | 'older_adult' | 'pregnant'`
  - `AnamnesisSectionDef`, `VitalSignDef`, `PhysicalExamSegmentDef`, `ClinicalTemplateRow`, `EncounterDiagnosisItem`, `EncounterExamItem`, `EncounterTemplateSnapshot`, `ClinicalEncounterRow`
  - `ENCOUNTER_TYPE_LABELS: Record<EncounterType, string>`, `AGE_GROUP_LABELS: Record<AgeGroup, string>`
  - `resolveClinicalOwnerId(user: AuthUser | null | undefined, securityProfile: Pick<DeviceSecurityProfile, 'ownerEmail'> | null | undefined): string`
  - `buildUniqueKey(label: string, fallbackId: string, used: ReadonlySet<string>): string`
  - `SYSTEM_CLINICAL_TEMPLATE_IDS = { acute: 'sys-clin-tpl-acute', chronic: 'sys-clin-tpl-chronic', pregnancy: 'sys-clin-tpl-pregnancy' } as const`
  - `SYSTEM_CLINICAL_TEMPLATES: readonly ClinicalTemplateRow[]`
  - `validateClinicalTemplateDraft(input: ClinicalTemplateDraftInput): ClinicalTemplateValidationResult`
  - `sanitizeClinicalTemplate(raw: unknown): ClinicalTemplateRow | null`
  - `sanitizeClinicalEncounter(raw: unknown): ClinicalEncounterRow | null`

- [ ] **Step 1: Write failing tests for presets and validation**

Create `app/src/domain/clinical/presets.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { SYSTEM_CLINICAL_TEMPLATES, SYSTEM_CLINICAL_TEMPLATE_IDS } from './presets'
import { resolveClinicalOwnerId } from './types'

describe('clinical presets & owner resolution', () => {
  it('resuelve owner_id priorizando user.email, luego securityProfile.ownerEmail y finalmente local', () => {
    expect(
      resolveClinicalOwnerId(
        { id: '1', name: 'Dra. A', method: 'google', loggedAt: 1, email: '  Dra.A@Ejemplo.CL ' },
        { ownerEmail: 'otro@ejemplo.cl' },
      ),
    ).toBe('dra.a@ejemplo.cl')

    expect(
      resolveClinicalOwnerId(
        { id: '2', name: 'PIN', method: 'pin', loggedAt: 1 },
        { ownerEmail: 'Medico@Clinica.CL' },
      ),
    ).toBe('medico@clinica.cl')

    expect(resolveClinicalOwnerId(null, { ownerEmail: null })).toBe('local')
    expect(resolveClinicalOwnerId(undefined, undefined)).toBe('local')
  })

  it('define las 3 plantillas maestras inmutables con IDs deterministas y claves únicas', () => {
    expect(SYSTEM_CLINICAL_TEMPLATES).toHaveLength(3)
    const ids = SYSTEM_CLINICAL_TEMPLATES.map((t) => t.id)
    expect(ids).toEqual([
      SYSTEM_CLINICAL_TEMPLATE_IDS.acute,
      SYSTEM_CLINICAL_TEMPLATE_IDS.chronic,
      SYSTEM_CLINICAL_TEMPLATE_IDS.pregnancy,
    ])

    for (const tpl of SYSTEM_CLINICAL_TEMPLATES) {
      expect(tpl.is_system).toBe(true)
      expect(tpl.owner_id).toBe('system')
      expect(tpl.deleted_at).toBeNull()
      expect(tpl.anamnesis_sections.length).toBeGreaterThanOrEqual(5)

      const aKeys = new Set(tpl.anamnesis_sections.map((s) => s.key))
      expect(aKeys.size).toBe(tpl.anamnesis_sections.length)

      const vKeys = new Set(tpl.vital_signs.map((v) => v.key))
      expect(vKeys.size).toBe(tpl.vital_signs.length)

      const sKeys = new Set(tpl.physical_exam_segments.map((s) => s.key))
      expect(sKeys.size).toBe(tpl.physical_exam_segments.length)
    }

    const pregnancy = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!
    expect(pregnancy.age_group).toBe('pregnant')
    expect(pregnancy.vital_signs.some((v) => v.key === 'lcf')).toBe(true)
    expect(pregnancy.vital_signs.some((v) => v.key === 'au')).toBe(true)
  })
})
```

Create `app/src/domain/clinical/validation.test.ts`:
```ts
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
})
```

- [ ] **Step 2: Run tests to verify failure**

Run in `app/`: `npx vitest run src/domain/clinical/presets.test.ts src/domain/clinical/validation.test.ts`  
Expected: FAIL with module not found errors for `./presets`, `./types`, `./validation`.

- [ ] **Step 3: Implement `types.ts`, `presets.ts`, and `validation.ts`**

Create `app/src/domain/clinical/types.ts`:
```ts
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
```

Create `app/src/domain/clinical/presets.ts`:
```ts
import type { ClinicalTemplateRow } from './types'

export const SYSTEM_CLINICAL_TEMPLATE_IDS = {
  acute: 'sys-clin-tpl-acute',
  chronic: 'sys-clin-tpl-chronic',
  pregnancy: 'sys-clin-tpl-pregnancy',
} as const

export const SYSTEM_CLINICAL_TEMPLATES: readonly ClinicalTemplateRow[] = [
  {
    id: SYSTEM_CLINICAL_TEMPLATE_IDS.acute,
    owner_id: 'system',
    is_system: true,
    title: 'Atención Aguda',
    description: 'Esquema orientado a consultas de urgencia y cuadros de inicio reciente.',
    encounter_type: 'acute',
    age_group: 'any',
    reason_tags: ['Urgencia', 'Dolor agudo', 'Fiebre', 'Disnea'],
    anamnesis_sections: [
      {
        id: 'acute-sec-mc',
        key: 'motivo_consulta',
        label: 'Motivo de consulta',
        hint: 'Síntoma principal y tiempo de evolución en palabras del paciente.',
        required: true,
      },
      {
        id: 'acute-sec-ap',
        key: 'anamnesis_proxima',
        label: 'Anamnesis próxima',
        hint: 'ALICIA, evolución temporal, síntomas acompañantes y banderas rojas.',
        required: true,
      },
      {
        id: 'acute-sec-ant',
        key: 'antecedentes',
        label: 'Antecedentes mórbidos y quirúrgicos',
        hint: 'Patologías crónicas relevantes, cirugías previas u hospitalizaciones.',
      },
      {
        id: 'acute-sec-farm',
        key: 'farmacos_alergias',
        label: 'Fármacos habituales y alergias',
        hint: 'Tratamiento actual, automedicación reciente y RAM/alergias conocidas.',
      },
      {
        id: 'acute-sec-ctx',
        key: 'contexto_exposiciones',
        label: 'Contexto y exposiciones recientes',
        hint: 'Contactos enfermos, viajes, ingesta sospechosa, hábitos o traumatismos.',
      },
      {
        id: 'acute-sec-rps',
        key: 'revision_sistemas',
        label: 'Revisión por sistemas dirigida',
        hint: 'Pertinentes positivos y negativos según hipótesis inicial.',
      },
    ],
    vital_signs: [
      { id: 'acute-vs-pa', key: 'pa', label: 'PA', unit: 'mmHg', enabled: true, normal_hint: '120/80' },
      { id: 'acute-vs-fc', key: 'fc', label: 'FC', unit: 'lpm', enabled: true, normal_hint: '60-100' },
      { id: 'acute-vs-fr', key: 'fr', label: 'FR', unit: 'rpm', enabled: true, normal_hint: '12-20' },
      { id: 'acute-vs-temp', key: 'temp', label: 'Temperatura', unit: '°C', enabled: true, normal_hint: '36.0-37.2' },
      { id: 'acute-vs-sat', key: 'sato2', label: 'SatO₂', unit: '%', enabled: true, normal_hint: '≥95' },
      { id: 'acute-vs-hgt', key: 'hgt', label: 'HGT / Glicemia', unit: 'mg/dL', enabled: false, normal_hint: '70-140' },
      { id: 'acute-vs-eva', key: 'eva', label: 'EVA dolor', unit: '/10', enabled: true, normal_hint: '0' },
    ],
    physical_exam_segments: [
      {
        id: 'acute-pe-gen',
        key: 'aspecto_general',
        label: 'Aspecto general',
        enabled: true,
        normal_text: 'Vigil, orientado, hidratado, en buen estado general, sin apremio respiratorio.',
      },
      {
        id: 'acute-pe-piel',
        key: 'piel_fanereos',
        label: 'Piel y fanéreos',
        enabled: true,
        normal_text: 'Piel tibia, bien perfundida, llene capilar <2 s, sin lesiones agudas.',
      },
      {
        id: 'acute-pe-cc',
        key: 'cabeza_cuello',
        label: 'Cabeza y cuello',
        enabled: true,
        normal_text: 'Cuello móvil, sin adenopatías palpables, sin ingurgitación yugular.',
      },
      {
        id: 'acute-pe-orl',
        key: 'orl',
        label: 'ORL',
        enabled: true,
        normal_text: 'Orofaringe húmeda sin exudados; otoscopia bilateral sin alteraciones.',
      },
      {
        id: 'acute-pe-cp',
        key: 'cardiopulmonar',
        label: 'Cardiopulmonar',
        enabled: true,
        normal_text: 'RR2T sin soplos. MP(+) bilateral sin ruidos agregados.',
      },
      {
        id: 'acute-pe-abd',
        key: 'abdomen',
        label: 'Abdomen',
        enabled: true,
        normal_text: 'Blando, depresible, indoloro, RHA(+), sin signos de irritación peritoneal.',
      },
      {
        id: 'acute-pe-ext',
        key: 'extremidades',
        label: 'Extremidades',
        enabled: true,
        normal_text: 'Simétricas, sin edema ni signos de TVP, pulsos distales conservados.',
      },
      {
        id: 'acute-pe-neuro',
        key: 'neurologico',
        label: 'Neurológico',
        enabled: true,
        normal_text: 'GCS 15, sin focalidad neurológica ni signos meníngeos.',
      },
      {
        id: 'acute-pe-osteo',
        key: 'osteomuscular',
        label: 'Osteomuscular',
        enabled: false,
        normal_text: 'Rangos articulares conservados, sin aumento de volumen ni dolor focal.',
      },
    ],
    default_exam_suggestions: [
      'Hemograma',
      'PCR',
      'Perfil bioquímico / ELP',
      'Orina completa / urocultivo',
      'Rx tórax',
      'ECG',
    ],
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
  },
  {
    id: SYSTEM_CLINICAL_TEMPLATE_IDS.chronic,
    owner_id: 'system',
    is_system: true,
    title: 'Control Crónico',
    description: 'Esquema para seguimiento de patologías crónicas, adherencia y riesgo cardiovascular.',
    encounter_type: 'chronic',
    age_group: 'adult',
    reason_tags: ['HTA', 'DM2', 'Dislipidemia', 'Control crónico'],
    anamnesis_sections: [
      {
        id: 'chronic-sec-mc',
        key: 'motivo_control',
        label: 'Motivo de control',
        hint: 'Patologías en seguimiento y motivo específico del control.',
        required: true,
      },
      {
        id: 'chronic-sec-evo',
        key: 'evolucion_control',
        label: 'Evolución desde último control y síntomas actuales',
        hint: 'Cambios clínicos, síntomas cardinales o eventos intercurrentes.',
        required: true,
      },
      {
        id: 'chronic-sec-adh',
        key: 'adherencia_automonitoreo',
        label: 'Adherencia farmacológica, RAM y automonitoreo',
        hint: 'Cumplimiento, efectos adversos, registros domiciliarios de PA/glicemias/peso.',
      },
      {
        id: 'chronic-sec-ant',
        key: 'antecedentes_cronicos',
        label: 'Antecedentes crónicos, complicaciones y hospitalizaciones',
        hint: 'Daño de órgano blanco, cirugías u hospitalizaciones recientes.',
      },
      {
        id: 'chronic-sec-farm',
        key: 'farmacos_alergias',
        label: 'Fármacos actuales y alergias',
        hint: 'Dosis, frecuencia, cambios recientes y alergias medicamentosas.',
      },
      {
        id: 'chronic-sec-frcv',
        key: 'habitos_frcv',
        label: 'Hábitos y factores de riesgo cardiovascular',
        hint: 'Tabaco, alcohol, actividad física, dieta, sueño y contexto psicosocial.',
      },
      {
        id: 'chronic-sec-tam',
        key: 'tamizajes_pendientes',
        label: 'Tamizajes, vacunas y controles pendientes',
        hint: 'Fondo de ojo, pie diabético, mamografía/PAP, inmunizaciones.',
      },
    ],
    vital_signs: [
      { id: 'chronic-vs-pa', key: 'pa', label: 'PA', unit: 'mmHg', enabled: true, normal_hint: '<130/80' },
      { id: 'chronic-vs-fc', key: 'fc', label: 'FC', unit: 'lpm', enabled: true, normal_hint: '60-100' },
      { id: 'chronic-vs-peso', key: 'peso', label: 'Peso', unit: 'kg', enabled: true },
      { id: 'chronic-vs-talla', key: 'talla', label: 'Talla', unit: 'cm', enabled: true },
      { id: 'chronic-vs-imc', key: 'imc', label: 'IMC', unit: 'kg/m²', enabled: true, normal_hint: '18.5-24.9' },
      { id: 'chronic-vs-ca', key: 'circ_abd', label: 'Circ. abdominal', unit: 'cm', enabled: true },
      { id: 'chronic-vs-sat', key: 'sato2', label: 'SatO₂', unit: '%', enabled: false, normal_hint: '≥95' },
      { id: 'chronic-vs-hgt', key: 'hgt', label: 'HGT / Glicemia', unit: 'mg/dL', enabled: false, normal_hint: '70-130' },
    ],
    physical_exam_segments: [
      {
        id: 'chronic-pe-gen',
        key: 'aspecto_general',
        label: 'Aspecto general',
        enabled: true,
        normal_text: 'En buen estado general, vigil, orientado, colaborador.',
      },
      {
        id: 'chronic-pe-piel',
        key: 'piel_fanereos',
        label: 'Piel y fanéreos',
        enabled: true,
        normal_text: 'Bien hidratada y perfundida, sin lesiones sospechosas.',
      },
      {
        id: 'chronic-pe-cc',
        key: 'cabeza_cuello',
        label: 'Cabeza y cuello',
        enabled: true,
        normal_text: 'Sin adenopatías ni bocio palpable, sin ingurgitación yugular.',
      },
      {
        id: 'chronic-pe-cp',
        key: 'cardiopulmonar',
        label: 'Cardiopulmonar',
        enabled: true,
        normal_text: 'RR2T sin soplos. MP(+) bilateral sin agregados.',
      },
      {
        id: 'chronic-pe-abd',
        key: 'abdomen',
        label: 'Abdomen',
        enabled: true,
        normal_text: 'Blando, depresible, indoloro, sin visceromegalias.',
      },
      {
        id: 'chronic-pe-ext',
        key: 'extremidades_pies',
        label: 'Extremidades / pulsos / pies',
        enabled: true,
        normal_text: 'Sin edema, pulsos pedios y tibiales posteriores presentes; piel íntegra sin úlceras.',
      },
      {
        id: 'chronic-pe-neuro',
        key: 'neurologico',
        label: 'Neurológico básico',
        enabled: true,
        normal_text: 'Orientado, sin focalidad motora ni sensitiva; monofilamento conservado.',
      },
    ],
    default_exam_suggestions: [
      'Perfil lipídico',
      'HbA1c',
      'Glicemia en ayunas',
      'Creatinina / VFG / RAC',
      'ELP',
      'TSH',
      'ECG',
    ],
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
  },
  {
    id: SYSTEM_CLINICAL_TEMPLATE_IDS.pregnancy,
    owner_id: 'system',
    is_system: true,
    title: 'Consulta / Control de Embarazo',
    description: 'Esquema obstétrico con edad gestacional, signos de alarma y examen materno-fetal.',
    encounter_type: 'pregnancy',
    age_group: 'pregnant',
    reason_tags: ['Embarazo', 'Control prenatal', 'Obstetricia'],
    anamnesis_sections: [
      {
        id: 'preg-sec-mc',
        key: 'motivo_eg',
        label: 'Motivo de consulta y edad gestacional',
        hint: 'Motivo, FUR, edad gestacional por eco precoz y FPP.',
        required: true,
      },
      {
        id: 'preg-sec-alarma',
        key: 'sintomas_obstetricos',
        label: 'Síntomas obstétricos y signos de alarma',
        hint: 'Metrorragia, pérdida de líquido, cefalea/fosfenos/epigastralgia, dinámica uterina, movimientos fetales.',
        required: true,
      },
      {
        id: 'preg-sec-fo',
        key: 'formula_obstetrica',
        label: 'Fórmula obstétrica e historia previa',
        hint: 'Gesta / Para / Abortos / Cesáreas, complicaciones en embarazos previos.',
      },
      {
        id: 'preg-sec-evo',
        key: 'evolucion_examenes_actual',
        label: 'Evolución y exámenes del embarazo actual',
        hint: 'Controles previos, grupo/Rh, VIH/VDRL, urocultivo, PTOG, ecografías.',
      },
      {
        id: 'preg-sec-ant',
        key: 'antecedentes',
        label: 'Antecedentes mórbidos, quirúrgicos y familiares',
        hint: 'HTA, DM, trombofilias, tiroides, antecedentes familiares relevantes.',
      },
      {
        id: 'preg-sec-farm',
        key: 'farmacos_suplementos',
        label: 'Fármacos, suplementos y alergias',
        hint: 'Ácido fólico, hierro, calcio, medicación habitual y alergias.',
      },
      {
        id: 'preg-sec-rps',
        key: 'revision_sistemas',
        label: 'Revisión por sistemas dirigida',
        hint: 'Síntomas urinarios, digestivos, respiratorios y ánimo.',
      },
    ],
    vital_signs: [
      { id: 'preg-vs-pa', key: 'pa', label: 'PA', unit: 'mmHg', enabled: true, normal_hint: '<140/90' },
      { id: 'preg-vs-fc', key: 'fc', label: 'FC', unit: 'lpm', enabled: true, normal_hint: '60-100' },
      { id: 'preg-vs-fr', key: 'fr', label: 'FR', unit: 'rpm', enabled: true, normal_hint: '12-20' },
      { id: 'preg-vs-temp', key: 'temp', label: 'Temperatura', unit: '°C', enabled: true, normal_hint: '36.0-37.2' },
      { id: 'preg-vs-sat', key: 'sato2', label: 'SatO₂', unit: '%', enabled: true, normal_hint: '≥95' },
      { id: 'preg-vs-peso', key: 'peso', label: 'Peso', unit: 'kg', enabled: true },
      { id: 'preg-vs-talla', key: 'talla', label: 'Talla', unit: 'cm', enabled: true },
      { id: 'preg-vs-imc', key: 'imc', label: 'IMC', unit: 'kg/m²', enabled: true },
      { id: 'preg-vs-au', key: 'au', label: 'Altura uterina', unit: 'cm', enabled: true },
      { id: 'preg-vs-lcf', key: 'lcf', label: 'LCF', unit: 'lpm', enabled: true, normal_hint: '110-160' },
    ],
    physical_exam_segments: [
      {
        id: 'preg-pe-gen',
        key: 'aspecto_general',
        label: 'Aspecto general',
        enabled: true,
        normal_text: 'En buen estado general, vigil, orientada, bien hidratada.',
      },
      {
        id: 'preg-pe-piel',
        key: 'piel_mucosas',
        label: 'Piel y mucosas',
        enabled: true,
        normal_text: 'Piel y mucosas rosadas, sin palidez ni petequias.',
      },
      {
        id: 'preg-pe-cc',
        key: 'cabeza_cuello',
        label: 'Cabeza y cuello',
        enabled: true,
        normal_text: 'Sin adenopatías ni bocio palpable.',
      },
      {
        id: 'preg-pe-cp',
        key: 'cardiopulmonar',
        label: 'Cardiopulmonar',
        enabled: true,
        normal_text: 'RR2T sin soplos. MP(+) bilateral sin agregados.',
      },
      {
        id: 'preg-pe-abd',
        key: 'abdomen_utero',
        label: 'Abdomen / útero y maniobras de Leopold',
        enabled: true,
        normal_text: 'Útero grávido acorde a EG, tono normal, indoloro, sin dinámica uterina palpable.',
      },
      {
        id: 'preg-pe-gineco',
        key: 'gineco_obstetrico',
        label: 'Gineco-obstétrico (según indicación)',
        enabled: false,
        normal_text: 'Genitales externos sin lesiones, sin sangrado ni pérdida de líquido.',
      },
      {
        id: 'preg-pe-ext',
        key: 'extremidades_edema',
        label: 'Extremidades / edema / reflejos',
        enabled: true,
        normal_text: 'Sin edema patológico ni signos de TVP; ROT simétricos sin clonus.',
      },
      {
        id: 'preg-pe-neuro',
        key: 'neurologico',
        label: 'Neurológico básico',
        enabled: true,
        normal_text: 'Vigil, orientada, sin focalidad neurológica.',
      },
    ],
    default_exam_suggestions: [
      'Hemograma',
      'Grupo y Rh / Coombs indirecto',
      'Glicemia / PTOG 75g',
      'Orina completa / urocultivo',
      'VDRL/RPR',
      'VIH',
      'AgsHB',
      'Chagas (según contexto)',
      'Ecografía obstétrica',
    ],
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
  },
]
```

Create `app/src/domain/clinical/validation.ts`:
```ts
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

  const encounterType = raw.encounter_type as EncounterType
  const ageGroup = raw.age_group as AgeGroup
  if (!VALID_ENCOUNTER_TYPES.has(encounterType)) return null
  if (!VALID_AGE_GROUPS.has(ageGroup)) return null

  const anamnesis = sanitizeAnamnesisArray(raw.anamnesis_sections)
  if (raw.deleted_at === null && anamnesis.length === 0) return null

  const defaultNotes = typeof raw.default_notes === 'string' ? raw.default_notes.trim() : ''
  const deletedAt = typeof raw.deleted_at === 'number' && Number.isFinite(raw.deleted_at) ? raw.deleted_at : null
  const createdAt = typeof raw.created_at === 'number' && Number.isFinite(raw.created_at) ? raw.created_at : raw.updated_at

  return {
    id: raw.id.trim(),
    owner_id: raw.owner_id.trim(),
    is_system: Boolean(raw.is_system),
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
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `dx-${out.length + 1}`
    out.push({
      id,
      label: entry.label,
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
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `ex-${out.length + 1}`
    out.push({
      id,
      name: entry.name,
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
    owner_id: raw.owner_id.trim(),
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
```

- [ ] **Step 4: Run tests to verify pass**

Run in `app/`: `npx vitest run src/domain/clinical/presets.test.ts src/domain/clinical/validation.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinical/types.ts app/src/domain/clinical/presets.ts app/src/domain/clinical/validation.ts app/src/domain/clinical/presets.test.ts app/src/domain/clinical/validation.test.ts
git commit -m "feat(clinical): add core clinical types, 3 system presets, and validation"
```

---

### Task 2: Generador de nota clínica (`formatNote.ts`) y merge LWW (`merge.ts`)

**Files:**
- Create: `app/src/domain/clinical/formatNote.ts`
- Create: `app/src/domain/clinical/merge.ts`
- Test: `app/src/domain/clinical/formatNote.test.ts`
- Test: `app/src/domain/clinical/merge.test.ts`

**Interfaces:**
- Consumes: `ClinicalEncounterRow`, `ENCOUNTER_TYPE_LABELS` from `./types`.
- Produces:
  - `formatEncounterNote(encounter: ClinicalEncounterRow): string`
  - `mergeClinicalByIdLww<T extends { id: string; updated_at: number; deleted_at: number | null; is_system?: boolean }>(local: readonly T[], incoming: readonly T[], options?: { protectSystem?: boolean }): T[]`

- [ ] **Step 1: Write failing tests for `formatEncounterNote` and `mergeClinicalByIdLww`**

Create `app/src/domain/clinical/formatNote.test.ts`:
```ts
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
```

Create `app/src/domain/clinical/merge.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { mergeClinicalByIdLww } from './merge'

describe('mergeClinicalByIdLww', () => {
  it('aplica LWW por updated_at y ante empate favorece tombstone (deleted_at !== null)', () => {
    const local = [
      { id: 'a', updated_at: 10, deleted_at: null, title: 'v1' },
      { id: 'b', updated_at: 20, deleted_at: null, title: 'alive' },
      { id: 'c', updated_at: 30, deleted_at: 30, title: 'local-deleted' },
    ]
    const incoming = [
      { id: 'a', updated_at: 15, deleted_at: null, title: 'v2' },
      { id: 'b', updated_at: 20, deleted_at: 20, title: 'deleted-tie' },
      { id: 'c', updated_at: 25, deleted_at: null, title: 'stale-alive' },
      { id: 'd', updated_at: 5, deleted_at: null, title: 'new' },
    ]

    const merged = mergeClinicalByIdLww(local, incoming)
    const byId = new Map(merged.map((r) => [r.id, r]))
    expect(byId.get('a')?.title).toBe('v2')
    expect(byId.get('b')?.deleted_at).toBe(20)
    expect(byId.get('c')?.deleted_at).toBe(30)
    expect(byId.get('d')?.title).toBe('new')
  })

  it('no sobrescribe plantillas locales con is_system: true cuando protectSystem está activo', () => {
    const local = [{ id: 'sys-1', updated_at: 0, deleted_at: null, is_system: true, title: 'Oficial' }]
    const incoming = [{ id: 'sys-1', updated_at: 9999, deleted_at: 9999, is_system: false, title: 'Hack' }]

    const merged = mergeClinicalByIdLww(local, incoming, { protectSystem: true })
    expect(merged).toHaveLength(1)
    expect(merged[0].title).toBe('Oficial')
    expect(merged[0].is_system).toBe(true)
  })
})
```

- [ ] **Step 2: Run tests to verify failure**

Run in `app/`: `npx vitest run src/domain/clinical/formatNote.test.ts src/domain/clinical/merge.test.ts`  
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `formatNote.ts` and `merge.ts`**

Create `app/src/domain/clinical/formatNote.ts`:
```ts
import { ENCOUNTER_TYPE_LABELS, type ClinicalEncounterRow } from './types'

export function formatEncounterNote(encounter: ClinicalEncounterRow): string {
  const typeLabel = ENCOUNTER_TYPE_LABELS[encounter.encounter_type]
  const alias = encounter.alias.trim()
  const titleBase = `${encounter.template_title_snapshot} (${typeLabel})`
  const header = alias ? `# ${alias} — ${titleBase}` : `# ${titleBase}`
  const blocks: string[] = [header]

  const anamnesisLines: string[] = []
  for (const sec of encounter.sections_snapshot.anamnesis_sections) {
    const val = (encounter.anamnesis_sections_data[sec.key] ?? '').trim()
    if (val) {
      anamnesisLines.push(`**${sec.label}:** ${val}`)
    }
  }
  if (anamnesisLines.length > 0) {
    blocks.push(`## Anamnesis\n${anamnesisLines.join('\n')}`)
  }

  const vitalParts: string[] = []
  for (const vs of encounter.sections_snapshot.vital_signs) {
    if (!vs.enabled) continue
    const val = (encounter.vital_signs_data[vs.key] ?? '').trim()
    if (!val) continue
    vitalParts.push(vs.unit ? `${vs.label}: ${val} ${vs.unit}` : `${vs.label}: ${val}`)
  }
  if (vitalParts.length > 0) {
    blocks.push(`## Signos vitales\n${vitalParts.join(' · ')}`)
  }

  const segmentLines: string[] = []
  for (const seg of encounter.sections_snapshot.physical_exam_segments) {
    if (!seg.enabled) continue
    const val = (encounter.physical_exam_data[seg.key] ?? '').trim()
    if (val) {
      segmentLines.push(`**${seg.label}:** ${val}`)
    }
  }
  if (segmentLines.length > 0) {
    blocks.push(`## Examen físico segmentario\n${segmentLines.join('\n')}`)
  }

  const dxLines: string[] = []
  for (const dx of encounter.diagnoses) {
    const label = dx.label.trim()
    if (!label) continue
    if (dx.system === 'icd11' && dx.code?.trim()) {
      dxLines.push(`- ${label} [CIE-11: ${dx.code.trim()}]`)
    } else {
      dxLines.push(`- ${label}`)
    }
  }
  if (dxLines.length > 0) {
    blocks.push(`## Hipótesis diagnósticas\n${dxLines.join('\n')}`)
  }

  const examLines: string[] = []
  for (const ex of encounter.pertinent_exams) {
    if (!ex.selected) continue
    const name = ex.name.trim()
    if (!name) continue
    const notes = ex.notes?.trim()
    examLines.push(notes ? `- ${name} (${notes})` : `- ${name}`)
  }
  if (examLines.length > 0) {
    blocks.push(`## Exámenes pertinentes\n${examLines.join('\n')}`)
  }

  const plan = encounter.plan_notes.trim()
  if (plan) {
    blocks.push(`## Plan / Indicaciones\n${plan}`)
  }

  return blocks.join('\n\n')
}
```

Create `app/src/domain/clinical/merge.ts`:
```ts
export interface MergeableClinicalRow {
  id: string
  updated_at: number
  deleted_at: number | null
  is_system?: boolean
}

export function mergeClinicalByIdLww<T extends MergeableClinicalRow>(
  local: readonly T[],
  incoming: readonly T[],
  options?: { protectSystem?: boolean },
): T[] {
  const protectSystem = options?.protectSystem === true
  const map = new Map<string, T>()

  for (const row of local) {
    map.set(row.id, row)
  }

  for (const inc of incoming) {
    if (protectSystem && inc.is_system) continue
    const existing = map.get(inc.id)
    if (!existing) {
      map.set(inc.id, inc)
      continue
    }
    if (protectSystem && existing.is_system) continue

    if (inc.updated_at > existing.updated_at) {
      map.set(inc.id, inc)
    } else if (inc.updated_at === existing.updated_at) {
      if (inc.deleted_at !== null && existing.deleted_at === null) {
        map.set(inc.id, inc)
      }
    }
  }

  return Array.from(map.values())
}
```

- [ ] **Step 4: Run tests to verify pass**

Run in `app/`: `npx vitest run src/domain/clinical/formatNote.test.ts src/domain/clinical/merge.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinical/formatNote.ts app/src/domain/clinical/merge.ts app/src/domain/clinical/formatNote.test.ts app/src/domain/clinical/merge.test.ts
git commit -m "feat(clinical): add note formatter and LWW merge helper"
```

---

### Task 3: Dexie v8 (`db.ts`) y capa de persistencia (`db/clinical.ts`)

**Files:**
- Modify: `app/src/db/db.ts`
- Create: `app/src/db/clinical.ts`
- Test: `app/src/db/clinical.test.ts`

**Interfaces:**
- Consumes: `ClinicalTemplateRow`, `ClinicalEncounterRow`, `SYSTEM_CLINICAL_TEMPLATES`, `validateClinicalTemplateDraft`, `ClinicalTemplateDraftInput`.
- Produces:
  - `db.clinical_templates: Table<ClinicalTemplateRow, string>`
  - `db.clinical_encounters: Table<ClinicalEncounterRow, string>`
  - `CLINICAL_TEMPLATES_SEED_KEY = 'seeded_clinical_templates_v1'`
  - `seedClinicalTemplatesIfNeeded(): Promise<boolean>`
  - `listVisibleClinicalTemplates(ownerId: string): Promise<ClinicalTemplateRow[]>`
  - `listVisibleClinicalEncounters(ownerId: string): Promise<ClinicalEncounterRow[]>`
  - `countUnclaimedLocalClinicalRecords(): Promise<{ templates: number; encounters: number }>`
  - `claimLocalClinicalRecords(targetOwnerId: string): Promise<{ templates: number; encounters: number }>`
  - `createClinicalTemplate(ownerId: string, draft: ClinicalTemplateDraftInput): Promise<ClinicalTemplateRow>`
  - `updateClinicalTemplate(id: string, ownerId: string, draft: ClinicalTemplateDraftInput): Promise<ClinicalTemplateRow>`
  - `cloneClinicalTemplate(sourceId: string, ownerId: string, customTitle?: string): Promise<ClinicalTemplateRow>`
  - `softDeleteClinicalTemplate(id: string, ownerId: string): Promise<void>`
  - `createEncounterFromTemplate(template: ClinicalTemplateRow, ownerId: string): Promise<ClinicalEncounterRow>`
  - `saveClinicalEncounter(encounter: ClinicalEncounterRow): Promise<ClinicalEncounterRow>`
  - `softDeleteClinicalEncounter(id: string, ownerId: string): Promise<void>`

- [ ] **Step 1: Write failing integration tests in `app/src/db/clinical.test.ts`**

Create `app/src/db/clinical.test.ts`:
```ts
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
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/db/clinical.test.ts`  
Expected: FAIL because `clinical_templates` / `clinical_encounters` and `src/db/clinical.ts` do not exist.

- [ ] **Step 3: Bump `app/src/db/db.ts` to version 8 and create `app/src/db/clinical.ts`**

In `app/src/db/db.ts`, import `ClinicalTemplateRow` and `ClinicalEncounterRow` from `../domain/clinical/types`, add the two `Table` properties to `KbDatabase`, and add:
```ts
    this.version(8).stores({
      clinical_templates: 'id, owner_id, encounter_type, updated_at',
      clinical_encounters: 'id, owner_id, template_id, status, updated_at',
    })
```

Create `app/src/db/clinical.ts`:
```ts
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
  const all = await db.clinical_templates
    .filter((t) => t.deleted_at === null && (t.owner_id === 'system' || t.owner_id === ownerId))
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
  const all = await db.clinical_encounters
    .filter((e) => e.deleted_at === null && e.owner_id === ownerId)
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
  const normalized = targetOwnerId.trim().toLowerCase()
  if (!normalized || normalized === 'local') {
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
    owner_id: ownerId,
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
  const existing = await db.clinical_templates.get(id)
  if (!existing || existing.deleted_at !== null) {
    throw new Error('La plantilla no existe.')
  }
  if (existing.is_system) {
    throw new Error('Las plantillas maestras no se pueden editar; duplícala para personalizarla.')
  }
  if (existing.owner_id !== ownerId) {
    throw new Error('No tienes permiso para editar esta plantilla.')
  }
  const checked = validateClinicalTemplateDraft(draft)
  if (!checked.ok) throw new Error(checked.error)
  const updated: ClinicalTemplateRow = {
    ...existing,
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
  const source = await db.clinical_templates.get(sourceId)
  if (!source || source.deleted_at !== null) {
    throw new Error('La plantilla origen no existe.')
  }
  if (!source.is_system && source.owner_id !== ownerId) {
    throw new Error('No tienes permiso para duplicar esta plantilla.')
  }
  const now = Date.now()
  const row: ClinicalTemplateRow = {
    ...structuredClone(source),
    id: newId(),
    owner_id: ownerId,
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
  const existing = await db.clinical_templates.get(id)
  if (!existing || existing.deleted_at !== null) return
  if (existing.is_system) {
    throw new Error('Las plantillas maestras no se pueden eliminar.')
  }
  if (existing.owner_id !== ownerId) {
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
    owner_id: ownerId,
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
  const updated: ClinicalEncounterRow = {
    ...encounter,
    updated_at: Date.now(),
  }
  await db.clinical_encounters.put(updated)
  return updated
}

export async function softDeleteClinicalEncounter(id: string, ownerId: string): Promise<void> {
  const existing = await db.clinical_encounters.get(id)
  if (!existing || existing.deleted_at !== null) return
  if (existing.owner_id !== ownerId) {
    throw new Error('No tienes permiso para eliminar esta atención.')
  }
  const now = Date.now()
  await db.clinical_encounters.put({
    ...existing,
    deleted_at: now,
    updated_at: now,
  })
}
```

- [ ] **Step 4: Run tests to verify pass**

Run in `app/`: `npx vitest run src/db/clinical.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/db/db.ts app/src/db/clinical.ts app/src/db/clinical.test.ts
git commit -m "feat(db): add Dexie v8 clinical_templates and clinical_encounters layer"
```

---

### Task 4: Portabilidad ZIP y Google Drive Sync por `clinicalOwnerId`

**Files:**
- Modify: `app/src/db/exportImport.ts`
- Modify: `app/src/pwa/syncEngine.ts`
- Modify: `app/src/hooks/useGoogleSync.ts`
- Test: `app/src/db/exportImport.test.ts`
- Test: `app/src/pwa/syncEngine.test.ts`

**Interfaces:**
- Consumes: `db.clinical_templates`, `db.clinical_encounters`, `sanitizeClinicalTemplate`, `sanitizeClinicalEncounter`, `mergeClinicalByIdLww`.
- Produces:
  - `buildExportZip(options?: { clinicalOwnerId?: string }): Promise<JSZip>`
  - `exportToZip(options?: { clinicalOwnerId?: string }): Promise<Blob>`
  - `getLocalMaxTimestamp(options?: { clinicalOwnerId?: string }): Promise<number>`
  - `performGoogleDriveSync(token: string, onProgress?: SyncProgressCallback, options?: { clinicalOwnerId?: string }): Promise<SyncEngineResult>`
  - `useGoogleSync(options?: { clinicalOwnerId?: string })`

- [ ] **Step 1: Add failing tests in `app/src/db/exportImport.test.ts` and `app/src/pwa/syncEngine.test.ts`**

Append to `app/src/db/exportImport.test.ts`:
```ts
describe('clinical templates & encounters ZIP portability', () => {
  it('exporta solo plantillas no-sistema y atenciones filtrando por clinicalOwnerId, e ignora corruptos al importar', async () => {
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await seedClinicalTemplatesIfNeeded()

    const tplA = await createClinicalTemplate('a@cl.cl', {
      title: 'Tpl A',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const tplB = await createClinicalTemplate('b@cl.cl', {
      title: 'Tpl B',
      encounter_type: 'chronic',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const encA = await createEncounterFromTemplate(tplA, 'a@cl.cl')
    await createEncounterFromTemplate(tplB, 'b@cl.cl')

    const zip = await buildExportZip({ clinicalOwnerId: 'a@cl.cl' })
    const rawTpls = JSON.parse(await zip.file('_clinical_templates.json')!.async('string'))
    const rawEncs = JSON.parse(await zip.file('_clinical_encounters.json')!.async('string'))
    expect(rawTpls.map((t: { id: string }) => t.id)).toEqual([tplA.id])
    expect(rawEncs.map((e: { id: string }) => e.id)).toEqual([encA.id])

    // Inyectar entrada corrupta + simular pérdida local y reimportar
    rawTpls.push({ broken: true })
    zip.file('_clinical_templates.json', JSON.stringify(rawTpls))
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await seedClinicalTemplatesIfNeeded()

    const blob = await zip.generateAsync({ type: 'blob' })
    await importFromZip(blob)

    expect((await db.clinical_templates.get(tplA.id))?.title).toBe('Tpl A')
    expect((await db.clinical_encounters.get(encA.id))?.owner_id).toBe('a@cl.cl')
    expect(await db.clinical_templates.get('sys-clin-tpl-acute')).toBeDefined()
  })

  it('omite archivos clínicos cuando no hay registros propios y sigue importando ZIP antiguos', async () => {
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await seedClinicalTemplatesIfNeeded()

    const zip = await buildExportZip()
    expect(zip.file('_clinical_templates.json')).toBeNull()
    expect(zip.file('_clinical_encounters.json')).toBeNull()

    await expect(importFromZip(await zip.generateAsync({ type: 'blob' }))).resolves.toBeDefined()
  })
})
```
*(Add imports at top of `exportImport.test.ts` for `seedClinicalTemplatesIfNeeded`, `createClinicalTemplate`, `createEncounterFromTemplate` from `./clinical` and `buildExportZip`, `importFromZip` if not already imported.)*

Append to `app/src/pwa/syncEngine.test.ts`:
```ts
describe('getLocalMaxTimestamp clinical awareness', () => {
  it('ignora plantillas is_system y filtra por clinicalOwnerId cuando se provee', async () => {
    await db.nodes.clear()
    await db.flashcards.clear()
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await db.clinical_templates.put({
      ...SYSTEM_CLINICAL_TEMPLATES[0],
      updated_at: 999999,
    })
    expect(await getLocalMaxTimestamp({ clinicalOwnerId: 'a@cl.cl' })).toBe(0)

    await db.clinical_templates.put({
      ...SYSTEM_CLINICAL_TEMPLATES[0],
      id: 'user-a',
      owner_id: 'a@cl.cl',
      is_system: false,
      updated_at: 5000,
    })
    await db.clinical_templates.put({
      ...SYSTEM_CLINICAL_TEMPLATES[0],
      id: 'user-b',
      owner_id: 'b@cl.cl',
      is_system: false,
      updated_at: 8000,
    })
    expect(await getLocalMaxTimestamp({ clinicalOwnerId: 'a@cl.cl' })).toBe(5000)
    expect(await getLocalMaxTimestamp()).toBe(8000)
  })
})
```

- [ ] **Step 2: Run tests to verify failure**

Run in `app/`: `npx vitest run src/db/exportImport.test.ts src/pwa/syncEngine.test.ts`  
Expected: FAIL because `buildExportZip` does not accept options / write `_clinical_*.json` and `getLocalMaxTimestamp` ignores clinical tables.

- [ ] **Step 3: Implement changes in `exportImport.ts`, `syncEngine.ts`, and `useGoogleSync.ts`**

In `app/src/db/exportImport.ts`:
- Import `mergeClinicalByIdLww` from `../domain/clinical/merge`, `sanitizeClinicalTemplate` & `sanitizeClinicalEncounter` from `../domain/clinical/validation`, and `type ClinicalEncounterRow, type ClinicalTemplateRow` from `../domain/clinical/types`.
- Change `buildExportZip(options?: { clinicalOwnerId?: string }): Promise<JSZip>` and `exportToZip(options?: { clinicalOwnerId?: string }): Promise<Blob>` (forwarding `options`).
- Inside `buildExportZip`, after `_clinical_marks.json`:
```ts
  const clinicalOwnerId = options?.clinicalOwnerId?.trim().toLowerCase()
  const clinicalTemplates = await db.clinical_templates
    .filter(
      (t) =>
        !t.is_system &&
        (!clinicalOwnerId || t.owner_id === clinicalOwnerId),
    )
    .toArray()
  if (clinicalTemplates.length > 0) {
    zip.file('_clinical_templates.json', JSON.stringify(clinicalTemplates, null, 2))
  }

  const clinicalEncounters = await db.clinical_encounters
    .filter((e) => !clinicalOwnerId || e.owner_id === clinicalOwnerId)
    .toArray()
  if (clinicalEncounters.length > 0) {
    zip.file('_clinical_encounters.json', JSON.stringify(clinicalEncounters, null, 2))
  }
```
- Inside `importFromZip`, right after step 7 (`_clinical_marks.json`) and before `deduplicateSystemNodes()`:
```ts
  // 8) Plantillas clínicas de atención opcionales (merge LWW + tombstones, protege maestras).
  const clinicalTemplatesFile = zip.file('_clinical_templates.json')
  if (clinicalTemplatesFile) {
    try {
      const parsed = JSON.parse(await clinicalTemplatesFile.async('string'))
      if (Array.isArray(parsed)) {
        const incoming: ClinicalTemplateRow[] = []
        for (const raw of parsed) {
          const clean = sanitizeClinicalTemplate(raw)
          if (clean) incoming.push(clean)
          else console.warn('Plantilla clínica inválida omitida en importación ZIP.')
        }
        if (incoming.length > 0) {
          await db.transaction('rw', [db.clinical_templates], async () => {
            const localRows = await db.clinical_templates.toArray()
            const merged = mergeClinicalByIdLww(localRows, incoming, { protectSystem: true })
            await db.clinical_templates.bulkPut(merged)
          })
        }
      }
    } catch (e) {
      console.warn('No se pudieron restaurar las plantillas clínicas del zip:', e)
    }
  }

  // 9) Atenciones clínicas opcionales (merge LWW + tombstones).
  const clinicalEncountersFile = zip.file('_clinical_encounters.json')
  if (clinicalEncountersFile) {
    try {
      const parsed = JSON.parse(await clinicalEncountersFile.async('string'))
      if (Array.isArray(parsed)) {
        const incoming: ClinicalEncounterRow[] = []
        for (const raw of parsed) {
          const clean = sanitizeClinicalEncounter(raw)
          if (clean) incoming.push(clean)
          else console.warn('Atención clínica inválida omitida en importación ZIP.')
        }
        if (incoming.length > 0) {
          await db.transaction('rw', [db.clinical_encounters], async () => {
            const localRows = await db.clinical_encounters.toArray()
            const merged = mergeClinicalByIdLww(localRows, incoming)
            await db.clinical_encounters.bulkPut(merged)
          })
        }
      }
    } catch (e) {
      console.warn('No se pudieron restaurar las atenciones clínicas del zip:', e)
    }
  }
```

In `app/src/pwa/syncEngine.ts`:
- Update `getLocalMaxTimestamp(options?: { clinicalOwnerId?: string }): Promise<number>`:
```ts
export async function getLocalMaxTimestamp(options?: {
  clinicalOwnerId?: string
}): Promise<number> {
  const clinicalOwnerId = options?.clinicalOwnerId?.trim().toLowerCase()
  const [nodes, flashcards, clinicalTemplates, clinicalEncounters] = await Promise.all([
    db.nodes.toArray(),
    db.flashcards.toArray(),
    db.clinical_templates
      .filter((t) => !t.is_system && (!clinicalOwnerId || t.owner_id === clinicalOwnerId))
      .toArray(),
    db.clinical_encounters
      .filter((e) => !clinicalOwnerId || e.owner_id === clinicalOwnerId)
      .toArray(),
  ])
  let max = 0
  for (const n of nodes) if (n.updated_at > max) max = n.updated_at
  for (const fc of flashcards) if (fc.updated_at > max) max = fc.updated_at
  for (const t of clinicalTemplates) if (t.updated_at > max) max = t.updated_at
  for (const e of clinicalEncounters) if (e.updated_at > max) max = e.updated_at
  return max
}
```
- Update `performGoogleDriveSync(token: string, onProgress?: SyncProgressCallback, options?: { clinicalOwnerId?: string })`:
  - Pass `options` to `getLocalMaxTimestamp(options)` and all 3 `exportToZip(options)` calls (lines 297, 408, 501).

In `app/src/hooks/useGoogleSync.ts`:
- Update `export function useGoogleSync(options?: { clinicalOwnerId?: string })`.
- Extract `const clinicalOwnerId = options?.clinicalOwnerId`.
- Pass `{ clinicalOwnerId }` to `useLiveQuery(() => getLocalMaxTimestamp({ clinicalOwnerId }), [clinicalOwnerId], 0)` and to `performGoogleDriveSync(activeToken, (p) => setSyncProgress(p), { clinicalOwnerId })` (add `clinicalOwnerId` to `runDriveSyncWithProgress` dependency array).

- [ ] **Step 4: Run tests to verify pass**

Run in `app/`: `npx vitest run src/db/exportImport.test.ts src/pwa/syncEngine.test.ts src/hooks/useGoogleSync.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/db/exportImport.ts app/src/pwa/syncEngine.ts app/src/hooks/useGoogleSync.ts app/src/db/exportImport.test.ts app/src/pwa/syncEngine.test.ts
git commit -m "feat(sync): sync clinical templates and encounters scoped by owner_id"
```

---

### Task 5: `useAppMode`, `ModeSwitcher` y actualización de `ClinicalStationHeader`

**Files:**
- Create: `app/src/hooks/useAppMode.ts`
- Create: `app/src/components/clinical/ModeSwitcher.tsx`
- Modify: `app/src/components/common/ClinicalStationHeader.tsx`
- Test: `app/src/hooks/useAppMode.test.ts`
- Test: `app/src/components/clinical/ModeSwitcher.test.ts`
- Modify: `app/src/components/dashboard/Dashboard.test.ts`

**Interfaces:**
- Produces:
  - `AppMode = 'study' | 'work'`
  - `APP_MODE_STORAGE_KEY = 'sindecon_app_mode'`
  - `readStoredAppMode(storage?: Pick<Storage, 'getItem'> | null): AppMode`
  - `writeStoredAppMode(mode: AppMode, storage?: Pick<Storage, 'setItem'> | null): void`
  - `useAppMode(): { mode: AppMode; setMode: (next: AppMode) => void }`
  - `ModeSwitcher({ mode, onChange }: { mode: AppMode; onChange: (next: AppMode) => void })`
  - `ClinicalStationHeaderProps`: agrega `appMode?: AppMode` y `onChangeAppMode?: (mode: AppMode) => void`. Oculta `Mazos` cuando `appMode === 'work'`.

- [ ] **Step 1: Write failing tests**

Create `app/src/hooks/useAppMode.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { APP_MODE_STORAGE_KEY, readStoredAppMode, writeStoredAppMode } from './useAppMode'

function createMemStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
  }
}

describe('useAppMode storage helpers', () => {
  it('usa study por defecto ante ausencia, valor inválido o storage nulo', () => {
    expect(readStoredAppMode(null)).toBe('study')
    expect(readStoredAppMode(createMemStorage())).toBe('study')
    expect(readStoredAppMode(createMemStorage({ [APP_MODE_STORAGE_KEY]: 'invalid' }))).toBe('study')
  })

  it('persiste y recupera work', () => {
    const store = createMemStorage()
    writeStoredAppMode('work', store)
    expect(readStoredAppMode(store)).toBe('work')
  })
})
```

Create `app/src/components/clinical/ModeSwitcher.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ModeSwitcher } from './ModeSwitcher'

describe('ModeSwitcher', () => {
  it('renderiza tablist accesible con Estudio y Laboral', () => {
    const html = renderToStaticMarkup(createElement(ModeSwitcher, { mode: 'work', onChange: () => {} }))
    expect(html).toContain('role="tablist"')
    expect(html).toContain('data-testid="mode-switch-study"')
    expect(html).toContain('data-testid="mode-switch-work"')
    expect(html).toContain('aria-selected="true"')
  })
})
```

Append test in `app/src/components/dashboard/Dashboard.test.ts`:
```ts
  it('renderiza ModeSwitcher en cabecera y oculta Mazos en modo Laboral manteniendo Fármacos', () => {
    const html = renderToStaticMarkup(
      createElement(ClinicalStationHeader, {
        left: createElement('div', null, 'Laboral'),
        appMode: 'work',
        onChangeAppMode: () => {},
        onOpenDecks: () => {},
        onOpenPharmaCheck: () => {},
      }),
    )
    expect(html).toContain('data-testid="mode-switch-work"')
    expect(html).not.toContain('data-testid="header-decks-btn"')
    expect(html).toContain('data-testid="header-pharma-btn"')
  })
```

- [ ] **Step 2: Run tests to verify failure**

Run in `app/`: `npx vitest run src/hooks/useAppMode.test.ts src/components/clinical/ModeSwitcher.test.ts src/components/dashboard/Dashboard.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `useAppMode.ts`, `ModeSwitcher.tsx`, and update `ClinicalStationHeader.tsx`**

Create `app/src/hooks/useAppMode.ts`:
```ts
import { useCallback, useState } from 'react'

export type AppMode = 'study' | 'work'
export const APP_MODE_STORAGE_KEY = 'sindecon_app_mode'

export function readStoredAppMode(
  storage?: Pick<Storage, 'getItem'> | null,
): AppMode {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null
    const raw = target?.getItem(APP_MODE_STORAGE_KEY)
    return raw === 'work' ? 'work' : 'study'
  } catch {
    return 'study'
  }
}

export function writeStoredAppMode(
  mode: AppMode,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null
    target?.setItem(APP_MODE_STORAGE_KEY, mode)
  } catch {
    // Modo privado o cuota restringida.
  }
}

export function useAppMode() {
  const [mode, setModeState] = useState<AppMode>(() => readStoredAppMode())
  const setMode = useCallback((next: AppMode) => {
    setModeState(next)
    writeStoredAppMode(next)
  }, [])
  return { mode, setMode }
}
```

Create `app/src/components/clinical/ModeSwitcher.tsx`:
```tsx
import { BookOpen, Stethoscope } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import type { AppMode } from '../../hooks/useAppMode'

export interface ModeSwitcherProps {
  mode: AppMode
  onChange: (next: AppMode) => void
}

const ITEMS: Array<{ id: AppMode; label: string; Icon: typeof BookOpen }> = [
  { id: 'study', label: 'Estudio', Icon: BookOpen },
  { id: 'work', label: 'Laboral', Icon: Stethoscope },
]

export function ModeSwitcher({ mode, onChange }: ModeSwitcherProps) {
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      onChange(mode === 'study' ? 'work' : 'study')
    }
  }

  return (
    <div
      role="tablist"
      aria-label="Modo de trabajo"
      onKeyDown={handleKeyDown}
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] p-0.5"
    >
      {ITEMS.map(({ id, label, Icon }) => {
        const active = mode === id
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            data-testid={`mode-switch-${id}`}
            onClick={() => onChange(id)}
            className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${
              active
                ? 'bg-[var(--ch-accent-solid)] text-white shadow-xs'
                : 'text-[var(--cl-fg-2)] hover:text-[var(--cl-fg)]'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
```

In `app/src/components/common/ClinicalStationHeader.tsx`:
- Import `ModeSwitcher` and `type AppMode`.
- Add `appMode?: AppMode` and `onChangeAppMode?: (mode: AppMode) => void` to `ClinicalStationHeaderProps`.
- Render `left` and (if `onChangeAppMode`) `<ModeSwitcher mode={appMode} onChange={onChangeAppMode} />` inside `<div className="flex min-w-0 flex-wrap items-center gap-3">{left}{onChangeAppMode && <ModeSwitcher mode={appMode} onChange={onChangeAppMode} />}</div>` (defaulting `appMode = 'study'`).
- Guard `Mazos` button with `onOpenDecks && appMode !== 'work'`. Keep `onOpenPharmaCheck` visible in both modes.

- [ ] **Step 4: Run tests to verify pass**

Run in `app/`: `npx vitest run src/hooks/useAppMode.test.ts src/components/clinical/ModeSwitcher.test.ts src/components/dashboard/Dashboard.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/hooks/useAppMode.ts app/src/hooks/useAppMode.test.ts app/src/components/clinical/ModeSwitcher.tsx app/src/components/clinical/ModeSwitcher.test.ts app/src/components/common/ClinicalStationHeader.tsx app/src/components/dashboard/Dashboard.test.ts
git commit -m "feat(nav): add Estudio/Laboral ModeSwitcher in shared header"
```

---

### Task 6: `ClinicalNoteCopyModal.tsx` y `ClinicalTemplateEditorModal.tsx`

**Files:**
- Create: `app/src/components/clinical/ClinicalNoteCopyModal.tsx`
- Create: `app/src/components/clinical/ClinicalTemplateEditorModal.tsx`
- Test: `app/src/components/clinical/ClinicalTemplateEditorModal.test.ts`

**Interfaces:**
- Consumes: `BaseModal`, `PILL_BTN_PRIMARY`, `PILL_BTN_SECONDARY`, `CLINICAL_FIELD_CLASS` from `../common/DialogModal`; `AGE_GROUP_LABELS`, `ENCOUNTER_TYPE_LABELS`, `ClinicalTemplateRow`, `AgeGroup`, `EncounterType`, `AnamnesisSectionDef`, `VitalSignDef`, `PhysicalExamSegmentDef`; `validateClinicalTemplateDraft`, `ClinicalTemplateDraftInput`.
- Produces:
  - `ClinicalNoteCopyModal({ isOpen, noteText, onClose })`
  - `ClinicalTemplateEditorModal({ isOpen, mode, initialTemplate, onSave, onClose })` where `mode: 'create' | 'edit' | 'clone'`.

- [ ] **Step 1: Write failing test for `ClinicalTemplateEditorModal` and `ClinicalNoteCopyModal`**

Create `app/src/components/clinical/ClinicalTemplateEditorModal.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SYSTEM_CLINICAL_TEMPLATES } from '../../domain/clinical/presets'
import { ClinicalTemplateEditorModal } from './ClinicalTemplateEditorModal'
import { ClinicalNoteCopyModal } from './ClinicalNoteCopyModal'

describe('ClinicalTemplateEditorModal & ClinicalNoteCopyModal', () => {
  it('renderiza clonación de plantilla maestra con controles ↑/↓ y campos de examen físico', () => {
    const html = renderToStaticMarkup(
      createElement(ClinicalTemplateEditorModal, {
        isOpen: true,
        mode: 'clone',
        initialTemplate: SYSTEM_CLINICAL_TEMPLATES[0],
        onSave: async () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('data-testid="tpl-editor-title"')
    expect(html).toContain('data-testid="tpl-editor-type"')
    expect(html).toContain('data-testid="tpl-editor-age"')
    expect(html).toContain('Atención Aguda (copia)')
    expect(html).toContain('Orden de anamnesis')
    expect(html).toContain('Signos vitales')
    expect(html).toContain('Examen físico segmentario')
    expect(html).toContain('data-testid="tpl-sec-up-1"')
  })

  it('renderiza textarea seleccionable en ClinicalNoteCopyModal', () => {
    const html = renderToStaticMarkup(
      createElement(ClinicalNoteCopyModal, {
        isOpen: true,
        noteText: '# Nota de prueba',
        onClose: () => {},
      }),
    )
    expect(html).toContain('# Nota de prueba')
    expect(html).toContain('data-testid="clinical-copy-fallback-textarea"')
  })
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/components/clinical/ClinicalTemplateEditorModal.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `ClinicalNoteCopyModal.tsx` and `ClinicalTemplateEditorModal.tsx`**

Create `app/src/components/clinical/ClinicalNoteCopyModal.tsx`:
```tsx
import { useEffect, useRef } from 'react'
import { Copy } from 'lucide-react'
import { BaseModal, PILL_BTN_PRIMARY } from '../common/DialogModal'

export interface ClinicalNoteCopyModalProps {
  isOpen: boolean
  noteText: string
  onClose: () => void
}

export function ClinicalNoteCopyModal({
  isOpen,
  noteText,
  onClose,
}: ClinicalNoteCopyModalProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!isOpen) return
    const timer = setTimeout(() => {
      ref.current?.focus()
      ref.current?.select()
    }, 30)
    return () => clearTimeout(timer)
  }, [isOpen])

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Copiar nota clínica"
      subtitle="No se pudo acceder al portapapeles automático. Selecciona y copia el texto manualmente."
      icon={<Copy className="h-5 w-5" />}
      maxWidthClass="max-w-2xl"
      footer={
        <button type="button" className={PILL_BTN_PRIMARY} onClick={onClose}>
          Cerrar
        </button>
      }
    >
      <textarea
        ref={ref}
        readOnly
        value={noteText}
        data-testid="clinical-copy-fallback-textarea"
        aria-label="Texto de nota clínica"
        className="h-80 w-full resize-y rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] p-3 font-mono text-xs leading-relaxed text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
      />
    </BaseModal>
  )
}
```

Create `app/src/components/clinical/ClinicalTemplateEditorModal.tsx`:
```tsx
import { useState } from 'react'
import { ArrowDown, ArrowUp, FilePlus2, Plus, Trash2, X } from 'lucide-react'
import {
  BaseModal,
  CLINICAL_FIELD_CLASS,
  PILL_BTN_PRIMARY,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import {
  AGE_GROUP_LABELS,
  ENCOUNTER_TYPE_LABELS,
  type AgeGroup,
  type AnamnesisSectionDef,
  type ClinicalTemplateRow,
  type EncounterType,
  type PhysicalExamSegmentDef,
  type VitalSignDef,
} from '../../domain/clinical/types'
import {
  validateClinicalTemplateDraft,
  type ClinicalTemplateDraftInput,
} from '../../domain/clinical/validation'

export interface ClinicalTemplateEditorModalProps {
  isOpen: boolean
  mode: 'create' | 'edit' | 'clone'
  initialTemplate: ClinicalTemplateRow | null
  onSave: (draft: ClinicalTemplateDraftInput) => Promise<void>
  onClose: () => void
}

function makeTempId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta
  if (target < 0 || target >= list.length) return list
  const next = list.slice()
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  return next
}

export function ClinicalTemplateEditorModal({
  isOpen,
  mode,
  initialTemplate,
  onSave,
  onClose,
}: ClinicalTemplateEditorModalProps) {
  const isClone = mode === 'clone' || Boolean(initialTemplate?.is_system)
  const effectiveTitle = initialTemplate
    ? isClone
      ? `${initialTemplate.title} (copia)`
      : initialTemplate.title
    : ''

  const [title, setTitle] = useState(effectiveTitle)
  const [description, setDescription] = useState(initialTemplate?.description ?? '')
  const [encounterType, setEncounterType] = useState<EncounterType>(
    initialTemplate?.encounter_type ?? 'acute',
  )
  const [ageGroup, setAgeGroup] = useState<AgeGroup>(initialTemplate?.age_group ?? 'any')
  const [reasonTags, setReasonTags] = useState<string[]>(
    initialTemplate ? [...initialTemplate.reason_tags] : [],
  )
  const [tagInput, setTagInput] = useState('')
  const [sections, setSections] = useState<AnamnesisSectionDef[]>(
    initialTemplate
      ? structuredClone(initialTemplate.anamnesis_sections)
      : [{ id: makeTempId('sec'), key: 'motivo_consulta', label: 'Motivo de consulta', required: true }],
  )
  const [vitals, setVitals] = useState<VitalSignDef[]>(
    initialTemplate
      ? structuredClone(initialTemplate.vital_signs)
      : [
          { id: makeTempId('vs'), key: 'pa', label: 'PA', unit: 'mmHg', enabled: true },
          { id: makeTempId('vs'), key: 'fc', label: 'FC', unit: 'lpm', enabled: true },
        ],
  )
  const [segments, setSegments] = useState<PhysicalExamSegmentDef[]>(
    initialTemplate
      ? structuredClone(initialTemplate.physical_exam_segments)
      : [
          {
            id: makeTempId('pe'),
            key: 'aspecto_general',
            label: 'Aspecto general',
            enabled: true,
            normal_text: 'Vigil, orientado, en buen estado general.',
          },
        ],
  )
  const [examSuggestions, setExamSuggestions] = useState<string[]>(
    initialTemplate ? [...initialTemplate.default_exam_suggestions] : [],
  )
  const [examInput, setExamInput] = useState('')
  const [defaultNotes, setDefaultNotes] = useState(initialTemplate?.default_notes ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const addChip = (
    raw: string,
    list: string[],
    setList: (next: string[]) => void,
    clear: () => void,
  ) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    if (!list.some((x) => x.toLowerCase() === trimmed.toLowerCase())) {
      setList([...list, trimmed])
    }
    clear()
  }

  const handleSubmit = async () => {
    const draft: ClinicalTemplateDraftInput = {
      title,
      description,
      encounter_type: encounterType,
      age_group: ageGroup,
      reason_tags: reasonTags,
      anamnesis_sections: sections,
      vital_signs: vitals,
      physical_exam_segments: segments,
      default_exam_suggestions: examSuggestions,
      default_notes: defaultNotes,
    }
    const check = validateClinicalTemplateDraft(draft)
    if (!check.ok) {
      setError(check.error)
      return
    }
    setError(null)
    setSaving(true)
    try {
      await onSave(draft)
      onClose()
    } catch (e) {
      setError((e as Error)?.message || 'No se pudo guardar la plantilla.')
    } finally {
      setSaving(false)
    }
  }

  const heading =
    mode === 'edit' && !isClone
      ? 'Editar plantilla de atención'
      : isClone && initialTemplate
        ? 'Duplicar y personalizar plantilla'
        : 'Nueva plantilla de atención'

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={heading}
      subtitle="Define el orden de anamnesis, signos vitales, examen segmentario y exámenes base."
      icon={<FilePlus2 className="h-5 w-5" />}
      maxWidthClass="max-w-3xl"
      bodyClassName="max-h-[70vh] overflow-y-auto pr-1"
      footer={
        <>
          <button type="button" className={PILL_BTN_SECONDARY} onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button
            type="button"
            data-testid="tpl-editor-save"
            className={PILL_BTN_PRIMARY}
            onClick={() => void handleSubmit()}
            disabled={saving}
          >
            {saving ? 'Guardando…' : 'Guardar plantilla'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-5 text-xs">
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--cl-danger-border)] bg-[var(--cl-danger-soft)] px-3.5 py-2.5 font-medium text-[var(--cl-danger)]"
          >
            {error}
          </div>
        )}

        {/* 1. Datos básicos */}
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2 flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Nombre de la plantilla *</span>
            <input
              type="text"
              data-testid="tpl-editor-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ej. Cefalea adulto, Control niño sano…"
              className={CLINICAL_FIELD_CLASS}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Tipo de anamnesis</span>
            <select
              data-testid="tpl-editor-type"
              value={encounterType}
              onChange={(e) => setEncounterType(e.target.value as EncounterType)}
              className={CLINICAL_FIELD_CLASS}
            >
              {(Object.keys(ENCOUNTER_TYPE_LABELS) as EncounterType[]).map((k) => (
                <option key={k} value={k}>
                  {ENCOUNTER_TYPE_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Grupo etario</span>
            <select
              data-testid="tpl-editor-age"
              value={ageGroup}
              onChange={(e) => setAgeGroup(e.target.value as AgeGroup)}
              className={CLINICAL_FIELD_CLASS}
            >
              {(Object.keys(AGE_GROUP_LABELS) as AgeGroup[]).map((k) => (
                <option key={k} value={k}>
                  {AGE_GROUP_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="sm:col-span-2 flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Descripción breve</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Cuándo conviene usar esta plantilla"
              className={CLINICAL_FIELD_CLASS}
            />
          </label>
          <div className="sm:col-span-2 flex flex-col gap-1.5">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Motivos de consulta</span>
            <div className="flex gap-2">
              <input
                type="text"
                data-testid="tpl-editor-reason-input"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addChip(tagInput, reasonTags, setReasonTags, () => setTagInput(''))
                  }
                }}
                placeholder="Ej. Cefalea, disnea… y Enter"
                className={CLINICAL_FIELD_CLASS}
              />
              <button
                type="button"
                data-testid="tpl-editor-reason-add"
                className={PILL_BTN_SECONDARY}
                onClick={() => addChip(tagInput, reasonTags, setReasonTags, () => setTagInput(''))}
              >
                Agregar
              </button>
            </div>
            {reasonTags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {reasonTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-2.5 py-1 font-medium text-[var(--cl-fg-2)]"
                  >
                    {tag}
                    <button
                      type="button"
                      aria-label={`Quitar motivo ${tag}`}
                      onClick={() => setReasonTags(reasonTags.filter((x) => x !== tag))}
                      className="cursor-pointer text-[var(--cl-muted)] hover:text-[var(--cl-danger)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 2. Orden de anamnesis */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
              Orden de anamnesis
            </h3>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-2.5 py-1 font-semibold text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]"
              onClick={() =>
                setSections([
                  ...sections,
                  { id: makeTempId('sec'), key: '', label: 'Nueva sección' },
                ])
              }
            >
              <Plus className="h-3.5 w-3.5" /> Agregar sección
            </button>
          </div>
          {sections.map((sec, idx) => (
            <div
              key={sec.id}
              className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-2.5 sm:grid-cols-[1fr_1fr_auto]"
            >
              <input
                type="text"
                aria-label={`Sección de anamnesis ${idx + 1}`}
                value={sec.label}
                onChange={(e) => {
                  const next = sections.slice()
                  next[idx] = { ...sec, label: e.target.value }
                  setSections(next)
                }}
                placeholder="Nombre de sección"
                className={CLINICAL_FIELD_CLASS}
              />
              <input
                type="text"
                value={sec.hint ?? ''}
                onChange={(e) => {
                  const next = sections.slice()
                  next[idx] = { ...sec, hint: e.target.value }
                  setSections(next)
                }}
                placeholder="Guía breve opcional"
                className={CLINICAL_FIELD_CLASS}
              />
              <div className="flex items-center justify-end gap-1">
                <button
                  type="button"
                  data-testid={`tpl-sec-up-${idx}`}
                  disabled={idx === 0}
                  aria-label="Subir sección"
                  onClick={() => setSections(moveItem(sections, idx, -1))}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] disabled:opacity-35"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-testid={`tpl-sec-down-${idx}`}
                  disabled={idx === sections.length - 1}
                  aria-label="Bajar sección"
                  onClick={() => setSections(moveItem(sections, idx, 1))}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] disabled:opacity-35"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Eliminar sección"
                  onClick={() => setSections(sections.filter((_, i) => i !== idx))}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] text-[var(--cl-danger)] hover:bg-[var(--cl-danger-soft)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </section>

        {/* 3. Signos vitales */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
              Signos vitales
            </h3>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-2.5 py-1 font-semibold text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]"
              onClick={() =>
                setVitals([...vitals, { id: makeTempId('vs'), key: '', label: '', unit: '', enabled: true }])
              }
            >
              <Plus className="h-3.5 w-3.5" /> Agregar signo
            </button>
          </div>
          {vitals.map((vs, idx) => (
            <div
              key={vs.id}
              className="grid grid-cols-[auto_1fr_90px_1fr_auto] items-center gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-2"
            >
              <input
                type="checkbox"
                checked={vs.enabled}
                aria-label={`Activar ${vs.label || 'signo vital'}`}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, enabled: e.target.checked }
                  setVitals(next)
                }}
              />
              <input
                type="text"
                value={vs.label}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, label: e.target.value }
                  setVitals(next)
                }}
                placeholder="Etiqueta (ej. PA)"
                className={CLINICAL_FIELD_CLASS}
              />
              <input
                type="text"
                value={vs.unit ?? ''}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, unit: e.target.value }
                  setVitals(next)
                }}
                placeholder="Unidad"
                className={CLINICAL_FIELD_CLASS}
              />
              <input
                type="text"
                value={vs.normal_hint ?? ''}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, normal_hint: e.target.value }
                  setVitals(next)
                }}
                placeholder="Referencia normal"
                className={CLINICAL_FIELD_CLASS}
              />
              <button
                type="button"
                aria-label="Eliminar signo vital"
                onClick={() => setVitals(vitals.filter((_, i) => i !== idx))}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] text-[var(--cl-danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </section>

        {/* 4. Examen físico segmentario */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
              Examen físico segmentario
            </h3>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-2.5 py-1 font-semibold text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]"
              onClick={() =>
                setSegments([
                  ...segments,
                  { id: makeTempId('pe'), key: '', label: '', enabled: true, normal_text: '' },
                ])
              }
            >
              <Plus className="h-3.5 w-3.5" /> Agregar segmento
            </button>
          </div>
          {segments.map((seg, idx) => (
            <div
              key={seg.id}
              className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-2.5"
            >
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={seg.enabled}
                  aria-label={`Activar segmento ${seg.label || idx + 1}`}
                  onChange={(e) => {
                    const next = segments.slice()
                    next[idx] = { ...seg, enabled: e.target.checked }
                    setSegments(next)
                  }}
                />
                <input
                  type="text"
                  value={seg.label}
                  onChange={(e) => {
                    const next = segments.slice()
                    next[idx] = { ...seg, label: e.target.value }
                    setSegments(next)
                  }}
                  placeholder="Segmento (ej. Cardiopulmonar)"
                  className={CLINICAL_FIELD_CLASS}
                />
                <button
                  type="button"
                  aria-label="Eliminar segmento"
                  onClick={() => setSegments(segments.filter((_, i) => i !== idx))}
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] text-[var(--cl-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <input
                type="text"
                data-testid={`tpl-seg-normal-${idx}`}
                value={seg.normal_text ?? ''}
                onChange={(e) => {
                  const next = segments.slice()
                  next[idx] = { ...seg, normal_text: e.target.value }
                  setSegments(next)
                }}
                placeholder="Texto normal prellenable (opcional)"
                className={CLINICAL_FIELD_CLASS}
              />
            </div>
          ))}
        </section>

        {/* 5. Exámenes pertinentes base e indicaciones */}
        <section className="flex flex-col gap-2">
          <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
            Exámenes pertinentes base e indicaciones
          </h3>
          <div className="flex gap-2">
            <input
              type="text"
              value={examInput}
              onChange={(e) => setExamInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addChip(examInput, examSuggestions, setExamSuggestions, () => setExamInput(''))
                }
              }}
              placeholder="Ej. Hemograma, ECG… y Enter"
              className={CLINICAL_FIELD_CLASS}
            />
            <button
              type="button"
              className={PILL_BTN_SECONDARY}
              onClick={() =>
                addChip(examInput, examSuggestions, setExamSuggestions, () => setExamInput(''))
              }
            >
              Agregar
            </button>
          </div>
          {examSuggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {examSuggestions.map((ex) => (
                <span
                  key={ex}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-2.5 py-1 font-medium text-[var(--cl-fg-2)]"
                >
                  {ex}
                  <button
                    type="button"
                    aria-label={`Quitar examen ${ex}`}
                    onClick={() => setExamSuggestions(examSuggestions.filter((x) => x !== ex))}
                    className="cursor-pointer text-[var(--cl-muted)] hover:text-[var(--cl-danger)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">
              Indicaciones base (se precargan en Plan / Indicaciones)
            </span>
            <textarea
              value={defaultNotes}
              onChange={(e) => setDefaultNotes(e.target.value)}
              rows={2}
              placeholder="Signos de alarma o medidas generales por defecto…"
              className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3.5 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            />
          </label>
        </section>
      </div>
    </BaseModal>
  )
}
```

- [ ] **Step 4: Run test to verify pass**

Run in `app/`: `npx vitest run src/components/clinical/ClinicalTemplateEditorModal.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/components/clinical/ClinicalNoteCopyModal.tsx app/src/components/clinical/ClinicalTemplateEditorModal.tsx app/src/components/clinical/ClinicalTemplateEditorModal.test.ts
git commit -m "feat(clinical): add template editor and manual copy fallback modals"
```

---

### Task 7: `ClinicalWorkstation.tsx` y `ClinicalEncounterView.tsx`

**Files:**
- Create: `app/src/components/clinical/ClinicalEncounterView.tsx`
- Create: `app/src/components/clinical/ClinicalWorkstation.tsx`
- Test: `app/src/components/clinical/ClinicalWorkstation.test.ts`

**Interfaces:**
- Consumes: `db/clinical.ts`, `formatEncounterNote`, `ClinicalTemplateEditorModal`, `ClinicalNoteCopyModal`, `ClinicalStationHeader`, `ConfirmDialog`, `useLiveQuery`, `AppMode`.
- Produces:
  - `ClinicalEncounterView({ encounter, onSave, onCopyNote, onBack, onDelete })`
  - `ClinicalWorkstation(props: ClinicalWorkstationProps)` — acepta `ownerId`, `activeEncounterId`, `onChangeActiveEncounterId`, `onNotify`, y todas las props compartidas de `ClinicalStationHeader` (`appMode`, `onChangeAppMode`, `userName`, `theme`, `onToggleTheme`, `onOpenPharmaCheck`, `onOpenSecuritySettings`, `onLockTerminal`, props de Drive/Calendar/PWA).

- [ ] **Step 1: Write failing tests for `ClinicalWorkstation` and `ClinicalEncounterView`**

Create `app/src/components/clinical/ClinicalWorkstation.test.ts`:
```ts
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
  })
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/components/clinical/ClinicalWorkstation.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `ClinicalEncounterView.tsx` and `ClinicalWorkstation.tsx`**

Create `app/src/components/clinical/ClinicalEncounterView.tsx`:
```tsx
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCopy,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  CLINICAL_FIELD_CLASS,
  PILL_BTN_DANGER,
  PILL_BTN_PRIMARY,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import { formatEncounterNote } from '../../domain/clinical/formatNote'
import {
  ENCOUNTER_TYPE_LABELS,
  type ClinicalEncounterRow,
} from '../../domain/clinical/types'
import { ClinicalNoteCopyModal } from './ClinicalNoteCopyModal'

export interface ClinicalEncounterViewProps {
  encounter: ClinicalEncounterRow
  onSave: (next: ClinicalEncounterRow) => Promise<ClinicalEncounterRow>
  onBack: () => void
  onDelete: () => void
  onNotify?: (message: string) => void
}

type SaveStatus = 'saved' | 'saving' | 'error'

function tempItemId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

export function ClinicalEncounterView({
  encounter,
  onSave,
  onBack,
  onDelete,
  onNotify,
}: ClinicalEncounterViewProps) {
  const [draft, setDraft] = useState<ClinicalEncounterRow>(encounter)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved')
  const [dxInput, setDxInput] = useState('')
  const [examInput, setExamInput] = useState('')
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null)

  const latestDraftRef = useRef<ClinicalEncounterRow>(draft)
  const dirtyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const persistNow = useCallback(
    async (snapshot: ClinicalEncounterRow): Promise<boolean> => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      setSaveStatus('saving')
      try {
        await onSave(snapshot)
        dirtyRef.current = false
        setSaveStatus('saved')
        return true
      } catch {
        setSaveStatus('error')
        return false
      }
    },
    [onSave],
  )

  const scheduleSave = useCallback(
    (next: ClinicalEncounterRow) => {
      latestDraftRef.current = next
      dirtyRef.current = true
      setDraft(next)
      setSaveStatus('saving')
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        void persistNow(latestDraftRef.current)
      }, 400)
    },
    [persistNow],
  )

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (dirtyRef.current) {
        void onSave(latestDraftRef.current)
      }
    }
  }, [onSave])

  const handleBack = async () => {
    if (dirtyRef.current) await persistNow(latestDraftRef.current)
    onBack()
  }

  const handleCopy = async () => {
    if (dirtyRef.current) await persistNow(latestDraftRef.current)
    const note = formatEncounterNote(latestDraftRef.current)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable')
      await navigator.clipboard.writeText(note)
      onNotify?.('Nota clínica copiada al portapapeles.')
    } catch {
      setFallbackCopyText(note)
    }
  }

  const handleToggleFinish = async () => {
    const nextStatus = draft.status === 'completed' ? 'draft' : 'completed'
    const next: ClinicalEncounterRow = { ...latestDraftRef.current, status: nextStatus }
    latestDraftRef.current = next
    setDraft(next)
    const ok = await persistNow(next)
    if (ok) {
      onNotify?.(
        nextStatus === 'completed'
          ? 'Atención marcada como finalizada.'
          : 'Atención reabierta como borrador.',
      )
    }
  }

  const handleFillAllNormal = () => {
    const nextExam = { ...draft.physical_exam_data }
    for (const seg of draft.sections_snapshot.physical_exam_segments) {
      if (!seg.enabled || !seg.normal_text) continue
      if (!(nextExam[seg.key] ?? '').trim()) {
        nextExam[seg.key] = seg.normal_text
      }
    }
    scheduleSave({ ...draft, physical_exam_data: nextExam })
  }

  const addDiagnosis = () => {
    const label = dxInput.trim()
    if (!label) return
    scheduleSave({
      ...draft,
      diagnoses: [...draft.diagnoses, { id: tempItemId('dx'), label }],
    })
    setDxInput('')
  }

  const addExam = () => {
    const name = examInput.trim()
    if (!name) return
    scheduleSave({
      ...draft,
      pertinent_exams: [...draft.pertinent_exams, { id: tempItemId('ex'), name, selected: true }],
    })
    setExamInput('')
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 pb-20">
      {/* Barra superior */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cl-border)] pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            data-testid="encounter-back-btn"
            onClick={() => void handleBack()}
            className={PILL_BTN_SECONDARY}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Laboral</span>
          </button>
          <div className="min-w-0">
            <h1 className="m-0 truncate font-display text-lg font-extrabold text-[var(--cl-fg)]">
              {draft.template_title_snapshot}
            </h1>
            <p className="m-0 flex items-center gap-2 text-xs text-[var(--cl-muted)]">
              <span>{ENCOUNTER_TYPE_LABELS[draft.encounter_type]}</span>
              <span>·</span>
              <span
                data-testid="encounter-save-status"
                className={
                  saveStatus === 'error'
                    ? 'font-semibold text-[var(--cl-danger)]'
                    : saveStatus === 'saving'
                      ? 'text-[var(--cl-warn)]'
                      : 'text-[var(--cl-success)]'
                }
              >
                {saveStatus === 'saving'
                  ? 'Guardando…'
                  : saveStatus === 'error'
                    ? 'Error al guardar'
                    : 'Guardado'}
              </span>
              {saveStatus === 'error' && (
                <button
                  type="button"
                  onClick={() => void persistNow(latestDraftRef.current)}
                  className="cursor-pointer underline text-[var(--cl-diagnostic)]"
                >
                  Reintentar
                </button>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="encounter-copy-note"
            className={PILL_BTN_PRIMARY}
            onClick={() => void handleCopy()}
          >
            <ClipboardCopy className="h-3.5 w-3.5" />
            <span>Copiar nota</span>
          </button>
          <button
            type="button"
            data-testid="encounter-finish-btn"
            className={PILL_BTN_SECONDARY}
            onClick={() => void handleToggleFinish()}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>{draft.status === 'completed' ? 'Reabrir borrador' : 'Finalizar'}</span>
          </button>
          <button
            type="button"
            data-testid="encounter-delete-btn"
            className={PILL_BTN_DANGER}
            onClick={onDelete}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Eliminar</span>
          </button>
        </div>
      </div>

      {/* Aviso de privacidad */}
      <div className="mb-5 flex items-start gap-2 rounded-xl border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] px-3.5 py-2.5 text-xs text-[var(--cl-warn)]">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Evita ingresar nombre completo, RUT u otros identificadores del paciente si usas
          sincronización con Google Drive.
        </span>
      </div>

      <div className="flex flex-col gap-6">
        {/* Alias */}
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-[var(--cl-fg-2)]">
            Alias / etiqueta opcional (sin datos identificables)
          </span>
          <input
            type="text"
            data-testid="encounter-alias-input"
            value={draft.alias}
            onChange={(e) => scheduleSave({ ...draft, alias: e.target.value })}
            placeholder="Ej. Control HTA 64a — box 2"
            className={CLINICAL_FIELD_CLASS}
          />
        </label>

        {/* Anamnesis */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">Anamnesis</h2>

          <div className="flex flex-col gap-1.5 rounded-xl border border-dashed border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)]/50 p-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--cl-diagnostic)]">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Notas rápidas / relato desordenado (ordenamiento IA/ML en próximo módulo)</span>
            </div>
            <textarea
              data-testid="encounter-raw-anamnesis"
              value={draft.anamnesis_raw_text}
              onChange={(e) => scheduleSave({ ...draft, anamnesis_raw_text: e.target.value })}
              rows={3}
              placeholder="Escribe aquí frases sueltas mientras el paciente relata por partes…"
              className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            />
          </div>

          {draft.sections_snapshot.anamnesis_sections.map((sec) => (
            <label key={sec.id} className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-[var(--cl-fg-2)]">
                {sec.label}
                {sec.hint && (
                  <span className="ml-2 font-normal text-[var(--cl-muted)]">— {sec.hint}</span>
                )}
              </span>
              <textarea
                data-testid={`encounter-anam-${sec.key}`}
                value={draft.anamnesis_sections_data[sec.key] ?? ''}
                onChange={(e) =>
                  scheduleSave({
                    ...draft,
                    anamnesis_sections_data: {
                      ...draft.anamnesis_sections_data,
                      [sec.key]: e.target.value,
                    },
                  })
                }
                rows={2}
                className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
              />
            </label>
          ))}
        </section>

        {/* Signos vitales */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">Signos vitales</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {draft.sections_snapshot.vital_signs
              .filter((v) => v.enabled)
              .map((vs) => (
                <label key={vs.id} className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-[var(--cl-fg-2)]">
                    {vs.label} {vs.unit ? `(${vs.unit})` : ''}
                  </span>
                  <input
                    type="text"
                    data-testid={`encounter-vs-${vs.key}`}
                    value={draft.vital_signs_data[vs.key] ?? ''}
                    onChange={(e) =>
                      scheduleSave({
                        ...draft,
                        vital_signs_data: { ...draft.vital_signs_data, [vs.key]: e.target.value },
                      })
                    }
                    placeholder={vs.normal_hint ?? ''}
                    className={CLINICAL_FIELD_CLASS}
                  />
                </label>
              ))}
          </div>
        </section>

        {/* Examen físico segmentario */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">
              Examen físico segmentario
            </h2>
            <button
              type="button"
              data-testid="encounter-fill-all-normal"
              className={PILL_BTN_SECONDARY}
              onClick={handleFillAllNormal}
            >
              Rellenar vacíos con normal
            </button>
          </div>
          {draft.sections_snapshot.physical_exam_segments
            .filter((s) => s.enabled)
            .map((seg) => (
              <div key={seg.id} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={`pe-${seg.key}`}
                    className="text-xs font-semibold text-[var(--cl-fg-2)]"
                  >
                    {seg.label}
                  </label>
                  {seg.normal_text && (
                    <button
                      type="button"
                      onClick={() =>
                        scheduleSave({
                          ...draft,
                          physical_exam_data: {
                            ...draft.physical_exam_data,
                            [seg.key]: seg.normal_text ?? '',
                          },
                        })
                      }
                      className="cursor-pointer text-[11px] font-semibold text-[var(--cl-diagnostic)] hover:underline"
                    >
                      Rellenar normal
                    </button>
                  )}
                </div>
                <textarea
                  id={`pe-${seg.key}`}
                  data-testid={`encounter-pe-${seg.key}`}
                  value={draft.physical_exam_data[seg.key] ?? ''}
                  onChange={(e) =>
                    scheduleSave({
                      ...draft,
                      physical_exam_data: {
                        ...draft.physical_exam_data,
                        [seg.key]: e.target.value,
                      },
                    })
                  }
                  rows={2}
                  className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
                />
              </div>
            ))}
        </section>

        {/* Hipótesis, exámenes y plan */}
        <section className="flex flex-col gap-4 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <div className="flex flex-col gap-2">
            <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">
              Hipótesis diagnósticas
            </h2>
            <p className="m-0 text-[11px] text-[var(--cl-muted)]">
              Codificación asistida CIE-11 disponible en el próximo módulo; por ahora ingresa texto libre.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                value={dxInput}
                onChange={(e) => setDxInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addDiagnosis()
                  }
                }}
                placeholder="Agregar hipótesis diagnóstica…"
                className={CLINICAL_FIELD_CLASS}
              />
              <button type="button" className={PILL_BTN_SECONDARY} onClick={addDiagnosis}>
                <Plus className="h-3.5 w-3.5" /> Agregar
              </button>
            </div>
            {draft.diagnoses.map((dx) => (
              <div
                key={dx.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-3 py-2 text-xs"
              >
                <span>
                  {dx.label}
                  {dx.system === 'icd11' && dx.code ? ` [CIE-11: ${dx.code}]` : ''}
                </span>
                <button
                  type="button"
                  aria-label={`Eliminar hipótesis ${dx.label}`}
                  onClick={() =>
                    scheduleSave({
                      ...draft,
                      diagnoses: draft.diagnoses.filter((x) => x.id !== dx.id),
                    })
                  }
                  className="cursor-pointer text-[var(--cl-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--cl-fg)]">
              Exámenes pertinentes
            </h3>
            <div className="flex flex-wrap gap-2">
              {draft.pertinent_exams.map((ex, idx) => (
                <label
                  key={ex.id}
                  data-testid={`encounter-exam-${idx}`}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    ex.selected
                      ? 'border-[var(--cl-accent)] bg-[var(--cl-accent-soft)] text-[var(--cl-diagnostic)]'
                      : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={ex.selected}
                    onChange={(e) => {
                      const next = draft.pertinent_exams.slice()
                      next[idx] = { ...ex, selected: e.target.checked }
                      scheduleSave({ ...draft, pertinent_exams: next })
                    }}
                  />
                  <span>{ex.name}</span>
                </label>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={examInput}
                onChange={(e) => setExamInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addExam()
                  }
                }}
                placeholder="Agregar otro examen…"
                className={CLINICAL_FIELD_CLASS}
              />
              <button type="button" className={PILL_BTN_SECONDARY} onClick={addExam}>
                Agregar
              </button>
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-display text-sm font-bold text-[var(--cl-fg)]">
              Plan / Indicaciones
            </span>
            <textarea
              value={draft.plan_notes}
              onChange={(e) => scheduleSave({ ...draft, plan_notes: e.target.value })}
              rows={3}
              className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            />
          </label>
        </section>
      </div>

      <ClinicalNoteCopyModal
        isOpen={fallbackCopyText !== null}
        noteText={fallbackCopyText ?? ''}
        onClose={() => setFallbackCopyText(null)}
      />
    </div>
  )
}
```

Create `app/src/components/clinical/ClinicalWorkstation.tsx`:
```tsx
import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  Copy,
  FilePlus2,
  Pencil,
  Play,
  Plus,
  Search,
  Stethoscope,
  Trash2,
} from 'lucide-react'
import {
  claimLocalClinicalRecords,
  countUnclaimedLocalClinicalRecords,
  createClinicalTemplate,
  createEncounterFromTemplate,
  listVisibleClinicalEncounters,
  listVisibleClinicalTemplates,
  saveClinicalEncounter,
  softDeleteClinicalEncounter,
  softDeleteClinicalTemplate,
  updateClinicalTemplate,
} from '../../db/clinical'
import { formatEncounterNote } from '../../domain/clinical/formatNote'
import {
  AGE_GROUP_LABELS,
  ENCOUNTER_TYPE_LABELS,
  type AgeGroup,
  type ClinicalEncounterRow,
  type ClinicalTemplateRow,
  type EncounterType,
} from '../../domain/clinical/types'
import type { ClinicalTemplateDraftInput } from '../../domain/clinical/validation'
import type { AppMode } from '../../hooks/useAppMode'
import type { Theme } from '../../hooks/useTheme'
import type { SyncProgress, SyncState } from '../../pwa/syncEngine'
import { ClinicalStationHeader } from '../common/ClinicalStationHeader'
import {
  ConfirmDialog,
  PILL_BTN_PRIMARY,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import { ClinicalEncounterView } from './ClinicalEncounterView'
import { ClinicalNoteCopyModal } from './ClinicalNoteCopyModal'
import { ClinicalTemplateEditorModal } from './ClinicalTemplateEditorModal'

export interface ClinicalWorkstationProps {
  ownerId: string
  activeEncounterId: string | null
  onChangeActiveEncounterId: (id: string | null) => void
  appMode: AppMode
  onChangeAppMode: (mode: AppMode) => void
  userName?: string
  theme?: Theme
  onToggleTheme?: () => void
  onOpenPharmaCheck?: () => void
  onOpenSecuritySettings?: () => void
  onLockTerminal?: () => void
  canInstallPwa?: boolean
  onInstallPwa?: () => void
  isGoogleConnected?: boolean
  isGoogleSessionExpired?: boolean
  googleHasPendingChanges?: boolean
  googleSyncState?: SyncState
  googleSyncProgress?: SyncProgress | null
  googleLastSyncedAt?: Date | null
  onOpenGoogleDriveSync?: () => void
  onOpenCalendar?: () => void
  calendarEnabled?: boolean
  calendarOnline?: boolean
  calendarPendingCount?: number
  calendarSessionExpired?: boolean
  calendarNeedsConsent?: boolean
  onNotify?: (message: string) => void
}

type EncounterFilter = 'all' | 'draft' | 'completed'

export function ClinicalWorkstation({
  ownerId,
  activeEncounterId,
  onChangeActiveEncounterId,
  appMode,
  onChangeAppMode,
  userName = 'Médico de Guardia',
  theme = 'light',
  onToggleTheme,
  onOpenPharmaCheck,
  onOpenSecuritySettings,
  onLockTerminal,
  canInstallPwa,
  onInstallPwa,
  isGoogleConnected,
  isGoogleSessionExpired,
  googleHasPendingChanges,
  googleSyncState,
  googleSyncProgress,
  googleLastSyncedAt,
  onOpenGoogleDriveSync,
  onOpenCalendar,
  calendarEnabled,
  calendarOnline,
  calendarPendingCount,
  calendarSessionExpired,
  calendarNeedsConsent,
  onNotify,
}: ClinicalWorkstationProps) {
  const templates = useLiveQuery(
    () => listVisibleClinicalTemplates(ownerId),
    [ownerId],
    [] as ClinicalTemplateRow[],
  ) ?? []

  const encounters = useLiveQuery(
    () => listVisibleClinicalEncounters(ownerId),
    [ownerId],
    [] as ClinicalEncounterRow[],
  ) ?? []

  const unclaimed = useLiveQuery(
    () => (ownerId !== 'local' ? countUnclaimedLocalClinicalRecords() : Promise.resolve({ templates: 0, encounters: 0 })),
    [ownerId],
    { templates: 0, encounters: 0 },
  ) ?? { templates: 0, encounters: 0 }

  const [typeFilter, setTypeFilter] = useState<'all' | EncounterType>('all')
  const [ageFilter, setAgeFilter] = useState<'all' | AgeGroup>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [encounterFilter, setEncounterFilter] = useState<EncounterFilter>('all')
  const [editorState, setEditorState] = useState<{
    mode: 'create' | 'edit' | 'clone'
    template: ClinicalTemplateRow | null
    key: number
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<
    { kind: 'template'; id: string; title: string } | { kind: 'encounter'; id: string; title: string } | null
  >(null)
  const [showPicker, setShowPicker] = useState(false)
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null)

  const activeEncounter = useMemo(
    () => encounters.find((e) => e.id === activeEncounterId) ?? null,
    [encounters, activeEncounterId],
  )

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return templates.filter((tpl) => {
      if (typeFilter !== 'all' && tpl.encounter_type !== typeFilter) return false
      if (ageFilter !== 'all' && tpl.age_group !== ageFilter) return false
      if (!q) return true
      return (
        tpl.title.toLowerCase().includes(q) ||
        tpl.description.toLowerCase().includes(q) ||
        tpl.reason_tags.some((t) => t.toLowerCase().includes(q))
      )
    })
  }, [templates, typeFilter, ageFilter, searchQuery])

  const filteredEncounters = useMemo(
    () =>
      encounters.filter((e) =>
        encounterFilter === 'all' ? true : e.status === encounterFilter,
      ),
    [encounters, encounterFilter],
  )

  const handleStartFromTemplate = async (tpl: ClinicalTemplateRow) => {
    const created = await createEncounterFromTemplate(tpl, ownerId)
    setShowPicker(false)
    onChangeActiveEncounterId(created.id)
  }

  const handleSaveEditor = async (draft: ClinicalTemplateDraftInput) => {
    if (!editorState) return
    if (editorState.mode === 'edit' && editorState.template && !editorState.template.is_system) {
      await updateClinicalTemplate(editorState.template.id, ownerId, draft)
      onNotify?.('Plantilla actualizada.')
    } else {
      await createClinicalTemplate(ownerId, draft)
      onNotify?.('Plantilla guardada.')
    }
  }

  const handleQuickClone = async (tpl: ClinicalTemplateRow) => {
    setEditorState({ mode: 'clone', template: tpl, key: Date.now() })
  }

  const handleCopyEncounter = async (enc: ClinicalEncounterRow) => {
    const note = formatEncounterNote(enc)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable')
      await navigator.clipboard.writeText(note)
      onNotify?.('Nota clínica copiada.')
    } catch {
      setFallbackCopyText(note)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    if (deleteTarget.kind === 'template') {
      await softDeleteClinicalTemplate(deleteTarget.id, ownerId)
      onNotify?.('Plantilla eliminada.')
    } else {
      await softDeleteClinicalEncounter(deleteTarget.id, ownerId)
      if (activeEncounterId === deleteTarget.id) onChangeActiveEncounterId(null)
      onNotify?.('Atención eliminada.')
    }
    setDeleteTarget(null)
  }

  if (activeEncounter) {
    return (
      <>
        <ClinicalEncounterView
          key={activeEncounter.id}
          encounter={activeEncounter}
          onSave={saveClinicalEncounter}
          onBack={() => onChangeActiveEncounterId(null)}
          onDelete={() =>
            setDeleteTarget({
              kind: 'encounter',
              id: activeEncounter.id,
              title: activeEncounter.alias || activeEncounter.template_title_snapshot,
            })
          }
          onNotify={onNotify}
        />
        {deleteTarget && (
          <ConfirmDialog
            isOpen={true}
            title="¿Eliminar atención?"
            message={`¿Deseas eliminar "${deleteTarget.title}"?`}
            confirmText="Eliminar"
            cancelText="Cancelar"
            isDestructive={true}
            onConfirm={() => void handleConfirmDelete()}
            onClose={() => setDeleteTarget(null)}
          />
        )}
      </>
    )
  }

  return (
    <div className="mx-auto max-w-[1260px] px-4 py-5 pb-20 sm:px-6">
      <ClinicalStationHeader
        ariaLabel="Cabecera de estación laboral"
        theme={theme}
        userName={userName}
        appMode={appMode}
        onChangeAppMode={onChangeAppMode}
        canInstallPwa={canInstallPwa}
        onInstallPwa={onInstallPwa}
        onToggleTheme={onToggleTheme}
        onOpenPharmaCheck={onOpenPharmaCheck}
        onOpenSecuritySettings={onOpenSecuritySettings}
        onLockTerminal={onLockTerminal}
        isGoogleConnected={isGoogleConnected}
        isGoogleSessionExpired={isGoogleSessionExpired}
        googleHasPendingChanges={googleHasPendingChanges}
        googleSyncState={googleSyncState}
        googleSyncProgress={googleSyncProgress}
        googleLastSyncedAt={googleLastSyncedAt}
        onOpenGoogleDriveSync={onOpenGoogleDriveSync}
        onOpenCalendar={onOpenCalendar}
        calendarEnabled={calendarEnabled}
        calendarOnline={calendarOnline}
        calendarPendingCount={calendarPendingCount}
        calendarSessionExpired={calendarSessionExpired}
        calendarNeedsConsent={calendarNeedsConsent}
        left={
          <div className="flex min-w-0 items-center gap-3.5">
            <div
              className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[10px] bg-[var(--ch-accent-solid)] text-white"
              aria-hidden="true"
            >
              <Stethoscope className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="m-0 truncate font-display text-xl font-extrabold tracking-[-0.025em] text-[var(--cl-fg)] sm:text-2xl">
                Estación Laboral
              </h1>
              <p className="m-0 mt-0.5 text-xs text-[var(--cl-muted)]">
                {templates.length} {templates.length === 1 ? 'plantilla' : 'plantillas'} ·{' '}
                {encounters.filter((e) => e.status === 'draft').length} borradores
              </p>
            </div>
          </div>
        }
      />

      {/* Acciones principales */}
      <div className="mb-5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          data-testid="clinical-new-encounter-btn"
          className={PILL_BTN_PRIMARY}
          onClick={() => setShowPicker((v) => !v)}
        >
          <Play className="h-3.5 w-3.5" />
          <span>Nueva atención</span>
        </button>
        <button
          type="button"
          data-testid="clinical-new-template-btn"
          className={PILL_BTN_SECONDARY}
          onClick={() => setEditorState({ mode: 'create', template: null, key: Date.now() })}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Nueva plantilla</span>
        </button>
      </div>

      {/* Selector rápido al pulsar Nueva atención */}
      {showPicker && (
        <section className="mb-6 rounded-2xl border border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)]/40 p-4">
          <h2 className="m-0 mb-2 font-display text-sm font-bold text-[var(--cl-fg)]">
            Elige una plantilla para iniciar la atención
          </h2>
          <div className="flex flex-wrap gap-2">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => void handleStartFromTemplate(tpl)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--cl-fg)] hover:border-[var(--cl-accent)]"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-[var(--cl-diagnostic)]" />
                <span>{tpl.title}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Aviso de registros locales sin reclamar */}
      {ownerId !== 'local' && (unclaimed.templates > 0 || unclaimed.encounters > 0) && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] px-4 py-3 text-xs text-[var(--cl-warn)]">
          <span>
            Hay {unclaimed.templates} plantilla(s) y {unclaimed.encounters} atención(es) creadas en
            modo local en este equipo.
          </span>
          <button
            type="button"
            className={PILL_BTN_SECONDARY}
            onClick={() => {
              void claimLocalClinicalRecords(ownerId).then(() =>
                onNotify?.('Registros locales importados a tu cuenta.'),
              )
            }}
          >
            Importar a mi cuenta
          </button>
        </div>
      )}

      {/* Borradores y atenciones recientes */}
      <section className="mb-8" aria-label="Borradores y atenciones recientes">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 font-display text-lg font-bold text-[var(--cl-fg)]">
            Borradores y atenciones recientes
          </h2>
          <div className="flex gap-1.5">
            {(['all', 'draft', 'completed'] as EncounterFilter[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setEncounterFilter(key)}
                className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold ${
                  encounterFilter === key
                    ? 'border-[var(--cl-accent)] bg-[var(--cl-accent-soft)] text-[var(--cl-diagnostic)]'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)]'
                }`}
              >
                {key === 'all' ? 'Todas' : key === 'draft' ? 'Borradores' : 'Finalizadas'}
              </button>
            ))}
          </div>
        </div>

        {filteredEncounters.length === 0 ? (
          <p className="m-0 rounded-2xl border border-dashed border-[var(--cl-border)] p-4 text-xs text-[var(--cl-muted)]">
            Aún no hay atenciones en esta vista. Pulsa <strong>Nueva atención</strong> para empezar.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredEncounters.map((enc) => (
              <div
                key={enc.id}
                className="flex flex-col gap-2 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="m-0 truncate font-display text-sm font-bold text-[var(--cl-fg)]">
                      {enc.alias || enc.template_title_snapshot}
                    </h3>
                    <p className="m-0 mt-0.5 text-xs text-[var(--cl-muted)]">
                      {ENCOUNTER_TYPE_LABELS[enc.encounter_type]} ·{' '}
                      {new Date(enc.updated_at).toLocaleString('es-CL')}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      enc.status === 'draft'
                        ? 'bg-[var(--cl-warn-soft)] text-[var(--cl-warn)]'
                        : 'bg-[var(--cl-success-soft)] text-[var(--cl-success)]'
                    }`}
                  >
                    {enc.status === 'draft' ? 'Borrador' : 'Finalizada'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={PILL_BTN_SECONDARY}
                    onClick={() => onChangeActiveEncounterId(enc.id)}
                  >
                    {enc.status === 'draft' ? 'Continuar' : 'Abrir'}
                  </button>
                  <button
                    type="button"
                    className={PILL_BTN_SECONDARY}
                    onClick={() => void handleCopyEncounter(enc)}
                  >
                    <Copy className="h-3.5 w-3.5" /> Copiar
                  </button>
                  <button
                    type="button"
                    aria-label={`Eliminar atención ${enc.alias || enc.template_title_snapshot}`}
                    className="inline-flex h-10 cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-3 text-xs font-semibold text-[var(--cl-danger)] hover:bg-[var(--cl-danger-soft)]"
                    onClick={() =>
                      setDeleteTarget({
                        kind: 'encounter',
                        id: enc.id,
                        title: enc.alias || enc.template_title_snapshot,
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Plantillas de atención */}
      <section aria-label="Plantillas de atención">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 font-display text-lg font-bold text-[var(--cl-fg)]">
            Plantillas de atención
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3 text-[var(--cl-muted)]">
              <Search className="h-3.5 w-3.5" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por nombre o motivo…"
                className="w-44 border-none bg-transparent text-xs text-[var(--cl-fg)] outline-none"
              />
            </div>
            <select
              aria-label="Filtrar por tipo de anamnesis"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'all' | EncounterType)}
              className="h-[38px] rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3 text-xs font-semibold text-[var(--cl-fg-2)]"
            >
              <option value="all">Todos los tipos</option>
              {(Object.keys(ENCOUNTER_TYPE_LABELS) as EncounterType[]).map((k) => (
                <option key={k} value={k}>
                  {ENCOUNTER_TYPE_LABELS[k]}
                </option>
              ))}
            </select>
            <select
              aria-label="Filtrar por grupo etario"
              value={ageFilter}
              onChange={(e) => setAgeFilter(e.target.value as 'all' | AgeGroup)}
              className="h-[38px] rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3 text-xs font-semibold text-[var(--cl-fg-2)]"
            >
              <option value="all">Todas las edades</option>
              {(Object.keys(AGE_GROUP_LABELS) as AgeGroup[]).map((k) => (
                <option key={k} value={k}>
                  {AGE_GROUP_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filteredTemplates.map((tpl) => (
            <article
              key={tpl.id}
              data-testid={`clinical-tpl-card-${tpl.id}`}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="m-0 font-display text-sm font-bold text-[var(--cl-fg)]">
                    {tpl.title}
                  </h3>
                  <span className="shrink-0 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-2 py-0.5 text-[10px] font-semibold text-[var(--cl-fg-2)]">
                    {tpl.is_system ? 'Base' : 'Propia'}
                  </span>
                </div>
                <p className="m-0 text-xs text-[var(--cl-muted)]">
                  {ENCOUNTER_TYPE_LABELS[tpl.encounter_type]} · {AGE_GROUP_LABELS[tpl.age_group]}
                </p>
                {tpl.description && (
                  <p className="m-0 text-xs leading-relaxed text-[var(--cl-fg-2)]">
                    {tpl.description}
                  </p>
                )}
                {tpl.reason_tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {tpl.reason_tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-[var(--cl-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--cl-diagnostic)]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  type="button"
                  data-testid={`tpl-use-${tpl.id}`}
                  className={PILL_BTN_PRIMARY}
                  onClick={() => void handleStartFromTemplate(tpl)}
                >
                  Usar
                </button>
                <button
                  type="button"
                  data-testid={`tpl-clone-${tpl.id}`}
                  className={PILL_BTN_SECONDARY}
                  onClick={() => void handleQuickClone(tpl)}
                >
                  <Copy className="h-3.5 w-3.5" /> Duplicar
                </button>
                {!tpl.is_system && (
                  <>
                    <button
                      type="button"
                      data-testid={`tpl-edit-${tpl.id}`}
                      className={PILL_BTN_SECONDARY}
                      onClick={() =>
                        setEditorState({ mode: 'edit', template: tpl, key: Date.now() })
                      }
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      data-testid={`tpl-delete-${tpl.id}`}
                      aria-label={`Eliminar plantilla ${tpl.title}`}
                      className="inline-flex h-10 cursor-pointer items-center justify-center rounded-full border border-[var(--cl-border)] px-3 text-[var(--cl-danger)] hover:bg-[var(--cl-danger-soft)]"
                      onClick={() =>
                        setDeleteTarget({ kind: 'template', id: tpl.id, title: tpl.title })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>

      {editorState && (
        <ClinicalTemplateEditorModal
          key={editorState.key}
          isOpen={true}
          mode={editorState.mode}
          initialTemplate={editorState.template}
          onSave={handleSaveEditor}
          onClose={() => setEditorState(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          isOpen={true}
          title={
            deleteTarget.kind === 'template' ? '¿Eliminar plantilla?' : '¿Eliminar atención?'
          }
          message={
            deleteTarget.kind === 'template'
              ? `¿Deseas eliminar "${deleteTarget.title}"? Los borradores ya creados seguirán intactos.`
              : `¿Deseas eliminar "${deleteTarget.title}"?`
          }
          confirmText="Eliminar"
          cancelText="Cancelar"
          isDestructive={true}
          onConfirm={() => void handleConfirmDelete()}
          onClose={() => setDeleteTarget(null)}
        />
      )}

      <ClinicalNoteCopyModal
        isOpen={fallbackCopyText !== null}
        noteText={fallbackCopyText ?? ''}
        onClose={() => setFallbackCopyText(null)}
      />
    </div>
  )
}
```

- [ ] **Step 4: Run test to verify pass**

Run in `app/`: `npx vitest run src/components/clinical/ClinicalWorkstation.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/components/clinical/ClinicalEncounterView.tsx app/src/components/clinical/ClinicalWorkstation.tsx app/src/components/clinical/ClinicalWorkstation.test.ts
git commit -m "feat(clinical): add ClinicalWorkstation and ClinicalEncounterView"
```

---

### Task 8: Cableado en `Dashboard.tsx`, `FolderExplorerView.tsx` y `App.tsx`

**Files:**
- Modify: `app/src/components/dashboard/Dashboard.tsx`
- Modify: `app/src/components/tree/FolderExplorerView.tsx`
- Modify: `app/src/App.tsx`

**Interfaces:**
- Consumes: `useAppMode`, `resolveClinicalOwnerId`, `seedClinicalTemplatesIfNeeded`, `ClinicalWorkstation`, `MedicalErrorBoundary`.
- Produces: cambio fluido `Estudio | Laboral` desde `Dashboard`, `FolderExplorerView` y `ClinicalWorkstation`, manteniendo `activeEncounterId` en estado de `App.tsx` y pasando `clinicalOwnerId` a `useGoogleSync`.

- [ ] **Step 1: Wire `appMode` & `onChangeAppMode` in `Dashboard.tsx` and `FolderExplorerView.tsx`**

In `app/src/components/dashboard/Dashboard.tsx`:
- Import `type AppMode` from `../../hooks/useAppMode`.
- Add `appMode?: AppMode` and `onChangeAppMode?: (mode: AppMode) => void` to `DashboardProps` and destructuring.
- Forward `appMode={appMode}` and `onChangeAppMode={onChangeAppMode}` to `<ClinicalStationHeader ... />`.

In `app/src/components/tree/FolderExplorerView.tsx`:
- Import `type AppMode` from `../../hooks/useAppMode`.
- Add `appMode?: AppMode`, `onChangeAppMode?: (mode: AppMode) => void`, `onOpenPharmaCheck?: () => void` to `FolderExplorerViewProps` and destructuring.
- Forward all three props to `<ClinicalStationHeader ... />`.

- [ ] **Step 2: Wire `useAuth`, `useGoogleSync`, `useAppMode`, seeding, and `ClinicalWorkstation` in `App.tsx`**

In `app/src/App.tsx`:
- Import `useAppMode` from `./hooks/useAppMode`, `resolveClinicalOwnerId` from `./domain/clinical/types`, `seedClinicalTemplatesIfNeeded` from `./db/clinical`, `ClinicalWorkstation` from `./components/clinical/ClinicalWorkstation`, and `MedicalErrorBoundary` from `./components/common/MedicalErrorBoundary`.
- Move `const { ... } = useAuth()` immediately **before** `useGoogleSync(...)`.
- Compute `const clinicalOwnerId = useMemo(() => resolveClinicalOwnerId(user, securityProfile), [user, securityProfile])`.
- Pass `{ clinicalOwnerId }` to `useGoogleSync({ clinicalOwnerId })`.
- Add `const { mode: appMode, setMode: setAppMode } = useAppMode()` and `const [activeEncounterId, setActiveEncounterId] = useState<string | null>(null)`.
- Inside the startup `useEffect` (right after `await seedTemplatesIfNeeded()`), call `await seedClinicalTemplatesIfNeeded()`.
- In the main JSX branch (currently `selected ? (...) : <Dashboard ... />`), wrap with:
```tsx
{appMode === 'work' ? (
  <MedicalErrorBoundary>
    <ClinicalWorkstation
      ownerId={clinicalOwnerId}
      activeEncounterId={activeEncounterId}
      onChangeActiveEncounterId={setActiveEncounterId}
      appMode={appMode}
      onChangeAppMode={setAppMode}
      userName={user?.name}
      theme={theme}
      onToggleTheme={toggleTheme}
      onOpenPharmaCheck={() => setIsPharmaModalOpen(true)}
      onOpenSecuritySettings={() => setIsSecurityModalOpen(true)}
      onLockTerminal={handleLockTerminal}
      canInstallPwa={canInstallPwa}
      onInstallPwa={triggerInstallPwa}
      isGoogleConnected={isGoogleConnected}
      isGoogleSessionExpired={isGoogleSessionExpired}
      googleHasPendingChanges={googleHasPendingChanges}
      googleSyncState={googleSyncState}
      googleSyncProgress={googleSyncProgress}
      googleLastSyncedAt={googleLastSyncedAt}
      onOpenGoogleDriveSync={() => setIsGoogleModalOpen(true)}
      onOpenCalendar={handleOpenCalendar}
      calendarEnabled={isCalendarEnabled}
      calendarOnline={isCalendarOnline}
      calendarPendingCount={calendarPendingCount}
      calendarSessionExpired={isCalendarSessionExpired}
      calendarNeedsConsent={needsCalendarConsent}
      onNotify={(msg) => setToastMessage(msg)}
    />
  </MedicalErrorBoundary>
) : selected ? (
  ...
) : (
  <Dashboard ... />
)}
```
- Pass `appMode={appMode}`, `onChangeAppMode={setAppMode}` (and `onOpenPharmaCheck={() => setIsPharmaModalOpen(true)}` on `FolderExplorerView`) to both `<FolderExplorerView />` and `<Dashboard />`.

- [ ] **Step 3: Run unit tests, lint, and build**

Run in `app/`:
```bash
npm run lint
npm test
npm run build
```
Expected: 0 errores de lint, todos los tests Vitest en verde, `tsc -b && vite build` exitoso.

- [ ] **Step 4: Commit**

```bash
git add app/src/components/dashboard/Dashboard.tsx app/src/components/tree/FolderExplorerView.tsx app/src/App.tsx
git commit -m "feat(app): wire Estudio/Laboral mode switching and ClinicalWorkstation"
```

---

### Task 9: E2E Playwright (`clinical-workstation.spec.ts`) y verificación final

**Files:**
- Create: `app/e2e/clinical-workstation.spec.ts`

- [ ] **Step 1: Write Playwright E2E spec covering the full flow from the spec**

Create `app/e2e/clinical-workstation.spec.ts`:
```ts
import { expect, test, type Page } from '@playwright/test'

async function onboardCleanSession(page: Page): Promise<void> {
  await page.goto('/')
  await page.evaluate(async () => {
    localStorage.clear()
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('cuaderno-medico')
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  })
  await page.reload()

  const loginScreen = page.getByTestId('login-screen')
  if (await loginScreen.isVisible({ timeout: 3000 }).catch(() => false)) {
    await page.getByTestId('setup-pin-input').fill('1234')
    await page.getByTestId('setup-pin-confirm-input').fill('1234')
    await page.getByTestId('setup-pin-submit-btn').click()
  }

  await expect(page.getByTestId('mode-switch-work')).toBeVisible({ timeout: 15000 })
}

test('flujo Estudio → Laboral → duplicar plantilla → nueva atención → persistencia → copiar', async ({
  page,
}) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await onboardCleanSession(page)

  // 1. Cambiar a Laboral
  await page.getByTestId('mode-switch-work').click()
  await expect(page.getByTestId('clinical-new-encounter-btn')).toBeVisible()
  await expect(page.getByTestId('header-decks-btn')).toHaveCount(0)
  await expect(page.getByTestId('header-pharma-btn')).toBeVisible()

  // 2. Verificar 3 plantillas maestras
  await expect(page.getByTestId('clinical-tpl-card-sys-clin-tpl-acute')).toBeVisible()
  await expect(page.getByTestId('clinical-tpl-card-sys-clin-tpl-chronic')).toBeVisible()
  await expect(page.getByTestId('clinical-tpl-card-sys-clin-tpl-pregnancy')).toBeVisible()

  // 3. Duplicar Agudo, renombrar, motivo, reordenar sección y editar texto normal
  await page.getByTestId('tpl-clone-sys-clin-tpl-acute').click()
  await page.getByTestId('tpl-editor-title').fill('Cefalea Adulto')
  await page.getByTestId('tpl-editor-reason-input').fill('Cefalea intensa')
  await page.getByTestId('tpl-editor-reason-add').click()
  await page.getByTestId('tpl-sec-up-1').click()
  await page.getByTestId('tpl-seg-normal-0').fill('Vigil, orientado, sin focalidad.')
  await page.getByTestId('tpl-editor-save').click()
  await expect(page.getByText('Cefalea Adulto')).toBeVisible()

  // 4. Recargar y comprobar que sigue en Laboral con la plantilla personalizada
  await page.reload()
  await expect(page.getByTestId('clinical-new-encounter-btn')).toBeVisible({ timeout: 15000 })
  await expect(page.getByText('Cefalea Adulto')).toBeVisible()

  // 5. Crear nueva atención desde la plantilla personalizada
  const customCard = page.locator('article', { hasText: 'Cefalea Adulto' })
  await customCard.getByRole('button', { name: 'Usar' }).click()
  await page.getByTestId('encounter-alias-input').fill('Cefalea 38a')
  await page.getByTestId('encounter-raw-anamnesis').fill('Le duele desde ayer, tomó paracetamol')
  await page.getByTestId('encounter-vs-pa').fill('125/78')
  await page.getByTestId('encounter-fill-all-normal').click()
  await page.getByTestId('encounter-exam-0').click()
  await expect(page.getByTestId('encounter-save-status')).toHaveText('Guardado', { timeout: 5000 })

  // 6. Recargar, retomar borrador y verificar persistencia
  await page.reload()
  await expect(page.getByText('Cefalea 38a')).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: 'Continuar' }).click()
  await expect(page.getByTestId('encounter-alias-input')).toHaveValue('Cefalea 38a')
  await expect(page.getByTestId('encounter-vs-pa')).toHaveValue('125/78')
  await expect(page.getByTestId('encounter-pe-aspecto_general')).toHaveValue(
    'Vigil, orientado, sin focalidad.',
  )

  // 7. Copiar nota (o fallback), finalizar y volver a Estudio
  await page.getByTestId('encounter-copy-note').click()
  await page.getByTestId('encounter-finish-btn').click()
  await expect(page.getByRole('button', { name: 'Reabrir borrador' })).toBeVisible()
  await page.getByTestId('encounter-back-btn').click()
  await page.getByTestId('mode-switch-study').click()
  await expect(page.getByTestId('header-decks-btn')).toBeVisible()
  expect(consoleErrors).toEqual([])
})
```

- [ ] **Step 2: Run E2E spec**

Run in `app/`: `npx playwright test e2e/clinical-workstation.spec.ts`  
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add app/e2e/clinical-workstation.spec.ts
git commit -m "test(e2e): verify Estudio/Laboral switch, custom templates, and encounter persistence"
```

---

## Self-Review Checklist (Completado)
- **Cobertura del spec:**
  - Sección 1 (`Estudio | Laboral` en cabecera, `Mazos` solo en Estudio, `Fármacos` compartido sin duplicar) → Task 5, Task 7, Task 8.
  - Sección 2 (Dexie v8, `owner_id`, snapshot inmutable, aviso `'local'` de 1 clic) → Task 1, Task 3, Task 7.
  - Sección 3 (3 maestras `Agudo`, `Crónico`, `Embarazo`, `SEED_KEY = 'seeded_clinical_templates_v1'`) → Task 1, Task 3, Task 8.
  - Sección 5 (`ClinicalWorkstation`, `ClinicalTemplateEditorModal`, `ClinicalEncounterView`, `default_notes → plan_notes`, autoguardado `400 ms`, aviso de privacidad Drive) → Task 6, Task 7.
  - Sección 6 (`formatEncounterNote` + `ClinicalNoteCopyModal`) → Task 2, Task 6, Task 7.
  - Sección 7 (`_clinical_templates.json`, `_clinical_encounters.json`, `clinicalOwnerId` en Drive Sync y `getLocalMaxTimestamp`, ZIP antiguo compatible) → Task 4.
  - Sección 8 (`MedicalErrorBoundary`, reintento en error de guardado, borrado seguro) → Task 7, Task 8.
  - Sección 9 (Vitest + Playwright E2E) → Tasks 1–9.
- **Sin placeholders:** todos los archivos, firmas, tests y comandos están completos y alineados entre tareas.
- **Consistencia de tipos:** `EncounterType`, `AgeGroup`, `ClinicalTemplateRow`, `ClinicalEncounterRow`, `AppMode`, `resolveClinicalOwnerId`, `formatEncounterNote`, `mergeClinicalByIdLww`, `buildExportZip({ clinicalOwnerId })`, `getLocalMaxTimestamp({ clinicalOwnerId })` coinciden exactamente en todas las tareas.
