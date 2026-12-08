# Enriquecimiento Clínico Core Pack v3, WHO ATC en ISP y Transparencia de Cobertura Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Elevar la cobertura clínica offline de SINDECON a `Core Pack v3` (`version: '3.0.0-core'`) curando ~55 fármacos prioritarios de psiquiatría, geriatría, cardiovascular/acenocumarol, analgesia/GI e infectología, asignar códigos WHO ATC de 5.º nivel al resto de fármacos ISP en `ispCatalog.ts`, consolidar avisos de cobertura en `engine.ts` y habilitar el botón *"Buscar ficha"* directamente sobre chips resueltos sin monografía.

**Architecture:** Todo el conocimiento curado nuevo vive bajo `app/src/domain/pharma/packs/` (`psychiatryGeriatrics.ts` nuevo + ampliaciones en `acuteInternal.ts`, `hivInfectious.ts`, `rules.ts`), separado de los sinónimos comerciales y códigos WHO ATC regenerables de `packs/ispCatalog.ts`. `coverage.ts` y `engine.ts` exponen `classifyDrugCoverage` y avisos consolidados por nivel (`'full' | 'atc_only' | 'name_only'`). `catalog.ts` preserva `referenceUrl` de CIMA/openFDA al enriquecer fichas `core`. En UI, `PharmaMedicationPicker.tsx` muestra badges `ATC`/`ISP` y disparo manual de consulta online sobre chips sin monografía.

**Tech Stack:** React `^19.2.8`, TypeScript `~6.0.2` (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`), Tailwind CSS `^4.3.5`, Vitest `^4.1.11`, Playwright `^1.62.1`, oxlint `^1.75.0`.

**Spec:** [docs/superpowers/specs/2026-12-08-pharma-v3-atc-enrichment-design.md](../specs/2026-12-08-pharma-v3-atc-enrichment-design.md)

## Global Constraints

- **Strict TypeScript (`app/tsconfig.app.json`):** `erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Aislamiento del dominio:** ningún archivo bajo `app/src/domain/pharma/` puede importar `react`, `dexie`, `components/`, `db/`, `hooks/` ni APIs del DOM.
- **Disparo manual online:** cero llamadas de red en `onChange` o montaje; toda consulta a `/api/pharma/cima`, `rxnav.nlm.nih.gov` o `api.fda.gov` exige clic explícito del clínico.
- **Licencias y privacidad:** 0 fuentes `NC`, 0 PII en sesiones o consultas externas.
- **Comandos:** ejecutar siempre dentro de `app/` (`Set-Location app; npx vitest run ...`, `npm test`, `npm run lint`, `npm run build`).

---

### Task 1: Clasificación de cobertura (`coverage.ts` + `engine.ts`) y preservación de `referenceUrl` (`catalog.ts` + `index.ts`)

**Files:**
- Modify: `app/src/domain/pharma/coverage.ts`
- Modify: `app/src/domain/pharma/engine.ts:230-252`
- Modify: `app/src/domain/pharma/catalog.ts:147-160`
- Modify: `app/src/domain/pharma/index.ts:35-60`
- Test: `app/src/domain/pharma/engine.test.ts`
- Test: `app/src/domain/pharma/catalog.test.ts`

**Interfaces:**
- Produces:
  - `export type DrugCoverageTier = 'full' | 'atc_only' | 'name_only'`
  - `export function classifyDrugCoverage(drug: DrugEntry): DrugCoverageTier` (reexportada en `index.ts`)
  - `mergeIntoExistingDrug` conserva `provenance.referenceUrl` cuando `existing.provenance.source === 'core'`.
  - `evaluatePatientRegimen` emite 1 `coverageWarning` consolidado para `'atc_only'` y `'name_only'`, y 0 para `'full'`.

- [ ] **Step 1: Escribir tests fallidos en `engine.test.ts` y `catalog.test.ts`**

En `app/src/domain/pharma/engine.test.ts`:
```ts
import { classifyDrugCoverage, evaluatePatientRegimen } from './index'

it('clasifica DrugEntry en full, atc_only y name_only y consolida coverageWarnings', () => {
  const index = buildClinicalTestCatalogIndex()
  const fullDrug = index.drugsById.get('metformina')!
  const atcOnlyDrug = index.drugsById.get('ingested-only')!
  const nameOnlyDrug: DrugEntry = {
    id: 'nominal-only',
    inn: 'Producto Nominal',
    atcCodes: [],
    synonyms: [],
    cypRoles: [],
    acbScore: 0,
    indications: [],
    coverage: { hasStructuredIndications: false, hasCypProfile: false },
    provenance: { source: 'isp_cens' },
  }

  expect(classifyDrugCoverage(fullDrug)).toBe('full')
  expect(classifyDrugCoverage(atcOnlyDrug)).toBe('atc_only')
  expect(classifyDrugCoverage(nameOnlyDrug)).toBe('name_only')

  const customIndex = createCatalogIndex({
    ...index.catalog,
    drugs: [...index.catalog.drugs, nameOnlyDrug],
  })
  const report = evaluatePatientRegimen(
    {
      conditions: [],
      clinicalFlags: {},
      medications: [{ drugId: 'metformina' }, { drugId: 'ingested-only' }, { drugId: 'nominal-only' }],
    },
    customIndex,
  )

  expect(report.coverageWarnings).toHaveLength(2)
  expect(report.coverageWarnings.find((w) => w.drugId === 'ingested-only')?.message).toContain(
    'Cobertura parcial por clase WHO ATC',
  )
  expect(report.coverageWarnings.find((w) => w.drugId === 'nominal-only')?.message).toContain(
    'Solo catálogo nominal ISP',
  )
})
```

En `app/src/domain/pharma/catalog.test.ts`:
```ts
it('preserva referenceUrl entrante al enriquecer un fármaco core sin referenceUrl previo', () => {
  const coreEntry: DrugEntry = {
    id: 'atorvastatina',
    inn: 'Atorvastatina',
    atcCodes: ['C10AA05'],
    synonyms: ['Lipitor'],
    cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
    acbScore: 0,
    indications: [{ conditionCode: 'dyslipidemia', label: 'Dislipidemia', firstLine: true }],
    coverage: { hasStructuredIndications: true, hasCypProfile: true },
    provenance: { source: 'core' },
  }
  const cimaEntry: DrugEntry = {
    ...coreEntry,
    synonyms: ['Zarator'],
    monographText: { indications: 'Hipercolesterolemia' },
    provenance: {
      source: 'cima',
      fetchedAt: '2026-12-08T12:00:00.000Z',
      referenceUrl: 'https://cima.aemps.es/cima/publico/detalle.html?nregistro=12345',
    },
  }

  const merged = mergeCatalogWithIngested(
    {
      version: 'test',
      drugs: [coreEntry],
      combinations: [],
      pairRules: [],
      conditionRules: [],
      startRules: [],
      duplicationGroups: [],
      duplicationExceptions: [],
    },
    [cimaEntry],
  )

  const updated = merged.drugs[0]
  expect(updated.provenance.source).toBe('core')
  expect(updated.provenance.referenceUrl).toBe(
    'https://cima.aemps.es/cima/publico/detalle.html?nregistro=12345',
  )
  expect(updated.monographText?.indications).toBe('Hipercolesterolemia')
})
```

- [ ] **Step 2: Verificar que los tests nuevos fallan**

Run: `Set-Location app; npx vitest run src/domain/pharma/engine.test.ts src/domain/pharma/catalog.test.ts`
Expected: FAIL (`classifyDrugCoverage` indefinida, `referenceUrl` undefined, `coverageWarnings` tiene longitud distinta).

- [ ] **Step 3: Implementar `classifyDrugCoverage`, avisos consolidados en `engine.ts` y `referenceUrl` en `catalog.ts`**

En `app/src/domain/pharma/coverage.ts`:
```ts
export type DrugCoverageTier = 'full' | 'atc_only' | 'name_only'

export function classifyDrugCoverage(drug: DrugEntry): DrugCoverageTier {
  if (drug.coverage.hasCypProfile && drug.coverage.hasStructuredIndications) {
    return 'full'
  }
  if (drug.atcCodes.length > 0) {
    return 'atc_only'
  }
  return 'name_only'
}
```

En `app/src/domain/pharma/engine.ts` (reemplazar líneas 239-252):
```ts
    activeDrugs.push(catalogEntry)
    const coverageTier = classifyDrugCoverage(catalogEntry)
    if (coverageTier === 'atc_only') {
      coverageWarnings.push({
        drugId,
        message: `Cobertura parcial por clase WHO ATC (${catalogEntry.atcCodes.join(', ')}): evalúa duplicidad y reglas de clase; sin perfil CYP450 ni indicaciones individuales offline.`,
      })
    } else if (coverageTier === 'name_only') {
      coverageWarnings.push({
        drugId,
        message:
          'Solo catálogo nominal ISP: sin código ATC ni reglas clínicas; usa «Buscar ficha» para enriquecer.',
      })
    }
```
*(Si `hasCypProfile` o `hasStructuredIndications` falta pero `atcCodes` está presente — p. ej. `ingested-only` en tests existentes — revisar tests previos en `engine.test.ts` para ajustar aserciones sobre `coverageWarnings` si esperaban la cadena antigua.)*

En `app/src/domain/pharma/catalog.ts` (dentro de `if (existing.provenance.source === 'core')`):
```ts
  if (existing.provenance.source === 'core') {
    const referenceUrl = existing.provenance.referenceUrl ?? incoming.provenance.referenceUrl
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
      provenance: referenceUrl
        ? { ...existing.provenance, referenceUrl }
        : existing.provenance,
    }
  }
```

En `app/src/domain/pharma/index.ts`:
```ts
export {
  classifyDrugCoverage,
  describeUncoveredRules,
  type DrugCoverageTier,
  type MissingFlag,
  type UncoveredRule,
} from './coverage'
```

- [ ] **Step 4: Ejecutar tests y lint**

Run: `Set-Location app; npx vitest run src/domain/pharma/engine.test.ts src/domain/pharma/catalog.test.ts src/db/pharmaCatalog.test.ts; npx oxlint src/domain/pharma`
Expected: PASS y `0 errors, 0 warnings`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/coverage.ts app/src/domain/pharma/engine.ts app/src/domain/pharma/catalog.ts app/src/domain/pharma/index.ts app/src/domain/pharma/engine.test.ts app/src/domain/pharma/catalog.test.ts
git commit -m "feat(pharma): add tiered drug coverage classification and preserve referenceUrl on core enrichment"
```

---

### Task 2: Nuevo módulo curado `packs/psychiatryGeriatrics.ts`

**Files:**
- Create: `app/src/domain/pharma/packs/psychiatryGeriatrics.ts`
- Modify: `app/src/domain/pharma/conditions.ts`
- Modify: `app/src/domain/pharma/conditions.test.ts`

**Interfaces:**
- Produces: `export const PSYCHIATRY_GERIATRICS_DRUGS: DrugEntry[]` con los 24 fármacos de psiquiatría, geriatría y neurología (`escitalopram`, `citalopram`, `paroxetina`, `venlafaxina`, `mirtazapina`, `clomipramina`, `clozapina`, `olanzapina`, `risperidona`, `aripiprazol`, `clorpromazina`, `clonazepam`, `alprazolam`, `diazepam`, `zolpidem`, `zopiclona`, `donepezilo`, `memantina`, `rivastigmina`, `pregabalina`, `gabapentina`, `lamotrigina`, `levetiracetam`, `metilfenidato`).
- Actualiza `PHARMA_CONDITION_OPTIONS` añadiendo `'anxiety'`, `'dementia'`, `'adhd'` si dichas indicaciones se usan en el pack (todo código nuevo en `PHARMA_CONDITION_OPTIONS` debe estar respaldado por indicaciones o reglas del catálogo).

- [ ] **Step 1: Agregar códigos `'anxiety'`, `'dementia'` en `conditions.ts` solo después o junto con el pack; escribir test mínimo verificando `PSYCHIATRY_GERIATRICS_DRUGS` en `corePack.test.ts`**

En `app/src/domain/pharma/corePack.test.ts`:
```ts
import { PSYCHIATRY_GERIATRICS_DRUGS } from './packs/psychiatryGeriatrics'

it('expone los 24 fármacos curados de psiquiatría, geriatría y neurología con ATC y perfiles clínicos', () => {
  expect(PSYCHIATRY_GERIATRICS_DRUGS.length).toBe(24)
  for (const drug of PSYCHIATRY_GERIATRICS_DRUGS) {
    expect(drug.atcCodes.length).toBeGreaterThan(0)
    expect(drug.provenance.source).toBe('core')
    expect(drug.coverage.hasCypProfile).toBe(true)
    expect(drug.coverage.hasStructuredIndications).toBe(true)
  }
})
```

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/domain/pharma/corePack.test.ts`
Expected: FAIL (`Cannot find module './packs/psychiatryGeriatrics'`).

- [ ] **Step 3: Crear `app/src/domain/pharma/packs/psychiatryGeriatrics.ts` y actualizar `conditions.ts`**

Definir los 24 `DrugEntry` completos con sus códigos WHO ATC exactos:
- `escitalopram` (`N06AB10`, `qtRisk: 'known'`, `CYP2C19 substrate`), `citalopram` (`N06AB04`, `qtRisk: 'known'`, `CYP2C19 substrate`), `paroxetina` (`N06AB05`, `CYP2D6 strong_inhibitor`, `acbScore: 3`), `venlafaxina` (`N06AX16`, `CYP2D6 substrate`, `CYP2C19 substrate`), `mirtazapina` (`N06AX11`, `acbScore: 1`, `CYP3A4 substrate`, `CYP1A2 substrate`), `clomipramina` (`N06AA04`, `acbScore: 3`, `qtRisk: 'possible'`, `CYP2D6 substrate`, `CYP2C19 substrate`).
- `clozapina` (`N05AH02`, `CYP1A2 sensitive_substrate`, `CYP3A4 substrate`, `acbScore: 3`, `qtRisk: 'possible'`), `olanzapina` (`N05AH03`, `CYP1A2 substrate`, `acbScore: 2`), `risperidona` (`N05AX08`, `CYP2D6 substrate`, `acbScore: 1`, `qtRisk: 'possible'`), `aripiprazol` (`N05AX12`, `CYP2D6 substrate`, `CYP3A4 substrate`), `clorpromazina` (`N05AA01`, `CYP2D6 moderate_inhibitor`, `acbScore: 3`, `qtRisk: 'known'`).
- `clonazepam` (`N03AE01`, `CYP3A4 substrate`), `alprazolam` (`N05BA12`, `CYP3A4 sensitive_substrate`, `acbScore: 1`), `diazepam` (`N05BA01`, `CYP2C19 substrate`, `CYP3A4 substrate`, `acbScore: 1`), `zolpidem` (`N05CF02`, `CYP3A4 substrate`), `zopiclona` (`N05CF01`, `CYP3A4 substrate`).
- `donepezilo` (`N06DA02`, `CYP2D6 substrate`, `CYP3A4 substrate`), `memantina` (`N06DX01`), `rivastigmina` (`N06DA03`), `pregabalina` (`N02BF02`), `gabapentina` (`N02BF01`), `lamotrigina` (`N03AX09`), `levetiracetam` (`N03AX14`), `metilfenidato` (`N06BA04`).

En `conditions.ts` añadir `{ code: 'anxiety', label: 'Ansiedad / insomnio' }` y `{ code: 'dementia', label: 'Demencia' }` (ambos cubiertos por `alprazolam`/`diazepam`/`zolpidem` y `donepezilo`/`memantina`/`rivastigmina`).

- [ ] **Step 4: Verificar `corePack.test.ts` y `conditions.test.ts`**

Run: `Set-Location app; npx vitest run src/domain/pharma/corePack.test.ts src/domain/pharma/conditions.test.ts`
Expected: el nuevo test de `PSYCHIATRY_GERIATRICS_DRUGS` pasa; revisar si `conditions.test.ts` requiere que `corePack.ts` ya importe `PSYCHIATRY_GERIATRICS_DRUGS` antes de evaluar `anxiety`/`dementia` — si `conditions.test.ts` consulta `CORE_PHARMA_CATALOG`, añadir `PSYCHIATRY_GERIATRICS_DRUGS` a `corePack.ts` en este paso o mover `conditions.ts` al Task 4 para mantener cada commit 100% verde. *(Decisión explícita: añadir `PSYCHIATRY_GERIATRICS_DRUGS` a `BASE_CORE_CATALOG` recién en Task 4, o agregar `'anxiety'` / `'dementia'` en Task 4 junto con `corePack.ts` y aquí usar `'depression' | 'psychosis' | 'epilepsy' | 'neuropathic_pain' | 'sedation'` que ya existen en `conditions.ts`, añadiendo `'anxiety'` y `'dementia'` junto al wiring en Task 4 para que Task 2 quede 100% verde de forma independiente.)*

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/packs/psychiatryGeriatrics.ts app/src/domain/pharma/corePack.test.ts
git commit -m "feat(pharma): add psychiatry, geriatrics, and neurology curated Core Pack module"
```

---

### Task 3: Ampliación curada de `packs/acuteInternal.ts` y `packs/hivInfectious.ts`

**Files:**
- Modify: `app/src/domain/pharma/packs/acuteInternal.ts`
- Modify: `app/src/domain/pharma/packs/hivInfectious.ts`
- Test: `app/src/domain/pharma/corePack.test.ts`

**Interfaces:**
- Amplía `ACUTE_INTERNAL_DRUGS` con 25 fármacos curados (`acenocumarol`, `valsartan`, `candesartan`, `irbesartan`, `olmesartan`, `telmisartan`, `carvedilol`, `bisoprolol`, `propranolol`, `diltiazem`, `verapamilo`, `nifedipino`, `ezetimiba`, `indapamida`, `celecoxib`, `etoricoxib`, `meloxicam`, `ketoprofeno`, `metamizol`, `codeina`, `esomeprazol`, `lansoprazol`, `domperidona`, `ondansetron`, `metoclopramida`).
- Amplía `HIV_INFECTIOUS_DRUGS` con 8 fármacos curados (`voriconazol`, `ketoconazol`, `moxifloxacino`, `doxiciclina`, `cloxacilina`, `ceftriaxona`, `meropenem`, `vancomicina`).

- [ ] **Step 1: Escribir aserción en `corePack.test.ts` esperando los nuevos conteos de ambos submódulos**

```ts
import { ACUTE_INTERNAL_DRUGS } from './packs/acuteInternal'
import { HIV_INFECTIOUS_DRUGS } from './packs/hivInfectious'

it('amplía acuteInternal y hivInfectious con anticoagulantes, ARA-II, BB, BCC, AINEs y antimicrobianos clave en Chile', () => {
  const acuteIds = new Set(ACUTE_INTERNAL_DRUGS.map((d) => d.id))
  const hivIds = new Set(HIV_INFECTIOUS_DRUGS.map((d) => d.id))
  for (const id of ['acenocumarol', 'valsartan', 'carvedilol', 'diltiazem', 'celecoxib', 'metamizol', 'domperidona', 'ondansetron']) {
    expect(acuteIds.has(id)).toBe(true)
  }
  for (const id of ['voriconazol', 'ketoconazol', 'moxifloxacino', 'cloxacilina', 'ceftriaxona', 'meropenem', 'vancomicina']) {
    expect(hivIds.has(id)).toBe(true)
  }
})
```

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/domain/pharma/corePack.test.ts`
Expected: FAIL (`expected false to be true`).

- [ ] **Step 3: Añadir los 25 fármacos a `acuteInternal.ts` y los 8 a `hivInfectious.ts`**

Usar códigos WHO ATC, `cypRoles`, `acbScore`, `qtRisk` (`domperidona: 'known'`, `ondansetron: 'known'`, `moxifloxacino: 'known'`, `voriconazol: 'possible'`) e `indications` (reutilizando códigos existentes en `PHARMA_CONDITION_OPTIONS`: `atrial_fibrillation`, `htn`, `hf`, `angina`, `dyslipidemia`, `pain`, `gerd`, `peptic_ulcer`, `mycosis`, `respiratory_infection`, `uti`). Asegurar que ningún `id` colisione con `chronicMental.ts` o `psychiatryGeriatrics.ts`.

- [ ] **Step 4: Ejecutar tests y lint**

Run: `Set-Location app; npx vitest run src/domain/pharma/corePack.test.ts; npx oxlint src/domain/pharma`
Expected: PASS y `0 errors, 0 warnings`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/packs/acuteInternal.ts app/src/domain/pharma/packs/hivInfectious.ts app/src/domain/pharma/corePack.test.ts
git commit -m "feat(pharma): add Chilean acute cardiovascular, acenocoumarol, analgesic, and infectious Core entries"
```

---

### Task 4: Códigos WHO ATC en `ispCatalog.ts`, limpieza de variantes y ensamblaje `corePack.ts` v3

**Files:**
- Modify: `app/src/domain/pharma/packs/ispCatalog.ts`
- Modify: `app/src/domain/pharma/corePack.ts`
- Modify: `app/src/domain/pharma/conditions.ts`
- Modify: `app/src/domain/pharma/conditions.test.ts`
- Modify: `app/src/domain/pharma/corePack.test.ts`

**Interfaces:**
- `IspDrugRow` pasa a `[id: string, inn: string, synonyms: readonly string[], atcCodes: readonly string[]]`.
- Todos los fármacos de `ispCatalog.ts` llevan códigos WHO ATC de 5.º nivel verificados (los promovidos al Core Pack heredan además su perfil curado mediante `mergeCatalogWithIngested`), con `amitriptina` unificada en `amitriptilina` y `trimebutino`/`trimebutina` unificados en `trimebutina` (`A03AA05`).
- `CORE_PHARMA_CATALOG` ensambla `PSYCHIATRY_GERIATRICS_DRUGS`, sube `version: '3.0.0-core'` y mantiene todos los tests de unicidad y referencias de combinaciones en verde.

- [ ] **Step 1: Actualizar `corePack.test.ts` para exigir `version === '3.0.0-core'` y cobertura WHO ATC en `ispCatalog.ts`**

```ts
expect(CORE_PHARMA_CATALOG.version).toBe('3.0.0-core')
expect(CORE_PHARMA_CATALOG.drugs.length).toBeGreaterThanOrEqual(275)

// Ningún fármaco ISP-only clínicamente relevante debe quedar sin atcCodes ni con variantes duplicadas
expect(index.drugsById.has('amitriptina')).toBe(false)
expect(index.drugsById.has('trimebutino')).toBe(false)
expect(index.drugsById.get('bicalutamida')?.atcCodes).toContain('L02BB03')
expect(index.drugsById.get('imatinib')?.atcCodes).toContain('L01EA01')
expect(index.drugsById.get('tamsulosina')?.atcCodes).toContain('G04CA02')
```

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/domain/pharma/corePack.test.ts`
Expected: FAIL (`expected '2.0.0-core' to be '3.0.0-core'`, `amitriptina` aún existe, etc.).

- [ ] **Step 3: Poblar `atcCodes` en `ispCatalog.ts`, limpiar variantes y actualizar `corePack.ts` + `conditions.ts`**

1. En `app/src/domain/pharma/packs/ispCatalog.ts`:
   - Actualizar `type IspDrugRow = readonly [id: string, inn: string, synonyms: readonly string[], atcCodes: readonly string[]]` y mapear `atcCodes: [...atcCodes]`.
   - Eliminar la fila `"amitriptina"` añadiendo cualquier sinónimo útil a `"amitriptilina"` (`N06AA09`).
   - Fusionar `"trimebutino"` dentro de `"trimebutina"` (`A03AA05`, synonyms: `['Trimebutino', ...]`).
   - Asignar códigos WHO ATC de 5.º nivel a todas las filas ISP-only clínicas (los diagnósticos/nutrientes multi-aminoácido sin ATC terapéutico único como `amidotrizoato` [`V08AA01`], `ioversol` [`V08AB07`], `gadoversetamida` [`V08CA06`], `aminoacidos` [`B05BA01`] también tienen su código WHO ATC estándar; dejar `atcCodes: []` únicamente si no existe ATC estándar único).
2. En `app/src/domain/pharma/corePack.ts`:
   - Importar `PSYCHIATRY_GERIATRICS_DRUGS` de `./packs/psychiatryGeriatrics` y añadirlo a `BASE_CORE_CATALOG.drugs`.
   - Cambiar `version: '3.0.0-core'`.
3. En `app/src/domain/pharma/conditions.ts`:
   - Si se usan `'anxiety'` o `'dementia'` en `psychiatryGeriatrics.ts`, añadir `{ code: 'anxiety', label: 'Ansiedad / insomnio' }` y `{ code: 'dementia', label: 'Demencia' }` en `PHARMA_CONDITION_OPTIONS`.

- [ ] **Step 4: Verificar `corePack.test.ts` y `conditions.test.ts`**

Run: `Set-Location app; npx vitest run src/domain/pharma/corePack.test.ts src/domain/pharma/conditions.test.ts; npx oxlint src/domain/pharma`
Expected: PASS y `0 errors, 0 warnings`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/packs/ispCatalog.ts app/src/domain/pharma/corePack.ts app/src/domain/pharma/conditions.ts app/src/domain/pharma/corePack.test.ts app/src/domain/pharma/conditions.test.ts
git commit -m "feat(pharma): enrich ISP catalog with WHO ATC codes, merge variants, and wire Core Pack v3"
```

---

### Task 5: Reglas clínicas v3 y grupos de duplicidad (`packs/rules.ts` + `corePack.test.ts`)

**Files:**
- Modify: `app/src/domain/pharma/packs/rules.ts`
- Modify: `app/src/domain/pharma/corePack.test.ts`

**Interfaces:**
- Amplía `CORE_PAIR_RULES`, `CORE_CONDITION_RULES` y `CORE_DUPLICATION_GROUPS`:
  - Reglas de warfarina generalizadas a `{ atcPrefix: 'B01AA' }` (mantiene `id`s existentes).
  - Nuevas reglas DDI: `ddi-bb-non-dhp-ccb`, `ddi-clopidogrel-esomeprazole`, `ddi-clozapine-ciprofloxacin`, `ddi-opioid-benzo`, `ddi-opioid-gabapentinoid`, `ddi-tramadol-snri`, `ddi-voriconazole-cyp3a4-substrates`, `ddi-domperidone-cyp3a4-qt`.
  - Nuevas reglas de condición/Beers: cubrir `clonazepam` (`N03AE01`) y hipnóticos Z (`N05CF`) en adulto mayor, más `domperidona`/`metoclopramida` con QTc/adulto mayor.
  - Nuevos grupos en `CORE_DUPLICATION_GROUPS`: `vkas`, `beta-blockers`, `non-dhp-ccb`, `benzodiazepines`, `antipsychotics`, `gabapentinoids`.

- [ ] **Step 1: Escribir tests de escenarios clínicos chilenos en `corePack.test.ts`**

```ts
it('evalúa escenarios chilenos Core Pack v3: acenocumarol, clozapina, QT, carvedilol+diltiazem y gabapentinoides', () => {
  const index = createCoreCatalogIndex()

  // 1. Acebron (Acenocumarol) + Celecoxib + embarazo -> B01AA cubre Acenocumarol en DDI y teratogenicidad
  const vka = resolveMedications(['Acebron', 'Celecoxib'], index)
  expect(vka.unresolved).toEqual([])
  const vkaReport = evaluatePatientRegimen(
    {
      conditions: ['atrial_fibrillation', 'pain'],
      clinicalFlags: { pregnant: true, eGfr: 45 },
      medications: vka.resolved.map((r) => r.medication),
    },
    index,
  )
  expect(vkaReport.alerts.some((a) => a.id === 'ddi-warfarin-nsaid')).toBe(true)
  expect(vkaReport.alerts.some((a) => a.id === 'pregnancy-warfarin-teratogenic')).toBe(true)
  expect(vkaReport.alerts.some((a) => a.id === 'stopp-nsaid-ckd')).toBe(true)

  // 2. Clozapina + Ciprofloxacino (inhibición CYP1A2 crítica)
  const clz = resolveMedications(['Clozapina', 'Ciprofloxacino'], index)
  const clzReport = evaluatePatientRegimen(
    { conditions: ['psychosis', 'uti'], clinicalFlags: {}, medications: clz.resolved.map((r) => r.medication) },
    index,
  )
  expect(clzReport.alerts.some((a) => a.id === 'ddi-clozapine-ciprofloxacin')).toBe(true)

  // 3. Carvedilol + Diltiazem (C07A + C08D)
  const bb = resolveMedications(['Carvedilol', 'Diltiazem'], index)
  const bbReport = evaluatePatientRegimen(
    { conditions: ['htn'], clinicalFlags: {}, medications: bb.resolved.map((r) => r.medication) },
    index,
  )
  expect(bbReport.alerts.some((a) => a.id === 'ddi-bb-non-dhp-ccb')).toBe(true)

  // 4. Escitalopram + Ondansetrón + QTc elevado -> riesgo aditivo QT
  const qt = resolveMedications(['Escitalopram', 'Ondansetrón'], index)
  const qtReport = evaluatePatientRegimen(
    { conditions: ['depression'], clinicalFlags: { qtcMs: 495 }, medications: qt.resolved.map((r) => r.medication) },
    index,
  )
  expect(qtReport.alerts.some((a) => a.id === 'qt-prolongation-risk')).toBe(true)

  // 5. Pregabalina (Plenica) + Gabapentina -> duplicidad N02BF; Valproato + Levetiracetam -> sin falsa duplicidad
  const gaba = resolveMedications(['Plenica', 'Gabapentina'], index)
  const gabaReport = evaluatePatientRegimen(
    { conditions: ['neuropathic_pain'], clinicalFlags: {}, medications: gaba.resolved.map((r) => r.medication) },
    index,
  )
  expect(gabaReport.polypharmacySummary.duplicateAtcGroups).toContain('Gabapentinoides')

  const aed = resolveMedications(['Valproato', 'Levetiracetam'], index)
  const aedReport = evaluatePatientRegimen(
    { conditions: ['epilepsy'], clinicalFlags: {}, medications: aed.resolved.map((r) => r.medication) },
    index,
  )
  expect(aedReport.polypharmacySummary.duplicateAtcGroups).toEqual([])
})
```

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/domain/pharma/corePack.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar reglas y grupos de duplicidad en `app/src/domain/pharma/packs/rules.ts`**

Actualizar targets VKA a `{ atcPrefix: 'B01AA' }`, añadir `CORE_PAIR_RULES`, `CORE_CONDITION_RULES` (`clonazepam`/`N05CF` en adulto mayor, `domperidona` QT/edad) y los 6 nuevos grupos en `CORE_DUPLICATION_GROUPS` (`vkas`, `beta-blockers`, `non-dhp-ccb`, `benzodiazepines`, `antipsychotics`, `gabapentinoids`). Confirmar que todas las reglas incluyan campo `source` no vacío.

- [ ] **Step 4: Verificar toda la suite del dominio farmacoterapéutico**

Run: `Set-Location app; npx vitest run src/domain/pharma; npx oxlint src/domain/pharma`
Expected: PASS y `0 errors, 0 warnings`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/packs/rules.ts app/src/domain/pharma/corePack.test.ts
git commit -m "feat(pharma): expand clinical rules and duplication groups for VKA, psychotropics, CCBs, and antifungals"
```

---

### Task 6: UI de cobertura en chips/reporte y acción *"Buscar ficha"* en chips resueltos (`PharmaMedicationPicker.tsx` + `PharmaCheckModal.test.ts`)

**Files:**
- Modify: `app/src/components/pharma/PharmaMedicationPicker.tsx:250-290`
- Modify: `app/src/components/pharma/PharmaCheckModal.test.ts`

**Interfaces:**
- Consumes: `classifyDrugCoverage` (`../../domain/pharma`), prop `onLookupOnline`, `lookingUpQuery`.
- Renders en chips resueltos (`pharma-resolved-list`):
  - Si `coverageTier === 'atc_only'`, badge `ATC` (`data-testid="pharma-chip-tier-${item.medication.drugId}"`).
  - Si `coverageTier === 'name_only'`, badge `ISP` (`data-testid="pharma-chip-tier-${item.medication.drugId}"`).
  - Si `!hasMonograph && onLookupOnline`, botón `<Globe />` con `aria-label="Buscar ficha de ${chipLabel}"` y `data-testid="pharma-chip-lookup-${item.medication.drugId}"` que llama `onLookupOnline(drug?.inn ?? chipLabel)`.

- [ ] **Step 1: Escribir tests de contrato SSR en `PharmaCheckModal.test.ts`**

```ts
it('renderiza badge ATC/ISP y botón Buscar ficha en chips resueltos sin monografía, omitiéndolo en fichas completas con monografía', () => {
  const index = createCoreCatalogIndex()
  const resolution = resolveMedications(['Bicalutamida', 'Atorvastatina'], index)

  const html = renderToStaticMarkup(
    createElement(PharmaMedicationPicker, {
      catalogIndex: index,
      resolution,
      onAddQueries: () => {},
      onChooseAmbiguous: () => {},
      onDiscardAmbiguous: () => {},
      onEditUnresolved: () => {},
      onRemoveResolved: () => {},
      onLookupOnline: () => {},
    }),
  )

  expect(html).toContain('data-testid="pharma-chip-lookup-bicalutamida"')
  expect(html).toContain('Buscar ficha de')
  expect(html).toContain('data-testid="pharma-chip-tier-bicalutamida"')
  expect(html).not.toContain('data-testid="pharma-chip-tier-atorvastatina"')
})
```

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/components/pharma/PharmaCheckModal.test.ts`
Expected: FAIL (`pharma-chip-lookup-bicalutamida` no encontrado).

- [ ] **Step 3: Implementar badges de cobertura y botón *"Buscar ficha"* en `PharmaMedicationPicker.tsx`**

Importar `classifyDrugCoverage` desde `../../domain/pharma`. Dentro del `resolution.resolved.map((item, idx) => ...)`:
```tsx
const coverageTier = drug ? classifyDrugCoverage(drug) : 'name_only'
const lookupTarget = drug?.inn ?? chipLabel
const isChipLookingUp = lookingUpQuery === lookupTarget
```
Renderizar junto a `{chipLabel}`:
```tsx
{coverageTier !== 'full' && (
  <span
    data-testid={`pharma-chip-tier-${item.medication.drugId}`}
    title={
      coverageTier === 'atc_only'
        ? 'Cobertura parcial por clase WHO ATC'
        : 'Solo catálogo nominal ISP; usa Buscar ficha para enriquecer'
    }
    className="rounded px-1 py-0.2 text-[10px] font-semibold uppercase tracking-wide bg-[var(--ch-bg-primary)] text-[var(--ch-text-muted)]"
  >
    {coverageTier === 'atc_only' ? 'ATC' : 'ISP'}
  </span>
)}
```
Y junto al botón `Ver ficha` cuando `!hasMonograph && onLookupOnline`:
```tsx
{onLookupOnline && !hasMonograph && (
  <button
    type="button"
    disabled={Boolean(lookingUpQuery)}
    onClick={() => onLookupOnline(lookupTarget)}
    aria-label={`Buscar ficha de ${chipLabel}`}
    data-testid={`pharma-chip-lookup-${item.medication.drugId}`}
    title="Buscar ficha clínica online (CIMA / RxNorm / FDA)"
    className="cursor-pointer hover:opacity-75 disabled:opacity-50"
  >
    <Globe className={`h-3 w-3 ${isChipLookingUp ? 'animate-pulse' : ''}`} />
  </button>
)}
```

- [ ] **Step 4: Ejecutar tests de componentes y lint**

Run: `Set-Location app; npx vitest run src/components/pharma; npx oxlint src/components/pharma`
Expected: PASS y `0 errors, 0 warnings`.

- [ ] **Step 5: Commit**

```bash
git add app/src/components/pharma/PharmaMedicationPicker.tsx app/src/components/pharma/PharmaCheckModal.test.ts
git commit -m "feat(pharma): show coverage tier badges and inline online monograph lookup on resolved chips"
```

---

### Task 7: Cobertura Playwright E2E y verificación integral (`app/e2e/pharma-check.spec.ts`)

**Files:**
- Modify: `app/e2e/pharma-check.spec.ts`

**Interfaces:**
- Amplía la suite E2E para verificar:
  1. Resolución offline de marca ISP (`Acebron` + `Celecoxib` + embarazo → alerta crítica VKA/NSAID/teratogenicidad).
  2. Badge `ATC` sobre fármaco ISP-only (`Bicalutamida`) + botón `pharma-chip-lookup-bicalutamida` que consulta el proxy CIMA simulado, guarda en Dexie `v7`, abre `Ver ficha` en `DrugMonographPanel` y persiste al reabrir.

- [ ] **Step 1: Agregar el caso E2E de enriquecimiento desde chip resuelto y escenario Acebron/Acenocumarol en `app/e2e/pharma-check.spec.ts`**

En `app/e2e/pharma-check.spec.ts`:
- Verificar con `Acebron` + `Celecoxib` y `pharma-pregnant-select = 'yes'` que se muestran alertas críticas offline sin red.
- Agregar `Bicalutamida` (o `Plenica` → verificar badge `ATC` en fármaco ISP-only como `Bicalutamida`), pulsar `pharma-chip-lookup-bicalutamida` con ruta simulada `/api/pharma/cima/medicamentos` → `/api/pharma/cima/medicamento` (`CASODEX 50 mg`, `L02BB03`), verificar que aparece `Ver ficha de Bicalutamida`, abrir `pharma-monograph-panel` confirmando `CIMA AEMPS` y `L02BB03`, y validar limpieza con `pharma-clear-cache-btn`.

- [ ] **Step 2: Ejecutar suite E2E en Chromium**

Run: `Set-Location app; npx playwright test e2e/pharma-check.spec.ts --reporter=list`
Expected: todos los tests E2E pasan (`0` fallos).

- [ ] **Step 3: Ejecutar verificación integral del repositorio**

Run: `Set-Location app; npm test; npm run lint; npm run build`
Expected: `vitest` (`0` fallos), `oxlint` (`0` errores y `0` warnings en `pharma`/E2E), `tsc -b && vite build` (exit `0`).

- [ ] **Step 4: Commit**

```bash
git add app/e2e/pharma-check.spec.ts
git commit -m "test(e2e): verify offline Acenocoumarol/ISP rules, coverage badges, and resolved-chip CIMA lookup"
```

---

## Plan Self-Review

- **Cobertura del spec:**
  - `ispCatalog.ts` con WHO ATC 5.º nivel + limpieza `amitriptina`/`trimebutino`: **Task 4**
  - `psychiatryGeriatrics.ts` (~24 fármacos): **Task 2**
  - `acuteInternal.ts` (+25) y `hivInfectious.ts` (+8): **Task 3**
  - Preservación de `referenceUrl` en `core` (`catalog.ts`): **Task 1**
  - Generalización AVK `B01AA`, reglas DDI/Beers/QT nuevas y 6 grupos de duplicidad (`rules.ts`): **Task 5**
  - `classifyDrugCoverage` y avisos consolidados en `engine.ts`: **Task 1**
  - Badges `ATC`/`ISP` y botón *"Buscar ficha"* en chips resueltos (`PharmaMedicationPicker.tsx`): **Task 6**
  - Tests unitarios y Playwright E2E + build integral: **Tasks 1–7**
- **Placeholder scan:** sin `TBD`, sin `TODO`, sin pasos vagos.
- **Consistencia de tipos:** `DrugCoverageTier` y `classifyDrugCoverage` en `coverage.ts` → reexportados por `index.ts` → consumidos por `engine.ts` y `PharmaMedicationPicker.tsx`. `data-testid="pharma-chip-lookup-${drugId}"` y `data-testid="pharma-chip-tier-${drugId}"` coinciden entre Task 6 y Task 7.
