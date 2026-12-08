# Modal de Revisión Farmacoterapéutica (Fase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Exponer el motor farmacoterapéutico (`app/src/domain/pharma/`) dentro de SINDECON mediante un modal de sesión (`PharmaCheckModal`) que permite ingresar fármacos por autocompletado o pegando una lista, desambiguar/corregir entradas sin red, capturar un perfil clínico mínimo y ver en vivo el reporte priorizado de polifarmacia, cobertura de la evaluación, alertas e indicaciones.

**Architecture:** El motor ya es síncrono y puro, por lo que la UI no necesita promesas, estado de carga ni capa de datos: `PharmaCheckModal` mantiene el estado de sesión y deriva con `useMemo` el índice del Core Pack, la resolución de fármacos y la evaluación. La lógica pura nueva (reglas no cubiertas, parseo de lista pegada, sugerencias de autocompletado, parseo de flags numéricos) vive en `app/src/domain/pharma/` con tests en `environment: 'node'`; los componentes solo renderizan y despachan callbacks. Cero migración de `KbDatabase`, cero red, cero persistencia: al cerrar el modal se descarta todo.

**Tech Stack:** React `^19.2.8`, TypeScript `~6.0.2` (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`), Vite `^8.2.0`, Tailwind CSS `^4.3.5` (tokens `--cl-*` / `--ch-*`), `lucide-react`, Vitest `^4.1.11` (`environment: 'node'`), `react-dom/server` (`renderToStaticMarkup`) para contratos de componente, oxlint `^1.75.0`.

**Spec:** [docs/superpowers/specs/2026-12-08-pharma-check-modal-design.md](../specs/2026-12-08-pharma-check-modal-design.md)

## Global Constraints

- **Strict TypeScript (`app/tsconfig.app.json`):** `erasableSyntaxOnly: true` (prohibido `enum` y parameter properties en constructores), `verbatimModuleSyntax: true` (`import type` obligatorio para tipos), `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Aislamiento del dominio:** nada bajo `app/src/domain/pharma/` puede importar `react`, `dexie`, `components/`, `db/`, `hooks/` ni APIs del DOM.
- **Cero migración de datos:** no cambiar la versión ni las tablas de `KbDatabase` ([db.ts](../../app/src/db/db.ts#L170-L205)); no tocar `syncEngine`, exportación/importación ni service worker.
- **Cero red en esta fase:** no invocar `OnlineIngestor` ni ningún endpoint externo desde la UI.
- **Privacidad:** el estado de sesión es anónimo (sin nombre, RUT ni PII), vive solo en memoria y se descarta al cerrar el modal; no se registra en telemetría.
- **UI clínica:** español consistente con SINDECON, `BaseModal` + `PILL_BTN_PRIMARY` / `PILL_BTN_SECONDARY` / `PILL_BTN_DANGER` / `PILL_INPUT_CLASS` / `CLINICAL_FIELD_CLASS` de [DialogModal.tsx](../../app/src/components/common/DialogModal.tsx#L13-L26).
- **Comandos:** ejecutar desde la raíz del repositorio con `npm --prefix app test -- <ruta_relativa_desde_app>`.

---

### Task 1: Cobertura de la Evaluación (`coverage.ts`)

**Files:**
- Create: `app/src/domain/pharma/coverage.ts`
- Test: `app/src/domain/pharma/coverage.test.ts`

**Interfaces:**
- Consumes: `CatalogIndex`, `matchesRuleTarget` (`./catalog`); `AlertSeverity`, `ConditionRiskRule`, `DrugEntry`, `PatientContext` (`./types`).
- Produces:
  - `MissingFlag` = `'ageYears' | 'eGfr' | 'childPugh' | 'pregnant' | 'breastfeeding' | 'qtcMs'`
  - `UncoveredRule { ruleId: string; title: string; missingFlag: MissingFlag; affectedDrugIds: string[]; severity: AlertSeverity }`
  - `describeUncoveredRules(patient: PatientContext, catalogIndex: CatalogIndex): UncoveredRule[]`

- [ ] **Step 1: Write the failing test `app/src/domain/pharma/coverage.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { describeUncoveredRules } from './coverage'
import { createCoreCatalogIndex } from './corePack'
import type { PatientContext } from './types'

function buildPatient(overrides: Partial<PatientContext> = {}): PatientContext {
  return {
    medications: [],
    conditions: [],
    clinicalFlags: {},
    ...overrides,
  }
}

describe('describeUncoveredRules', () => {
  it('reports renal rules that could not run when eGFR is missing', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [
          { drugId: 'metformina' },
          { drugId: 'ibuprofeno' },
          { drugId: 'tenofovir-disoproxil' },
        ],
        conditions: ['t2dm', 'pain', 'hiv'],
      }),
      index,
    )

    const egfrRules = uncovered.filter((u) => u.missingFlag === 'eGfr')
    const ids = egfrRules.map((u) => u.ruleId)

    expect(ids).toContain('renal-metformin-egfr-lt30')
    expect(ids).toContain('stopp-nsaid-ckd')
    expect(ids).toContain('hiv-tdf-ckd-warning')
    expect(
      egfrRules.find((u) => u.ruleId === 'renal-metformin-egfr-lt30'),
    ).toMatchObject({
      severity: 'critical',
      affectedDrugIds: ['metformina'],
      missingFlag: 'eGfr',
    })
  })

  it('returns an empty list once the required flag is present', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }, { drugId: 'ibuprofeno' }],
        conditions: ['t2dm', 'pain'],
        clinicalFlags: { eGfr: 72 },
      }),
      index,
    )

    expect(uncovered.filter((u) => u.missingFlag === 'eGfr')).toEqual([])
  })

  it('ignores rules whose target drug is absent and rules whose condition is absent', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }],
        conditions: [],
      }),
      index,
    )

    const ids = uncovered.map((u) => u.ruleId)
    expect(ids).toContain('renal-metformin-egfr-lt30')
    expect(ids).not.toContain('hiv-tdf-ckd-warning')
    expect(ids).not.toContain('pregnancy-efavirenz-check')
  })

  it('reports age-dependent rules when ageYears is missing and pregnancy rule when pregnant is false', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'clorfenamina' }, { drugId: 'efavirenz' }],
        conditions: ['allergy', 'hiv'],
        clinicalFlags: { pregnant: false },
      }),
      index,
    )

    const ageRules = uncovered.filter((u) => u.missingFlag === 'ageYears')
    expect(ageRules.map((u) => u.ruleId)).toContain('beers-first-gen-antihistamines')
    expect(uncovered.some((u) => u.ruleId === 'pregnancy-efavirenz-check')).toBe(false)
  })

  it('deduplicates by ruleId + drugId and emits one entry per missing flag', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }, { drugId: 'metformina' }],
        conditions: ['t2dm'],
      }),
      index,
    )

    const metforminaEntries = uncovered.filter((u) => u.affectedDrugIds.includes('metformina'))
    const uniqueKeys = new Set(metforminaEntries.map((u) => `${u.ruleId}::${u.affectedDrugIds.join(',')}`))
    expect(uniqueKeys.size).toBe(metforminaEntries.length)
    expect(new Set(uncovered.map((u) => u.ruleId)).size).toBe(uncovered.length)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/coverage.test.ts`
Expected: FAIL because `./coverage` does not exist yet.

- [ ] **Step 3: Write `app/src/domain/pharma/coverage.ts`**

```ts
import { matchesRuleTarget, type CatalogIndex } from './catalog'
import type {
  AlertSeverity,
  ConditionRiskRule,
  DrugEntry,
  PatientContext,
} from './types'

export type MissingFlag =
  | 'ageYears'
  | 'eGfr'
  | 'childPugh'
  | 'pregnant'
  | 'breastfeeding'
  | 'qtcMs'

export interface UncoveredRule {
  ruleId: string
  title: string
  missingFlag: MissingFlag
  affectedDrugIds: string[]
  severity: AlertSeverity
}

function firstMissingFlag(rule: ConditionRiskRule, patient: PatientContext): MissingFlag | null {
  const { when } = rule
  const flags = patient.clinicalFlags

  if (typeof when.minAgeYears === 'number' && typeof flags.ageYears !== 'number') {
    return 'ageYears'
  }
  if (typeof when.maxEgfr === 'number' && typeof flags.eGfr !== 'number') {
    return 'eGfr'
  }
  if (when.childPughIn && !flags.childPugh) {
    return 'childPugh'
  }
  if (when.pregnant === true && flags.pregnant !== true) {
    return 'pregnant'
  }
  if (when.breastfeeding === true && flags.breastfeeding !== true) {
    return 'breastfeeding'
  }
  if (typeof when.minQtcMs === 'number' && typeof flags.qtcMs !== 'number') {
    return 'qtcMs'
  }
  return null
}

function isContextuallyApplicable(
  rule: ConditionRiskRule,
  patient: PatientContext,
  conditionSet: ReadonlySet<string>,
  otherDrugs: readonly DrugEntry[],
): boolean {
  const { when } = rule

  if (when.conditionCodes && !when.conditionCodes.some((c) => conditionSet.has(c))) {
    return false
  }
  if (when.requiresConcomitantTarget) {
    return otherDrugs.some((drug) => matchesRuleTarget(drug, when.requiresConcomitantTarget!))
  }
  return true
}

/**
 * Lista las reglas por condición que NO pudieron evaluarse porque falta un dato clínico
 * en el perfil del paciente (edad, eGFR, Child-Pugh, embarazo, lactancia o QTc).
 */
export function describeUncoveredRules(
  patient: PatientContext,
  catalogIndex: CatalogIndex,
): UncoveredRule[] {
  const conditionSet = new Set(patient.conditions)
  const activeDrugs: DrugEntry[] = []
  const seenDrugIds = new Set<string>()

  for (const medication of patient.medications) {
    if (seenDrugIds.has(medication.drugId)) continue
    const drug = catalogIndex.drugsById.get(medication.drugId)
    if (!drug) continue
    seenDrugIds.add(medication.drugId)
    activeDrugs.push(drug)
  }

  const uncovered: UncoveredRule[] = []
  const seenKeys = new Set<string>()

  for (const rule of catalogIndex.catalog.conditionRules) {
    const matchingDrugs = activeDrugs.filter((drug) => matchesRuleTarget(drug, rule.target))
    if (matchingDrugs.length === 0) continue

    for (const drug of matchingDrugs) {
      const otherDrugs = activeDrugs.filter((d) => d.id !== drug.id)
      if (!isContextuallyApplicable(rule, patient, conditionSet, otherDrugs)) continue

      const missingFlag = firstMissingFlag(rule, patient)
      if (!missingFlag) continue

      const key = `${rule.id}::${drug.id}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)

      uncovered.push({
        ruleId: rule.id,
        title: rule.title,
        missingFlag,
        affectedDrugIds: [drug.id],
        severity: rule.severity,
      })
    }
  }

  return uncovered.sort((a, b) => a.ruleId.localeCompare(b.ruleId) || a.affectedDrugIds[0].localeCompare(b.affectedDrugIds[0]))
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix app test -- src/domain/pharma/coverage.test.ts`
Expected: PASS (5 tests passed)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/coverage.ts app/src/domain/pharma/coverage.test.ts
git commit -m "feat(pharma): add uncovered-rules coverage helper for missing clinical flags"
```

---

### Task 2: Opciones de Condiciones (`conditions.ts`) y Fachada

**Files:**
- Create: `app/src/domain/pharma/conditions.ts`
- Modify: `app/src/domain/pharma/index.ts`
- Test: `app/src/domain/pharma/conditions.test.ts`

**Interfaces:**
- Consumes: `CORE_PHARMA_CATALOG` (`./corePack`).
- Produces:
  - `PharmaConditionOption { code: string; label: string }`
  - `PHARMA_CONDITION_OPTIONS: PharmaConditionOption[]`
  - `index.ts` re-exporta `describeUncoveredRules`, `UncoveredRule`, `MissingFlag` (Task 1) y `PHARMA_CONDITION_OPTIONS`, `PharmaConditionOption`.

- [ ] **Step 1: Write the failing test `app/src/domain/pharma/conditions.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { PHARMA_CONDITION_OPTIONS } from './conditions'
import { CORE_PHARMA_CATALOG } from './corePack'

describe('PHARMA_CONDITION_OPTIONS', () => {
  it('has unique codes and non-empty labels', () => {
    const codes = PHARMA_CONDITION_OPTIONS.map((o) => o.code)
    expect(new Set(codes).size).toBe(codes.length)
    for (const option of PHARMA_CONDITION_OPTIONS) {
      expect(option.label.trim().length).toBeGreaterThan(0)
    }
  })

  it('only exposes condition codes that the Core Pack catalog actually understands', () => {
    const knownCodes = new Set<string>()
    for (const drug of CORE_PHARMA_CATALOG.drugs) {
      for (const indication of drug.indications) {
        knownCodes.add(indication.conditionCode)
      }
    }
    for (const rule of CORE_PHARMA_CATALOG.startRules) {
      knownCodes.add(rule.conditionCode)
      for (const excluded of rule.excludeIfConditionPresent ?? []) {
        knownCodes.add(excluded)
      }
    }

    const unknown = PHARMA_CONDITION_OPTIONS.filter((o) => !knownCodes.has(o.code)).map((o) => o.code)
    expect(unknown).toEqual([])
  })

  it('exposes chronic kidney disease as two separate chips so ckd_stage5 exclusion can be selected', () => {
    const codes = PHARMA_CONDITION_OPTIONS.map((o) => o.code)
    expect(codes).toContain('ckd')
    expect(codes).toContain('ckd_stage5')
    expect(codes).toContain('hiv')
    expect(codes).toContain('t2dm')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/conditions.test.ts`
Expected: FAIL because `./conditions` does not exist yet.

- [ ] **Step 3: Write `app/src/domain/pharma/conditions.ts`**

```ts
export interface PharmaConditionOption {
  code: string
  label: string
}

/**
 * Chips de condiciones frecuentes para la UI. Todos los códigos existen en el
 * Core Pack (indications, startRules o excludeIfConditionPresent).
 */
export const PHARMA_CONDITION_OPTIONS: PharmaConditionOption[] = [
  { code: 'hiv', label: 'VIH / TARV' },
  { code: 't2dm', label: 'Diabetes mellitus tipo 2' },
  { code: 'ckd', label: 'Enfermedad renal crónica' },
  { code: 'ckd_stage5', label: 'ERC estadio 5' },
  { code: 'dyslipidemia', label: 'Dislipidemia' },
  { code: 'htn', label: 'Hipertensión arterial' },
  { code: 'hf', label: 'Insuficiencia cardíaca' },
  { code: 'angina', label: 'Angina estable' },
  { code: 'acs', label: 'Síndrome coronario agudo' },
  { code: 'cvd_prevention', label: 'Prevención cardiovascular' },
  { code: 'tb_active', label: 'Tuberculosis activa' },
  { code: 'hbv', label: 'Hepatitis B crónica' },
  { code: 'epilepsy', label: 'Epilepsia' },
  { code: 'depression', label: 'Depresión' },
  { code: 'neuropathic_pain', label: 'Dolor neuropático' },
  { code: 'pain', label: 'Dolor agudo / inflamación' },
  { code: 'allergy', label: 'Alergia / rinitis' },
  { code: 'asthma', label: 'Asma bronquial' },
  { code: 'gerd', label: 'Reflujo gastroesofágico' },
  { code: 'peptic_ulcer', label: 'Úlcera péptica' },
  { code: 'mycosis', label: 'Micosis / candidiasis' },
  { code: 'respiratory_infection', label: 'Infección respiratoria' },
  { code: 'sedation', label: 'Sedación / estatus convulsivo' },
]
```

- [ ] **Step 4: Extend `app/src/domain/pharma/index.ts`**

Add at the end of the file:

```ts
export {
  describeUncoveredRules,
  type MissingFlag,
  type UncoveredRule,
} from './coverage'

export {
  PHARMA_CONDITION_OPTIONS,
  type PharmaConditionOption,
} from './conditions'
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm --prefix app test -- src/domain/pharma/conditions.test.ts src/domain/pharma/coverage.test.ts`
Expected: PASS (8 tests passed)

- [ ] **Step 6: Commit**

```bash
git add app/src/domain/pharma/conditions.ts app/src/domain/pharma/conditions.test.ts app/src/domain/pharma/index.ts
git commit -m "feat(pharma): add catalog-backed condition options and re-export coverage helpers"
```

---

### Task 3: Parseo de Lista Pegada, Sugerencias y Flags (`input.ts`)

**Files:**
- Create: `app/src/domain/pharma/input.ts`
- Test: `app/src/domain/pharma/input.test.ts`

**Interfaces:**
- Consumes: `normalizePharmaText` (`./catalog`); `CatalogIndex`, `DrugEntry`, `CombinationProduct`, `RawMedicationInput`, `ResolutionResult` (`./catalog` / `./types`); `resolveMedications` (`./resolver`).
- Produces:
  - `PharmaSuggestion { kind: 'drug' | 'combination'; drugId?: string; comboId?: string; label: string; subtitle?: string }`
  - `suggestMedications(query: string, catalogIndex: CatalogIndex, limit?: number): PharmaSuggestion[]`
  - `splitPastedMedicationText(text: string): string[]`
  - `resolvePastedText(text: string, catalogIndex: CatalogIndex): ResolutionResult`
  - `parseOptionalNumber(raw: string): number | undefined`
  - `buildPatientContext(parts: { medications: PatientMedicationInput[]; conditionCodes: string[]; ageYears: string; eGfr: string; qtcMs: string; pregnant: boolean; breastfeeding: boolean; childPugh: '' | 'A' | 'B' | 'C' }): PatientContext`

- [ ] **Step 1: Write the failing test `app/src/domain/pharma/input.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { createCoreCatalogIndex } from './corePack'
import {
  buildPatientContext,
  parseOptionalNumber,
  resolvePastedText,
  splitPastedMedicationText,
  suggestMedications,
} from './input'

const index = createCoreCatalogIndex()

describe('splitPastedMedicationText', () => {
  it('splits by lines and inner separators and drops blanks', () => {
    expect(
      splitPastedMedicationText('Truvada 200/300 mg\n\nSimvastatina 20 mg; Losartán 50 mg, \n  '),
    ).toEqual(['Truvada 200/300 mg', 'Simvastatina 20 mg', 'Losartán 50 mg'])
  })
})

describe('resolvePastedText', () => {
  it('resolves combos with slash strengths, brand synonyms, and plain names', () => {
    const result = resolvePastedText('Truvada 200/300 mg\nNorvir\nSimvastatina 20 mg', index)

    expect(result.unresolved).toEqual([])
    expect(result.ambiguous).toEqual([])
    expect(result.resolved.map((r) => r.medication.drugId)).toEqual(
      expect.arrayContaining(['emtricitabina', 'tenofovir-disoproxil', 'ritonavir', 'simvastatina']),
    )
  })

  it('reports unresolved and ambiguous entries instead of guessing', () => {
    const result = resolvePastedText('tenofovir\nfarmaco inventado xyz', index)

    expect(result.resolved).toEqual([])
    expect(result.ambiguous[0]?.query).toBe('tenofovir')
    expect(result.unresolved).toEqual(['farmaco inventado xyz'])
  })
})

describe('suggestMedications', () => {
  it('suggests drugs and combinations by prefix, then substring, capped by limit', () => {
    const simva = suggestMedications('simva', index, 8)
    expect(simva[0]).toMatchObject({ kind: 'drug', drugId: 'simvastatina' })

    const truvada = suggestMedications('truvada', index, 8)
    expect(truvada[0]).toMatchObject({ kind: 'combination', comboId: 'truvada' })

    const many = suggestMedications('a', index, 5)
    expect(many.length).toBeLessThanOrEqual(5)
  })

  it('returns nothing for queries shorter than two characters', () => {
    expect(suggestMedications('', index)).toEqual([])
    expect(suggestMedications('s', index)).toEqual([])
  })
})

describe('parseOptionalNumber', () => {
  it('returns undefined for blank or invalid input and never coerces blanks to zero', () => {
    expect(parseOptionalNumber('')).toBeUndefined()
    expect(parseOptionalNumber('   ')).toBeUndefined()
    expect(parseOptionalNumber('abc')).toBeUndefined()
    expect(parseOptionalNumber('0')).toBe(0)
    expect(parseOptionalNumber(' 72.5 ')).toBe(72.5)
  })
})

describe('buildPatientContext', () => {
  it('maps blank flags to undefined and keeps booleans explicit', () => {
    const ctx = buildPatientContext({
      medications: [{ drugId: 'metformina' }],
      conditionCodes: ['t2dm'],
      ageYears: '',
      eGfr: ' ',
      qtcMs: '480',
      pregnant: false,
      breastfeeding: false,
      childPugh: '',
    })

    expect(ctx).toEqual({
      medications: [{ drugId: 'metformina' }],
      conditions: ['t2dm'],
      clinicalFlags: {
        ageYears: undefined,
        eGfr: undefined,
        childPugh: undefined,
        qtcMs: 480,
        pregnant: false,
        breastfeeding: false,
      },
    })
  })

  it('drops duplicate condition codes and trims them', () => {
    const ctx = buildPatientContext({
      medications: [],
      conditionCodes: [' hiv ', 'hiv', 't2dm'],
      ageYears: '70',
      eGfr: '45',
      qtcMs: '',
      pregnant: true,
      breastfeeding: false,
      childPugh: 'B',
    })

    expect(ctx.conditions).toEqual(['hiv', 't2dm'])
    expect(ctx.clinicalFlags).toMatchObject({
      ageYears: 70,
      eGfr: 45,
      childPugh: 'B',
      pregnant: true,
    })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/input.test.ts`
Expected: FAIL because `./input` does not exist yet.

- [ ] **Step 3: Write `app/src/domain/pharma/input.ts`**

```ts
import { normalizePharmaText, type CatalogIndex } from './catalog'
import { resolveMedications } from './resolver'
import type { PatientContext, PatientMedicationInput, ResolutionResult } from './types'

export interface PharmaSuggestion {
  kind: 'drug' | 'combination'
  drugId?: string
  comboId?: string
  label: string
  subtitle?: string
}

const MIN_SUGGESTION_QUERY = 2
const MIN_INDEXED_NAME = 4

/**
 * Sugerencias de autocompletado sobre el catálogo local (fármacos y combinaciones),
 * priorizando coincidencias por prefijo y respetando un límite máximo.
 */
export function suggestMedications(
  query: string,
  catalogIndex: CatalogIndex,
  limit = 8,
): PharmaSuggestion[] {
  const key = normalizePharmaText(query)
  if (key.length < MIN_SUGGESTION_QUERY) return []

  const prefix: PharmaSuggestion[] = []
  const substring: PharmaSuggestion[] = []
  const seen = new Set<string>()

  const push = (bucket: PharmaSuggestion[], suggestion: PharmaSuggestion, dedupeKey: string) => {
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    bucket.push(suggestion)
  }

  for (const [indexedName, drugs] of catalogIndex.drugsByNormalizedName.entries()) {
    if (!indexedName.includes(key)) continue
    const isPrefix = indexedName.startsWith(key)
    for (const drug of drugs) {
      push(
        isPrefix ? prefix : substring,
        {
          kind: 'drug',
          drugId: drug.id,
          label: drug.inn,
          subtitle: drug.atcCodes[0],
        },
        `drug:${drug.id}`,
      )
    }
  }

  for (const [indexedName, combos] of catalogIndex.combosByNormalizedName.entries()) {
    if (indexedName.length < MIN_INDEXED_NAME) continue
    if (!indexedName.includes(key)) continue
    const isPrefix = indexedName.startsWith(key)
    for (const combo of combos) {
      push(
        isPrefix ? prefix : substring,
        {
          kind: 'combination',
          comboId: combo.id,
          label: combo.displayName,
          subtitle: combo.atcCode,
        },
        `combo:${combo.id}`,
      )
    }
  }

  return [...prefix, ...substring].slice(0, limit)
}

/**
 * Divide un bloque de texto pegado en entradas individuales de fármaco,
 * separando por líneas y por `,` / `;`, descartando fragmentos vacíos.
 */
export function splitPastedMedicationText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => line.split(/[;,]/))
    .map((fragment) => fragment.trim())
    .filter((fragment) => fragment.length > 0)
}

/**
 * Resuelve un bloque de texto pegado (receta, nota o evolución) en principios activos.
 */
export function resolvePastedText(text: string, catalogIndex: CatalogIndex): ResolutionResult {
  return resolveMedications(splitPastedMedicationText(text), catalogIndex)
}

/**
 * Convierte un input numérico de formulario en `number | undefined`.
 * Un campo vacío o inválido NUNCA debe convertirse en `0` (evita falsos positivos renales).
 */
export function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  if (!/^-?\d+(?:[.,]\d+)?$/.test(trimmed)) return undefined
  const value = Number(trimmed.replace(',', '.'))
  return Number.isFinite(value) ? value : undefined
}

export interface PatientContextParts {
  medications: PatientMedicationInput[]
  conditionCodes: string[]
  ageYears: string
  eGfr: string
  qtcMs: string
  pregnant: boolean
  breastfeeding: boolean
  childPugh: '' | 'A' | 'B' | 'C'
}

/**
 * Construye el perfil anónimo del paciente a partir del estado del formulario.
 */
export function buildPatientContext(parts: PatientContextParts): PatientContext {
  const conditions = Array.from(
    new Set(parts.conditionCodes.map((code) => code.trim()).filter((code) => code.length > 0)),
  )

  return {
    medications: parts.medications,
    conditions,
    clinicalFlags: {
      ageYears: parseOptionalNumber(parts.ageYears),
      eGfr: parseOptionalNumber(parts.eGfr),
      childPugh: parts.childPugh === '' ? undefined : parts.childPugh,
      qtcMs: parseOptionalNumber(parts.qtcMs),
      pregnant: parts.pregnant,
      breastfeeding: parts.breastfeeding,
    },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix app test -- src/domain/pharma/input.test.ts`
Expected: PASS (8 tests passed)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/input.ts app/src/domain/pharma/input.test.ts
git commit -m "feat(pharma): add pasted-list parsing, autocomplete suggestions, and flag coercion"
```

---

### Task 4: Componentes de Captura y Reporte

**Files:**
- Create: `app/src/components/pharma/PharmaMedicationPicker.tsx`
- Create: `app/src/components/pharma/PharmaReportPanel.tsx`

**Interfaces:**
- Consumes: `CatalogIndex`, `ResolutionResult`, `ResolvedMedicationItem`, `AmbiguousResolution`, `EvaluationReport`, `AlertSeverity`, `ClinicalAlert`, `UncoveredRule`, `PharmaSuggestion`, `PHARMA_CONDITION_OPTIONS` de `../../domain/pharma`; `BaseModal`, `PILL_BTN_*`, `CLINICAL_FIELD_CLASS`, `PILL_INPUT_CLASS` de `../common/DialogModal`.
- Produces:
  - `PharmaMedicationPickerProps { catalogIndex: CatalogIndex; resolution: ResolutionResult; onAddQueries: (queries: string[]) => void; onChooseAmbiguous: (query: string, drugId: string) => void; onDiscardAmbiguous: (query: string) => void; onEditUnresolved: (originalQuery: string, nextQuery: string) => void; onRemoveResolved: (drugId: string) => void }`
  - `PharmaReportPanelProps { report: EvaluationReport | null; uncoveredRules: UncoveredRule[]; unresolvedQueries: string[] }`

- [ ] **Step 1: Write `app/src/components/pharma/PharmaMedicationPicker.tsx`**

```tsx
import { useMemo, useState } from 'react'
import { AlertTriangle, ClipboardPaste, Plus, Trash2, X } from 'lucide-react'
import { resolvePastedText, suggestMedications } from '../../domain/pharma/input'
import type { CatalogIndex, ResolutionResult } from '../../domain/pharma'
import { CLINICAL_FIELD_CLASS, PILL_BTN_PRIMARY, PILL_BTN_SECONDARY } from '../common/DialogModal'

export interface PharmaMedicationPickerProps {
  catalogIndex: CatalogIndex
  resolution: ResolutionResult
  onAddQueries: (queries: string[]) => void
  onChooseAmbiguous: (query: string, drugId: string) => void
  onDiscardAmbiguous: (query: string) => void
  onEditUnresolved: (originalQuery: string, nextQuery: string) => void
  onRemoveResolved: (drugId: string) => void
}

export function PharmaMedicationPicker({
  catalogIndex,
  resolution,
  onAddQueries,
  onChooseAmbiguous,
  onDiscardAmbiguous,
  onEditUnresolved,
  onRemoveResolved,
}: PharmaMedicationPickerProps) {
  const [query, setQuery] = useState('')
  const [pastedText, setPastedText] = useState('')
  const [isPasteMode, setIsPasteMode] = useState(false)
  const [editing, setEditing] = useState<Record<string, string>>({})

  const suggestions = useMemo(
    () => suggestMedications(query, catalogIndex, 8),
    [query, catalogIndex],
  )

  const pastePreview = useMemo(
    () => (isPasteMode && pastedText.trim().length > 0 ? resolvePastedText(pastedText, catalogIndex) : null),
    [isPasteMode, pastedText, catalogIndex],
  )

  const handleAddSingle = (value: string) => {
    const trimmed = value.trim()
    if (trimmed.length === 0) return
    onAddQueries([trimmed])
    setQuery('')
  }

  const handleConfirmPaste = () => {
    if (!pastePreview) return
    const queries = [
      ...pastePreview.resolved.map((item) => item.rawQuery),
      ...pastePreview.ambiguous.map((item) => item.query),
      ...pastePreview.unresolved,
    ]
    if (queries.length === 0) return
    onAddQueries(queries)
    setPastedText('')
    setIsPasteMode(false)
  }

  return (
    <section className="flex flex-col gap-3">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--ch-text-primary)]">Esquema de medicación</h3>
        <button
          type="button"
          onClick={() => setIsPasteMode((prev) => !prev)}
          className={PILL_BTN_SECONDARY}
          data-testid="pharma-toggle-paste"
        >
          <ClipboardPaste className="h-3.5 w-3.5" />
          <span>{isPasteMode ? 'Volver al buscador' : 'Pegar lista'}</span>
        </button>
      </header>

      {!isPasteMode ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleAddSingle(query)
                }
              }}
              placeholder="Ej. Truvada, Norvir, Simvastatina 20 mg…"
              className={CLINICAL_FIELD_CLASS}
              data-testid="pharma-medication-input"
              aria-label="Buscar fármaco en el catálogo"
            />
            <button type="button" onClick={() => handleAddSingle(query)} className={PILL_BTN_PRIMARY}>
              <Plus className="h-3.5 w-3.5" />
              <span>Agregar</span>
            </button>
          </div>

          {suggestions.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" data-testid="pharma-suggestions">
              {suggestions.map((suggestion) => (
                <li key={`${suggestion.kind}:${suggestion.drugId ?? suggestion.comboId}`}>
                  <button
                    type="button"
                    onClick={() => handleAddSingle(suggestion.label)}
                    className="rounded-full border border-[var(--ch-border-subtle)] px-2.5 py-1 text-xs text-[var(--ch-text-secondary)] hover:border-[var(--ch-accent)]"
                  >
                    {suggestion.label}
                    {suggestion.subtitle ? (
                      <span className="ml-1 text-[10px] text-[var(--ch-text-muted)]">
                        {suggestion.subtitle}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <textarea
            value={pastedText}
            onChange={(event) => setPastedText(event.target.value)}
            rows={5}
            placeholder={'Truvada 200/300 mg\nSimvastatina 20 mg\nLosartán 50 mg'}
            className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] p-3 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            data-testid="pharma-paste-textarea"
            aria-label="Pegar lista de fármacos"
          />

          {pastePreview && (
            <p className="text-xs text-[var(--ch-text-muted)]" data-testid="pharma-paste-preview">
              {pastePreview.resolved.length} resueltos · {pastePreview.ambiguous.length} ambiguos ·{' '}
              {pastePreview.unresolved.length} no reconocidos
            </p>
          )}

          <button
            type="button"
            onClick={handleConfirmPaste}
            disabled={!pastePreview}
            className={PILL_BTN_PRIMARY}
            data-testid="pharma-paste-confirm"
          >
            <span>Confirmar lista</span>
          </button>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <h4 className="text-xs font-semibold text-[var(--ch-text-secondary)]">
          Resueltos ({resolution.resolved.length})
        </h4>
        {resolution.resolved.length === 0 ? (
          <p className="text-xs text-[var(--ch-text-muted)]">
            Aún no hay fármacos en el esquema.
          </p>
        ) : (
          <ul className="flex flex-wrap gap-1.5" data-testid="pharma-resolved-list">
            {resolution.resolved.map((item) => (
              <li
                key={`${item.medication.drugId}:${item.medication.sourceLabel ?? item.rawQuery}`}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ch-accent-soft)] px-2.5 py-1 text-xs text-[var(--ch-accent)]"
              >
                <span>{item.medication.sourceLabel ?? item.medication.drugId}</span>
                <button
                  type="button"
                  onClick={() => onRemoveResolved(item.medication.drugId)}
                  aria-label={`Quitar ${item.medication.sourceLabel ?? item.medication.drugId}`}
                  className="cursor-pointer hover:opacity-70"
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {resolution.ambiguous.length > 0 && (
        <div
          className="rounded-xl border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] p-3"
          data-testid="pharma-ambiguous-list"
        >
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--cl-warn)]">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Ambiguos: elige una opción</span>
          </h4>
          <ul className="mt-2 flex flex-col gap-2">
            {resolution.ambiguous.map((entry) => (
              <li key={entry.query} className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-[var(--ch-text-secondary)]">{entry.query}:</span>
                {entry.candidateDrugIds.map((drugId) => (
                  <button
                    key={drugId}
                    type="button"
                    onClick={() => onChooseAmbiguous(entry.query, drugId)}
                    className="rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2.5 py-1 text-xs font-medium hover:border-[var(--ch-accent)]"
                  >
                    {catalogIndex.drugsById.get(drugId)?.inn ?? drugId}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onDiscardAmbiguous(entry.query)}
                  className="inline-flex items-center gap-1 text-xs text-[var(--ch-text-muted)] hover:underline"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Descartar</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {resolution.unresolved.length > 0 && (
        <div
          className="rounded-xl border border-[var(--cl-danger-border)] bg-[var(--cl-danger-soft)] p-3"
          data-testid="pharma-unresolved-list"
        >
          <h4 className="text-xs font-semibold text-[var(--cl-danger)]">
            No reconocidos (no se evaluarán)
          </h4>
          <ul className="mt-2 flex flex-col gap-2">
            {resolution.unresolved.map((originalQuery) => (
              <li key={originalQuery} className="flex items-center gap-2">
                <input
                  type="text"
                  value={editing[originalQuery] ?? originalQuery}
                  onChange={(event) =>
                    setEditing((prev) => ({ ...prev, [originalQuery]: event.target.value }))
                  }
                  className={CLINICAL_FIELD_CLASS}
                  aria-label={`Corregir ${originalQuery}`}
                />
                <button
                  type="button"
                  onClick={() => {
                    const next = (editing[originalQuery] ?? originalQuery).trim()
                    if (next.length === 0) return
                    onEditUnresolved(originalQuery, next)
                  }}
                  className={PILL_BTN_SECONDARY}
                >
                  <span>Corregir</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
```

- [ ] **Step 2: Write `app/src/components/pharma/PharmaReportPanel.tsx`**

```tsx
import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, OctagonAlert, ShieldAlert } from 'lucide-react'
import type {
  AlertSeverity,
  ClinicalAlert,
  EvaluationReport,
  UncoveredRule,
} from '../../domain/pharma'
import { PILL_BTN_SECONDARY } from '../common/DialogModal'

export interface PharmaReportPanelProps {
  report: EvaluationReport | null
  uncoveredRules: UncoveredRule[]
  unresolvedQueries: string[]
}

const SEVERITY_ORDER: AlertSeverity[] = ['critical', 'high', 'moderate', 'info']

const SEVERITY_LABEL: Record<AlertSeverity, string> = {
  critical: 'Críticas',
  high: 'Altas',
  moderate: 'Moderadas',
  info: 'Informativas',
}

function severityIcon(severity: AlertSeverity) {
  switch (severity) {
    case 'critical':
      return <OctagonAlert className="h-4 w-4 text-[var(--cl-danger)]" />
    case 'high':
      return <AlertTriangle className="h-4 w-4 text-[var(--cl-warn)]" />
    case 'moderate':
      return <ShieldAlert className="h-4 w-4 text-[var(--ch-accent)]" />
    case 'info':
      return <Info className="h-4 w-4 text-[var(--ch-text-muted)]" />
  }
}

function AlertCard({ alert }: { alert: ClinicalAlert }) {
  return (
    <li className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3">
      <div className="flex items-start gap-2">
        {severityIcon(alert.severity)}
        <div className="flex flex-col gap-1">
          <p className="text-xs font-bold text-[var(--ch-text-primary)]">{alert.title}</p>
          {alert.mechanism ? (
            <p className="text-[11px] text-[var(--ch-text-muted)]">Mecanismo: {alert.mechanism}</p>
          ) : null}
          <p className="text-[11px] text-[var(--ch-text-secondary)]">{alert.clinicalRisk}</p>
          <p className="text-[11px] text-[var(--ch-text-secondary)]">
            <span className="font-semibold">Acción:</span> {alert.recommendedAction}
          </p>
          <p className="text-[10px] text-[var(--ch-text-muted)]">Fuente: {alert.source}</p>
        </div>
      </div>
    </li>
  )
}

export function PharmaReportPanel({
  report,
  uncoveredRules,
  unresolvedQueries,
}: PharmaReportPanelProps) {
  const [showInfoAlerts, setShowInfoAlerts] = useState(false)

  const grouped = useMemo(() => {
    if (!report) return null
    return SEVERITY_ORDER.map((severity) => ({
      severity,
      alerts: report.alerts.filter((alert) => alert.severity === severity),
    }))
  }, [report])

  const uncoveredByFlag = useMemo(() => {
    const map = new Map<string, UncoveredRule[]>()
    for (const rule of uncoveredRules) {
      const list = map.get(rule.missingFlag)
      if (list) list.push(rule)
      else map.set(rule.missingFlag, [rule])
    }
    return Array.from(map.entries())
  }, [uncoveredRules])

  if (!report) {
    return (
      <section className="flex flex-col gap-2" data-testid="pharma-report-empty">
        <h3 className="text-sm font-bold text-[var(--ch-text-primary)]">Resultado</h3>
        <p className="text-xs text-[var(--ch-text-muted)]">
          Agrega al menos un fármaco al esquema para evaluar interacciones y polifarmacia.
        </p>
      </section>
    )
  }

  return (
    <section className="flex flex-col gap-4" data-testid="pharma-report">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[var(--ch-accent-soft)] px-3 py-1 text-xs font-bold text-[var(--ch-accent)]">
          {report.polypharmacySummary.activeIngredientCount} principios activos
        </span>
        {report.polypharmacySummary.isHyperPolypharmacy ? (
          <span className="rounded-full bg-[var(--cl-danger-soft)] px-3 py-1 text-xs font-bold text-[var(--cl-danger)]">
            Hiperpolifarmacia ≥10
          </span>
        ) : report.polypharmacySummary.isPolypharmacy ? (
          <span className="rounded-full bg-[var(--cl-warn-soft)] px-3 py-1 text-xs font-bold text-[var(--cl-warn)]">
            Polifarmacia ≥5
          </span>
        ) : null}
        {report.polypharmacySummary.acbTotalScore > 0 ? (
          <span className="rounded-full bg-[var(--ch-bg-primary)] px-3 py-1 text-xs font-semibold text-[var(--ch-text-secondary)]">
            ACB {report.polypharmacySummary.acbTotalScore}
          </span>
        ) : null}
        {report.polypharmacySummary.duplicateAtcGroups.map((group) => (
          <span
            key={group}
            className="rounded-full bg-[var(--cl-warn-soft)] px-3 py-1 text-xs font-semibold text-[var(--cl-warn)]"
          >
            Duplicidad: {group}
          </span>
        ))}
      </div>

      {(uncoveredByFlag.length > 0 || unresolvedQueries.length > 0 || report.coverageWarnings.length > 0) && (
        <div
          className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3"
          data-testid="pharma-coverage"
        >
          <h4 className="text-xs font-bold text-[var(--ch-text-primary)]">
            Cobertura de la evaluación
          </h4>

          {uncoveredByFlag.map(([flag, rules]) => (
            <p key={flag} className="mt-1.5 text-[11px] text-[var(--ch-text-secondary)]">
              <span className="font-semibold">Sin {flag}:</span> no se evaluaron{' '}
              {rules.map((rule) => rule.title).join('; ')}.
            </p>
          ))}

          {unresolvedQueries.length > 0 && (
            <p className="mt-1.5 text-[11px] text-[var(--cl-danger)]">
              Fármacos no reconocidos (sin evaluar): {unresolvedQueries.join(', ')}.
            </p>
          )}

          {report.coverageWarnings.map((warning) => (
            <p
              key={`${warning.drugId}:${warning.message}`}
              className="mt-1.5 text-[11px] text-[var(--ch-text-muted)]"
            >
              {warning.drugId}: {warning.message}
            </p>
          ))}
        </div>
      )}

      {grouped?.map(({ severity, alerts }) => {
        if (alerts.length === 0) return null
        const isCollapsed = severity === 'info' && !showInfoAlerts
        return (
          <div key={severity} data-testid={`pharma-alerts-${severity}`}>
            <div className="mb-1.5 flex items-center justify-between">
              <h4 className="text-xs font-bold text-[var(--ch-text-secondary)]">
                {SEVERITY_LABEL[severity]} ({alerts.length})
              </h4>
              {severity === 'info' ? (
                <button
                  type="button"
                  onClick={() => setShowInfoAlerts((prev) => !prev)}
                  className={PILL_BTN_SECONDARY}
                >
                  <span>{showInfoAlerts ? 'Ocultar' : `Ver ${alerts.length} más`}</span>
                </button>
              ) : null}
            </div>
            {!isCollapsed && (
              <ul className="flex flex-col gap-2">
                {alerts.map((alert) => (
                  <AlertCard key={`${alert.id}:${alert.involvedDrugIds.join(',')}`} alert={alert} />
                ))}
              </ul>
            )}
          </div>
        )
      })}

      <div className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3">
        <h4 className="flex items-center gap-1.5 text-xs font-bold text-[var(--ch-text-primary)]">
          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
          <span>Auditoría de indicaciones</span>
        </h4>

        <p className="mt-1.5 text-[11px] text-[var(--ch-text-secondary)]">
          Cubiertos por diagnóstico: {report.indicationAudit.coveredDrugs.length}
        </p>

        {report.indicationAudit.drugsWithoutDocumentedIndication.length > 0 && (
          <p className="mt-1 text-[11px] text-[var(--ch-text-secondary)]">
            Sin indicación documentada:{' '}
            {report.indicationAudit.drugsWithoutDocumentedIndication
              .map((item) => `${item.drugId} (${item.reason === 'no_matching_condition' ? 'sin diagnóstico que coincida' : 'ficha sin indicaciones mapeadas'})`)
              .join(', ')}
          </p>
        )}

        {report.indicationAudit.missingStartTherapies.length > 0 && (
          <ul className="mt-1.5 flex flex-col gap-1">
            {report.indicationAudit.missingStartTherapies.map((therapy) => (
              <li key={therapy.ruleId} className="text-[11px] text-[var(--cl-warn)]">
                {therapy.title}: {therapy.rationale}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
```

- [ ] **Step 3: Verify the new components typecheck**

Run: `npm --prefix app run build`
Expected: PASS (exit 0). If `tsc` reports unused imports or `noUnusedLocals` violations in either component, remove them and re-run.

- [ ] **Step 4: Commit**

```bash
git add app/src/components/pharma/PharmaMedicationPicker.tsx app/src/components/pharma/PharmaReportPanel.tsx
git commit -m "feat(pharma): add medication picker and report panel components"
```

---

### Task 5: Orquestador `PharmaCheckModal` con Estado de Sesión

**Files:**
- Create: `app/src/components/pharma/PharmaCheckModal.tsx`
- Test: `app/src/components/pharma/PharmaCheckModal.test.ts`

**Interfaces:**
- Consumes: `createCoreCatalogIndex`, `resolveMedications`, `evaluatePatientRegimen`, `describeUncoveredRules`, `PHARMA_CONDITION_OPTIONS`, `buildPatientContext`, `resolvePastedText` de `../../domain/pharma`; `BaseModal`, `CLINICAL_FIELD_CLASS`, `PILL_BTN_SECONDARY` de `../common/DialogModal`; `PharmaMedicationPicker` y `PharmaReportPanel` (Task 4).
- Produces: `PharmaCheckModalProps { isOpen: boolean; onClose: () => void }` y `PharmaCheckModal` (componente funcional).

- [ ] **Step 1: Write the failing test `app/src/components/pharma/PharmaCheckModal.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PharmaCheckModal } from './PharmaCheckModal'

describe('PharmaCheckModal Component Contract', () => {
  it('exporta PharmaCheckModal como componente funcional de React', () => {
    expect(typeof PharmaCheckModal).toBe('function')
  })

  it('no renderiza nada cuando isOpen es false', () => {
    const html = renderToStaticMarkup(
      createElement(PharmaCheckModal, { isOpen: false, onClose: () => {} }),
    )
    expect(html).toBe('')
  })

  it('renderiza el estado vacío con las secciones de captura y resultado cuando isOpen es true', () => {
    const html = renderToStaticMarkup(
      createElement(PharmaCheckModal, { isOpen: true, onClose: () => {} }),
    )

    expect(html).toContain('Esquema de medicación')
    expect(html).toContain('data-testid="pharma-report-empty"')
    expect(html).toContain('data-testid="pharma-medication-input"')
    expect(html).toContain('VIH / TARV')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/components/pharma/PharmaCheckModal.test.ts`
Expected: FAIL because `./PharmaCheckModal` does not exist yet.

- [ ] **Step 3: Write `app/src/components/pharma/PharmaCheckModal.tsx`**

```tsx
import { useMemo, useState } from 'react'
import { Pill, RotateCcw } from 'lucide-react'
import {
  PHARMA_CONDITION_OPTIONS,
  buildPatientContext,
  createCoreCatalogIndex,
  describeUncoveredRules,
  evaluatePatientRegimen,
  resolveMedications,
} from '../../domain/pharma'
import type { PatientMedicationInput, RawMedicationInput } from '../../domain/pharma'
import { BaseModal, CLINICAL_FIELD_CLASS, PILL_BTN_SECONDARY } from '../common/DialogModal'
import { PharmaMedicationPicker } from './PharmaMedicationPicker'
import { PharmaReportPanel } from './PharmaReportPanel'

export interface PharmaCheckModalProps {
  isOpen: boolean
  onClose: () => void
}

const catalogIndex = createCoreCatalogIndex()

export function PharmaCheckModal({ isOpen, onClose }: PharmaCheckModalProps) {
  const [rawInputs, setRawInputs] = useState<RawMedicationInput[]>([])
  const [conditionCodes, setConditionCodes] = useState<string[]>([])
  const [ageYears, setAgeYears] = useState('')
  const [eGfr, setEGfr] = useState('')
  const [qtcMs, setQtcMs] = useState('')
  const [pregnant, setPregnant] = useState(false)
  const [breastfeeding, setBreastfeeding] = useState(false)
  const [childPugh, setChildPugh] = useState<'' | 'A' | 'B' | 'C'>('')

  const resolution = useMemo(
    () => resolveMedications(rawInputs, catalogIndex),
    [rawInputs],
  )

  const medications = useMemo<PatientMedicationInput[]>(
    () => resolution.resolved.map((item) => item.medication),
    [resolution],
  )

  const patient = useMemo(
    () =>
      buildPatientContext({
        medications,
        conditionCodes,
        ageYears,
        eGfr,
        qtcMs,
        pregnant,
        breastfeeding,
        childPugh,
      }),
    [medications, conditionCodes, ageYears, eGfr, qtcMs, pregnant, breastfeeding, childPugh],
  )

  const hasMedications = medications.length > 0

  const report = useMemo(
    () => (hasMedications ? evaluatePatientRegimen(patient, catalogIndex) : null),
    [hasMedications, patient],
  )

  const uncoveredRules = useMemo(
    () => (hasMedications ? describeUncoveredRules(patient, catalogIndex) : []),
    [hasMedications, patient],
  )

  const handleAddQueries = (queries: string[]) => {
    setRawInputs((prev) => [...prev, ...queries])
  }

  const handleRemoveResolved = (drugId: string) => {
    setRawInputs((prev) => prev.filter((input) => typeof input !== 'string' || input.trim().length === 0
      ? true
      : !resolveMedications([input], catalogIndex).resolved.some((r) => r.medication.drugId === drugId)))
  }

  const handleChooseAmbiguous = (query: string, drugId: string) => {
    setRawInputs((prev) => {
      const without = prev.filter((input) => (typeof input === 'string' ? input : input.query) !== query)
      return [...without, drugId]
    })
  }

  const handleDiscardAmbiguous = (query: string) => {
    setRawInputs((prev) => prev.filter((input) => (typeof input === 'string' ? input : input.query) !== query))
  }

  const handleEditUnresolved = (originalQuery: string, nextQuery: string) => {
    setRawInputs((prev) => {
      const without = prev.filter(
        (input) => (typeof input === 'string' ? input : input.query) !== originalQuery,
      )
      return [...without, nextQuery]
    })
  }

  const toggleCondition = (code: string) => {
    setConditionCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    )
  }

  const handleReset = () => {
    setRawInputs([])
    setConditionCodes([])
    setAgeYears('')
    setEGfr('')
    setQtcMs('')
    setPregnant(false)
    setBreastfeeding(false)
    setChildPugh('')
  }

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Revisión farmacoterapéutica"
      subtitle="Interacciones, polifarmacia e indicaciones — sesión sin guardar"
      icon={<Pill className="h-5 w-5" />}
      maxWidthClass="max-w-4xl"
      bodyClassName="max-h-[72vh] overflow-y-auto px-5 py-4 sm:px-6"
      footer={
        <button type="button" onClick={handleReset} className={PILL_BTN_SECONDARY}>
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Limpiar sesión</span>
        </button>
      }
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <PharmaMedicationPicker
            catalogIndex={catalogIndex}
            resolution={resolution}
            onAddQueries={handleAddQueries}
            onChooseAmbiguous={handleChooseAmbiguous}
            onDiscardAmbiguous={handleDiscardAmbiguous}
            onEditUnresolved={handleEditUnresolved}
            onRemoveResolved={handleRemoveResolved}
          />

          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-bold text-[var(--ch-text-primary)]">Perfil clínico</h3>
            <ul className="flex flex-wrap gap-1.5" data-testid="pharma-condition-chips">
              {PHARMA_CONDITION_OPTIONS.map((option) => {
                const isSelected = conditionCodes.includes(option.code)
                return (
                  <li key={option.code}>
                    <button
                      type="button"
                      onClick={() => toggleCondition(option.code)}
                      aria-pressed={isSelected}
                      className={`rounded-full border px-2.5 py-1 text-xs transition ${
                        isSelected
                          ? 'border-[var(--ch-accent)] bg-[var(--ch-accent-soft)] font-semibold text-[var(--ch-accent)]'
                          : 'border-[var(--ch-border-subtle)] text-[var(--ch-text-secondary)] hover:border-[var(--ch-accent)]'
                      }`}
                    >
                      {option.label}
                    </button>
                  </li>
                )
              })}
            </ul>

            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>Edad (años)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={ageYears}
                  onChange={(event) => setAgeYears(event.target.value)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-age-input"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>eGFR (mL/min)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={eGfr}
                  onChange={(event) => setEGfr(event.target.value)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-egfr-input"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>QTc (ms)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={qtcMs}
                  onChange={(event) => setQtcMs(event.target.value)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-qtc-input"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-1.5 text-xs text-[var(--ch-text-secondary)]">
                <input
                  type="checkbox"
                  checked={pregnant}
                  onChange={(event) => setPregnant(event.target.checked)}
                  data-testid="pharma-pregnant-checkbox"
                />
                <span>Embarazo</span>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-[var(--ch-text-secondary)]">
                <input
                  type="checkbox"
                  checked={breastfeeding}
                  onChange={(event) => setBreastfeeding(event.target.checked)}
                />
                <span>Lactancia</span>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-[var(--ch-text-secondary)]">
                <span>Child-Pugh</span>
                <select
                  value={childPugh}
                  onChange={(event) => setChildPugh(event.target.value as '' | 'A' | 'B' | 'C')}
                  className={CLINICAL_FIELD_CLASS}
                >
                  <option value="">No evaluado</option>
                  <option value="A">A</option>
                  <option value="B">B</option>
                  <option value="C">C</option>
                </select>
              </label>
            </div>
          </section>
        </div>

        <PharmaReportPanel
          report={report}
          uncoveredRules={uncoveredRules}
          unresolvedQueries={resolution.unresolved}
        />
      </div>
    </BaseModal>
  )
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix app test -- src/components/pharma/PharmaCheckModal.test.ts`
Expected: PASS (3 tests passed)

- [ ] **Step 5: Commit**

```bash
git add app/src/components/pharma/PharmaCheckModal.tsx app/src/components/pharma/PharmaCheckModal.test.ts
git commit -m "feat(pharma): add PharmaCheckModal session orchestrator with live evaluation"
```

---

### Task 6: Wiring en la App y Verificación Integral

**Files:**
- Modify: `app/src/App.tsx`
- Modify: `app/src/components/search/CommandPalette.tsx`
- Modify: `app/src/components/dashboard/Dashboard.tsx`
- Modify: `app/src/components/common/ClinicalStationHeader.tsx`
- Modify: `app/src/components/dashboard/Dashboard.test.ts`

**Interfaces:**
- Consumes: `PharmaCheckModal` (Task 5).
- Produces: `onOpenPharmaCheck?: () => void` en `DashboardProps` y `ClinicalStationHeaderProps`; acción `action-pharma-check` en la paleta de comandos; botón de cabecera `header-pharma-btn`.

- [ ] **Step 1: Extend `app/src/components/common/ClinicalStationHeader.tsx`**

Add the prop to the interface (after `onOpenDecks?: () => void`):

```ts
  onOpenPharmaCheck?: () => void
```

Add it to the destructured props (after `onOpenDecks,`):

```ts
  onOpenPharmaCheck,
```

Add the button right after the existing `onOpenDecks` block:

```tsx
        {onOpenPharmaCheck && (
          <button
            type="button"
            data-testid="header-pharma-btn"
            onClick={onOpenPharmaCheck}
            className={HEADER_ACTION_BTN_CLASS}
            title="Revisar interacciones y polifarmacia de un esquema"
          >
            <Pill className="w-3.5 h-3.5" />
            <span>Fármacos</span>
          </button>
        )}
```

Also add `Pill` to the `lucide-react` import on line 2.

- [ ] **Step 2: Extend `app/src/components/dashboard/Dashboard.tsx`**

Add the prop to `DashboardProps` (after `onOpenDecks?: () => void`):

```ts
  onOpenPharmaCheck?: () => void
```

Add it to the destructured props (after `onOpenDecks,`) and forward it to `ClinicalStationHeader` (after `onOpenDecks={onOpenDecks}`):

```tsx
          onOpenPharmaCheck={onOpenPharmaCheck}
```

- [ ] **Step 3: Extend `app/src/components/search/CommandPalette.tsx`**

Add the prop to `CommandPaletteProps` (after `onOpenSmartImport?: () => void`):

```ts
  onOpenPharmaCheck?: () => void
```

Add it to `CommandPaletteDialog`'s destructured props (after `onOpenSmartImport,`) and add a new action entry to `systemActions` (before `action-new-article`):

```tsx
      {
        id: 'action-pharma-check',
        type: 'action',
        title: 'Revisar interacciones de fármacos',
        icon: <Pill className="h-4 w-4 text-[var(--ch-accent)]" />,
        run: () => {
          onClose()
          onOpenPharmaCheck?.()
        },
      },
```

Add `onOpenPharmaCheck` to the `useMemo` dependency array and add `Pill` to the `lucide-react` import.

- [ ] **Step 4: Wire `app/src/App.tsx`**

Add the import (next to the other component imports):

```ts
import { PharmaCheckModal } from './components/pharma/PharmaCheckModal'
```

Add the state next to `isDecksModalOpen`:

```ts
  const [isPharmaModalOpen, setIsPharmaModalOpen] = useState(false)
```

Pass the handler to the single `<Dashboard ...>` instance at [App.tsx](../../app/src/App.tsx#L1346-L1363) — add `onOpenPharmaCheck={() => setIsPharmaModalOpen(true)}` right after `onOpenDecks={() => setIsDecksModalOpen(true)}` (line 1363) — and to `CommandPalette` (`onOpenPharmaCheck={() => setIsPharmaModalOpen(true)}`), then render the modal next to the other modals:

```tsx
      {/* Modal de Revisión Farmacoterapéutica (sesión, sin persistencia) */}
      <PharmaCheckModal
        isOpen={isPharmaModalOpen}
        onClose={() => setIsPharmaModalOpen(false)}
      />
```

- [ ] **Step 5: Extend `app/src/components/dashboard/Dashboard.test.ts`**

Add a new test inside the existing `describe('Dashboard Component Contract', ...)` block:

```ts
  it('muestra el acceso a Fármacos en la cabecera cuando se pasa onOpenPharmaCheck', () => {
    const html = renderToStaticMarkup(
      createElement(Dashboard, {
        nodes: [],
        templates: [],
        onSelectArticle: () => {},
        onOpenQuickCapture: () => {},
        onCreateNode: () => {},
        onCreateFromTemplate: () => {},
        onOpenPharmaCheck: () => {},
      }),
    )

    expect(html).toContain('data-testid="header-pharma-btn"')
    expect(html).toContain('Fármacos')
  })
```

- [ ] **Step 6: Run all pharma tests and the Dashboard contract test**

Run: `npm --prefix app test -- src/domain/pharma src/components/pharma src/components/dashboard/Dashboard.test.ts`
Expected: PASS (all pharma suites plus Dashboard contract tests)

- [ ] **Step 7: Run full verification**

Run: `npm --prefix app test`
Expected: PASS (full suite, no regressions)

Run: `npm --prefix app run lint`
Expected: PASS (exit 0)

Run: `npm --prefix app run build`
Expected: PASS (`tsc -b && vite build` exits 0)

- [ ] **Step 8: Commit**

```bash
git add app/src/App.tsx app/src/components/search/CommandPalette.tsx app/src/components/dashboard/Dashboard.tsx app/src/components/common/ClinicalStationHeader.tsx app/src/components/dashboard/Dashboard.test.ts
git commit -m "feat(pharma): wire PharmaCheckModal into App, CommandPalette, and Dashboard header"
```
