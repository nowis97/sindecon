# Motor de Polifarmacia v5 y Simulador Contrafactual de Desprescripción Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extender la evaluación clínica de polifarmacia de SINDECON con ACB por clase ATC sobre ~3.492 fármacos, cargas acumulativas FRIDs/caídas y serotoninérgica, detección de cascadas multi-fármaco (`Triple Whammy`, etc.), separación `SABA` vs `LABA`, desglose `pautados vs SOS` y un simulador/priorizador contrafactual Top 3 con pautas de *tapering* en la UI.

**Architecture:** Un módulo declarativo puro (`packs/polypharmacyProfiles.ts` + `polypharmacy.ts`) deriva ACB efectivo, riesgo sedante/caídas (FRIDs), carga serotoninérgica y guías de *tapering* por `drugId` + prefijo WHO ATC sin alterar las 3.492 tuplas de `extendedCatalog.ts` ni Dexie v7. `engine.ts` y `packs/rules.ts` incorporan `MultiDrugPatternRule`, excepción `SABA + LABA` en `R03AC` y conteo `scheduledIngredientCount` vs `prnOnlyIngredientCount`. `deprescribing.ts` re-evalua `evaluatePatientRegimen` en memoria (< 1 ms) para producir simulación exacta, ranking Top 3 protegido contra omisiones `START` y plan copiable libre de PII que consumen `PharmaReportPanel.tsx` y `PharmaCheckModal.tsx`.

**Tech Stack:** TypeScript `~6.0.2` (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`), React `^19.2.8`, Vitest `^4.1.11`, Playwright `^1.62.1`, oxlint `^1.75.0`.

**Spec:** [docs/superpowers/specs/2026-12-13-polypharmacy-v5-design.md](../specs/2026-12-13-polypharmacy-v5-design.md)

## Global Constraints

- **Strict TypeScript (`app/tsconfig.app.json`):** `erasableSyntaxOnly: true`, `verbatimModuleSyntax: true` (`import type` obligatorio), `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Aislamiento del dominio:** ningún archivo bajo `app/src/domain/pharma/` puede importar `react`, `dexie`, `components/`, `db/`, `hooks/` ni APIs del DOM.
- **Sin nuevas dependencias npm y sin cambios de esquema/catálogo masivo:** no modificar `package.json`, `package-lock.json`, el esquema de IndexedDB (`Dexie v7`) ni el formato tabular de `app/src/domain/pharma/packs/extendedCatalog.ts`.
- **Cero red y cero PII:** toda evaluación, detección de cascadas, ranking y simulación operan 100 % offline en memoria sin llamadas de red ni identificadores personales del paciente.
- **Comandos:** ejecutar siempre desde `app/` (`Set-Location app; npx vitest run ...`, `npm test`, `npm run lint`, `npm run build`).

---

### Task 1: Contratos v5 (`types.ts`) y perfiles ATC declarativos (`polypharmacyProfiles.ts`, `polypharmacy.ts`)

**Files:**
- Modify: `app/src/domain/pharma/types.ts:136-230`
- Create: `app/src/domain/pharma/packs/polypharmacyProfiles.ts`
- Create: `app/src/domain/pharma/polypharmacy.ts`
- Test: `app/src/domain/pharma/polypharmacy.test.ts`

**Interfaces:**
- Produces in `app/src/domain/pharma/types.ts`:
  - `export interface MultiDrugPatternRule` (`id`, `requiredTargets: Array<{ target: RuleTarget; excludeTarget?: RuleTarget; minEffectiveAcb?: 1 | 2 | 3 }>`, `excludeIfConditionPresent?`, `requireConditionPresent?`, `category: 'condition_risk' | 'polypharmacy_criteria' | 'ddi'`, `severity`, `title`, `clinicalRisk`, `recommendedAction`, `source`)
  - `AtcDuplicationException.allowedSubgroupPairs?: Array<[string, string]>`
  - `KnowledgeCatalog.multiDrugRules?: MultiDrugPatternRule[]`
  - `AlertCategory` incluye `'fall_risk_burden' | 'serotonergic_burden'`
  - `EvaluationReport['polypharmacySummary']` incluye `scheduledIngredientCount: number`, `prnOnlyIngredientCount: number`, `sedativeFallScore: number`, `serotonergicCount: number`
- Produces in `app/src/domain/pharma/polypharmacy.ts`:
  - `export interface EffectiveAcbResult { score: 0 | 1 | 2 | 3; inferredFromAtc: boolean }`
  - `export interface WithdrawalProfile { mode: 'taper' | 'direct'; taperingNote?: string; monitoringNote?: string }`
  - `export function resolveEffectiveAcbScore(drug: DrugEntry): EffectiveAcbResult`
  - `export function resolveSedativeFallWeight(drug: DrugEntry): 0 | 1 | 2`
  - `export function evaluateSedativeFallBurden(systemicDrugs: readonly DrugEntry[], ageYears?: number, conditionSet?: ReadonlySet<string>): { score: number; alert: ClinicalAlert | null }`
  - `export function evaluateSerotonergicBurden(systemicDrugs: readonly DrugEntry[], alreadyFlaggedPairKeys?: ReadonlySet<string>): { count: number; alert: ClinicalAlert | null }`
  - `export function resolveWithdrawalProfile(drug: DrugEntry): WithdrawalProfile`

- [ ] **Step 1: Escribir pruebas unitarias de perfiles ATC y cargas acumulativas (`app/src/domain/pharma/polypharmacy.test.ts`)**

```ts
import { describe, expect, it } from 'vitest'
import { createCatalogIndex } from './catalog'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import {
  evaluateSedativeFallBurden,
  evaluateSerotonergicBurden,
  resolveEffectiveAcbScore,
  resolveWithdrawalProfile,
} from './polypharmacy'
import type { DrugEntry } from './types'

function makeExtendedStub(id: string, inn: string, atcCodes: string[]): DrugEntry {
  return {
    id,
    inn,
    atcCodes,
    synonyms: [],
    cypRoles: [],
    acbScore: 0,
    indications: [],
    coverage: { hasStructuredIndications: false, hasCypProfile: false },
    provenance: { source: 'external_pack' },
  }
}

describe('polypharmacy profiles & cumulative burdens', () => {
  it('infiere puntaje ACB efectivo por clase WHO ATC para fármacos del catálogo extendido', () => {
    const extIndex = createCatalogIndex({
      version: 'test-ext',
      drugs: EXTENDED_PHARMA_DRUGS,
      combinations: [],
      pairRules: [],
      conditionRules: [],
      startRules: [],
      duplicationGroups: [],
      duplicationExceptions: [],
    })

    const hydroxyzine = extIndex.drugsById.get('hidroxizina') ?? makeExtendedStub('hidroxizina', 'Hidroxizina', ['N05BB01'])
    expect(resolveEffectiveAcbScore(hydroxyzine)).toEqual({ score: 3, inferredFromAtc: true })

    const mirabegron = makeExtendedStub('mirabegron', 'Mirabegrón', ['G04BD12'])
    expect(resolveEffectiveAcbScore(mirabegron)).toEqual({ score: 0, inferredFromAtc: false })

    const coreHigher = { ...makeExtendedStub('clozapina', 'Clozapina', ['N05AH02']), acbScore: 3 as const }
    expect(resolveEffectiveAcbScore(coreHigher)).toEqual({ score: 3, inferredFromAtc: false })
  })

  it('calcula carga sedante / riesgo de caídas FRIDs según edad y umbral', () => {
    const zolpidem = makeExtendedStub('zolpidem', 'Zolpidem', ['N05CF02'])
    const tramadol = makeExtendedStub('tramadol', 'Tramadol', ['N02AX02'])

    const younger = evaluateSedativeFallBurden([zolpidem, tramadol], 45, new Set())
    expect(younger.score).toBe(3)
    expect(younger.alert?.category).toBe('fall_risk_burden')
    expect(younger.alert?.severity).toBe('high')

    const bzdOnly = evaluateSedativeFallBurden([zolpidem], 74, new Set())
    expect(bzdOnly.score).toBe(2)
    expect(bzdOnly.alert?.severity).toBe('high')

    const low = evaluateSedativeFallBurden([tramadol], 74, new Set())
    expect(low.score).toBe(1)
    expect(low.alert).toBeNull()
  })

  it('evalúa carga serotoninérgica acumulada y distingue IMAO / 3+ agentes', () => {
    const sertralina = makeExtendedStub('sertralina', 'Sertralina', ['N06AB06'])
    const tramadol = makeExtendedStub('tramadol', 'Tramadol', ['N02AX02'])
    const trazodona = makeExtendedStub('trazodona', 'Trazodona', ['N06AX05'])
    const linezolid = makeExtendedStub('linezolid', 'Linezolid', ['J01XX08'])

    const dual = evaluateSerotonergicBurden([sertralina, tramadol])
    expect(dual.count).toBe(2)
    expect(dual.alert?.category).toBe('serotonergic_burden')
    expect(dual.alert?.severity).toBe('high')

    const triple = evaluateSerotonergicBurden([sertralina, tramadol, trazodona])
    expect(triple.count).toBe(3)
    expect(triple.alert?.severity).toBe('critical')

    const maoi = evaluateSerotonergicBurden([sertralina, linezolid])
    expect(maoi.alert?.severity).toBe('critical')
  })

  it('entrega perfil de descenso gradual (tapering) para BZD/IBP/ISRS y retiro directo para estatinas', () => {
    const diazepam = makeExtendedStub('diazepam', 'Diazepam', ['N05BA01'])
    const omeprazol = makeExtendedStub('omeprazol', 'Omeprazol', ['A02BC01'])
    const atorvastatina = makeExtendedStub('atorvastatina', 'Atorvastatina', ['C10AA05'])

    const bzd = resolveWithdrawalProfile(diazepam)
    expect(bzd.mode).toBe('taper')
    expect(bzd.taperingNote).toMatch(/25 %|gradual/i)

    expect(resolveWithdrawalProfile(omeprazol).mode).toBe('taper')
    expect(resolveWithdrawalProfile(atorvastatina).mode).toBe('direct')
  })
})
```

- [ ] **Step 2: Ejecutar prueba fallida**

Run: `Set-Location app; npx vitest run src/domain/pharma/polypharmacy.test.ts`
Expected: FAIL because `./polypharmacy` does not exist yet.

- [ ] **Step 3: Actualizar `app/src/domain/pharma/types.ts` y crear `packs/polypharmacyProfiles.ts` y `polypharmacy.ts`**

En `app/src/domain/pharma/types.ts`:
- Añadir `allowedSubgroupPairs?: Array<[string, string]>` en `AtcDuplicationException`.
- Añadir `MultiDrugPatternRule` y campo `multiDrugRules?: MultiDrugPatternRule[]` en `KnowledgeCatalog`.
- Extender `AlertCategory` con `'fall_risk_burden' | 'serotonergic_burden'`.
- Extender `EvaluationReport['polypharmacySummary']` con `scheduledIngredientCount: number`, `prnOnlyIngredientCount: number`, `sedativeFallScore: number`, `serotonergicCount: number`.

En `app/src/domain/pharma/packs/polypharmacyProfiles.ts`:
- Definir tablas readonly:
  - `ATC_ACB_RULES: ReadonlyArray<{ atcPrefix: string; excludePrefixes?: readonly string[]; score: 1 | 2 | 3 }>` (siguiendo exactamente la sección 2.2 de la spec: `G04BD` excluyendo `G04BD12`, `N05AA`, `N05BB`, `N06AA`, `R06AA`, `R06AB`, `R06AX02`, `A03BA`, `N04AA/AB/AC`, `M03BA/BB`, `M03BX08` -> 2, `N03AF01` -> 2, `N05AH02/03` -> 2, `A03AA04/AB` -> 2, y `N05BA`, `N02A`, `N05AL01`, `N05AX08`, `C03CA01`, `C01AA05`, `A07DA03`, `R06AE07`, `R06AX13`, `H02AB` -> 1).
  - `SEDATIVE_FALL_WEIGHT_RULES: ReadonlyArray<{ atcPrefix: string; excludePrefixes?: readonly string[]; weight: 1 | 2 }>` (Peso 2: `N05BA`, `N05CD`, `N05CF`, `N06AA`, `N05A` excl. `N05AN`, `M03B`, `R06AA`, `R06AB`, `N05BB`; Peso 1: `N02A`, `N06AB`, `N06AX`, `N03AX12`, `N03AX16`, `N03AA`, `N03AE`).
  - `SEROTONERGIC_CLASS_RULES` (`maoi_high`, `sri_primary`, `serotonergic_adjunct`).
  - `WITHDRAWAL_TAPERING_PROFILES: ReadonlyArray<{ atcPrefix: string; taperingNote: string; monitoringNote: string }>`.

En `app/src/domain/pharma/polypharmacy.ts`:
- Implementar `resolveEffectiveAcbScore`, `resolveSedativeFallWeight`, `evaluateSedativeFallBurden`, `evaluateSerotonergicBurden`, `resolveWithdrawalProfile` con `import type` estricto y matching por prefijo más largo / excluyente.
- Actualizar cualquier constructor sintético de `EvaluationReport` en tests existentes si TypeScript reporta campos requeridos faltantes (`npx tsc --noEmit` tras el cambio).

- [ ] **Step 4: Verificar compilación estricta y pasar pruebas**

Run: `Set-Location app; npx tsc -b --noEmit; npx vitest run src/domain/pharma/polypharmacy.test.ts`
Expected: 0 errores TS y 4 tests PASS en `polypharmacy.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/types.ts app/src/domain/pharma/packs/polypharmacyProfiles.ts app/src/domain/pharma/polypharmacy.ts app/src/domain/pharma/polypharmacy.test.ts
git commit -m "feat(pharma): add v5 polypharmacy contracts, ATC burden profiles, and tapering rules"
```

---

### Task 2: Motor v5 — `SABA vs LABA`, cascadas multi-fármaco, cargas acumulativas y conteo pautado/SOS

**Files:**
- Modify: `app/src/domain/pharma/packs/rules.ts:1215-1260`
- Modify: `app/src/domain/pharma/corePack.ts:50-80`
- Modify: `app/src/domain/pharma/engine.ts:45-64, 425-560, 715-737`
- Modify: `app/src/domain/pharma/coverage.ts:160-189`
- Modify: `app/src/domain/pharma/index.ts:1-100`
- Modify: `app/src/domain/pharma/corePack.test.ts`
- Modify: `app/src/domain/pharma/coverage.test.ts`
- Modify: `app/src/domain/pharma/polypharmacy.test.ts`

**Interfaces:**
- Consumes from Task 1: `MultiDrugPatternRule`, `AtcDuplicationException.allowedSubgroupPairs`, `resolveEffectiveAcbScore`, `evaluateSedativeFallBurden`, `evaluateSerotonergicBurden`, `resolveWithdrawalProfile`.
- Produces in `app/src/domain/pharma/packs/rules.ts` & `corePack.ts`:
  - `CORE_DUPLICATION_GROUPS`: reemplaza `'laba-inhaled'` (`['R03AC']`) por `'saba-inhaled'` y `'laba-inhaled'` con códigos de 5.º nivel.
  - `CORE_DUPLICATION_EXCEPTIONS`: excepción `r03ac-saba-plus-laba` con `allowedSubgroupPairs`.
  - `export const CORE_MULTI_DRUG_RULES: MultiDrugPatternRule[]` con las 5 cascadas (`cascade-triple-whammy`, `cascade-dopamine-antagonist-antiparkinsonian`, `cascade-dhp-ccb-loop-diuretic`, `cascade-anticholinergic-cholinesterase`, `cascade-diuretic-antigout`).
- Produces in `app/src/domain/pharma/coverage.ts` & `index.ts`:
  - `DeprescribingSummary`: `{ isPolypharmacy, duplicateCount, beersStoppCount, acbTotalScore, sedativeFallScore, serotonergicCount, hasOpportunities }`
  - `index.ts` re-exporta `MultiDrugPatternRule`, `WithdrawalProfile`, `EffectiveAcbResult`, `resolveEffectiveAcbScore`, `evaluateSedativeFallBurden`, `evaluateSerotonergicBurden`, `resolveWithdrawalProfile`.

- [ ] **Step 1: Escribir pruebas en `polypharmacy.test.ts` cubriendo `evaluatePatientRegimen` completo**

Agregar en `app/src/domain/pharma/polypharmacy.test.ts` pruebas de integración sobre `createCoreCatalogIndex()` + `EXTENDED_PHARMA_DRUGS` (`mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS)`):
1. `Salbutamol` (`R03AC02`) + `Salmeterol` (`R03AC12`) **no** dispara alerta `atc_duplication`, mientras `Salmeterol + Formoterol` sí dispara `laba-inhaled` y `Salbutamol + Terbutalina` sí dispara `saba-inhaled`.
2. *Triple Whammy*: `enalapril + furosemida + ibuprofeno` dispara `cascade-triple-whammy` (`critical`, `ddi`).
3. Cascadas: `metoclopramida + levodopa`, `amlodipino + furosemida` (con alerta sin `heart_failure` y suprimida cuando `conditions: ['heart_failure']`), `oxibutinina` (ACB 3) + `donepezilo` -> `cascade-anticholinergic-cholinesterase`.
4. Desglose Pautado vs SOS: 2 fármacos pautados (`isPrn: false`) + 3 solo `isPrn: true` -> `activeIngredientCount: 5`, `scheduledIngredientCount: 2`, `prnOnlyIngredientCount: 3`, `isPolypharmacy: true`.
5. Cargas FRIDs y Serotoninérgica integradas en `evaluatePatientRegimen` y reflejadas en `summarizeDeprescribing`.

- [ ] **Step 2: Ejecutar prueba fallida**

Run: `Set-Location app; npx vitest run src/domain/pharma/polypharmacy.test.ts`
Expected: FAIL because `CORE_MULTI_DRUG_RULES`, `SABA`/`LABA` split, and extended `polypharmacySummary` are not wired yet.

- [ ] **Step 3: Implementar cambios en `rules.ts`, `corePack.ts`, `engine.ts`, `coverage.ts`, `index.ts` y ajustar tests afectados**

- En `rules.ts`:
  - Dividir `laba-inhaled` en `saba-inhaled` (`['R03AC02', 'R03AC03', 'R03AC04', 'R03AC05', 'R03AC06', 'R03AC07', 'R03AC08', 'R03AC09', 'R03AC10', 'R03AC11', 'R03AC15', 'R03AC16', 'R03AC17']`) y `laba-inhaled` (`['R03AC12', 'R03AC13', 'R03AC14', 'R03AC18', 'R03AC19', 'R03AC20']`).
  - Añadir excepción `r03ac-saba-plus-laba` (`atcPrefix: 'R03AC'`, `allowedSubgroupPairs: [['R03AC02,R03AC03,R03AC04,R03AC05,R03AC06,R03AC07,R03AC08,R03AC09,R03AC10,R03AC11,R03AC15,R03AC16,R03AC17', 'R03AC12,R03AC13,R03AC14,R03AC18,R03AC19,R03AC20']]`) verificando en `isAtcExceptionSatisfied` que cada grupo de prefijos del par esté cubierto sin tener >=2 miembros en el mismo subgrupo.
  - Exportar `CORE_MULTI_DRUG_RULES` con las 5 reglas de cascada (`cascade-triple-whammy`, `cascade-dopamine-antagonist-antiparkinsonian`, `cascade-dhp-ccb-loop-diuretic`, `cascade-anticholinergic-cholinesterase`, `cascade-diuretic-antigout`), usando `{ target: { atcPrefix: '' }, minEffectiveAcb: 2 }` o prefijos anticolinérgicos + `minEffectiveAcb: 2` en `cascade-anticholinergic-cholinesterase`.
- En `engine.ts`:
  - Calcular `scheduledIngredientCount` y `prnOnlyIngredientCount` desde `inputsByDrugId`:
    `let scheduledIngredientCount = 0; let prnOnlyIngredientCount = 0;`
    por cada `entries` de `inputsByDrugId.values()`: si `entries.some((e) => !e.isPrn)` incrementa `scheduledIngredientCount`, else incrementa `prnOnlyIngredientCount`.
  - En sección 2b (`drugsByLevel4`), usar `members` en `isAtcExceptionSatisfied(ex, members, conditionSet)` para soportar `allowedSubgroupPairs` (solo exenta si los miembros se reparten sin duplicar la misma subclase, p. ej. 1 SABA + 1 LABA).
  - Calcular `acbTotalScore` usando `resolveEffectiveAcbScore(drug)` sobre `systemicDrugs` (manteniendo nota si `inferredFromAtc` fue usado).
  - Ejecutar `evaluateSedativeFallBurden(systemicDrugs, patient.clinicalFlags.ageYears, conditionSet)` y `evaluateSerotonergicBurden(systemicDrugs, explicitAlertPairs)`.
  - Evaluar `catalogIndex.catalog.multiDrugRules ?? []` mediante backtracking exacto sobre `systemicDrugs` asignando fármacos distintos a cada slot (`target` + `excludeTarget` + `minEffectiveAcb`).
- En `coverage.ts`:
  - Añadir `sedativeFallScore` y `serotonergicCount` a `DeprescribingSummary`; `hasOpportunities` se activa también cuando `sedativeFallScore >= 2` o exista alerta `serotonergic_burden`.
- Revisar `corePack.test.ts` y `coverage.test.ts` (por si alguna aserción espera exactamente `4` propiedades en `polypharmacySummary` o el `label` anterior de `'laba-inhaled'`) y actualizar solo lo necesario conservando las garantías originales.

- [ ] **Step 4: Verificar toda la suite `domain/pharma` + TypeScript**

Run: `Set-Location app; npx tsc -b --noEmit; npx vitest run src/domain/pharma`
Expected: Todos los archivos bajo `src/domain/pharma/` PASS, 0 errores TS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/
git commit -m "feat(pharma): integrate SABA/LABA split, cascades, FRIDs/serotonergic loads, and PRN split"
```

---

### Task 3: Simulador contrafactual, Priorizador Top 3 y Plan Clínico (`deprescribing.ts`, `input.ts`, `index.ts`)

**Files:**
- Create: `app/src/domain/pharma/deprescribing.ts`
- Modify: `app/src/domain/pharma/input.ts:340-430`
- Modify: `app/src/domain/pharma/index.ts`
- Create: `app/src/domain/pharma/deprescribing.test.ts`
- Modify: `app/src/domain/pharma/input.test.ts`

**Interfaces:**
- Consumes from Tasks 1–2: `evaluatePatientRegimen`, `resolveWithdrawalProfile`, `WithdrawalProfile`, `summarizeDeprescribing`, `EvaluationReport`, `PatientContext`, `CatalogIndex`.
- Produces in `app/src/domain/pharma/deprescribing.ts` (re-exportado en `index.ts`):
  - `export interface DeprescribingSimulation`
  - `export interface DeprescribingCandidate`
  - `export function simulateDeprescribingImpact(patient: PatientContext, catalogIndex: CatalogIndex, excludedDrugIds: readonly string[], baseReport?: EvaluationReport): DeprescribingSimulation`
  - `export function rankDeprescribingCandidates(patient: PatientContext, catalogIndex: CatalogIndex, baseReport: EvaluationReport): DeprescribingCandidate[]`
  - `export function formatDeprescribingPlan(parts: { excludedDrugIds: readonly string[]; simulation: DeprescribingSimulation; catalogIndex: CatalogIndex }): string`

- [ ] **Step 1: Escribir pruebas unitarias en `app/src/domain/pharma/deprescribing.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import { createCoreCatalogIndex } from './corePack'
import {
  formatDeprescribingPlan,
  rankDeprescribingCandidates,
  simulateDeprescribingImpact,
} from './deprescribing'
import { evaluatePatientRegimen } from './engine'
import type { PatientContext } from './types'

describe('deprescribing simulator & candidate ranking', () => {
  const index = createCoreCatalogIndex()

  it('simula retiro de AINE en Triple Whammy y mide deltas exactos de alertas críticas', () => {
    const patient: PatientContext = {
      medications: [
        { drugId: 'enalapril' },
        { drugId: 'furosemida' },
        { drugId: 'ibuprofeno' },
        { drugId: 'diazepam' },
      ],
      conditions: ['hypertension'],
      clinicalFlags: { ageYears: 76, eGfr: 55 },
    }
    const base = evaluatePatientRegimen(patient, index)
    const sim = simulateDeprescribingImpact(patient, index, ['ibuprofeno'], base)

    expect(sim.deltas.criticalHighAlerts).toBeLessThan(0)
    expect(sim.deltas.activeIngredients).toBe(-1)
    expect(sim.resolvedAlerts.some((a) => a.id === 'cascade-triple-whammy')).toBe(true)
    expect(sim.newlyTriggeredStartRules).toHaveLength(0)

    const plan = formatDeprescribingPlan({
      excludedDrugIds: ['ibuprofeno', 'diazepam'],
      simulation: simulateDeprescribingImpact(patient, index, ['ibuprofeno', 'diazepam'], base),
      catalogIndex: index,
    })
    expect(plan).toContain('Ibuprofeno')
    expect(plan).toContain('Diazepam')
    expect(plan).toMatch(/Descenso gradual/i)
    expect(plan).not.toMatch(/RUT|DNI|nombre paciente/i)
  })

  it('rankDeprescribingCandidates entrega Top 3 protegiendo terapias con omisión START', () => {
    const patient: PatientContext = {
      medications: [
        { drugId: 'enalapril' },
        { drugId: 'furosemida' },
        { drugId: 'ibuprofeno' },
        { drugId: 'diazepam' },
        { drugId: 'amitriptilina' },
      ],
      conditions: ['heart_failure'],
      clinicalFlags: { ageYears: 78, eGfr: 50 },
    }
    const base = evaluatePatientRegimen(patient, index)
    const top = rankDeprescribingCandidates(patient, index, base)

    expect(top.length).toBeGreaterThan(0)
    expect(top.length).toBeLessThanOrEqual(3)
    const topIds = top.map((c) => c.drugId)
    expect(topIds).not.toContain('enalapril') // protege START en insuficiencia cardiaca
    expect(top.some((c) => c.drugId === 'ibuprofeno' || c.drugId === 'diazepam' || c.drugId === 'amitriptilina')).toBe(true)
  })
})
```

- [ ] **Step 2: Ejecutar prueba fallida**

Run: `Set-Location app; npx vitest run src/domain/pharma/deprescribing.test.ts`
Expected: FAIL because `./deprescribing` does not exist yet.

- [ ] **Step 3: Implementar `deprescribing.ts`, actualizar `formatClinicalSummary` en `input.ts` y exportar en `index.ts`**

- Implementar en `deprescribing.ts`:
  - `simulateDeprescribingImpact`: filtra `excludedDrugIds`, corre `evaluatePatientRegimen`, computa `resolvedAlerts` (`baseReport.alerts` cuyo clave `${id}::${involved.sort()}` ya no está en `simulatedReport`), `newlyTriggeredAlerts`, `newlyTriggeredStartRules`, y `deltas`.
  - `rankDeprescribingCandidates`: itera `uniqueDrugIds`, simula retiro 1 a 1, calcula puntaje ponderado (`critical*40 + high*25 + moderate*12 + info*4 + dup*18 + acb*6 + fall*5 + sero*8`, +10 si está en `drugsWithoutDocumentedIndication`, -60 si agrega entradas a `newlyTriggeredStartRules` o quita el último fármaco en `coveredDrugs` para una condición activa), ordena descendente filtrando `score > 0`, retorna Top 3 con razones legibles en español (`"Elimina alerta crítica/alta..."`, `"Reduce ACB en N pts"`, etc.) y `resolveWithdrawalProfile(drug)`.
  - `formatDeprescribingPlan`: emite texto estructurado anónimo (`Plan de desprescripción sugerido (sesión anónima)`), detalle por fármaco (`Retiro directo` vs `Descenso gradual` + `taperingNote` + `monitoringNote`), advertencia `START` si aplica, e impacto neto *Antes → Después*.
- En `input.ts`:
  - En `formatClinicalSummary`, mostrar `(X pautados · Y SOS)` si `prnOnlyIngredientCount > 0`, e incluir `FRIDs/Caídas N` y `Serotonina N` dentro del resumen de desprescripción si aplica.

- [ ] **Step 4: Verificar pruebas de dominio y exportaciones**

Run: `Set-Location app; npx tsc -b --noEmit; npx vitest run src/domain/pharma/deprescribing.test.ts src/domain/pharma/input.test.ts`
Expected: PASS en todos los tests, 0 errores TS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/deprescribing.ts app/src/domain/pharma/deprescribing.test.ts app/src/domain/pharma/input.ts app/src/domain/pharma/input.test.ts app/src/domain/pharma/index.ts
git commit -m "feat(pharma): add counterfactual deprescribing simulator, Top 3 ranker, and plan formatter"
```

---

### Task 4: Interfaz interactiva de desprescripción y simulación (`PharmaReportPanel.tsx`, `PharmaCheckModal.tsx`, `PharmaCheckModal.test.ts`)

**Files:**
- Modify: `app/src/components/pharma/PharmaReportPanel.tsx`
- Modify: `app/src/components/pharma/PharmaCheckModal.tsx`
- Modify: `app/src/components/pharma/PharmaCheckModal.test.ts`

**Interfaces:**
- Consumes from Tasks 2–3: `DeprescribingCandidate`, `DeprescribingSimulation`, `rankDeprescribingCandidates`, `simulateDeprescribingImpact`, `formatDeprescribingPlan`.
- Produces in `PharmaReportPanel.tsx`:
  - Props adicionales opcionales en `PharmaReportPanelProps` (para no romper renders simples en tests):
    - `deprescribingCandidates?: readonly DeprescribingCandidate[]`
    - `simulatedDropDrugIds?: readonly string[]`
    - `simulation?: DeprescribingSimulation | null`
    - `onToggleSimulateDrop?: (drugId: string) => void`
    - `onResetSimulation?: () => void`
    - `onApplySimulation?: () => void`
    - `onCopyDeprescribingPlan?: () => void`
    - `deprescribingPlanCopied?: boolean`
  - Elementos con `data-testid` estables:
    - `pharma-deprescribing-summary` (actualizado con Top 3 candidatos + `pharma-simulate-toggle-<drugId>`)
    - `pharma-simulation-banner`
    - `pharma-copy-deprescribing-plan`
    - `pharma-apply-simulation`
    - `pharma-reset-simulation`

- [ ] **Step 1: Escribir pruebas SSR en `app/src/components/pharma/PharmaCheckModal.test.ts`**

Añadir pruebas usando `renderToStaticMarkup(<PharmaReportPanel ... />)`:
1. Renderiza desglose `2 pautados · 1 SOS` y pills `Caídas/FRIDs` y `Serotonina` cuando superan umbral.
2. Renderiza tarjeta `pharma-deprescribing-summary` con Top 3 candidatos, badge `Descenso gradual` / `Retiro directo` y botones `pharma-simulate-toggle-<drugId>`.
3. Cuando `simulatedDropDrugIds` y `simulation` están activos, renderiza `pharma-simulation-banner` con métricas *Antes → Después*, nota de *tapering*, advertencia `START` cuando `newlyTriggeredStartRules.length > 0`, y botones `pharma-copy-deprescribing-plan`, `pharma-apply-simulation` y `pharma-reset-simulation`.

- [ ] **Step 2: Ejecutar prueba fallida**

Run: `Set-Location app; npx vitest run src/components/pharma/PharmaCheckModal.test.ts`
Expected: FAIL because new UI elements and props are not implemented yet.

- [ ] **Step 3: Implementar en `PharmaReportPanel.tsx` y `PharmaCheckModal.tsx`**

- En `PharmaReportPanel.tsx`:
  - Renderizar subetiqueta `X pautados · Y SOS` en pill de ingredientes activos si `prnOnlyIngredientCount > 0`.
  - Renderizar pills `Caídas/FRIDs {sedativeFallScore}` (cuando `sedativeFallScore >= 2`) y `Serotonina {serotonergicCount}` (cuando hay alerta `serotonergic_burden`).
  - Dentro de `pharma-deprescribing-summary`, renderizar hasta 3 candidatos de `deprescribingCandidates` con título (`inn`), badge `Descenso gradual` o `Retiro directo`, delta compacto y botón toggle `Simular retiro` / `En simulación` (`data-testid="pharma-simulate-toggle-${c.drugId}"`).
  - Cuando `simulation` y `simulatedDropDrugIds.length > 0`, renderizar `data-testid="pharma-simulation-banner"` mostrando resumen *Antes → Después* (`Alertas`, `Críticas/Altas`, `ACB`, `Caídas/FRIDs`), pautas de *tapering* de fármacos simulados que requieran descenso gradual, alerta si `simulation.newlyTriggeredStartRules.length > 0`, y acciones **`Copiar plan`**, **`Aplicar al esquema`** y **`Restaurar`**.
- En `PharmaCheckModal.tsx`:
  - Estado `const [simulatedDropDrugIds, setSimulatedDropDrugIds] = useState<string[]>([])` + `deprescribingPlanCopied` con cleanup en timer.
  - Derivar `deprescribingCandidates` (`rankDeprescribingCandidates`) y `simulation` (`simulateDeprescribingImpact`) vía `useMemo` solo cuando `report` exista.
  - Sincronizar/resetear `simulatedDropDrugIds` si cambian `resolvedDrugIds` base (manteniendo solo IDs presentes en `resolvedDrugIds`), condiciones o flags, y resetear en `handleClearSession` / al aplicar simulación.
  - Handler `handleApplySimulation`: elimina de `rawInputs` cualquier entrada resuelta a alguno de `simulatedDropDrugIds` (reutilizando `removeResolvedInput` o helper compartido en `input.ts` para combinaciones/individuales limpiamente) y vacía `simulatedDropDrugIds`.
  - Handler `handleCopyDeprescribingPlan`: escribe `formatDeprescribingPlan(...)` en `navigator.clipboard`.

- [ ] **Step 4: Verificar compilación y pruebas de UI + `oxlint`**

Run: `Set-Location app; npx tsc -b --noEmit; npx vitest run src/components/pharma/PharmaCheckModal.test.ts; npx oxlint src/domain/pharma src/components/pharma`
Expected: PASS, 0 warnings y 0 errors en `pharma`.

- [ ] **Step 5: Commit**

```bash
git add app/src/components/pharma/PharmaReportPanel.tsx app/src/components/pharma/PharmaCheckModal.tsx app/src/components/pharma/PharmaCheckModal.test.ts
git commit -m "feat(pharma): add interactive deprescribing Top 3, simulation banner, and plan copy in UI"
```

---

### Task 5: Playwright E2E de polifarmacia v5 y verificación completa

**Files:**
- Modify: `app/e2e/pharma-check.spec.ts`

**Interfaces:**
- Verifies end-to-end flows created in Tasks 1–4 (`pharma-deprescribing-summary`, `pharma-simulate-toggle-*`, `pharma-simulation-banner`, `pharma-apply-simulation`, ausencia de falsa duplicidad `Salbutamol + Salmeterol`).

- [ ] **Step 1: Agregar Test 11 en `app/e2e/pharma-check.spec.ts`**

Añadir test en `app/e2e/pharma-check.spec.ts`:
1. Abrir `PharmaCheckModal`, esperar fin de carga (`pharma-catalog-loading` count `0` + `networkidle`) y activar modo offline (`context.setOffline(true)`).
2. Agregar esquema con cascada y carga sedante: `Enalapril`, `Furosemida`, `Ibuprofeno`, `Diazepam`.
3. Verificar alerta crítica `Triple Whammy` (`cascade-triple-whammy`), pill `Caídas/FRIDs`, tarjeta `pharma-deprescribing-summary` visible con al menos un botón `[data-testid^="pharma-simulate-toggle-"]`.
4. Hacer clic en `pharma-simulate-toggle-ibuprofeno` (o primer toggle candidato), verificar que aparece `pharma-simulation-banner`, que los chips reales del paciente aún conservan `Ibuprofeno` y que al pulsar `pharma-apply-simulation` el chip se retira y la alerta crítica desaparece del reporte real, con `0` peticiones de red salientes.
5. Verificar en el mismo modal o caso adicional que agregar `Salbutamol` + `Salmeterol` **no** genera duplicidad ATC en `pharma-report`.

- [ ] **Step 2: Ejecutar E2E Playwright (`app/e2e/pharma-check.spec.ts`)**

Run: `Set-Location app; npx playwright test e2e/pharma-check.spec.ts --reporter=list`
Expected: `11 passed` en Chromium.

- [ ] **Step 3: Ejecutar verificación integral de rama (`npm test`, `oxlint`, `npm run build`)**

Run: `Set-Location app; npm test; npx oxlint src/domain/pharma src/components/pharma e2e/pharma-check.spec.ts; npm run lint; npm run build`
Expected:
- Vitest: todos los archivos/tests PASS (`0` fallos).
- `oxlint`: `0 warnings and 0 errors` en archivos `pharma` / E2E; `npm run lint` con `0 errors`.
- `npm run build`: exit `0` con chunk separado `dist/assets/extendedCatalog-*.js` intacto.

- [ ] **Step 4: Commit**

```bash
git add app/e2e/pharma-check.spec.ts
git commit -m "test(e2e): verify Triple Whammy cascade, SABA/LABA separation, and interactive deprescribing simulation"
```
