# Motor Farmacoterapéutico (Interacciones, Polifarmacia e Indicaciones) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir en `app/src/domain/pharma/` un motor farmacoterapéutico desacoplado en TypeScript puro (sin React ni Dexie) para evaluar interacciones fármaco–fármaco y CYP450, polifarmacia (duplicidad exacta/ATC, ACB, STOPP/START v3 y Beers 2023), alertas contextuales por paciente (priorizando VIH/TARV, ERC, DHC, adulto mayor, embarazo y QTc), auditoría de indicaciones y enriquecimiento online cacheable desde fuentes gratuitas sin cláusula `NC`.

**Architecture:** Un núcleo síncrono y 100% offline (`engine.ts`) evalúa un `PatientContext` normalizado contra un `CatalogIndex` inmutable (`catalog.ts` + `corePack.ts`). La resolución de nombres comerciales, sinónimos y combinaciones a dosis fijas ocurre antes en `resolver.ts`, mientras que `ingestor.ts` encapsula las llamadas asíncronas a NLM RxNorm/RxClass, CIMA AEMPS (con `cimaProxyBaseUrl` opcional para CORS) y openFDA, fusionando fichas nuevas sin sobrescribir reglas clínicas del Core Pack.

**Tech Stack:** TypeScript `~6.0.2`, Vitest `^4.1.11` (`environment: 'node'`), oxlint `^1.75.0`, Vite `^8.2.0` (`tsc -b && vite build`).

**Spec:** [docs/superpowers/specs/2026-12-07-pharma-risk-engine-design.md](../specs/2026-12-07-pharma-risk-engine-design.md)

## Global Constraints

- **Strict TypeScript (`app/tsconfig.app.json`):** `erasableSyntaxOnly: true` (prohibido usar `enum` o parameter properties en constructores), `verbatimModuleSyntax: true` (`import type` obligatorio para tipos), `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Aislamiento puro del dominio:** cero imports desde `react`, `dexie`, `components/`, `db/`, `hooks/` o APIs exclusivas del DOM bajo `app/src/domain/pharma/`.
- **Limpieza de licencias (`0` cláusulas `NC`):** solo fuentes abiertas/dominio público sin prohibición comercial (FDA CYP450, RxNorm/RxClass, openFDA, CIMA AEMPS con atribución, ISP/CENS Chile, AHRQ `ddi-cds.org`, WHO ATC, STOPP/START v3, AGS Beers 2023, MINSAL/SOCHINF/ClinicalInfo). No incluir datos de DDInter 2.0 ni DrugBank NC.
- **Privacidad:** `PatientContext` es estrictamente anónimo (sin nombre, RUT ni PII).
- **Vitest environment:** `environment: 'node'` en `app/vite.config.ts`; ejecutar tests desde la raíz del repo con `npm --prefix app test -- <ruta_relativa_desde_app>`.

---

### Task 1: Contratos de Dominio (`types.ts`) e Índice/Fusión del Catálogo (`catalog.ts`)

**Files:**
- Create: `app/src/domain/pharma/types.ts`
- Create: `app/src/domain/pharma/catalog.ts`
- Test: `app/src/domain/pharma/catalog.test.ts`

**Interfaces:**
- Consumes: ninguno (módulo raíz de tipos y utilidades del catálogo).
- Produces:
  - Todos los tipos de `types.ts`: `CypEnzyme`, `CypRoleType`, `CypRole`, `DrugIndication`, `KnowledgeSource`, `Provenance`, `DrugEntry`, `CombinationProduct`, `AlertSeverity`, `RuleTarget`, `DrugPairRule`, `ConditionTrigger`, `ConditionRiskRule`, `StartRule`, `AtcDuplicationGroup`, `AtcDuplicationException`, `KnowledgeCatalog`, `PatientMedicationInput`, `PatientContext`, `AlertCategory`, `ClinicalAlert`, `EvaluationReport`, `RawMedicationInput`, `ResolvedMedicationItem`, `AmbiguousResolution`, `ResolutionResult`, `HttpResponseLike`, `HttpFetcher`, `CatalogStore`, `IngestStatus`, `IngestResult`.
  - De `catalog.ts`: `CatalogIndex`, `normalizePharmaText(raw: string): string`, `stripTrailingDosageText(normalized: string): string`, `createCatalogIndex(catalog: KnowledgeCatalog): CatalogIndex`, `matchesRuleTarget(drug: DrugEntry, target: RuleTarget): boolean`, `mergeCatalogWithIngested(baseCatalog: KnowledgeCatalog, ingestedEntries: readonly DrugEntry[]): KnowledgeCatalog`.

- [ ] **Step 1: Write `app/src/domain/pharma/types.ts`**

```ts
export type CypEnzyme = 'CYP3A4' | 'CYP2D6' | 'CYP2C19' | 'CYP2C9' | 'CYP1A2' | 'PGP'

export type CypRoleType =
  | 'strong_inhibitor'
  | 'moderate_inhibitor'
  | 'weak_inhibitor'
  | 'strong_inducer'
  | 'moderate_inducer'
  | 'sensitive_substrate'
  | 'substrate'

export interface CypRole {
  enzyme: CypEnzyme
  role: CypRoleType
}

export interface DrugIndication {
  conditionCode: string
  label: string
  firstLine?: boolean
}

export type KnowledgeSource = 'core' | 'cima' | 'openfda' | 'rxclass' | 'isp_cens' | 'external_pack'

export interface Provenance {
  source: KnowledgeSource
  fetchedAt?: string
  referenceUrl?: string
}

export interface DrugEntry {
  id: string
  inn: string
  atcCodes: string[]
  synonyms: string[]
  cypRoles: CypRole[]
  acbScore: 0 | 1 | 2 | 3
  qtRisk?: 'known' | 'possible'
  indications: DrugIndication[]
  monographText?: {
    indications?: string
    posology?: string
    contraindications?: string
    interactions?: string
  }
  coverage: {
    hasStructuredIndications: boolean
    hasCypProfile: boolean
  }
  provenance: Provenance
}

export interface CombinationProduct {
  id: string
  displayName: string
  synonyms: string[]
  componentDrugIds: string[]
  atcCode?: string
  provenance: Provenance
}

export type AlertSeverity = 'critical' | 'high' | 'moderate' | 'info'

export type RuleTarget = { drugId: string } | { atcPrefix: string }

export interface DrugPairRule {
  id: string
  targetA: RuleTarget
  targetB: RuleTarget
  severity: 'contraindicated' | 'major' | 'moderate' | 'minor'
  kind: 'ddi' | 'intentional_pk_boost'
  suppressGenericCyp?: boolean
  mechanism: string
  clinicalRisk: string
  recommendation: string
  source: string
}

export interface ConditionTrigger {
  conditionCodes?: string[]
  minAgeYears?: number
  maxEgfr?: number
  childPughIn?: Array<'A' | 'B' | 'C'>
  pregnant?: boolean
  breastfeeding?: boolean
  minQtcMs?: number
  requiresConcomitantTarget?: RuleTarget
}

export interface ConditionRiskRule {
  id: string
  framework: 'hiv_arv' | 'stopp_v3' | 'beers_2023' | 'renal_hepatic' | 'pregnancy_qt'
  target: RuleTarget
  when: ConditionTrigger
  severity: AlertSeverity
  title: string
  clinicalRisk: string
  recommendation: string
  source: string
}

export interface StartRule {
  id: string
  conditionCode: string
  expectedAnyOf: RuleTarget[]
  excludeIfConditionPresent?: string[]
  excludeIfTargetPresent?: RuleTarget[]
  severity: 'moderate' | 'info'
  title: string
  rationale: string
  source: string
}

export interface AtcDuplicationGroup {
  id: string
  label: string
  atcPrefixes: string[]
}

export interface AtcDuplicationException {
  id: string
  atcPrefix: string
  requiredPatientCondition?: string
  allowedDrugIds?: string[]
  reason: string
}

export interface KnowledgeCatalog {
  version: string
  drugs: DrugEntry[]
  combinations: CombinationProduct[]
  pairRules: DrugPairRule[]
  conditionRules: ConditionRiskRule[]
  startRules: StartRule[]
  duplicationGroups: AtcDuplicationGroup[]
  duplicationExceptions: AtcDuplicationException[]
}

export interface PatientMedicationInput {
  drugId: string
  sourceLabel?: string
  doseText?: string
  frequency?: string
  route?: string
  isPrn?: boolean
  linkedConditionCode?: string
}

export interface PatientContext {
  medications: PatientMedicationInput[]
  conditions: string[]
  clinicalFlags: {
    ageYears?: number
    eGfr?: number
    childPugh?: 'A' | 'B' | 'C'
    qtcMs?: number
    pregnant?: boolean
    breastfeeding?: boolean
  }
}

export type AlertCategory =
  | 'exact_duplication'
  | 'atc_duplication'
  | 'ddi'
  | 'cyp_pk'
  | 'condition_risk'
  | 'anticholinergic_burden'
  | 'polypharmacy_criteria'
  | 'indication_gap'
  | 'omission_start'

export interface ClinicalAlert {
  id: string
  category: AlertCategory
  severity: AlertSeverity
  title: string
  involvedDrugIds: string[]
  mechanism?: string
  clinicalRisk: string
  recommendedAction: string
  source: string
}

export interface EvaluationReport {
  alerts: ClinicalAlert[]
  polypharmacySummary: {
    activeIngredientCount: number
    isPolypharmacy: boolean
    isHyperPolypharmacy: boolean
    acbTotalScore: number
    duplicateAtcGroups: string[]
  }
  indicationAudit: {
    coveredDrugs: Array<{ drugId: string; matchedConditions: string[] }>
    drugsWithoutDocumentedIndication: Array<{
      drugId: string
      reason: 'no_matching_condition' | 'unmapped_indications'
    }>
    missingStartTherapies: Array<{
      ruleId: string
      conditionCode: string
      title: string
      rationale: string
    }>
  }
  coverageWarnings: Array<{ drugId: string; message: string }>
}

export type RawMedicationInput =
  | string
  | {
      query: string
      doseText?: string
      frequency?: string
      route?: string
      isPrn?: boolean
      linkedConditionCode?: string
    }

export interface ResolvedMedicationItem {
  medication: PatientMedicationInput
  matchedBy: 'id' | 'inn' | 'synonym' | 'combination' | 'partial'
  rawQuery: string
}

export interface AmbiguousResolution {
  query: string
  candidateDrugIds: string[]
}

export interface ResolutionResult {
  resolved: ResolvedMedicationItem[]
  ambiguous: AmbiguousResolution[]
  unresolved: string[]
}

export interface HttpResponseLike {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

export type HttpFetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<HttpResponseLike>

export interface CatalogStore {
  load: () => Promise<DrugEntry[]>
  saveDrugEntry: (entry: DrugEntry) => Promise<void>
}

export type IngestStatus = 'ok' | 'partial' | 'not_found' | 'offline_or_error'

export interface IngestResult {
  status: IngestStatus
  drugEntry?: DrugEntry
  warnings: string[]
}
```

- [ ] **Step 2: Write the failing test `app/src/domain/pharma/catalog.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import {
  createCatalogIndex,
  matchesRuleTarget,
  mergeCatalogWithIngested,
  normalizePharmaText,
  stripTrailingDosageText,
} from './catalog'
import type { DrugEntry, KnowledgeCatalog } from './types'

function makeBaseCatalog(): KnowledgeCatalog {
  return {
    version: 'test-1',
    drugs: [
      {
        id: 'ritonavir',
        inn: 'Ritonavir',
        atcCodes: ['J05AE03'],
        synonyms: ['Norvir'],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'Potenciador PK en VIH', firstLine: true }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
    ],
    combinations: [],
    pairRules: [],
    conditionRules: [],
    startRules: [],
    duplicationGroups: [],
    duplicationExceptions: [],
  }
}

describe('pharma catalog', () => {
  it('normalizes diacritics, casing, and whitespace and strips trailing dosage', () => {
    expect(normalizePharmaText('  Ácido   Acetilsalicílico  ')).toBe('acido acetilsalicilico')
    expect(stripTrailingDosageText(normalizePharmaText('Ibuprofeno 600 mg'))).toBe('ibuprofeno')
    expect(stripTrailingDosageText(normalizePharmaText('Atorvastatina 20mg'))).toBe('atorvastatina')
  })

  it('indexes drugs by normalized id, inn, and synonyms and matches rule targets', () => {
    const catalog = makeBaseCatalog()
    const index = createCatalogIndex(catalog)
    const drug = index.drugsById.get('ritonavir')

    expect(drug).toBeDefined()
    expect(index.drugsByNormalizedName.get('norvir')?.map((d) => d.id)).toEqual(['ritonavir'])
    expect(matchesRuleTarget(drug!, { drugId: 'ritonavir' })).toBe(true)
    expect(matchesRuleTarget(drug!, { atcPrefix: 'J05AE' })).toBe(true)
    expect(matchesRuleTarget(drug!, { atcPrefix: 'M01A' })).toBe(false)
  })

  it('never overwrites curated Core Pack cypRoles, acbScore, or indications during merge', () => {
    const base = makeBaseCatalog()
    const ingestedOverlapping: DrugEntry = {
      id: 'ritonavir',
      inn: 'Ritonavir',
      atcCodes: ['J05AE03', 'J05AR26'],
      synonyms: ['Norvir', 'Ritonavir 100mg'],
      cypRoles: [],
      acbScore: 3,
      indications: [],
      monographText: { indications: 'Texto de ficha técnica CIMA' },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'cima', fetchedAt: '2026-12-08T00:00:00Z' },
    }
    const ingestedNew: DrugEntry = {
      id: 'metformina',
      inn: 'Metformina',
      atcCodes: ['A10BA02'],
      synonyms: ['Glucophage'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: { indications: 'Diabetes mellitus tipo 2' },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'cima', fetchedAt: '2026-12-08T00:00:00Z' },
    }

    const merged = mergeCatalogWithIngested(base, [ingestedOverlapping, ingestedNew])
    const ritonavir = merged.drugs.find((d) => d.id === 'ritonavir')!
    const metformina = merged.drugs.find((d) => d.id === 'metformina')!

    expect(ritonavir.cypRoles).toEqual([{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }])
    expect(ritonavir.acbScore).toBe(0)
    expect(ritonavir.indications).toHaveLength(1)
    expect(ritonavir.provenance.source).toBe('core')
    expect(ritonavir.atcCodes).toEqual(['J05AE03', 'J05AR26'])
    expect(ritonavir.synonyms).toContain('Ritonavir 100mg')
    expect(ritonavir.monographText?.indications).toBe('Texto de ficha técnica CIMA')
    expect(metformina.coverage.hasCypProfile).toBe(false)
  })
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/catalog.test.ts`
Expected: FAIL because `./catalog` does not exist yet.

- [ ] **Step 4: Write `app/src/domain/pharma/catalog.ts`**

```ts
import type {
  CombinationProduct,
  DrugEntry,
  KnowledgeCatalog,
  RuleTarget,
} from './types'

export interface CatalogIndex {
  catalog: KnowledgeCatalog
  drugsById: ReadonlyMap<string, DrugEntry>
  drugsByNormalizedName: ReadonlyMap<string, DrugEntry[]>
  combosByNormalizedName: ReadonlyMap<string, CombinationProduct[]>
}

/**
 * Normaliza cadenas farmacológicas eliminando tildes, mayúsculas y espacios repetidos.
 */
export function normalizePharmaText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9/+.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Retira sufijos simples de dosis al final del texto normalizado (ej. "600 mg", "20mg").
 */
export function stripTrailingDosageText(normalized: string): string {
  return normalized
    .replace(/\s+\d+(?:[.,]\d+)?\s*(?:mg|mcg|ug|g|ml|ui|iu)(?:\s*\/\s*\d+(?:[.,]\d+)?\s*(?:mg|mcg|ug|g|ml))?$/i, '')
    .replace(/\s*\d+(?:[.,]\d+)?(?:mg|mcg|ug|g|ml|ui|iu)$/i, '')
    .trim()
}

function appendToMultiMap<T>(map: Map<string, T[]>, key: string, item: T): void {
  if (!key) return
  const existing = map.get(key)
  if (existing) {
    if (!existing.includes(item)) {
      existing.push(item)
    }
    return
  }
  map.set(key, [item])
}

/**
 * Construye índices en memoria para búsqueda determinística y evaluación clínica rápida.
 */
export function createCatalogIndex(catalog: KnowledgeCatalog): CatalogIndex {
  const drugsById = new Map<string, DrugEntry>()
  const drugsByNormalizedName = new Map<string, DrugEntry[]>()
  const combosByNormalizedName = new Map<string, CombinationProduct[]>()

  for (const drug of catalog.drugs) {
    drugsById.set(drug.id, drug)
    appendToMultiMap(drugsByNormalizedName, normalizePharmaText(drug.id), drug)
    appendToMultiMap(drugsByNormalizedName, normalizePharmaText(drug.inn), drug)
    for (const synonym of drug.synonyms) {
      appendToMultiMap(drugsByNormalizedName, normalizePharmaText(synonym), drug)
    }
  }

  for (const combo of catalog.combinations) {
    appendToMultiMap(combosByNormalizedName, normalizePharmaText(combo.id), combo)
    appendToMultiMap(combosByNormalizedName, normalizePharmaText(combo.displayName), combo)
    for (const synonym of combo.synonyms) {
      appendToMultiMap(combosByNormalizedName, normalizePharmaText(synonym), combo)
    }
  }

  return {
    catalog,
    drugsById,
    drugsByNormalizedName,
    combosByNormalizedName,
  }
}

/**
 * Evalúa si un DrugEntry coincide con un target por drugId exacto o por prefijo WHO ATC.
 */
export function matchesRuleTarget(drug: DrugEntry, target: RuleTarget): boolean {
  if ('drugId' in target) {
    return drug.id === target.drugId
  }
  const prefix = target.atcPrefix.toUpperCase()
  return drug.atcCodes.some((code) => code.toUpperCase().startsWith(prefix))
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (!trimmed) continue
    const key = normalizePharmaText(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function mergeIntoExistingDrug(existing: DrugEntry, incoming: DrugEntry): DrugEntry {
  const mergedAtc = dedupeStrings([...existing.atcCodes, ...incoming.atcCodes]).map((c) =>
    c.toUpperCase(),
  )
  const mergedSynonyms = dedupeStrings([...existing.synonyms, ...incoming.synonyms])

  // El Core Pack siempre manda sobre perfiles clínicos curados (CYP, ACB, indicaciones).
  if (existing.provenance.source === 'core') {
    return {
      ...existing,
      atcCodes: mergedAtc,
      synonyms: mergedSynonyms,
      monographText: {
        indications: existing.monographText?.indications ?? incoming.monographText?.indications,
        posology: existing.monographText?.posology ?? incoming.monographText?.posology,
        contraindications:
          existing.monographText?.contraindications ?? incoming.monographText?.contraindications,
        interactions: existing.monographText?.interactions ?? incoming.monographText?.interactions,
      },
    }
  }

  return {
    ...existing,
    atcCodes: mergedAtc,
    synonyms: mergedSynonyms,
    monographText: {
      indications: incoming.monographText?.indications ?? existing.monographText?.indications,
      posology: incoming.monographText?.posology ?? existing.monographText?.posology,
      contraindications:
        incoming.monographText?.contraindications ?? existing.monographText?.contraindications,
      interactions: incoming.monographText?.interactions ?? existing.monographText?.interactions,
    },
    provenance: incoming.provenance,
  }
}

/**
 * Fusiona entradas descargadas online sobre un catálogo base preservando el Core Pack intacto.
 */
export function mergeCatalogWithIngested(
  baseCatalog: KnowledgeCatalog,
  ingestedEntries: readonly DrugEntry[],
): KnowledgeCatalog {
  const mergedById = new Map<string, DrugEntry>()
  for (const drug of baseCatalog.drugs) {
    mergedById.set(drug.id, drug)
  }

  for (const incoming of ingestedEntries) {
    const existing = mergedById.get(incoming.id)
    if (existing) {
      mergedById.set(incoming.id, mergeIntoExistingDrug(existing, incoming))
    } else {
      mergedById.set(incoming.id, incoming)
    }
  }

  return {
    ...baseCatalog,
    drugs: Array.from(mergedById.values()),
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm --prefix app test -- src/domain/pharma/catalog.test.ts`
Expected: PASS (3 tests passed)

- [ ] **Step 6: Commit**

```bash
git add app/src/domain/pharma/types.ts app/src/domain/pharma/catalog.ts app/src/domain/pharma/catalog.test.ts
git commit -m "feat(pharma): add domain types and catalog index/merge foundation"
```

---

### Task 2: Resolvedor Desacoplado de Medicamentos (`resolver.ts`)

**Files:**
- Create: `app/src/domain/pharma/resolver.ts`
- Test: `app/src/domain/pharma/resolver.test.ts`

**Interfaces:**
- Consumes: `CatalogIndex`, `normalizePharmaText`, `stripTrailingDosageText` (`./catalog`); `RawMedicationInput`, `ResolutionResult`, `ResolvedMedicationItem`, `AmbiguousResolution`, `DrugEntry`, `CombinationProduct` (`./types`).
- Produces: `resolveMedications(rawInputs: readonly RawMedicationInput[], catalogIndex: CatalogIndex): ResolutionResult`.

- [ ] **Step 1: Write the failing test `app/src/domain/pharma/resolver.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { createCatalogIndex } from './catalog'
import { resolveMedications } from './resolver'
import type { KnowledgeCatalog } from './types'

function buildFixtureIndex() {
  const catalog: KnowledgeCatalog = {
    version: 'resolver-test',
    drugs: [
      {
        id: 'emtricitabina',
        inn: 'Emtricitabina',
        atcCodes: ['J05AF09'],
        synonyms: ['Emtriva'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'tenofovir-disoproxil',
        inn: 'Tenofovir disoproxil',
        atcCodes: ['J05AF07'],
        synonyms: ['TDF', 'Viread'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'tenofovir-alafenamida',
        inn: 'Tenofovir alafenamida',
        atcCodes: ['J05AF13'],
        synonyms: ['TAF'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ibuprofeno',
        inn: 'Ibuprofeno',
        atcCodes: ['M01AE01'],
        synonyms: ['Advil', 'Motrin'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'pain', label: 'Dolor e inflamación' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
    ],
    combinations: [
      {
        id: 'truvada',
        displayName: 'Emtricitabina / Tenofovir disoproxil',
        synonyms: ['Truvada', 'TDF/FTC'],
        componentDrugIds: ['emtricitabina', 'tenofovir-disoproxil'],
        atcCode: 'J05AR03',
        provenance: { source: 'core' },
      },
    ],
    pairRules: [],
    conditionRules: [],
    startRules: [],
    duplicationGroups: [],
    duplicationExceptions: [],
  }
  return createCatalogIndex(catalog)
}

describe('resolveMedications', () => {
  it('resolves exact names with dosage suffixes and expands combination products', () => {
    const index = buildFixtureIndex()
    const res = resolveMedications(
      ['Ibuprofeno 600 mg', { query: 'Truvada', linkedConditionCode: 'hiv' }],
      index,
    )

    expect(res.unresolved).toEqual([])
    expect(res.ambiguous).toEqual([])
    expect(res.resolved.map((item) => item.medication.drugId)).toEqual([
      'ibuprofeno',
      'emtricitabina',
      'tenofovir-disoproxil',
    ])
    expect(res.resolved[1].matchedBy).toBe('combination')
    expect(res.resolved[1].medication.sourceLabel).toBe('Truvada')
    expect(res.resolved[1].medication.linkedConditionCode).toBe('hiv')
  })

  it('surfaces ambiguous matches instead of guessing and reports unresolved queries', () => {
    const index = buildFixtureIndex()
    const res = resolveMedications(['tenofovir', 'farmaco inventado xyz'], index)

    expect(res.resolved).toEqual([])
    expect(res.ambiguous).toEqual([
      {
        query: 'tenofovir',
        candidateDrugIds: ['tenofovir-disoproxil', 'tenofovir-alafenamida'],
      },
    ])
    expect(res.unresolved).toEqual(['farmaco inventado xyz'])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/resolver.test.ts`
Expected: FAIL because `./resolver` does not exist yet.

- [ ] **Step 3: Write `app/src/domain/pharma/resolver.ts`**

```ts
import { normalizePharmaText, stripTrailingDosageText, type CatalogIndex } from './catalog'
import type {
  AmbiguousResolution,
  CombinationProduct,
  DrugEntry,
  PatientMedicationInput,
  RawMedicationInput,
  ResolutionResult,
  ResolvedMedicationItem,
} from './types'

interface NormalizedInputRecord {
  query: string
  doseText?: string
  frequency?: string
  route?: string
  isPrn?: boolean
  linkedConditionCode?: string
}

function toRecord(input: RawMedicationInput): NormalizedInputRecord {
  if (typeof input === 'string') {
    return { query: input }
  }
  return input
}

function buildMedicationInput(
  drugId: string,
  record: NormalizedInputRecord,
): PatientMedicationInput {
  return {
    drugId,
    sourceLabel: record.query.trim(),
    doseText: record.doseText,
    frequency: record.frequency,
    route: record.route,
    isPrn: record.isPrn,
    linkedConditionCode: record.linkedConditionCode,
  }
}

function classifyExactMatchKind(drug: DrugEntry, key: string): 'id' | 'inn' | 'synonym' {
  if (normalizePharmaText(drug.id) === key) return 'id'
  if (normalizePharmaText(drug.inn) === key) return 'inn'
  return 'synonym'
}

function findPartialDrugCandidates(key: string, catalogIndex: CatalogIndex): DrugEntry[] {
  if (key.length < 4) return []
  const unique = new Map<string, DrugEntry>()

  for (const [indexedName, drugs] of catalogIndex.drugsByNormalizedName.entries()) {
    if (indexedName.includes(key) || key.includes(indexedName)) {
      for (const drug of drugs) {
        unique.set(drug.id, drug)
      }
    }
  }
  return Array.from(unique.values())
}

function expandCombination(
  combo: CombinationProduct,
  record: NormalizedInputRecord,
): ResolvedMedicationItem[] {
  return combo.componentDrugIds.map((drugId) => ({
    medication: buildMedicationInput(drugId, record),
    matchedBy: 'combination',
    rawQuery: record.query,
  }))
}

/**
 * Resuelve nombres crudos, marcas o combinaciones a principios activos DCI normalizados,
 * reportando explícitamente entradas ambiguas o no reconocidas.
 */
export function resolveMedications(
  rawInputs: readonly RawMedicationInput[],
  catalogIndex: CatalogIndex,
): ResolutionResult {
  const resolved: ResolvedMedicationItem[] = []
  const ambiguous: AmbiguousResolution[] = []
  const unresolved: string[] = []

  for (const rawInput of rawInputs) {
    const record = toRecord(rawInput)
    const rawTrimmed = record.query.trim()
    if (!rawTrimmed) continue

    const normalized = normalizePharmaText(rawTrimmed)
    const baseKey = stripTrailingDosageText(normalized)
    const lookupKeys = baseKey && baseKey !== normalized ? [normalized, baseKey] : [normalized]

    let handled = false

    for (const key of lookupKeys) {
      const exactDrugs = catalogIndex.drugsByNormalizedName.get(key)
      if (exactDrugs && exactDrugs.length === 1) {
        const drug = exactDrugs[0]
        resolved.push({
          medication: buildMedicationInput(drug.id, record),
          matchedBy: classifyExactMatchKind(drug, key),
          rawQuery: record.query,
        })
        handled = true
        break
      }

      if (exactDrugs && exactDrugs.length > 1) {
        ambiguous.push({
          query: rawTrimmed,
          candidateDrugIds: exactDrugs.map((d) => d.id),
        })
        handled = true
        break
      }

      const exactCombos = catalogIndex.combosByNormalizedName.get(key)
      if (exactCombos && exactCombos.length === 1) {
        resolved.push(...expandCombination(exactCombos[0], record))
        handled = true
        break
      }

      if (exactCombos && exactCombos.length > 1) {
        const candidateIds = Array.from(
          new Set(exactCombos.flatMap((combo) => combo.componentDrugIds)),
        )
        ambiguous.push({
          query: rawTrimmed,
          candidateDrugIds: candidateIds,
        })
        handled = true
        break
      }
    }

    if (handled) continue

    const partialKey = baseKey || normalized
    const partialMatches = findPartialDrugCandidates(partialKey, catalogIndex)
    if (partialMatches.length === 1) {
      resolved.push({
        medication: buildMedicationInput(partialMatches[0].id, record),
        matchedBy: 'partial',
        rawQuery: record.query,
      })
      continue
    }

    if (partialMatches.length > 1) {
      ambiguous.push({
        query: rawTrimmed,
        candidateDrugIds: partialMatches.map((d) => d.id),
      })
      continue
    }

    unresolved.push(rawTrimmed)
  }

  return { resolved, ambiguous, unresolved }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix app test -- src/domain/pharma/resolver.test.ts`
Expected: PASS (2 tests passed)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/resolver.ts app/src/domain/pharma/resolver.test.ts
git commit -m "feat(pharma): add decoupled medication resolver with combo expansion and ambiguity reporting"
```

---

### Task 3: Núcleo Evaluador Clínico (`engine.ts`)

**Files:**
- Create: `app/src/domain/pharma/engine.ts`
- Test: `app/src/domain/pharma/engine.test.ts`

**Interfaces:**
- Consumes: `CatalogIndex`, `matchesRuleTarget` (`./catalog`); `AlertCategory`, `AlertSeverity`, `ClinicalAlert`, `ConditionRiskRule`, `ConditionTrigger`, `CypRole`, `DrugEntry`, `DrugPairRule`, `EvaluationReport`, `PatientContext`, `PatientMedicationInput`, `StartRule` (`./types`).
- Produces: `evaluatePatientRegimen(patient: PatientContext, catalogIndex: CatalogIndex): EvaluationReport`.

- [ ] **Step 1: Write the failing test `app/src/domain/pharma/engine.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { createCatalogIndex } from './catalog'
import { evaluatePatientRegimen } from './engine'
import type { KnowledgeCatalog } from './types'

function buildClinicalTestCatalog(): KnowledgeCatalog {
  return {
    version: 'engine-test',
    drugs: [
      {
        id: 'darunavir',
        inn: 'Darunavir',
        atcCodes: ['J05AE10'],
        synonyms: [],
        cypRoles: [
          { enzyme: 'CYP3A4', role: 'strong_inhibitor' },
          { enzyme: 'CYP3A4', role: 'sensitive_substrate' },
        ],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH-1' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ritonavir',
        inn: 'Ritonavir',
        atcCodes: ['J05AE03'],
        synonyms: [],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'Potenciador PK VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'simvastatina',
        inn: 'Simvastatina',
        atcCodes: ['C10AA01'],
        synonyms: [],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
        acbScore: 0,
        indications: [{ conditionCode: 'dyslipidemia', label: 'Dislipidemia' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ibuprofeno',
        inn: 'Ibuprofeno',
        atcCodes: ['M01AE01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'pain', label: 'Dolor' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'diclofenaco',
        inn: 'Diclofenaco',
        atcCodes: ['M01AB05'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'pain', label: 'Dolor' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'amitriptilina',
        inn: 'Amitriptilina',
        atcCodes: ['N06AA09'],
        synonyms: [],
        cypRoles: [],
        acbScore: 3,
        qtRisk: 'possible',
        indications: [{ conditionCode: 'depression', label: 'Depresión / dolor neuropático' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'clorfenamina',
        inn: 'Clorfenamina',
        atcCodes: ['R06AB04'],
        synonyms: [],
        cypRoles: [],
        acbScore: 3,
        indications: [{ conditionCode: 'allergy', label: 'Rinitis alérgica' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'metformina',
        inn: 'Metformina',
        atcCodes: ['A10BA02'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 't2dm', label: 'Diabetes mellitus tipo 2', firstLine: true }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'losartan',
        inn: 'Losartán',
        atcCodes: ['C09CA01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'htn', label: 'Hipertensión arterial' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ingested-only',
        inn: 'Fármaco Online Parcial',
        atcCodes: ['A02BC01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: false },
        provenance: { source: 'cima' },
      },
    ],
    combinations: [],
    pairRules: [
      {
        id: 'pk-boost-drv-rtv',
        targetA: { drugId: 'darunavir' },
        targetB: { drugId: 'ritonavir' },
        severity: 'minor',
        kind: 'intentional_pk_boost',
        suppressGenericCyp: true,
        mechanism: 'Potenciación farmacocinética intencional sobre CYP3A4',
        clinicalRisk: 'Uso combinado terapéutico esperado en TARV.',
        recommendation: 'Mantener esquema según protocolo VIH.',
        source: 'ClinicalInfo HIV / FDA',
      },
      {
        id: 'ddi-rtv-simvastatin',
        targetA: { drugId: 'ritonavir' },
        targetB: { drugId: 'simvastatina' },
        severity: 'contraindicated',
        kind: 'ddi',
        suppressGenericCyp: true,
        mechanism: 'Inhibición potente CYP3A4 sobre simvastatina',
        clinicalRisk: 'Riesgo elevado de miopatía y rabdomiólisis.',
        recommendation: 'Contraindicado; cambiar a pravastatina o rosuvastatina con ajuste.',
        source: 'FDA / ClinicalInfo HIV',
      },
    ],
    conditionRules: [
      {
        id: 'beers-first-gen-antihistamine',
        framework: 'beers_2023',
        target: { drugId: 'clorfenamina' },
        when: { minAgeYears: 65 },
        severity: 'high',
        title: 'Antihistamínico 1.ª gen en adulto mayor (Beers)',
        clinicalRisk: 'Alta carga anticolinérgica, delirium y caídas.',
        recommendation: 'Preferir antihistamínico no sedante de 2.ª generación.',
        source: 'AGS Beers 2023',
      },
      {
        id: 'renal-metformin-contraindicated',
        framework: 'renal_hepatic',
        target: { drugId: 'metformina' },
        when: { maxEgfr: 29 },
        severity: 'critical',
        title: 'Metformina con eGFR < 30 mL/min',
        clinicalRisk: 'Riesgo de acidosis láctica.',
        recommendation: 'Suspender metformina si eGFR < 30 mL/min.',
        source: 'FDA / Guías ERC',
      },
    ],
    startRules: [
      {
        id: 'start-t2dm-metformin',
        conditionCode: 't2dm',
        expectedAnyOf: [{ drugId: 'metformina' }],
        excludeIfConditionPresent: ['ckd_stage5'],
        severity: 'info',
        title: 'Evaluar terapia base para DM2 (START)',
        rationale: 'DM2 registrada sin hipoglicemiante de primera línea cuando no existe contraindicación.',
        source: 'STOPP/START v3',
      },
    ],
    duplicationGroups: [
      { id: 'nsaid', label: 'AINEs sistémicos', atcPrefixes: ['M01A'] },
    ],
    duplicationExceptions: [
      {
        id: 'hiv-pi-boost',
        atcPrefix: 'J05AE',
        requiredPatientCondition: 'hiv',
        allowedDrugIds: ['darunavir', 'ritonavir'],
        reason: 'Inhibidor de proteasa potenciado con ritonavir en VIH',
      },
    ],
  }
}

describe('evaluatePatientRegimen', () => {
  it('suppresses false booster DDI/ATC alerts in HIV while flagging critical statin interaction', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['hiv', 'dyslipidemia'],
        clinicalFlags: { ageYears: 45 },
        medications: [
          { drugId: 'darunavir' },
          { drugId: 'ritonavir' },
          { drugId: 'simvastatina' },
        ],
      },
      index,
    )

    expect(report.polypharmacySummary.duplicateAtcGroups).toEqual([])
    expect(report.alerts.some((a) => a.id === 'pk-boost-drv-rtv')).toBe(false)
    expect(
      report.alerts.some(
        (a) =>
          a.category === 'cyp_pk' &&
          a.involvedDrugIds.includes('darunavir') &&
          a.involvedDrugIds.includes('ritonavir'),
      ),
    ).toBe(false)

    const statinAlert = report.alerts.find((a) => a.id === 'ddi-rtv-simvastatin')
    expect(statinAlert?.severity).toBe('critical')
    expect(report.alerts[0]?.severity).toBe('critical')
  })

  it('detects polypharmacy, M01A NSAID duplication across subclasses, high ACB, and Beers criteria while excluding topical route', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['pain', 'depression', 'allergy', 'htn'],
        clinicalFlags: { ageYears: 74, eGfr: 65 },
        medications: [
          { drugId: 'ibuprofeno' },
          { drugId: 'diclofenaco' },
          { drugId: 'amitriptilina' },
          { drugId: 'clorfenamina' },
          { drugId: 'losartan' },
          { drugId: 'metformina' },
        ],
      },
      index,
    )

    expect(report.polypharmacySummary.activeIngredientCount).toBe(6)
    expect(report.polypharmacySummary.isPolypharmacy).toBe(true)
    expect(report.polypharmacySummary.isHyperPolypharmacy).toBe(false)
    expect(report.polypharmacySummary.acbTotalScore).toBe(6)
    expect(report.polypharmacySummary.duplicateAtcGroups).toContain('AINEs sistémicos')
    expect(report.alerts.some((a) => a.category === 'anticholinergic_burden' && a.severity === 'high')).toBe(true)
    expect(report.alerts.some((a) => a.id === 'beers-first-gen-antihistamine')).toBe(true)

    const topicalOnly = evaluatePatientRegimen(
      {
        conditions: ['pain'],
        clinicalFlags: { ageYears: 40 },
        medications: [
          { drugId: 'ibuprofeno', route: 'oral' },
          { drugId: 'diclofenaco', route: 'topical' },
        ],
      },
      index,
    )
    expect(topicalOnly.polypharmacySummary.duplicateAtcGroups).toEqual([])
  })

  it('detects exact ingredient duplication, unmapped/missing indications, START omissions, and coverage warnings', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: { ageYears: 60, eGfr: 75 },
        medications: [
          { drugId: 'ibuprofeno', sourceLabel: 'Ibuprofeno 400' },
          { drugId: 'ibuprofeno', sourceLabel: 'Combo Ibuprofeno' },
          { drugId: 'ingested-only' },
          { drugId: 'unknown-drug-xyz' },
        ],
      },
      index,
    )

    expect(report.alerts.some((a) => a.category === 'exact_duplication' && a.severity === 'high')).toBe(true)
    expect(report.indicationAudit.drugsWithoutDocumentedIndication).toEqual([
      { drugId: 'ibuprofeno', reason: 'no_matching_condition' },
      { drugId: 'ingested-only', reason: 'unmapped_indications' },
    ])
    expect(report.indicationAudit.missingStartTherapies.map((s) => s.ruleId)).toEqual([
      'start-t2dm-metformin',
    ])
    expect(report.coverageWarnings.some((w) => w.drugId === 'unknown-drug-xyz')).toBe(true)
    expect(report.coverageWarnings.some((w) => w.drugId === 'ingested-only')).toBe(true)
  })

  it('fires renal condition rule when eGFR threshold matches', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['t2dm', 'ckd'],
        clinicalFlags: { eGfr: 24 },
        medications: [{ drugId: 'metformina' }],
      },
      index,
    )

    const renalAlert = report.alerts.find((a) => a.id === 'renal-metformin-contraindicated')
    expect(renalAlert?.severity).toBe('critical')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/engine.test.ts`
Expected: FAIL because `./engine` does not exist yet.

- [ ] **Step 3: Write `app/src/domain/pharma/engine.ts`**

```ts
import { matchesRuleTarget, type CatalogIndex } from './catalog'
import type {
  AlertSeverity,
  AtcDuplicationException,
  ClinicalAlert,
  ConditionRiskRule,
  CypEnzyme,
  CypRoleType,
  DrugEntry,
  DrugPairRule,
  EvaluationReport,
  PatientContext,
  PatientMedicationInput,
} from './types'

const SEVERITY_ORDER: Record<AlertSeverity, number> = {
  critical: 0,
  high: 1,
  moderate: 2,
  info: 3,
}

function mapPairSeverity(severity: DrugPairRule['severity']): AlertSeverity {
  switch (severity) {
    case 'contraindicated':
      return 'critical'
    case 'major':
      return 'high'
    case 'moderate':
      return 'moderate'
    case 'minor':
      return 'info'
  }
}

function canonicalPairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`
}

function isTopicalOnly(items: readonly PatientMedicationInput[]): boolean {
  return items.length > 0 && items.every((item) => item.route === 'topical')
}

function isAtcExceptionSatisfied(
  exception: AtcDuplicationException,
  drugIdsInGroup: readonly string[],
  patientConditions: ReadonlySet<string>,
): boolean {
  if (
    exception.requiredPatientCondition &&
    !patientConditions.has(exception.requiredPatientCondition)
  ) {
    return false
  }
  if (!exception.allowedDrugIds || exception.allowedDrugIds.length === 0) {
    return true
  }
  const allowed = new Set(exception.allowedDrugIds)
  return drugIdsInGroup.every((id) => allowed.has(id))
}

function evaluateCypPair(
  drugA: DrugEntry,
  drugB: DrugEntry,
): ClinicalAlert | null {
  let bestAlert: ClinicalAlert | null = null

  const updateBest = (candidate: ClinicalAlert) => {
    if (!bestAlert || SEVERITY_ORDER[candidate.severity] < SEVERITY_ORDER[bestAlert.severity]) {
      bestAlert = candidate
    }
  }

  for (const roleA of drugA.cypRoles) {
    for (const roleB of drugB.cypRoles) {
      if (roleA.enzyme !== roleB.enzyme) continue
      const match = classifyCypInteraction(roleA.enzyme, drugA, roleA.role, drugB, roleB.role)
      if (match) {
        updateBest(match)
      }
      const reverseMatch = classifyCypInteraction(roleB.enzyme, drugB, roleB.role, drugA, roleA.role)
      if (reverseMatch) {
        updateBest(reverseMatch)
      }
    }
  }

  return bestAlert
}

function classifyCypInteraction(
  enzyme: CypEnzyme,
  perpetrator: DrugEntry,
  perpetratorRole: CypRoleType,
  victim: DrugEntry,
  victimRole: CypRoleType,
): ClinicalAlert | null {
  const isVictimSubstrate = victimRole === 'sensitive_substrate' || victimRole === 'substrate'
  if (!isVictimSubstrate) return null

  const pairId = canonicalPairKey(perpetrator.id, victim.id)

  if (perpetratorRole === 'strong_inhibitor' || perpetratorRole === 'moderate_inhibitor') {
    const severity: AlertSeverity =
      perpetratorRole === 'strong_inhibitor' && victimRole === 'sensitive_substrate'
        ? 'high'
        : 'moderate'
    return {
      id: `cyp-inh-${enzyme}-${pairId}`,
      category: 'cyp_pk',
      severity,
      title: `${perpetrator.inn} inhibe metabolismo de ${victim.inn} (${enzyme})`,
      involvedDrugIds: [perpetrator.id, victim.id],
      mechanism: `${perpetrator.inn} (${perpetratorRole}) sobre ${victim.inn} (${victimRole} de ${enzyme})`,
      clinicalRisk: `Riesgo de acumulación plasmática y toxicidad de ${victim.inn}.`,
      recommendedAction: 'Evaluar alternativa sin interacción o ajustar dosis y monitorizar toxicidad.',
      source: 'FDA CYP450 Tables',
    }
  }

  if (perpetratorRole === 'strong_inducer' || perpetratorRole === 'moderate_inducer') {
    const severity: AlertSeverity = perpetratorRole === 'strong_inducer' ? 'high' : 'moderate'
    return {
      id: `cyp-ind-${enzyme}-${pairId}`,
      category: 'cyp_pk',
      severity,
      title: `${perpetrator.inn} reduce exposición de ${victim.inn} (${enzyme})`,
      involvedDrugIds: [perpetrator.id, victim.id],
      mechanism: `${perpetrator.inn} (${perpetratorRole}) sobre ${victim.inn} (${victimRole} de ${enzyme})`,
      clinicalRisk: `Riesgo de pérdida de eficacia terapéutica o fallo del tratamiento con ${victim.inn}.`,
      recommendedAction: 'Revisar esquema alternativo o ajuste posológico según guía clínica.',
      source: 'FDA CYP450 Tables',
    }
  }

  return null
}

function matchesConditionRule(
  rule: ConditionRiskRule,
  patient: PatientContext,
  conditionSet: ReadonlySet<string>,
  activeDrugs: readonly DrugEntry[],
): boolean {
  const { when } = rule
  const { clinicalFlags } = patient

  if (when.conditionCodes && !when.conditionCodes.some((c) => conditionSet.has(c))) {
    return false
  }
  if (
    typeof when.minAgeYears === 'number' &&
    (typeof clinicalFlags.ageYears !== 'number' || clinicalFlags.ageYears < when.minAgeYears)
  ) {
    return false
  }
  if (
    typeof when.maxEgfr === 'number' &&
    (typeof clinicalFlags.eGfr !== 'number' || clinicalFlags.eGfr > when.maxEgfr)
  ) {
    return false
  }
  if (
    when.childPughIn &&
    (!clinicalFlags.childPugh || !when.childPughIn.includes(clinicalFlags.childPugh))
  ) {
    return false
  }
  if (when.pregnant === true && clinicalFlags.pregnant !== true) {
    return false
  }
  if (when.breastfeeding === true && clinicalFlags.breastfeeding !== true) {
    return false
  }
  if (
    typeof when.minQtcMs === 'number' &&
    (typeof clinicalFlags.qtcMs !== 'number' || clinicalFlags.qtcMs < when.minQtcMs)
  ) {
    return false
  }
  if (when.requiresConcomitantTarget) {
    const hasConcomitant = activeDrugs.some((d) =>
      matchesRuleTarget(d, when.requiresConcomitantTarget!),
    )
    if (!hasConcomitant) return false
  }
  return true
}

/**
 * Evalúa un esquema farmacoterapéutico completo de forma síncrona, pura y determinística.
 */
export function evaluatePatientRegimen(
  patient: PatientContext,
  catalogIndex: CatalogIndex,
): EvaluationReport {
  const alerts: ClinicalAlert[] = []
  const coverageWarnings: Array<{ drugId: string; message: string }> = []
  const conditionSet = new Set(patient.conditions)

  // 1. Inventario por drugId y duplicidad exacta de principio activo
  const inputsByDrugId = new Map<string, PatientMedicationInput[]>()
  for (const med of patient.medications) {
    const existing = inputsByDrugId.get(med.drugId)
    if (existing) {
      existing.push(med)
    } else {
      inputsByDrugId.set(med.drugId, [med])
    }
  }

  const activeDrugs: DrugEntry[] = []
  for (const [drugId, entries] of inputsByDrugId.entries()) {
    if (entries.length > 1) {
      const labels = entries
        .map((e) => e.sourceLabel || drugId)
        .filter((v, idx, arr) => arr.indexOf(v) === idx)
      alerts.push({
        id: `exact-dup-${drugId}`,
        category: 'exact_duplication',
        severity: 'high',
        title: `Principio activo duplicado: ${catalogIndex.drugsById.get(drugId)?.inn ?? drugId}`,
        involvedDrugIds: [drugId],
        clinicalRisk: `El mismo principio activo aparece ${entries.length} veces en el esquema (${labels.join(' + ')}).`,
        recommendedAction: 'Verificar si proviene de marcas combinadas superpuestas y consolidar posología.',
        source: 'Duplication Check',
      })
    }

    const catalogEntry = catalogIndex.drugsById.get(drugId)
    if (!catalogEntry) {
      coverageWarnings.push({
        drugId,
        message: 'Fármaco no encontrado en el catálogo local; no se evaluaron interacciones ni perfil clínico.',
      })
      continue
    }

    activeDrugs.push(catalogEntry)
    if (!catalogEntry.coverage.hasCypProfile) {
      coverageWarnings.push({
        drugId,
        message: 'Ficha sin perfil CYP450 estructurado; interacciones metabólicas no cubiertas automáticamente.',
      })
    }
    if (!catalogEntry.coverage.hasStructuredIndications) {
      coverageWarnings.push({
        drugId,
        message: 'Ficha sin indicaciones clínicas mapeadas; auditoría por diagnóstico incompleta.',
      })
    }
  }

  // 2. Polifarmacia: conteo, duplicidad ATC y carga anticolinérgica
  const systemicDrugs = activeDrugs.filter((drug) => {
    const items = inputsByDrugId.get(drug.id) ?? []
    return !isTopicalOnly(items)
  })

  const duplicateAtcGroups: string[] = []
  const matchedPairInAtc = new Set<string>()

  // 2a. Grupos explícitos por prefijo ATC (p. ej. AINEs M01A nivel 3)
  for (const group of catalogIndex.catalog.duplicationGroups) {
    const members = systemicDrugs.filter((drug) =>
      drug.atcCodes.some((code) =>
        group.atcPrefixes.some((prefix) => code.toUpperCase().startsWith(prefix.toUpperCase())),
      ),
    )
    if (members.length < 2) continue

    const memberIds = members.map((m) => m.id)
    const exempted = catalogIndex.catalog.duplicationExceptions.some(
      (ex) =>
        group.atcPrefixes.some((p) => {
          const pUpper = p.toUpperCase()
          const exUpper = ex.atcPrefix.toUpperCase()
          return pUpper.startsWith(exUpper) || exUpper.startsWith(pUpper)
        }) && isAtcExceptionSatisfied(ex, memberIds, conditionSet),
    )
    if (exempted) continue

    duplicateAtcGroups.push(group.label)
    for (let i = 0; i < memberIds.length; i += 1) {
      for (let j = i + 1; j < memberIds.length; j += 1) {
        matchedPairInAtc.add(canonicalPairKey(memberIds[i], memberIds[j]))
      }
    }
    alerts.push({
      id: `atc-dup-group-${group.id}`,
      category: 'atc_duplication',
      severity: 'moderate',
      title: `Duplicidad terapéutica: ${group.label}`,
      involvedDrugIds: memberIds,
      clinicalRisk: `Uso concomitante de ${members.map((m) => m.inn).join(' + ')} dentro de la misma clase terapéutica.`,
      recommendedAction: 'Revisar indicación diferenciada o desprescribir el fármaco redundante.',
      source: 'WHO ATC',
    })
  }

  // 2b. Respaldo genérico por ATC Nivel 4 (5 caracteres)
  const drugsByLevel4 = new Map<string, DrugEntry[]>()
  for (const drug of systemicDrugs) {
    const prefixes = new Set(
      drug.atcCodes
        .map((c) => c.trim().toUpperCase())
        .filter((c) => c.length >= 5)
        .map((c) => c.slice(0, 5)),
    )
    for (const prefix of prefixes) {
      const list = drugsByLevel4.get(prefix)
      if (list) list.push(drug)
      else drugsByLevel4.set(prefix, [drug])
    }
  }

  for (const [prefix, members] of drugsByLevel4.entries()) {
    if (members.length < 2) continue
    const memberIds = members.map((m) => m.id)
    const alreadyCovered = memberIds.every((idA, i) =>
      memberIds.slice(i + 1).every((idB) => matchedPairInAtc.has(canonicalPairKey(idA, idB))),
    )
    if (alreadyCovered) continue

    const exempted = catalogIndex.catalog.duplicationExceptions.some(
      (ex) =>
        prefix.startsWith(ex.atcPrefix.toUpperCase()) &&
        isAtcExceptionSatisfied(ex, memberIds, conditionSet),
    )
    if (exempted) continue

    duplicateAtcGroups.push(prefix)
    alerts.push({
      id: `atc-dup-l4-${prefix}`,
      category: 'atc_duplication',
      severity: 'moderate',
      title: `Posible duplicidad en subgrupo ATC ${prefix}`,
      involvedDrugIds: memberIds,
      clinicalRisk: `Coexistencia de ${members.map((m) => m.inn).join(' + ')} en el mismo subgrupo ATC nivel 4.`,
      recommendedAction: 'Confirmar si la combinación responde a protocolo o corresponde duplicidad.',
      source: 'WHO ATC',
    })
  }

  const acbTotalScore = systemicDrugs.reduce((acc, drug) => acc + drug.acbScore, 0)
  const isOlderAdult =
    typeof patient.clinicalFlags.ageYears === 'number' && patient.clinicalFlags.ageYears >= 65
  if (acbTotalScore >= 2) {
    const severity: AlertSeverity = acbTotalScore >= 3 || isOlderAdult ? 'high' : 'moderate'
    const acbContributors = systemicDrugs.filter((d) => d.acbScore > 0).map((d) => d.id)
    alerts.push({
      id: 'acb-cumulative-burden',
      category: 'anticholinergic_burden',
      severity,
      title: `Carga anticolinérgica acumulada elevada (ACB = ${acbTotalScore})`,
      involvedDrugIds: acbContributors,
      clinicalRisk:
        'Una carga ACB >= 2 (y especialmente >= 3 en adultos mayores) aumenta el riesgo de delirium, caídas y deterioro cognitivo.',
      recommendedAction: 'Reemplazar fármacos con puntaje ACB 2–3 por alternativas de menor carga anticolinérgica.',
      source: 'Anticholinergic Cognitive Burden (ACB) Scale',
    })
  }

  // 3. Interacciones (pares explícitos + supresión booster PK + CYP450 + QT + condiciones)
  const suppressedCypPairs = new Set<string>()
  const explicitAlertPairs = new Set<string>()

  for (let i = 0; i < activeDrugs.length; i += 1) {
    for (let j = i + 1; j < activeDrugs.length; j += 1) {
      const drugA = activeDrugs[i]
      const drugB = activeDrugs[j]
      const pairKey = canonicalPairKey(drugA.id, drugB.id)

      for (const rule of catalogIndex.catalog.pairRules) {
        const directMatch =
          matchesRuleTarget(drugA, rule.targetA) && matchesRuleTarget(drugB, rule.targetB)
        const reverseMatch =
          matchesRuleTarget(drugB, rule.targetA) && matchesRuleTarget(drugA, rule.targetB)
        if (!directMatch && !reverseMatch) continue

        if (rule.suppressGenericCyp || rule.kind === 'intentional_pk_boost') {
          suppressedCypPairs.add(pairKey)
        }

        if (rule.kind === 'intentional_pk_boost') {
          continue
        }

        explicitAlertPairs.add(pairKey)
        alerts.push({
          id: rule.id,
          category: 'ddi',
          severity: mapPairSeverity(rule.severity),
          title: `${drugA.inn} + ${drugB.inn}`,
          involvedDrugIds: [drugA.id, drugB.id],
          mechanism: rule.mechanism,
          clinicalRisk: rule.clinicalRisk,
          recommendedAction: rule.recommendation,
          source: rule.source,
        })
      }

      if (!suppressedCypPairs.has(pairKey) && !explicitAlertPairs.has(pairKey)) {
        const cypAlert = evaluateCypPair(drugA, drugB)
        if (cypAlert) {
          alerts.push(cypAlert)
        }
      }
    }
  }

  // Riesgo QT aditivo
  const qtKnownDrugs = systemicDrugs.filter((d) => d.qtRisk === 'known')
  const hasProlongedQtc =
    typeof patient.clinicalFlags.qtcMs === 'number' && patient.clinicalFlags.qtcMs >= 500
  if (qtKnownDrugs.length >= 2 || (hasProlongedQtc && qtKnownDrugs.length >= 1)) {
    alerts.push({
      id: 'qt-prolongation-risk',
      category: 'ddi',
      severity: 'high',
      title: 'Riesgo aditivo de prolongación del intervalo QTc',
      involvedDrugIds: qtKnownDrugs.map((d) => d.id),
      clinicalRisk: 'Asociación de fármacos con riesgo conocido de torsades de pointes o QTc basal >= 500 ms.',
      recommendedAction: 'Controlar ECG/QTc, electrolitos (K+, Mg2+) y considerar alternativas sin riesgo QT.',
      source: 'Clinical QT Risk Check',
    })
  }

  // Reglas por condición (VIH/TARV, STOPP v3, Beers 2023, renal/hepático, embarazo)
  for (const rule of catalogIndex.catalog.conditionRules) {
    const matchingDrugs = activeDrugs.filter((d) => matchesRuleTarget(d, rule.target))
    if (matchingDrugs.length === 0) continue

    for (const drug of matchingDrugs) {
      const otherDrugs = activeDrugs.filter((d) => d.id !== drug.id)
      if (!matchesConditionRule(rule, patient, conditionSet, otherDrugs)) continue

      const category =
        rule.framework === 'stopp_v3' || rule.framework === 'beers_2023'
          ? 'polypharmacy_criteria'
          : 'condition_risk'

      alerts.push({
        id: matchingDrugs.length > 1 ? `${rule.id}-${drug.id}` : rule.id,
        category,
        severity: rule.severity,
        title: rule.title,
        involvedDrugIds: [drug.id],
        clinicalRisk: rule.clinicalRisk,
        recommendedAction: rule.recommendation,
        source: rule.source,
      })
    }
  }

  // 4. Auditoría de indicaciones y omisiones (START)
  const coveredDrugs: Array<{ drugId: string; matchedConditions: string[] }> = []
  const drugsWithoutDocumentedIndication: Array<{
    drugId: string
    reason: 'no_matching_condition' | 'unmapped_indications'
  }> = []

  if (patient.conditions.length > 0) {
    for (const drug of activeDrugs) {
      if (!drug.coverage.hasStructuredIndications) {
        drugsWithoutDocumentedIndication.push({
          drugId: drug.id,
          reason: 'unmapped_indications',
        })
        continue
      }

      const linkedCondition = inputsByDrugId
        .get(drug.id)
        ?.find((item) => item.linkedConditionCode && conditionSet.has(item.linkedConditionCode))
        ?.linkedConditionCode

      const matched = drug.indications
        .map((ind) => ind.conditionCode)
        .filter((code) => conditionSet.has(code))

      if (linkedCondition && !matched.includes(linkedCondition)) {
        matched.push(linkedCondition)
      }

      if (matched.length > 0) {
        coveredDrugs.push({ drugId: drug.id, matchedConditions: matched })
      } else {
        drugsWithoutDocumentedIndication.push({
          drugId: drug.id,
          reason: 'no_matching_condition',
        })
        alerts.push({
          id: `indication-gap-${drug.id}`,
          category: 'indication_gap',
          severity: 'info',
          title: `${drug.inn} sin indicación documentada en el perfil`,
          involvedDrugIds: [drug.id],
          clinicalRisk:
            'Ninguno de los diagnósticos cargados coincide con las indicaciones registradas de este fármaco.',
          recommendedAction:
            'Verificar si falta registrar un diagnóstico del paciente o evaluar desprescripción si ya no está indicado.',
          source: 'Indication Audit',
        })
      }
    }
  }

  const missingStartTherapies: EvaluationReport['indicationAudit']['missingStartTherapies'] = []
  for (const startRule of catalogIndex.catalog.startRules) {
    if (!conditionSet.has(startRule.conditionCode)) continue
    if (
      startRule.excludeIfConditionPresent &&
      startRule.excludeIfConditionPresent.some((c) => conditionSet.has(c))
    ) {
      continue
    }
    if (
      startRule.excludeIfTargetPresent &&
      activeDrugs.some((d) =>
        startRule.excludeIfTargetPresent!.some((t) => matchesRuleTarget(d, t)),
      )
    ) {
      continue
    }

    const covered = activeDrugs.some((d) =>
      startRule.expectedAnyOf.some((t) => matchesRuleTarget(d, t)),
    )
    if (covered) continue

    missingStartTherapies.push({
      ruleId: startRule.id,
      conditionCode: startRule.conditionCode,
      title: startRule.title,
      rationale: startRule.rationale,
    })
    alerts.push({
      id: startRule.id,
      category: 'omission_start',
      severity: startRule.severity,
      title: startRule.title,
      involvedDrugIds: [],
      clinicalRisk: startRule.rationale,
      recommendedAction: 'Confirmar si corresponde iniciar terapia indicada o si existe contraindicación clínica.',
      source: startRule.source,
    })
  }

  // 5. Deduplicación y orden determinístico
  const uniqueAlerts = new Map<string, ClinicalAlert>()
  for (const alert of alerts) {
    const key = `${alert.id}::${[...alert.involvedDrugIds].sort().join(',')}`
    if (!uniqueAlerts.has(key)) {
      uniqueAlerts.set(key, alert)
    }
  }

  const sortedAlerts = Array.from(uniqueAlerts.values()).sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    if (sevDiff !== 0) return sevDiff
    const catDiff = a.category.localeCompare(b.category)
    if (catDiff !== 0) return catDiff
    return a.id.localeCompare(b.id)
  })

  const activeIngredientCount = inputsByDrugId.size

  return {
    alerts: sortedAlerts,
    polypharmacySummary: {
      activeIngredientCount,
      isPolypharmacy: activeIngredientCount >= 5,
      isHyperPolypharmacy: activeIngredientCount >= 10,
      acbTotalScore,
      duplicateAtcGroups,
    },
    indicationAudit: {
      coveredDrugs,
      drugsWithoutDocumentedIndication,
      missingStartTherapies,
    },
    coverageWarnings,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix app test -- src/domain/pharma/engine.test.ts`
Expected: PASS (4 tests passed)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/engine.ts app/src/domain/pharma/engine.test.ts
git commit -m "feat(pharma): implement clinical risk, polypharmacy, HIV, and indication audit engine"
```

---

### Task 4: Core Pack Curado v1 (`corePack.ts`)

**Files:**
- Create: `app/src/domain/pharma/corePack.ts`
- Test: `app/src/domain/pharma/corePack.test.ts`

**Interfaces:**
- Consumes: `createCatalogIndex`, `CatalogIndex` (`./catalog`); `KnowledgeCatalog` (`./types`).
- Produces: `CORE_PHARMA_CATALOG: KnowledgeCatalog`, `createCoreCatalogIndex(): CatalogIndex`.

- [ ] **Step 1: Write the failing test `app/src/domain/pharma/corePack.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
import { evaluatePatientRegimen } from './engine'
import { resolveMedications } from './resolver'

describe('CORE_PHARMA_CATALOG', () => {
  it('contains valid unique drug IDs, combination references, and source citations on every rule', () => {
    const ids = CORE_PHARMA_CATALOG.drugs.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(CORE_PHARMA_CATALOG.drugs.length).toBeGreaterThanOrEqual(20)

    const idSet = new Set(ids)
    for (const combo of CORE_PHARMA_CATALOG.combinations) {
      expect(combo.componentDrugIds.length).toBeGreaterThanOrEqual(2)
      for (const componentId of combo.componentDrugIds) {
        expect(idSet.has(componentId)).toBe(true)
      }
    }

    for (const rule of CORE_PHARMA_CATALOG.pairRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }
    for (const rule of CORE_PHARMA_CATALOG.conditionRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }
  })

  it('evaluates end-to-end HIV Biktarvy/Prezcobix + comorbidities scenarios cleanly', () => {
    const index = createCoreCatalogIndex()
    const resolved = resolveMedications(
      ['Prezcobix', 'Truvada', 'Simvastatina 20 mg', 'Fluticasona'],
      index,
    )

    expect(resolved.unresolved).toEqual([])
    expect(resolved.ambiguous).toEqual([])

    const report = evaluatePatientRegimen(
      {
        conditions: ['hiv', 'dyslipidemia', 'asthma'],
        clinicalFlags: { ageYears: 52, eGfr: 78 },
        medications: resolved.resolved.map((r) => r.medication),
      },
      index,
    )

    // Darunavir + Cobicistat es potenciación PK intencional, no debe generar falsa alerta DDI entre sí
    expect(report.alerts.some((a) => a.id === 'pk-boost-drv-cobi')).toBe(false)
    // Cobicistat + Simvastatina y + Fluticasona deben alertar como critical/high
    expect(
      report.alerts.some(
        (a) =>
          (a.severity === 'critical' || a.severity === 'high') &&
          a.involvedDrugIds.includes('simvastatina'),
      ),
    ).toBe(true)
    expect(
      report.alerts.some(
        (a) =>
          (a.severity === 'critical' || a.severity === 'high') &&
          a.involvedDrugIds.includes('fluticasona'),
      ),
    ).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/corePack.test.ts`
Expected: FAIL because `./corePack` does not exist yet.

- [ ] **Step 3: Write `app/src/domain/pharma/corePack.ts`**

```ts
import { createCatalogIndex, type CatalogIndex } from './catalog'
import type { KnowledgeCatalog } from './types'

export const CORE_PHARMA_CATALOG: KnowledgeCatalog = {
  version: '1.0.0-core',
  drugs: [
    // --- Núcleo VIH / TARV & Coinfección TBC ---
    {
      id: 'ritonavir',
      inn: 'Ritonavir',
      atcCodes: ['J05AE03'],
      synonyms: ['Norvir', 'RTV'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'strong_inhibitor' },
        { enzyme: 'CYP2D6', role: 'strong_inhibitor' },
        { enzyme: 'PGP', role: 'strong_inhibitor' },
      ],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Potenciador PK en TARV (VIH)', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'cobicistat',
      inn: 'Cobicistat',
      atcCodes: ['V03AX03'],
      synonyms: ['Tybost', 'COBI'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'strong_inhibitor' },
        { enzyme: 'PGP', role: 'moderate_inhibitor' },
      ],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Potenciador PK en TARV (VIH)' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'darunavir',
      inn: 'Darunavir',
      atcCodes: ['J05AE10'],
      synonyms: ['Prezista', 'DRV'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'strong_inhibitor' },
        { enzyme: 'CYP3A4', role: 'sensitive_substrate' },
      ],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'atazanavir',
      inn: 'Atazanavir',
      atcCodes: ['J05AE08'],
      synonyms: ['Reyataz', 'ATV'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'strong_inhibitor' },
        { enzyme: 'CYP3A4', role: 'sensitive_substrate' },
      ],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'lopinavir',
      inn: 'Lopinavir',
      atcCodes: ['J05AR10'],
      synonyms: ['LPV'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'sensitive_substrate' },
        { enzyme: 'CYP3A4', role: 'moderate_inhibitor' },
      ],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'efavirenz',
      inn: 'Efavirenz',
      atcCodes: ['J05AG03'],
      synonyms: ['Stocrin', 'Sustiva', 'EFV'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'moderate_inducer' },
        { enzyme: 'CYP2C19', role: 'moderate_inhibitor' },
      ],
      acbScore: 0,
      qtRisk: 'possible',
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'dolutegravir',
      inn: 'Dolutegravir',
      atcCodes: ['J05AJ03'],
      synonyms: ['Tivicay', 'DTG'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'bictegravir',
      inn: 'Bictegravir',
      atcCodes: ['J05AR20'],
      synonyms: ['BIC'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'tenofovir-disoproxil',
      inn: 'Tenofovir disoproxil',
      atcCodes: ['J05AF07'],
      synonyms: ['Tenofovir DF', 'TDF', 'Viread'],
      cypRoles: [],
      acbScore: 0,
      indications: [
        { conditionCode: 'hiv', label: 'Infección por VIH-1 / PrEP', firstLine: true },
        { conditionCode: 'hbv', label: 'Hepatitis B crónica' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'tenofovir-alafenamida',
      inn: 'Tenofovir alafenamida',
      atcCodes: ['J05AF13'],
      synonyms: ['TAF', 'Vemlidy'],
      cypRoles: [{ enzyme: 'PGP', role: 'substrate' }],
      acbScore: 0,
      indications: [
        { conditionCode: 'hiv', label: 'Infección por VIH-1', firstLine: true },
        { conditionCode: 'hbv', label: 'Hepatitis B crónica' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'emtricitabina',
      inn: 'Emtricitabina',
      atcCodes: ['J05AF09'],
      synonyms: ['Emtriva', 'FTC'],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1 / PrEP', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'lamivudina',
      inn: 'Lamivudina',
      atcCodes: ['J05AF05'],
      synonyms: ['Epivir', '3TC'],
      cypRoles: [],
      acbScore: 0,
      indications: [
        { conditionCode: 'hiv', label: 'Infección por VIH-1', firstLine: true },
        { conditionCode: 'hbv', label: 'Hepatitis B crónica' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'abacavir',
      inn: 'Abacavir',
      atcCodes: ['J05AF06'],
      synonyms: ['Ziagen', 'ABC'],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 'hiv', label: 'Infección por VIH-1' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'rifampicina',
      inn: 'Rifampicina',
      atcCodes: ['J04AB02'],
      synonyms: ['Rifampin', 'Rifadin'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'strong_inducer' },
        { enzyme: 'CYP2C19', role: 'strong_inducer' },
        { enzyme: 'CYP2C9', role: 'strong_inducer' },
        { enzyme: 'PGP', role: 'strong_inducer' },
      ],
      acbScore: 0,
      indications: [{ conditionCode: 'tb_active', label: 'Tuberculosis activa', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    // --- Sustratos, inhibidores, inductores y crónicos prevalentes ---
    {
      id: 'simvastatina',
      inn: 'Simvastatina',
      atcCodes: ['C10AA01'],
      synonyms: ['Zocor'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
      acbScore: 0,
      indications: [
        { conditionCode: 'dyslipidemia', label: 'Dislipidemia' },
        { conditionCode: 'cvd_prevention', label: 'Prevención cardiovascular' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'atorvastatina',
      inn: 'Atorvastatina',
      atcCodes: ['C10AA05'],
      synonyms: ['Lipitor'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'substrate' }],
      acbScore: 0,
      indications: [
        { conditionCode: 'dyslipidemia', label: 'Dislipidemia', firstLine: true },
        { conditionCode: 'cvd_prevention', label: 'Prevención cardiovascular', firstLine: true },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'rosuvastatina',
      inn: 'Rosuvastatina',
      atcCodes: ['C10AA07'],
      synonyms: ['Crestor'],
      cypRoles: [],
      acbScore: 0,
      indications: [
        { conditionCode: 'dyslipidemia', label: 'Dislipidemia', firstLine: true },
        { conditionCode: 'cvd_prevention', label: 'Prevención cardiovascular', firstLine: true },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'amlodipino',
      inn: 'Amlodipino',
      atcCodes: ['C08CA01'],
      synonyms: ['Norvasc'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'substrate' }],
      acbScore: 0,
      indications: [
        { conditionCode: 'htn', label: 'Hipertensión arterial', firstLine: true },
        { conditionCode: 'angina', label: 'Angina crónica estable' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'midazolam',
      inn: 'Midazolam',
      atcCodes: ['N05CD08'],
      synonyms: ['Dormonid'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
      acbScore: 1,
      indications: [{ conditionCode: 'sedation', label: 'Sedación o estatus convulsivo' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'fluticasona',
      inn: 'Fluticasona',
      atcCodes: ['R03BA05', 'R01AD08'],
      synonyms: ['Flixotide', 'Avamys'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
      acbScore: 0,
      indications: [
        { conditionCode: 'asthma', label: 'Asma bronquial' },
        { conditionCode: 'allergy', label: 'Rinitis alérgica' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'budesonida',
      inn: 'Budesonida',
      atcCodes: ['R03BA02', 'R01AD05'],
      synonyms: ['Pulmicort'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'asthma', label: 'Asma bronquial / EPOC' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'clopidogrel',
      inn: 'Clopidogrel',
      atcCodes: ['B01AC04'],
      synonyms: ['Plavix'],
      cypRoles: [{ enzyme: 'CYP2C19', role: 'substrate' }],
      acbScore: 0,
      indications: [
        { conditionCode: 'acs', label: 'Síndrome coronario agudo' },
        { conditionCode: 'cvd_prevention', label: 'Antiagregación secundaria' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'omeprazol',
      inn: 'Omeprazol',
      atcCodes: ['A02BC01'],
      synonyms: ['Losec'],
      cypRoles: [{ enzyme: 'CYP2C19', role: 'moderate_inhibitor' }],
      acbScore: 0,
      indications: [
        { conditionCode: 'gerd', label: 'Reflujo gastroesofágico' },
        { conditionCode: 'peptic_ulcer', label: 'Úlcera péptica / gastroprotección' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'claritromicina',
      inn: 'Claritromicina',
      atcCodes: ['J01FA09'],
      synonyms: ['Klaricid'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }],
      acbScore: 0,
      qtRisk: 'known',
      indications: [{ conditionCode: 'respiratory_infection', label: 'Infección bacteriana respiratoria' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'fluconazol',
      inn: 'Fluconazol',
      atcCodes: ['J02AC01'],
      synonyms: ['Diflucan'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'moderate_inhibitor' },
        { enzyme: 'CYP2C19', role: 'strong_inhibitor' },
      ],
      acbScore: 0,
      qtRisk: 'known',
      indications: [{ conditionCode: 'mycosis', label: 'Candidiasis / micosis sistémica' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'carbamazepina',
      inn: 'Carbamazepina',
      atcCodes: ['N03AF01'],
      synonyms: ['Tegretol'],
      cypRoles: [
        { enzyme: 'CYP3A4', role: 'strong_inducer' },
        { enzyme: 'CYP2C19', role: 'strong_inducer' },
      ],
      acbScore: 2,
      indications: [
        { conditionCode: 'epilepsy', label: 'Epilepsia focal' },
        { conditionCode: 'neuropathic_pain', label: 'Neuralgia del trigémino' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'ibuprofeno',
      inn: 'Ibuprofeno',
      atcCodes: ['M01AE01'],
      synonyms: ['Advil', 'Motrin'],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 'pain', label: 'Dolor agudo / inflamación' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'diclofenaco',
      inn: 'Diclofenaco',
      atcCodes: ['M01AB05'],
      synonyms: ['Voltaren', 'Lertus'],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 'pain', label: 'Dolor agudo / inflamación' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'naproxeno',
      inn: 'Naproxeno',
      atcCodes: ['M01AE02'],
      synonyms: ['Apronax'],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 'pain', label: 'Dolor agudo / inflamación' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'losartan',
      inn: 'Losartán',
      atcCodes: ['C09CA01'],
      synonyms: ['Cozaar', 'Losartan'],
      cypRoles: [],
      acbScore: 0,
      indications: [
        { conditionCode: 'htn', label: 'Hipertensión arterial', firstLine: true },
        { conditionCode: 'ckd', label: 'Nefroprotección proteinúrica' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'enalapril',
      inn: 'Enalapril',
      atcCodes: ['C09AA02'],
      synonyms: ['Enalten'],
      cypRoles: [],
      acbScore: 0,
      indications: [
        { conditionCode: 'htn', label: 'Hipertensión arterial', firstLine: true },
        { conditionCode: 'hf', label: 'Insuficiencia cardíaca', firstLine: true },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'hidroclorotiazida',
      inn: 'Hidroclorotiazida',
      atcCodes: ['C03AA03'],
      synonyms: ['HCTZ'],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 'htn', label: 'Hipertensión arterial', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'metformina',
      inn: 'Metformina',
      atcCodes: ['A10BA02'],
      synonyms: ['Glucophage', 'Glafornil'],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 't2dm', label: 'Diabetes mellitus tipo 2', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'clorfenamina',
      inn: 'Clorfenamina',
      atcCodes: ['R06AB04'],
      synonyms: ['Clorprimeton', 'Chlorpheniramine'],
      cypRoles: [],
      acbScore: 3,
      indications: [{ conditionCode: 'allergy', label: 'Alergia aguda / urticaria' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'hidroxicina',
      inn: 'Hidroxicina',
      atcCodes: ['N05BB01'],
      synonyms: ['Atarax'],
      cypRoles: [],
      acbScore: 3,
      qtRisk: 'known',
      indications: [{ conditionCode: 'allergy', label: 'Prurito / urticaria' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
    {
      id: 'amitriptilina',
      inn: 'Amitriptilina',
      atcCodes: ['N06AA09'],
      synonyms: ['Tryptanol'],
      cypRoles: [],
      acbScore: 3,
      qtRisk: 'possible',
      indications: [
        { conditionCode: 'depression', label: 'Depresión' },
        { conditionCode: 'neuropathic_pain', label: 'Dolor neuropático' },
      ],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    },
  ],
  combinations: [
    {
      id: 'kaletra',
      displayName: 'Lopinavir / Ritonavir',
      synonyms: ['Kaletra', 'LPV/r'],
      componentDrugIds: ['lopinavir', 'ritonavir'],
      atcCode: 'J05AR10',
      provenance: { source: 'core' },
    },
    {
      id: 'truvada',
      displayName: 'Emtricitabina / Tenofovir disoproxil',
      synonyms: ['Truvada', 'FTC/TDF', 'TDF/FTC'],
      componentDrugIds: ['emtricitabina', 'tenofovir-disoproxil'],
      atcCode: 'J05AR03',
      provenance: { source: 'core' },
    },
    {
      id: 'biktarvy',
      displayName: 'Bictegravir / Emtricitabina / Tenofovir alafenamida',
      synonyms: ['Biktarvy', 'BIC/FTC/TAF'],
      componentDrugIds: ['bictegravir', 'emtricitabina', 'tenofovir-alafenamida'],
      atcCode: 'J05AR20',
      provenance: { source: 'core' },
    },
    {
      id: 'triumeq',
      displayName: 'Dolutegravir / Abacavir / Lamivudina',
      synonyms: ['Triumeq', 'DTG/ABC/3TC'],
      componentDrugIds: ['dolutegravir', 'abacavir', 'lamivudina'],
      atcCode: 'J05AR13',
      provenance: { source: 'core' },
    },
    {
      id: 'atripla',
      displayName: 'Efavirenz / Emtricitabina / Tenofovir disoproxil',
      synonyms: ['Atripla', 'EFV/FTC/TDF'],
      componentDrugIds: ['efavirenz', 'emtricitabina', 'tenofovir-disoproxil'],
      atcCode: 'J05AR06',
      provenance: { source: 'core' },
    },
    {
      id: 'prezcobix',
      displayName: 'Darunavir / Cobicistat',
      synonyms: ['Prezcobix', 'DRV/c'],
      componentDrugIds: ['darunavir', 'cobicistat'],
      atcCode: 'J05AR14',
      provenance: { source: 'core' },
    },
    {
      id: 'losartan-hctz',
      displayName: 'Losartán / Hidroclorotiazida',
      synonyms: ['Cozaar Plus', 'Losartan HCTZ'],
      componentDrugIds: ['losartan', 'hidroclorotiazida'],
      atcCode: 'C09DA01',
      provenance: { source: 'core' },
    },
  ],
  pairRules: [
    // Potenciaciones PK intencionales en VIH (suprimen falsa alerta CYP3A4)
    {
      id: 'pk-boost-drv-rtv',
      targetA: { drugId: 'darunavir' },
      targetB: { drugId: 'ritonavir' },
      severity: 'minor',
      kind: 'intentional_pk_boost',
      suppressGenericCyp: true,
      mechanism: 'Inhibición intencional CYP3A4 por ritonavir para potenciar darunavir.',
      clinicalRisk: 'Efecto farmacocinético terapéutico esperado.',
      recommendation: 'Mantener esquema según pauta TARV.',
      source: 'ClinicalInfo HIV / FDA',
    },
    {
      id: 'pk-boost-drv-cobi',
      targetA: { drugId: 'darunavir' },
      targetB: { drugId: 'cobicistat' },
      severity: 'minor',
      kind: 'intentional_pk_boost',
      suppressGenericCyp: true,
      mechanism: 'Inhibición intencional CYP3A4 por cobicistat para potenciar darunavir.',
      clinicalRisk: 'Efecto farmacocinético terapéutico esperado.',
      recommendation: 'Mantener esquema según pauta TARV.',
      source: 'ClinicalInfo HIV / FDA',
    },
    {
      id: 'pk-boost-atv-rtv',
      targetA: { drugId: 'atazanavir' },
      targetB: { drugId: 'ritonavir' },
      severity: 'minor',
      kind: 'intentional_pk_boost',
      suppressGenericCyp: true,
      mechanism: 'Potenciación farmacocinética intencional de atazanavir con ritonavir.',
      clinicalRisk: 'Efecto farmacocinético terapéutico esperado.',
      recommendation: 'Mantener esquema según pauta TARV.',
      source: 'ClinicalInfo HIV / FDA',
    },
    {
      id: 'pk-boost-lpv-rtv',
      targetA: { drugId: 'lopinavir' },
      targetB: { drugId: 'ritonavir' },
      severity: 'minor',
      kind: 'intentional_pk_boost',
      suppressGenericCyp: true,
      mechanism: 'Potenciación farmacocinética intencional de lopinavir con ritonavir.',
      clinicalRisk: 'Efecto farmacocinético terapéutico esperado.',
      recommendation: 'Mantener esquema según pauta TARV.',
      source: 'ClinicalInfo HIV / FDA',
    },
    // Interacciones críticas prioritarias
    {
      id: 'ddi-simvastatin-strong-cyp3a4-inh',
      targetA: { drugId: 'simvastatina' },
      targetB: { drugId: 'ritonavir' },
      severity: 'contraindicated',
      kind: 'ddi',
      suppressGenericCyp: true,
      mechanism: 'Inhibición potente CYP3A4 por ritonavir eleva drásticamente AUC de simvastatina.',
      clinicalRisk: 'Alto riesgo de miopatía severa y rabdomiólisis.',
      recommendation: 'Contraindicado. Sustituir por rosuvastatina o pravastatina con vigilancia.',
      source: 'FDA / ClinicalInfo HIV',
    },
    {
      id: 'ddi-simvastatin-cobicistat',
      targetA: { drugId: 'simvastatina' },
      targetB: { drugId: 'cobicistat' },
      severity: 'contraindicated',
      kind: 'ddi',
      suppressGenericCyp: true,
      mechanism: 'Inhibición potente CYP3A4 por cobicistat sobre simvastatina.',
      clinicalRisk: 'Alto riesgo de miopatía y rabdomiólisis.',
      recommendation: 'Contraindicado. Cambiar a estatina con menor dependencia CYP3A4.',
      source: 'FDA / ClinicalInfo HIV',
    },
    {
      id: 'ddi-fluticasone-ritonavir',
      targetA: { drugId: 'fluticasona' },
      targetB: { drugId: 'ritonavir' },
      severity: 'major',
      kind: 'ddi',
      suppressGenericCyp: true,
      mechanism: 'Inhibición CYP3A4 impide depuración de fluticasona inhalada o nasal.',
      clinicalRisk: 'Síndrome de Cushing iatrogénico y supresión suprarrenal.',
      recommendation: 'Evitar asociación; preferir corticoide alternativo como beclometasona.',
      source: 'ClinicalInfo HIV / FDA',
    },
    {
      id: 'ddi-fluticasone-cobicistat',
      targetA: { drugId: 'fluticasona' },
      targetB: { drugId: 'cobicistat' },
      severity: 'major',
      kind: 'ddi',
      suppressGenericCyp: true,
      mechanism: 'Inhibición CYP3A4 por cobicistat aumenta exposición sistémica de fluticasona.',
      clinicalRisk: 'Síndrome de Cushing iatrogénico y supresión suprarrenal.',
      recommendation: 'Evitar asociación; evaluar corticoide alternativo.',
      source: 'ClinicalInfo HIV / FDA',
    },
    {
      id: 'ddi-clopidogrel-omeprazole',
      targetA: { drugId: 'clopidogrel' },
      targetB: { drugId: 'omeprazol' },
      severity: 'major',
      kind: 'ddi',
      suppressGenericCyp: true,
      mechanism: 'Inhibición CYP2C19 por omeprazol reduce bioactivación de clopidogrel.',
      clinicalRisk: 'Disminución de actividad antiagregante y mayor riesgo trombótico.',
      recommendation: 'Evitar omeprazol con clopidogrel; preferir pantoprazol si requiere IBP.',
      source: 'FDA Drug Safety Communication / CYP2C19',
    },
    {
      id: 'ddi-dolutegravir-rifampin',
      targetA: { drugId: 'dolutegravir' },
      targetB: { drugId: 'rifampicina' },
      severity: 'major',
      kind: 'ddi',
      suppressGenericCyp: true,
      mechanism: 'Inducción potente UGT1A1/CYP3A4 por rifampicina reduce niveles de dolutegravir.',
      clinicalRisk: 'Riesgo de exposición subterapéutica y fallo virológico.',
      recommendation: 'Ajustar dolutegravir a 50 mg cada 12 horas si el protocolo VIH/TBC lo permite.',
      source: 'ClinicalInfo HIV / MINSAL-SOCHINF',
    },
    {
      id: 'ddi-dual-sraa-losartan-enalapril',
      targetA: { atcPrefix: 'C09AA' },
      targetB: { atcPrefix: 'C09CA' },
      severity: 'major',
      kind: 'ddi',
      mechanism: 'Doble bloqueo del sistema renina-angiotensina-aldosterona (IECA + ARA-II).',
      clinicalRisk: 'Mayor riesgo de hiperkalemia, hipotensión e injuria renal aguda.',
      recommendation: 'Evitar combinación salvo indicación especialista muy excepcional.',
      source: 'STOPP/START v3 / Guías HTA',
    },
  ],
  conditionRules: [
    {
      id: 'beers-first-gen-antihistamines',
      framework: 'beers_2023',
      target: { atcPrefix: 'R06AB' },
      when: { minAgeYears: 65 },
      severity: 'high',
      title: 'Antihistamínico de 1.ª generación en adulto mayor',
      clinicalRisk: 'Efecto anticolinérgico potente, sedación, delirium y riesgo de caídas.',
      recommendation: 'Evitar en >= 65 años; preferir antihistamínicos de 2.ª generación.',
      source: 'AGS Beers Criteria 2023',
    },
    {
      id: 'beers-tricyclics-elderly',
      framework: 'beers_2023',
      target: { atcPrefix: 'N06AA' },
      when: { minAgeYears: 65 },
      severity: 'high',
      title: 'Antidepresivo tricíclico en adulto mayor',
      clinicalRisk: 'Alta carga anticolinérgica, hipotensión ortostática y sedación.',
      recommendation: 'Evitar salvo indicación neuropática refractaria sin alternativa segura.',
      source: 'AGS Beers Criteria 2023',
    },
    {
      id: 'stopp-nsaid-ckd',
      framework: 'stopp_v3',
      target: { atcPrefix: 'M01A' },
      when: { maxEgfr: 50 },
      severity: 'high',
      title: 'AINE sistémico con eGFR <= 50 mL/min (STOPP)',
      clinicalRisk: 'Riesgo de deterioro agudo de función renal e hiperkalemia.',
      recommendation: 'Suspender AINE y usar analgesia no nefrotóxica.',
      source: 'STOPP/START v3',
    },
    {
      id: 'renal-metformin-egfr-lt30',
      framework: 'renal_hepatic',
      target: { drugId: 'metformina' },
      when: { maxEgfr: 29 },
      severity: 'critical',
      title: 'Metformina contraindicada con eGFR < 30 mL/min',
      clinicalRisk: 'Riesgo de acidosis láctica asociada a metformina.',
      recommendation: 'Suspender metformina con eGFR < 30 mL/min; ajustar dosis si eGFR 30–44.',
      source: 'FDA Metformin Labeling / ERC',
    },
    {
      id: 'hiv-tdf-ckd-warning',
      framework: 'hiv_arv',
      target: { drugId: 'tenofovir-disoproxil' },
      when: { maxEgfr: 59 },
      severity: 'high',
      title: 'Tenofovir disoproxil (TDF) con eGFR < 60 mL/min',
      clinicalRisk: 'Riesgo de nefrotoxicidad tubular y pérdida de densidad mineral ósea.',
      recommendation: 'Evaluar cambio a TAF o ajuste de intervalo renal según guía TARV.',
      source: 'ClinicalInfo HIV / SOCHINF',
    },
    {
      id: 'pregnancy-efavirenz-check',
      framework: 'pregnancy_qt',
      target: { drugId: 'efavirenz' },
      when: { pregnant: true },
      severity: 'moderate',
      title: 'Revisión de esquema TARV con Efavirenz en embarazo',
      clinicalRisk: 'Requiere revisión de alternativa preferente según trimestre y disponibilidad local.',
      recommendation: 'Contrastar con guía perinatal VIH vigente antes de mantener o modificar.',
      source: 'ClinicalInfo Perinatal HIV / MINSAL',
    },
  ],
  startRules: [
    {
      id: 'start-hiv-art-coverage',
      conditionCode: 'hiv',
      expectedAnyOf: [{ atcPrefix: 'J05A' }],
      severity: 'moderate',
      title: 'Paciente con VIH sin terapia antirretroviral registrada (AUDIT)',
      rationale: 'Condición VIH activa en perfil sin fármacos J05A (TARV) presentes en la lista.',
      source: 'ClinicalInfo HIV / MINSAL-SOCHINF',
    },
    {
      id: 'start-t2dm-firstline',
      conditionCode: 't2dm',
      expectedAnyOf: [{ drugId: 'metformina' }, { atcPrefix: 'A10' }],
      excludeIfConditionPresent: ['ckd_stage5'],
      severity: 'info',
      title: 'DM2 sin fármaco hipoglicemiante documentado (START)',
      rationale: 'Diagnóstico DM2 presente sin terapia A10 activa en el perfil.',
      source: 'STOPP/START v3',
    },
  ],
  duplicationGroups: [
    { id: 'nsaid-systemic', label: 'AINEs sistémicos', atcPrefixes: ['M01A'] },
    { id: 'ppi', label: 'Inhibidores de bomba de protones', atcPrefixes: ['A02BC'] },
    { id: 'statins', label: 'Estatinas', atcPrefixes: ['C10AA'] },
    { id: 'acei', label: 'IECA', atcPrefixes: ['C09AA'] },
    { id: 'arb', label: 'ARA-II', atcPrefixes: ['C09CA'] },
  ],
  duplicationExceptions: [
    {
      id: 'hiv-nrti-dual-backbone',
      atcPrefix: 'J05AF',
      requiredPatientCondition: 'hiv',
      allowedDrugIds: [
        'tenofovir-disoproxil',
        'tenofovir-alafenamida',
        'emtricitabina',
        'lamivudina',
        'abacavir',
      ],
      reason: 'Doble backbone NRTI estándar en terapia antirretroviral combinada',
    },
    {
      id: 'hiv-pi-boosted',
      atcPrefix: 'J05AE',
      requiredPatientCondition: 'hiv',
      allowedDrugIds: ['darunavir', 'atazanavir', 'ritonavir'],
      reason: 'Inhibidor de proteasa potenciado con ritonavir en VIH',
    },
  ],
}

export function createCoreCatalogIndex(): CatalogIndex {
  return createCatalogIndex(CORE_PHARMA_CATALOG)
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix app test -- src/domain/pharma/corePack.test.ts`
Expected: PASS (2 tests passed)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/corePack.ts app/src/domain/pharma/corePack.test.ts
git commit -m "feat(pharma): add curated Core Pack v1 for HIV, CYP450, polypharmacy, and chronic meds"
```

---

### Task 5: Ingestor Online Desacoplado (`ingestor.ts`), Adaptador ISP Chile y Fachada (`index.ts`)

**Files:**
- Create: `app/src/domain/pharma/ingestor.ts`
- Create: `app/src/domain/pharma/index.ts`
- Test: `app/src/domain/pharma/ingestor.test.ts`

**Interfaces:**
- Consumes: `normalizePharmaText` (`./catalog`); `CatalogStore`, `CombinationProduct`, `DrugEntry`, `HttpFetcher`, `IngestResult` (`./types`).
- Produces:
  - `OnlineIngestorOptions`, `OnlineIngestor`, `createOnlineIngestor(options?: OnlineIngestorOptions): OnlineIngestor`
  - `createInMemoryCatalogStore(initialEntries?: readonly DrugEntry[]): CatalogStore`
  - `parseIspChileCsv(csvText: string): { drugs: DrugEntry[]; combinations: CombinationProduct[]; skippedRows: number }`
  - `index.ts` re-exportando todas las interfaces y funciones públicas del módulo.

- [ ] **Step 1: Write the failing test `app/src/domain/pharma/ingestor.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested } from './catalog'
import { CORE_PHARMA_CATALOG } from './corePack'
import {
  createInMemoryCatalogStore,
  createOnlineIngestor,
  parseIspChileCsv,
} from './ingestor'
import type { HttpFetcher } from './types'

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

describe('OnlineIngestor', () => {
  it('fetches RxNorm/RxClass ATC codes and CIMA AEMPS Spanish monograph via proxy and stores offline copy', async () => {
    const requestedUrls: string[] = []
    const mockFetcher: HttpFetcher = async (url) => {
      requestedUrls.push(url)
      if (url.includes('rxnav.nlm.nih.gov/REST/rxcui.json')) {
        return jsonResponse({ idGroup: { rxnormId: ['5640'] } })
      }
      if (url.includes('rxnav.nlm.nih.gov/REST/rxclass/class/byRxcui.json')) {
        return jsonResponse({
          rxclassDrugInfoList: {
            rxclassDrugInfo: [
              {
                rxclassMinConceptItem: {
                  classId: 'M01AE01',
                  className: 'Ibuprofen',
                  classType: 'ATC5',
                },
              },
            ],
          },
        })
      }
      if (url.includes('https://proxy.example/cima/medicamentos')) {
        return jsonResponse({
          resultados: [{ nregistro: '67939', nombre: 'IBUPROFENO CINFA 600 MG' }],
        })
      }
      if (url.includes('https://proxy.example/cima/medicamento?nregistro=67939')) {
        return jsonResponse({
          nregistro: '67939',
          nombre: 'IBUPROFENO CINFA 600 MG',
          vtm: { id: 1025, nombre: 'ibuprofeno' },
          principiosActivos: [{ codigo: 1152, nombre: 'IBUPROFENO', cantidad: '600', unidad: 'MG' }],
          atcs: [{ codigo: 'M01AE01', nivel: 5, nombre: 'Ibuprofeno' }],
          secciones: [
            { seccion: 1, titulo: '1. Qué es IBUPROFENO y para qué se utiliza' },
            { seccion: 2, titulo: '2. Qué necesita saber antes de empezar a tomar IBUPROFENO' },
          ],
        })
      }
      return jsonResponse({}, 404)
    }

    const store = createInMemoryCatalogStore()
    const ingestor = createOnlineIngestor({
      fetcher: mockFetcher,
      cimaProxyBaseUrl: 'https://proxy.example/cima',
    })

    const result = await ingestor.ingestDrug('ibuprofeno', store)

    expect(result.status).toBe('ok')
    expect(result.drugEntry?.atcCodes).toContain('M01AE01')
    expect(result.drugEntry?.provenance.source).toBe('cima')
    expect(result.drugEntry?.monographText?.indications).toContain('Qué es IBUPROFENO')
    expect(requestedUrls.some((u) => u.startsWith('https://proxy.example/cima'))).toBe(true)

    const saved = await store.load()
    expect(saved).toHaveLength(1)

    // Fusión segura: nunca pisa el Core Pack
    const merged = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, saved)
    const index = createCatalogIndex(merged)
    expect(index.drugsById.get('ibuprofeno')?.provenance.source).toBe('core')
    expect(index.drugsById.get('ibuprofeno')?.coverage.hasCypProfile).toBe(true)
  })

  it('falls back to openFDA when CIMA returns no results and degrades gracefully on network errors or 429', async () => {
    const mockFallbackFetcher: HttpFetcher = async (url) => {
      if (url.includes('rxnav.nlm.nih.gov')) {
        return jsonResponse({}, 429)
      }
      if (url.includes('cima.aemps.es')) {
        return jsonResponse({ resultados: [] })
      }
      if (url.includes('api.fda.gov/drug/label.json')) {
        return jsonResponse({
          results: [
            {
              indications_and_usage: ['Indicated for acute bacterial infections.'],
              contraindications: ['Known hypersensitivity.'],
              drug_interactions: ['May prolong QTc interval with class IA/III agents.'],
            },
          ],
        })
      }
      return jsonResponse({}, 404)
    }

    const store = createInMemoryCatalogStore()
    const ingestor = createOnlineIngestor({ fetcher: mockFallbackFetcher })
    const res = await ingestor.ingestDrug('azitromicina', store)

    expect(res.status).toBe('partial')
    expect(res.drugEntry?.id).toBe('azitromicina')
    expect(res.drugEntry?.provenance.source).toBe('openfda')
    expect(res.drugEntry?.monographText?.indications).toContain('acute bacterial infections')
    expect(res.warnings.length).toBeGreaterThan(0)

    const failingIngestor = createOnlineIngestor({
      fetcher: async () => {
        throw new Error('Network offline')
      },
    })
    const offlineRes = await failingIngestor.ingestDrug('azitromicina', store)
    expect(offlineRes.status).toBe('offline_or_error')
    expect(offlineRes.warnings.length).toBeGreaterThan(0)
  })

  it('parses ISP Chile CSV records into single-ingredient synonyms and CombinationProducts', () => {
    const csv = [
      'registro;producto;principio_activo',
      'F-1234/20;Tapsin Periodo;Ibuprofeno',
      'F-9999/21;Losartan Compuesto;Losartan + Hidroclorotiazida',
      'F-0000/22;Incompleto;',
    ].join('\n')

    const parsed = parseIspChileCsv(csv)
    expect(parsed.skippedRows).toBe(1)
    expect(parsed.drugs.map((d) => d.id)).toContain('ibuprofeno')
    expect(parsed.drugs.find((d) => d.id === 'ibuprofeno')?.synonyms).toContain('Tapsin Periodo')
    expect(parsed.combinations).toHaveLength(1)
    expect(parsed.combinations[0].componentDrugIds).toEqual(['losartan', 'hidroclorotiazida'])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix app test -- src/domain/pharma/ingestor.test.ts`
Expected: FAIL because `./ingestor` does not exist yet.

- [ ] **Step 3: Write `app/src/domain/pharma/ingestor.ts` and `app/src/domain/pharma/index.ts`**

```ts
// app/src/domain/pharma/ingestor.ts
import { normalizePharmaText } from './catalog'
import type {
  CatalogStore,
  CombinationProduct,
  DrugEntry,
  HttpFetcher,
  IngestResult,
} from './types'

export interface OnlineIngestorOptions {
  fetcher?: HttpFetcher
  timeoutMs?: number
  cimaProxyBaseUrl?: string
}

export interface OnlineIngestor {
  fetchRxNormAndAtc: (
    drugQuery: string,
  ) => Promise<{ rxcui?: string; atcCodes: string[]; warning?: string }>
  fetchCimaAemps: (drugQuery: string) => Promise<{
    inn?: string
    atcCodes: string[]
    synonyms: string[]
    monographText?: DrugEntry['monographText']
    referenceUrl?: string
    warning?: string
  }>
  fetchOpenFdaLabel: (drugQuery: string) => Promise<{
    monographText?: DrugEntry['monographText']
    referenceUrl?: string
    warning?: string
  }>
  ingestDrug: (drugQuery: string, store: CatalogStore) => Promise<IngestResult>
}

function defaultFetcher(): HttpFetcher {
  return async (url, init) => {
    const res = await globalThis.fetch(url, init)
    return {
      ok: res.ok,
      status: res.status,
      json: () => res.json(),
    }
  }
}

async function fetchJsonWithTimeout(
  fetcher: HttpFetcher,
  url: string,
  timeoutMs: number,
): Promise<{ ok: true; data: unknown } | { ok: false; warning: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetcher(url, { signal: controller.signal })
    if (!res.ok) {
      return { ok: false, warning: `HTTP ${res.status} al consultar ${url}` }
    }
    const data = await res.json()
    return { ok: true, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, warning: `Fallo de red/timeout al consultar ${url}: ${message}` }
  } finally {
    clearTimeout(timer)
  }
}

function toDrugIdSlug(name: string): string {
  return normalizePharmaText(name).replace(/\s+/g, '-')
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null
}

function readStringArray(val: unknown): string[] {
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === 'string') : []
}

/**
 * Crea un adaptador asíncrono desacoplado para ingerir y cachear fichas desde APIs abiertas gratuitas.
 */
export function createOnlineIngestor(options: OnlineIngestorOptions = {}): OnlineIngestor {
  const fetcher = options.fetcher ?? defaultFetcher()
  const timeoutMs = options.timeoutMs ?? 8000
  const cimaBase = (options.cimaProxyBaseUrl ?? 'https://cima.aemps.es/cima/rest').replace(
    /\/+$/,
    '',
  )

  const fetchRxNormAndAtc: OnlineIngestor['fetchRxNormAndAtc'] = async (drugQuery) => {
    const encoded = encodeURIComponent(drugQuery.trim())
    const rxcuiRes = await fetchJsonWithTimeout(
      fetcher,
      `https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encoded}`,
      timeoutMs,
    )
    if (!rxcuiRes.ok) {
      return { atcCodes: [], warning: rxcuiRes.warning }
    }

    let rxcui: string | undefined
    if (isRecord(rxcuiRes.data) && isRecord(rxcuiRes.data.idGroup)) {
      const ids = readStringArray(rxcuiRes.data.idGroup.rxnormId)
      rxcui = ids[0]
    }

    if (!rxcui) {
      const approxRes = await fetchJsonWithTimeout(
        fetcher,
        `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encoded}&maxEntries=1`,
        timeoutMs,
      )
      if (approxRes.ok && isRecord(approxRes.data) && isRecord(approxRes.data.approximateGroup)) {
        const candidates = approxRes.data.approximateGroup.candidate
        if (Array.isArray(candidates) && isRecord(candidates[0]) && typeof candidates[0].rxcui === 'string') {
          rxcui = candidates[0].rxcui
        }
      }
    }

    if (!rxcui) {
      return { atcCodes: [] }
    }

    const classRes = await fetchJsonWithTimeout(
      fetcher,
      `https://rxnav.nlm.nih.gov/REST/rxclass/class/byRxcui.json?rxcui=${encodeURIComponent(rxcui)}&relaSource=ATC`,
      timeoutMs,
    )
    if (!classRes.ok) {
      return { rxcui, atcCodes: [], warning: classRes.warning }
    }

    const atcCodes: string[] = []
    if (isRecord(classRes.data) && isRecord(classRes.data.rxclassDrugInfoList)) {
      const list = classRes.data.rxclassDrugInfoList.rxclassDrugInfo
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!isRecord(item) || !isRecord(item.rxclassMinConceptItem)) continue
          const classId = item.rxclassMinConceptItem.classId
          const classType = item.rxclassMinConceptItem.classType
          if (typeof classId === 'string' && (classType === 'ATC5' || classId.length >= 5)) {
            if (!atcCodes.includes(classId.toUpperCase())) {
              atcCodes.push(classId.toUpperCase())
            }
          }
        }
      }
    }

    return { rxcui, atcCodes }
  }

  const fetchCimaAemps: OnlineIngestor['fetchCimaAemps'] = async (drugQuery) => {
    const encoded = encodeURIComponent(drugQuery.trim())
    const listRes = await fetchJsonWithTimeout(
      fetcher,
      `${cimaBase}/medicamentos?nombre=${encoded}`,
      timeoutMs,
    )
    if (!listRes.ok) {
      return { atcCodes: [], synonyms: [], warning: listRes.warning }
    }

    const resultados =
      isRecord(listRes.data) && Array.isArray(listRes.data.resultados)
        ? listRes.data.resultados
        : []
    const first = resultados[0]
    if (!isRecord(first) || typeof first.nregistro !== 'string') {
      return { atcCodes: [], synonyms: [] }
    }

    const detailUrl = `${cimaBase}/medicamento?nregistro=${encodeURIComponent(first.nregistro)}`
    const detailRes = await fetchJsonWithTimeout(fetcher, detailUrl, timeoutMs)
    if (!detailRes.ok || !isRecord(detailRes.data)) {
      return {
        atcCodes: [],
        synonyms: [],
        warning: detailRes.ok ? 'Respuesta inválida de CIMA' : detailRes.warning,
      }
    }

    const data = detailRes.data
    const atcCodes: string[] = []
    if (Array.isArray(data.atcs)) {
      for (const atc of data.atcs) {
        if (isRecord(atc) && typeof atc.codigo === 'string') {
          atcCodes.push(atc.codigo.toUpperCase())
        }
      }
    }

    const synonyms: string[] = []
    if (typeof data.nombre === 'string') {
      synonyms.push(data.nombre)
    }

    let inn: string | undefined
    if (isRecord(data.vtm) && typeof data.vtm.nombre === 'string') {
      inn = data.vtm.nombre
    } else if (
      Array.isArray(data.principiosActivos) &&
      isRecord(data.principiosActivos[0]) &&
      typeof data.principiosActivos[0].nombre === 'string'
    ) {
      inn = data.principiosActivos[0].nombre
    }

    let indicationsSummary: string | undefined
    if (Array.isArray(data.secciones)) {
      const titles = data.secciones
        .filter((s): s is Record<string, unknown> => isRecord(s) && typeof s.titulo === 'string')
        .map((s) => s.titulo as string)
      if (titles.length > 0) {
        indicationsSummary = titles.join(' | ')
      }
    }

    return {
      inn,
      atcCodes,
      synonyms,
      monographText: indicationsSummary ? { indications: indicationsSummary } : undefined,
      referenceUrl: `https://cima.aemps.es/cima/publico/detalle.html?nregistro=${encodeURIComponent(first.nregistro)}`,
    }
  }

  const fetchOpenFdaLabel: OnlineIngestor['fetchOpenFdaLabel'] = async (drugQuery) => {
    const clean = encodeURIComponent(`"${drugQuery.trim()}"`)
    const url = `https://api.fda.gov/drug/label.json?search=${clean}&limit=1`
    const res = await fetchJsonWithTimeout(fetcher, url, timeoutMs)
    if (!res.ok) {
      return { warning: res.warning }
    }
    if (!isRecord(res.data) || !Array.isArray(res.data.results) || !isRecord(res.data.results[0])) {
      return {}
    }

    const first = res.data.results[0]
    const indications = readStringArray(first.indications_and_usage)[0]
    const contraindications = readStringArray(first.contraindications)[0]
    const interactions = readStringArray(first.drug_interactions)[0]

    if (!indications && !contraindications && !interactions) {
      return {}
    }

    return {
      monographText: {
        indications,
        contraindications,
        interactions,
      },
      referenceUrl: url,
    }
  }

  const ingestDrug: OnlineIngestor['ingestDrug'] = async (drugQuery, store) => {
    const warnings: string[] = []
    const [rxResult, cimaResult] = await Promise.all([
      fetchRxNormAndAtc(drugQuery),
      fetchCimaAemps(drugQuery),
    ])

    if (rxResult.warning) warnings.push(rxResult.warning)
    if (cimaResult.warning) warnings.push(cimaResult.warning)

    let openFdaResult: Awaited<ReturnType<typeof fetchOpenFdaLabel>> | undefined
    if (!cimaResult.monographText && cimaResult.atcCodes.length === 0) {
      openFdaResult = await fetchOpenFdaLabel(drugQuery)
      if (openFdaResult.warning) warnings.push(openFdaResult.warning)
    }

    const mergedAtc = Array.from(new Set([...rxResult.atcCodes, ...cimaResult.atcCodes]))
    const hasCimaData = Boolean(cimaResult.inn || cimaResult.monographText || cimaResult.atcCodes.length > 0)
    const hasOpenFdaData = Boolean(openFdaResult?.monographText)
    const hasRxData = mergedAtc.length > 0

    if (!hasCimaData && !hasOpenFdaData && !hasRxData) {
      const status = warnings.length > 0 ? 'offline_or_error' : 'not_found'
      return { status, warnings }
    }

    const displayInn = cimaResult.inn?.trim() || drugQuery.trim()
    const source: DrugEntry['provenance']['source'] = hasCimaData
      ? 'cima'
      : hasOpenFdaData
        ? 'openfda'
        : 'rxclass'

    const entry: DrugEntry = {
      id: toDrugIdSlug(displayInn),
      inn: displayInn.charAt(0).toUpperCase() + displayInn.slice(1).toLowerCase(),
      atcCodes: mergedAtc,
      synonyms: Array.from(new Set([drugQuery.trim(), ...cimaResult.synonyms])),
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: cimaResult.monographText ?? openFdaResult?.monographText,
      coverage: {
        hasStructuredIndications: false,
        hasCypProfile: false,
      },
      provenance: {
        source,
        fetchedAt: new Date().toISOString(),
        referenceUrl: cimaResult.referenceUrl ?? openFdaResult?.referenceUrl,
      },
    }

    await store.saveDrugEntry(entry)

    return {
      status: warnings.length > 0 || !hasCimaData ? 'partial' : 'ok',
      drugEntry: entry,
      warnings,
    }
  }

  return {
    fetchRxNormAndAtc,
    fetchCimaAemps,
    fetchOpenFdaLabel,
    ingestDrug,
  }
}

export function createInMemoryCatalogStore(initialEntries: readonly DrugEntry[] = []): CatalogStore {
  const entries = new Map<string, DrugEntry>(initialEntries.map((e) => [e.id, e]))

  return {
    load: async () => Array.from(entries.values()),
    saveDrugEntry: async (entry) => {
      entries.set(entry.id, entry)
    },
  }
}

/**
 * Transforma listados CSV del ISP Chile (delimitados por `;` o `,`) en fármacos y combinaciones locales.
 */
export function parseIspChileCsv(csvText: string): {
  drugs: DrugEntry[]
  combinations: CombinationProduct[]
  skippedRows: number
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) {
    return { drugs: [], combinations: [], skippedRows: 0 }
  }

  const delimiter = lines[0].includes(';') ? ';' : ','
  const headers = lines[0].split(delimiter).map((h) => normalizePharmaText(h))
  const productIdx = headers.findIndex((h) => h.includes('producto') || h.includes('nombre'))
  const ingredientIdx = headers.findIndex((h) => h.includes('principio') || h.includes('activo'))

  if (productIdx === -1 || ingredientIdx === -1) {
    return { drugs: [], combinations: [], skippedRows: lines.length - 1 }
  }

  const drugMap = new Map<string, DrugEntry>()
  const combinations: CombinationProduct[] = []
  let skippedRows = 0

  for (const line of lines.slice(1)) {
    const cols = line.split(delimiter).map((c) => c.trim())
    const product = cols[productIdx] ?? ''
    const rawIngredients = cols[ingredientIdx] ?? ''
    if (!product || !rawIngredients) {
      skippedRows += 1
      continue
    }

    const parts = rawIngredients
      .split(/[+/]/)
      .map((p) => p.trim())
      .filter(Boolean)

    if (parts.length === 1) {
      const id = toDrugIdSlug(parts[0])
      const existing = drugMap.get(id)
      if (existing) {
        if (!existing.synonyms.includes(product)) existing.synonyms.push(product)
      } else {
        drugMap.set(id, {
          id,
          inn: parts[0],
          atcCodes: [],
          synonyms: [product],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'isp_cens' },
        })
      }
      continue
    }

    const componentDrugIds = Array.from(new Set(parts.map((p) => toDrugIdSlug(p))))
    combinations.push({
      id: toDrugIdSlug(product),
      displayName: product,
      synonyms: [product],
      componentDrugIds,
      provenance: { source: 'isp_cens' },
    })
  }

  return {
    drugs: Array.from(drugMap.values()),
    combinations,
    skippedRows,
  }
}
```

```ts
// app/src/domain/pharma/index.ts
export type {
  AlertCategory,
  AlertSeverity,
  AmbiguousResolution,
  AtcDuplicationException,
  AtcDuplicationGroup,
  CatalogStore,
  ClinicalAlert,
  CombinationProduct,
  ConditionRiskRule,
  ConditionTrigger,
  CypEnzyme,
  CypRole,
  CypRoleType,
  DrugEntry,
  DrugIndication,
  DrugPairRule,
  EvaluationReport,
  HttpFetcher,
  HttpResponseLike,
  IngestResult,
  IngestStatus,
  KnowledgeCatalog,
  KnowledgeSource,
  PatientContext,
  PatientMedicationInput,
  Provenance,
  RawMedicationInput,
  ResolutionResult,
  ResolvedMedicationItem,
  RuleTarget,
  StartRule,
} from './types'

export {
  createCatalogIndex,
  matchesRuleTarget,
  mergeCatalogWithIngested,
  normalizePharmaText,
  stripTrailingDosageText,
  type CatalogIndex,
} from './catalog'

export { resolveMedications } from './resolver'
export { evaluatePatientRegimen } from './engine'
export { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
export {
  createInMemoryCatalogStore,
  createOnlineIngestor,
  parseIspChileCsv,
  type OnlineIngestor,
  type OnlineIngestorOptions,
} from './ingestor'
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix app test -- src/domain/pharma/ingestor.test.ts`
Expected: PASS (3 tests passed)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/ingestor.ts app/src/domain/pharma/ingestor.test.ts app/src/domain/pharma/index.ts
git commit -m "feat(pharma): add online ingestor (RxNorm/RxClass, CIMA, openFDA, ISP CSV) and public facade"
```

---

### Task 6: Verificación Integral del Módulo, Linter y Build TypeScript

**Files:**
- Verify: `app/src/domain/pharma/*.ts` (sin modificar archivos fuera de `app/src/domain/pharma/`)

**Interfaces:**
- Consumes: suite completa de `app/` (`vitest`, `oxlint`, `tsc -b && vite build`).
- Produces: confirmación de 0 errores de tipos (`erasableSyntaxOnly`, `verbatimModuleSyntax`), 0 advertencias de linter y todos los tests unitarios pasando.

- [ ] **Step 1: Run all pharma unit tests**

Run: `npm --prefix app test -- src/domain/pharma`
Expected: PASS across `catalog.test.ts`, `resolver.test.ts`, `engine.test.ts`, and `ingestor.test.ts` (12 tests passed).

- [ ] **Step 2: Run full project test suite, linter, and TypeScript/Vite build**

Run: `npm --prefix app test`
Expected: PASS across the entire suite without regressions.

Run: `npm --prefix app run lint`
Expected: PASS with 0 errors.

Run: `npm --prefix app run build`
Expected: PASS (`tsc -b && vite build` exits 0).
