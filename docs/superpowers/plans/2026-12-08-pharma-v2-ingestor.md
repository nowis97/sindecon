# Ampliación Core Pack v2, Caché Dexie, Proxy CIMA e Ingestión Online Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ampliar el catálogo curado offline de SINDECON (`Core Pack v2` con ~69 fármacos y 10 combinaciones en Urgencia/UCI, APS/Crónicos/Salud Mental e Infectología), incorporar seguridad clínica tri-estado para embarazo/lactancia, sugerencias difusas sin adivinar, visor de monografías, caché local en `KbDatabase version(7)`, importación CSV ISP Chile y proxy CORS autenticado `/api/pharma/cima/[[path]]` para `OnlineIngestor`.

**Architecture:** `corePack.ts` se modulariza bajo `app/src/domain/pharma/packs/` manteniendo invariable `CORE_PHARMA_CATALOG` (`version: '2.0.0-core'`). La lógica pura nueva (`PharmaTriState`, `suggestClosestMedications`, `formatClinicalSummary`) vive en `app/src/domain/pharma/input.ts` con tests en Node. La persistencia derivada vive en `app/src/db/pharmaCatalog.ts` (`Dexie v7`, excluida de `syncEngine` y backups `.zip`), el proxy CIMA vive en Cloudflare Pages Functions (`app/functions/api/pharma/cima/[[path]].ts`), y `PharmaCheckModal` coordina todo bajo disparo explícito del clínico.

**Tech Stack:** React `^19.2.8`, TypeScript `~6.0.2` (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`), Dexie `^4.4.5` + `fake-indexeddb`, Cloudflare Pages Functions, Tailwind CSS `^4.3.5`, Vitest `^4.1.11`, Playwright `^1.62.1`, oxlint `^1.75.0`.

**Spec:** [docs/superpowers/specs/2026-12-08-pharma-v2-ingestor-design.md](../specs/2026-12-08-pharma-v2-ingestor-design.md)

## Global Constraints

- **Strict TypeScript (`app/tsconfig.app.json`):** `erasableSyntaxOnly: true` (sin `enum` ni parameter properties), `verbatimModuleSyntax: true` (`import type` / `export type` obligatorio para tipos), `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Aislamiento del dominio:** nada bajo `app/src/domain/pharma/` puede importar `react`, `dexie`, `components/`, `db/`, `hooks/` ni APIs del DOM.
- **Exclusión de sync/backup:** `pharma_drugs` y `pharma_combinations` (`Dexie v7`) son caché derivada de fuentes públicas y NO deben exportarse en `.zip` (`exportImport.ts`) ni sincronizarse en `syncEngine.ts`.
- **Disparo manual online:** prohibido hacer llamadas de red al teclear (`onChange`). Toda consulta externa ocurre únicamente cuando el clínico pulsa `"Buscar online"`, y CIMA exige cookie de sesión Google verificada (`readAuthSessionCookie`).
- **Privacidad y licencias:** 0 cláusulas `NC`, 0 PII en sesiones o consultas externas.
- **UI clínica:** español consistente con SINDECON, reutilizando `BaseModal`, `PILL_BTN_*` y `CLINICAL_FIELD_CLASS` de `DialogModal.tsx`.
- **Comandos:** ejecutar siempre desde `app/` (`Set-Location app; npx vitest run ...`, `npm test`, `npm run lint`, `npm run build`).

---

### Task 1: Core Pack v2 Modular (`packs/` + `corePack.ts` + `conditions.ts`)

**Files:**
- Create: `app/src/domain/pharma/packs/hivInfectious.ts`
- Create: `app/src/domain/pharma/packs/acuteInternal.ts`
- Create: `app/src/domain/pharma/packs/chronicMental.ts`
- Create: `app/src/domain/pharma/packs/rules.ts`
- Modify: `app/src/domain/pharma/corePack.ts`
- Modify: `app/src/domain/pharma/conditions.ts`
- Modify: `app/src/domain/pharma/corePack.test.ts`
- Modify: `app/src/domain/pharma/conditions.test.ts`

**Interfaces:**
- Consumes: `DrugEntry`, `CombinationProduct`, `DrugPairRule`, `ConditionRiskRule`, `StartRule`, `AtcDuplicationGroup`, `AtcDuplicationException`, `KnowledgeCatalog` (`../types`); `createCatalogIndex`, `type CatalogIndex` (`../catalog`).
- Produces:
  - `HIV_INFECTIOUS_DRUGS: DrugEntry[]`, `HIV_INFECTIOUS_COMBINATIONS: CombinationProduct[]`
  - `ACUTE_INTERNAL_DRUGS: DrugEntry[]`, `ACUTE_INTERNAL_COMBINATIONS: CombinationProduct[]`
  - `CHRONIC_MENTAL_DRUGS: DrugEntry[]`, `CHRONIC_MENTAL_COMBINATIONS: CombinationProduct[]`
  - `CORE_PAIR_RULES`, `CORE_CONDITION_RULES`, `CORE_START_RULES`, `CORE_DUPLICATION_GROUPS`, `CORE_DUPLICATION_EXCEPTIONS`
  - `CORE_PHARMA_CATALOG` (`version: '2.0.0-core'`), `createCoreCatalogIndex()`
  - `PHARMA_CONDITION_OPTIONS` ampliado con `'atrial_fibrillation'`, `'hypothyroidism'`, `'psychosis'`, `'uti'`.

- [ ] **Step 1: Ampliar tests en `corePack.test.ts` y `conditions.test.ts` (RED)**

En `app/src/domain/pharma/corePack.test.ts`, actualizar la aserción exacta de `duplicationGroups` para usar `expect.arrayContaining(['nsaid-systemic', 'acei', 'arb', 'ppi', 'statins', 'ssri', 'sulfonylureas', 'systemic-corticosteroids'])` y `expect(CORE_PHARMA_CATALOG.version).toBe('2.0.0-core')`, agregando un nuevo `it('evaluates Core Pack v2 acute, antimicrobial, and chronic clinical rules accurately', ...)` que verifique:
1. `Warfarina` + `Cotrimoxazol` (`trimetoprim-sulfametoxazol`) → alerta `ddi-warfarin-cotrimoxazole` (`critical` o `high`).
2. `Evotaz` (`atazanavir` + `cobicistat`) + `Simvastatina` → suprime falsa alarma CYP3A4 entre `atazanavir` y `cobicistat` (`pk-boost-atv-cobi` ausente en `alerts`), sin duplicidad ATC, pero dispara alerta crítica por `cobicistat` + `simvastatina`.
3. `Nitrofurantoína` con `eGfr: 25` y condición `'uti'` → alerta crítica `renal-nitrofurantoin-egfr-lt30`.
4. `Valproato` con `pregnant: true` → alerta crítica `pregnancy-valproate-teratogenic`.
5. `Dolutegravir` + `Cationes polivalentes` (ej. `'Fierro oral'` / `'Sulfato ferroso'`) → alerta `ddi-dolutegravir-cations`.
6. `Tramadol` + `Sertralina` → alerta `ddi-tramadol-ssri`.
7. `Amiodarona` + `Levofloxacino` con `qtcMs: 490` → alerta de prolongación QTc combinada.

En `app/src/domain/pharma/conditions.test.ts`, agregar aserción verificando la presencia de `'atrial_fibrillation'`, `'hypothyroidism'`, `'psychosis'` y `'uti'`.

- [ ] **Step 2: Ejecutar los tests para verificar el fallo esperado (RED)**

Run (desde `app/`): `npx vitest run src/domain/pharma/corePack.test.ts src/domain/pharma/conditions.test.ts`
Expected: FAIL (`version` aún `'1.0.0-core'`, faltan los fármacos v2 y códigos nuevos en `PHARMA_CONDITION_OPTIONS`).

- [ ] **Step 3: Extraer los 36 fármacos y 7 combinaciones v1 + añadir las entradas v2 en `app/src/domain/pharma/packs/`**

Crear:
1. `app/src/domain/pharma/packs/hivInfectious.ts`:
   - Conservar intactos los 14 fármacos v1 de VIH/TBC (`ritonavir`, `cobicistat`, `darunavir`, `atazanavir`, `lopinavir`, `efavirenz`, `dolutegravir`, `bictegravir`, `tenofovir-disoproxil`, `tenofovir-alafenamida`, `emtricitabina`, `lamivudina`, `abacavir`, `rifampicina`) + `claritromicina` y `fluconazol`.
   - Agregar 8 antimicrobianos v2 con ATC, sinónimos clínicos en Chile, `cypRoles`, `qtRisk` (`azitromicina`: `'known'`, `ciprofloxacino`: `'known'`, `levofloxacino`: `'known'`), `indications` (`'respiratory_infection'`, `'uti'`, `'mycosis'`) y `coverage: { hasStructuredIndications: true, hasCypProfile: true }`, `provenance: { source: 'core' }`:
     - `amoxicilina-clavulanico` (`J01CR02`, sinónimos `['Amoxicilina / Ácido clavulánico', 'Augmentin', 'Clavinex', 'Amoxiclav']`)
     - `ciprofloxacino` (`J01MA02`, sinónimos `['Cipro', 'Ciprofloxacina']`, `CYP1A2 strong_inhibitor`, `qtRisk: 'known'`)
     - `levofloxacino` (`J01MA12`, sinónimos `['Tavanic', 'Levofloxacina']`, `qtRisk: 'known'`)
     - `azitromicina` (`J01FA10`, sinónimos `['Zitromax', 'Trex']`, `qtRisk: 'known'`)
     - `trimetoprim-sulfametoxazol` (`J01EE01`, sinónimos `['Cotrimoxazol', 'TMP/SMX', 'Bactrim', 'Bactrimel']`, `CYP2C9 moderate_inhibitor`)
     - `itraconazol` (`J02AC02`, sinónimos `['Sporanox']`, `CYP3A4 strong_inhibitor`, `PGP strong_inhibitor`)
     - `metronidazol` (`J01XD01`, sinónimos `['Flagyl']`, `CYP2C9 moderate_inhibitor`)
     - `nitrofurantoina` (`J01XE01`, sinónimos `['Macrodantina']`, indicación `'uti'`)
   - Conservar las 6 combinaciones TARV v1 (`kaletra`, `truvada`, `biktarvy`, `triumeq`, `atripla`, `prezcobix`) + agregar:
     - `evotaz`: `{ id: 'evotaz', displayName: 'Atazanavir / Cobicistat', synonyms: ['Evotaz', 'ATV/c'], componentDrugIds: ['atazanavir', 'cobicistat'], atcCode: 'J05AR15', provenance: { source: 'core' } }`

2. `app/src/domain/pharma/packs/acuteInternal.ts`:
   - Conservar intactos los fármacos v1 agudos/cardio (`simvastatina`, `atorvastatina`, `rosuvastatina`, `amlodipino`, `midazolam`, `fluticasona`, `budesonida`, `clopidogrel`, `omeprazol`, `carbamazepina`, `ibuprofeno`, `diclofenaco`, `naproxeno`, `losartan`, `enalapril`, `hidroclorotiazida`).
   - Agregar 14 fármacos v2 de Urgencias/UCI/Medicina Interna:
     - `warfarina` (`B01AA03`, sinónimos `['Coumadin']`, `CYP2C9 sensitive_substrate`, `CYP3A4 substrate`, indicaciones `['atrial_fibrillation', 'cvd_prevention']`)
     - `acido-acetilsalicilico` (`B01AC06`, sinónimos `['AAS', 'Aspirina', 'Cardioaspirina']`, indicaciones `['acs', 'cvd_prevention', 'angina']`)
     - `ketorolaco` (`M01AB15`, sinónimos `['Ketorolaco trometamol', 'Dolgenal']`, indicación `'pain'`)
     - `dexametasona` (`H02AB02`, sinónimos `['Decadron']`, `CYP3A4 moderate_inducer`, `CYP3A4 substrate`, indicaciones `['asthma', 'pain']`)
     - `prednisona` (`H02AB07`, sinónimos `['Meticorten']`, `CYP3A4 substrate`, indicaciones `['asthma', 'pain']`)
     - `fenitoina` (`N03AB02`, sinónimos `['Epamin', 'Difenilhidantoína']`, `CYP3A4 strong_inducer`, `CYP2C9 strong_inducer`, indicación `'epilepsy'`)
     - `amiodarona` (`C01BD01`, sinónimos `['Atlansil', 'Cordarone']`, `CYP2C9 moderate_inhibitor`, `CYP3A4 moderate_inhibitor`, `CYP2D6 moderate_inhibitor`, `PGP strong_inhibitor`, `qtRisk: 'known'`, indicaciones `['atrial_fibrillation', 'hf']`)
     - `espironolactona` (`C03DA01`, sinónimos `['Aldactone']`, indicaciones `['hf', 'htn']`)
     - `furosemida` (`C03CA01`, sinónimos `['Lasix']`, indicaciones `['hf', 'htn', 'ckd']`)
     - `digoxina` (`C01AA05`, sinónimos `['Lanoxin']`, `PGP sensitive_substrate`, indicaciones `['hf', 'atrial_fibrillation']`)
     - `cationes-polivalentes` (`A12AA`, sinónimos `['Hierro oral', 'Sulfato ferroso', 'Calcio elemental', 'Carbonato de calcio', 'Antiácido Al/Mg', 'Sucralfato']`, `coverage: { hasStructuredIndications: false, hasCypProfile: true }`)
     - `paracetamol` (`N02BE01`, sinónimos `['Acetaminofén', 'Tapsin', 'Kitadol']`, indicación `'pain'`)
     - `pantoprazol` (`A02BC02`, sinónimos `['Zurcal', 'Tecta']`, indicaciones `['gerd', 'peptic_ulcer']`)
     - `apixaban` (`B01AF02`, sinónimos `['Eliquis']`, `CYP3A4 sensitive_substrate`, `PGP sensitive_substrate`, indicación `'atrial_fibrillation'`)
   - Conservar `losartan-hctz` + agregar:
     - `enalapril-hctz` (`Enalapril / Hidroclorotiazida`, `['Vaseretic']`, `['enalapril', 'hidroclorotiazida']`, `C09BA02`)
     - `aas-clopidogrel` (`Ácido acetilsalicílico / Clopidogrel`, `['Duoplavin']`, `['acido-acetilsalicilico', 'clopidogrel']`, `B01AC30`)

3. `app/src/domain/pharma/packs/chronicMental.ts`:
   - Conservar intactos los 4 fármacos v1 (`metformina`, `clorfenamina`, `hidroxicina`, `amitriptilina`).
   - Agregar 11 fármacos v2 APS/Crónicos/Salud Mental:
     - `glibenclamida` (`A10BB01`, sinónimos `['Daonil']`, `CYP2C9 substrate`, indicación `'t2dm'`)
     - `insulina-nph` (`A10AC01`, sinónimos `['Insulina humana NPH', 'Insulatard']`, indicación `'t2dm'`)
     - `insulina-cristalina` (`A10AB01`, sinónimos `['Insulina rápida', 'Insulina regular', 'Actrapid']`, indicación `'t2dm'`)
     - `levotiroxina` (`H03AA01`, sinónimos `['Eutirox', 'Synthroid', 'T4']`, indicación `'hypothyroidism'`)
     - `sertralina` (`N06AB06`, sinónimos `['Altruline', 'Zoloft']`, `CYP2D6 weak_inhibitor`, `qtRisk: 'possible'`, indicación `'depression'`)
     - `fluoxetina` (`N06AB03`, sinónimos `['Prozac', 'Actan']`, `CYP2D6 strong_inhibitor`, `CYP2C19 moderate_inhibitor`, `qtRisk: 'possible'`, indicación `'depression'`)
     - `quetiapina` (`N05AH04`, sinónimos `['Seroquel']`, `CYP3A4 sensitive_substrate`, `acbScore: 2`, `qtRisk: 'possible'`, indicaciones `['psychosis', 'depression']`)
     - `haloperidol` (`N05AD01`, sinónimos `['Haldol']`, `CYP2D6 substrate`, `CYP3A4 substrate`, `acbScore: 1`, `qtRisk: 'known'`, indicaciones `['psychosis', 'sedation']`)
     - `tramadol` (`N02AX02`, sinónimos `['Tramal']`, `CYP2D6 substrate`, `CYP3A4 substrate`, `acbScore: 1`, indicaciones `['pain', 'neuropathic_pain']`)
     - `valproato` (`N03AG01`, sinónimos `['Ácido valproico', 'Depakene', 'Valcote']`, `CYP2C9 moderate_inhibitor`, indicaciones `['epilepsy', 'psychosis']`)
     - `lorazepam` (`N05BA06`, sinónimos `['Ativan', 'Amparax']`, `acbScore: 1`, indicaciones `['sedation']`)
   - Agregar combinación:
     - `metformina-glibenclamida` (`Metformina / Glibenclamida`, `['Glucovance', 'Glibomet']`, `['metformina', 'glibenclamida']`, `A10BD02`)

4. `app/src/domain/pharma/packs/rules.ts`: incluir todas las reglas v1 intactas más las reglas v2 (`pk-boost-atv-cobi`, DDI warfarina/cotrimoxazol/amiodarona/AINE/AAS/azoles, itraconazol+simvastatina, espironolactona+C09, dolutegravir/levotiroxina+cationes, tramadol+N06AB, fenitoína+integrasa, `renal-nitrofurantoin-egfr-lt30`, `beers-ketorolac-elderly`, `beers-glibenclamide-elderly`, `beers-benzodiazepines-elderly`, `beers-antipsychotics-elderly`, `pregnancy-warfarin-teratogenic`, `pregnancy-valproate-teratogenic`, `pregnancy-sraa-teratogenic`, `hepatic-valproate-childpugh`, `hepatic-paracetamol-childpugh`, `start-af-anticoagulation`, `start-hypothyroid-levothyroxine`, `start-acs-antiplatelet`, y grupos `ssri`, `sulfonylureas`, `systemic-corticosteroids`).

5. `app/src/domain/pharma/corePack.ts`: ensamblar `CORE_PHARMA_CATALOG` (`version: '2.0.0-core'`) desde los 4 archivos de `./packs/` manteniendo `createCoreCatalogIndex()`.
6. `app/src/domain/pharma/conditions.ts`: añadir `{ code: 'atrial_fibrillation', label: 'Fibrilación auricular / anticoagulación' }`, `{ code: 'hypothyroidism', label: 'Hipotiroidismo' }`, `{ code: 'psychosis', label: 'Psicosis / agitación' }`, `{ code: 'uti', label: 'Infección urinaria' }`.

- [ ] **Step 4: Verificar tests GREEN, lint y build**

Run (desde `app/`): `npx vitest run src/domain/pharma && npx oxlint src/domain/pharma && npm run build`
Expected: PASS (0 errores).

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/packs app/src/domain/pharma/corePack.ts app/src/domain/pharma/conditions.ts app/src/domain/pharma/corePack.test.ts app/src/domain/pharma/conditions.test.ts
git commit -m "feat(pharma): modularize and expand Core Pack v2 across acute, chronic, mental health, and antimicrobials"
```

---

### Task 2: Tri-estado Embarazo/Lactancia, Sugerencias Difusas y Resumen Clínico (`input.ts`)

**Files:**
- Modify: `app/src/domain/pharma/input.ts`
- Modify: `app/src/domain/pharma/index.ts`
- Modify: `app/src/domain/pharma/input.test.ts`

**Interfaces:**
- Consumes: `CatalogIndex`, `normalizePharmaText` (`./catalog`); `DrugEntry`, `EvaluationReport`, `PatientContext`, `PatientMedicationInput` (`./types`); `UncoveredRule`, `type MissingFlag` (`./coverage`).
- Produces:
  - `export type PharmaTriState = '' | 'yes' | 'no'`
  - `PatientContextParts`: `pregnant: PharmaTriState | boolean`, `breastfeeding: PharmaTriState | boolean` (mantiene compatibilidad temporal con callers boolean hasta Task 6)
  - `suggestClosestMedications(query: string, catalogIndex: CatalogIndex, limit?: number): PharmaSuggestion[]`
  - `formatClinicalSummary(parts: { resolvedDrugs: readonly DrugEntry[]; conditionLabels: readonly string[]; report: EvaluationReport; uncoveredRules: readonly UncoveredRule[]; unresolvedQueries: readonly string[] }): string`
  - Exportados desde `app/src/domain/pharma/index.ts`.

- [ ] **Step 1: Escribir tests fallidos en `app/src/domain/pharma/input.test.ts` (RED)**

Agregar bloques `describe` cubriendo:
1. `buildPatientContext` con `PharmaTriState`: `''` → `undefined`, `'yes'` → `true`, `'no'` → `false`, e integración con `describeUncoveredRules` verificando que con `efavirenz` + `'hiv'` y `pregnant: ''` reporta `'pregnant'`, mientras `'no'` la omite.
2. `suggestClosestMedications`: `'metfomina'` sugiere `Metformina`, `'simvasttina'` sugiere `Simvastatina`, `'amoxcilina'` sugiere `Amoxicilina / Ácido clavulánico`, ignora consultas `< 3` caracteres (`'me'`), no duplica coincidencias y retorna `[]` para texto completamente ajeno (`'zzzzxxxxx'`).
3. `formatClinicalSummary`: incluye fármacos resueltos por DCI, diagnósticos activos, alertas críticas/altas, conteo de reglas no cubiertas y entradas no reconocidas sin incluir PII ni etiquetas vacías innecesarias.

- [ ] **Step 2: Ejecutar test para confirmar RED**

Run (desde `app/`): `npx vitest run src/domain/pharma/input.test.ts`
Expected: FAIL (`suggestClosestMedications` y `formatClinicalSummary` no exportados).

- [ ] **Step 3: Implementar en `app/src/domain/pharma/input.ts` y exportar en `index.ts`**

- Definir `export type PharmaTriState = '' | 'yes' | 'no'`.
- Helper `resolveTriState(val: PharmaTriState | boolean): boolean | undefined`: `val === true || val === 'yes' ? true : val === false || val === 'no' ? false : undefined`.
- Implementar distancia Damerau-Levenshtein acotada (`damerauLevenshtein(a, b, maxDist)`) con early-exit cuando `Math.abs(a.length - b.length) > maxDist`. Tolerancia `maxDist = normalized.length >= 7 ? 2 : 1` (exigiendo `normalized.length >= 3`). Ordenar por menor distancia, luego longitud más cercana, deduplicado por `suggestionKey` y recortado a `limit` (`<= 0` → `[]`).
- Implementar `formatClinicalSummary(...)` con secciones claras en español (`Esquema`, `Condiciones`, `Alertas críticas/altas`, `Parámetros faltantes`, `No reconocidos`), usando `MISSING_FLAG_LABEL` coherente.
- Exportar `suggestClosestMedications`, `formatClinicalSummary`, `type PharmaTriState` en `app/src/domain/pharma/index.ts`.

- [ ] **Step 4: Verificar tests GREEN, lint y build**

Run (desde `app/`): `npx vitest run src/domain/pharma/input.test.ts && npx oxlint src/domain/pharma && npm run build`
Expected: PASS (exit `0`).

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/input.ts app/src/domain/pharma/index.ts app/src/domain/pharma/input.test.ts
git commit -m "feat(pharma): add tri-state pregnancy/lactation coercion, fuzzy suggestions, and clinical summary formatter"
```

---

### Task 3: Caché Local Dexie `version(7)` (`db.ts` + `pharmaCatalog.ts`)

**Files:**
- Modify: `app/src/db/db.ts`
- Create: `app/src/db/pharmaCatalog.ts`
- Create: `app/src/db/pharmaCatalog.test.ts`
- Modify: `app/src/db/exportImport.test.ts`

**Interfaces:**
- Consumes: `db`, `KbDatabase` (`./db`); `CORE_PHARMA_CATALOG`, `createCatalogIndex`, `mergeCatalogWithIngested`, `normalizePharmaText`, `type CatalogIndex`, `type CatalogStore`, `type CombinationProduct`, `type DrugEntry` (`../domain/pharma`).
- Produces (`app/src/db/pharmaCatalog.ts`):
  - `DexiePharmaCatalogStore` (`CatalogStore` + `loadCombinations`, `saveIngestedBatch`, `clearCache`, `countCached`)
  - `createDexiePharmaCatalogStore(): DexiePharmaCatalogStore`
  - `buildStubDrugsForCombinations(combos: readonly CombinationProduct[], existingIds: ReadonlySet<string>): DrugEntry[]`
  - `loadMergedCatalogIndex(): Promise<CatalogIndex>`

- [ ] **Step 1: Escribir `app/src/db/pharmaCatalog.test.ts` y ampliar `app/src/db/exportImport.test.ts` (RED)**

En `pharmaCatalog.test.ts` (usando `fake-indexeddb/auto` como los demás tests de `src/db/`):
1. `saveDrugEntry` y `load()` persisten un `DrugEntry` de CIMA/openFDA en `db.pharma_drugs` y lo recuperan tras nueva consulta.
2. `saveIngestedBatch` con combinaciones del ISP (`parseIspChileCsv`) crea automáticamente stubs `DrugEntry` (`provenance.source === 'isp_cens'`, `coverage.hasCypProfile === false`) para componentes ausentes de Core Pack, permitiendo que `loadMergedCatalogIndex()` resuelva la combinación completa.
3. `loadMergedCatalogIndex()` respeta prioridad absoluta de Core Pack: guardar un fármaco con `id: 'ritonavir'` y `cypRoles: []` en `pharma_drugs` no borra los `cypRoles` ni `indications` curados de `CORE_PHARMA_CATALOG`.
4. `countCached()` y `clearCache()` reportan y limpian ambas tablas (`pharma_drugs`, `pharma_combinations`).

En `exportImport.test.ts`: insertar un registro en `db.pharma_drugs` antes de `buildExportZip()` y afirmar que ninguna entrada del zip contiene `pharma_drugs` ni `pharma_combinations`.

- [ ] **Step 2: Ejecutar tests para confirmar RED**

Run (desde `app/`): `npx vitest run src/db/pharmaCatalog.test.ts src/db/exportImport.test.ts`
Expected: FAIL (`Cannot find module './pharmaCatalog'` y falta `db.pharma_drugs`).

- [ ] **Step 3: Agregar `version(7)` en `app/src/db/db.ts` e implementar `app/src/db/pharmaCatalog.ts`**

En `app/src/db/db.ts`:
- Importar `type CombinationProduct, type DrugEntry` desde `'../domain/pharma'`.
- Declarar propiedades `pharma_drugs!: Table<DrugEntry, string>` y `pharma_combinations!: Table<CombinationProduct, string>`.
- Agregar:
```ts
    this.version(7).stores({
      pharma_drugs: 'id, inn, *atcCodes',
      pharma_combinations: 'id, displayName',
    })
```
En `app/src/db/pharmaCatalog.ts`:
- `buildStubDrugsForCombinations(combos, existingIds)`: para cada `componentId` no presente en `existingIds`, construir `DrugEntry` mínimo (`inn`: capitalizado desde slug reemplazando `-` por espacio, `atcCodes: []`, `synonyms: []`, `cypRoles: []`, `acbScore: 0`, `indications: []`, `coverage: { hasStructuredIndications: false, hasCypProfile: false }`, `provenance: { source: 'isp_cens' }`).
- `saveIngestedBatch` en transacción `db.transaction('rw', db.pharma_drugs, db.pharma_combinations, ...)` usando `bulkPut`.
- `loadMergedCatalogIndex()`: carga `pharma_drugs` + `pharma_combinations`, construye un `KnowledgeCatalog` auxiliar con listas vacías de reglas y devuelve `createCatalogIndex(mergeCatalogWithIngested(CORE_PHARMA_CATALOG, ingested))`.

- [ ] **Step 4: Verificar tests GREEN, lint y build**

Run (desde `app/`): `npx vitest run src/db/pharmaCatalog.test.ts src/db/exportImport.test.ts && npx oxlint src/db/db.ts src/db/pharmaCatalog.ts && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/db/db.ts app/src/db/pharmaCatalog.ts app/src/db/pharmaCatalog.test.ts app/src/db/exportImport.test.ts
git commit -m "feat(pharma): add Dexie v7 cache tables and merged catalog store excluded from backups"
```

---

### Task 4: Proxy CORS Autenticado `/api/pharma/cima/[[path]]` (`functions/api/pharma/cima/[[path]].ts`)

**Files:**
- Create: `app/functions/api/pharma/cima/[[path]].ts`
- Create: `app/functions/api/pharma/cima/cima.test.ts`

**Interfaces:**
- Consumes: `readAuthSessionCookie` (`../../auth/_session`); `jsonResponse`, `type CfPagesContext` (`../../oauth/_shared`); `type DecksDb` (`../../decks`).
- Produces: Cloudflare Pages handler `onRequest(context)` aceptando `GET /api/pharma/cima/medicamentos?nombre=...` y `GET /api/pharma/cima/medicamento?nregistro=...`.

- [ ] **Step 1: Escribir tests en `app/functions/api/pharma/cima/cima.test.ts` (RED)**

Probar con mock de `fetch`, `createAuthCookieHeader` y `DecksDb` (siguiendo `functions/api/decks.test.ts`):
1. `405` si método !== `GET`.
2. `401` si falta cookie de sesión Google o `OAUTH_COOKIE_SECRET`.
3. `400` en ruta fuera de allowlist (`/api/pharma/cima/otro`), parámetro vacío o `nregistro` inválido (p. ej. `../etc/passwd`, `?url=https://evil.com`).
4. `429` cuando `rate_limits` excede el cupo por minuto.
5. `200` en `/api/pharma/cima/medicamentos?nombre=tramadol` y `/api/pharma/cima/medicamento?nregistro=12345`, verificando que la URL enviada a `fetch` inicia estrictamente con `https://cima.aemps.es/cima/rest/...`.
6. `502` si upstream CIMA falla / timeout.

- [ ] **Step 2: Ejecutar test para confirmar RED**

Run (desde `app/`): `npx vitest run functions/api/pharma/cima/cima.test.ts`
Expected: FAIL (módulo inexistente).

- [ ] **Step 3: Implementar `app/functions/api/pharma/cima/[[path]].ts`**

- Exponer `CimaProxyEnv { OAUTH_COOKIE_SECRET?: string; DECKS_DB?: DecksDb }` y `onRequest(context: CfPagesContext & { env: CimaProxyEnv; params?: { path?: string | string[] }; fetcher?: typeof fetch })` (permitiendo inyectar `fetcher` o usar `globalThis.fetch` para tests limpios sin mutar globals).
- Validar método `GET`, sesión con `readAuthSessionCookie`, rate limit por email cuando exista `DECKS_DB`, y allowlist estricta de endpoint (`medicamentos` → `nombre` 1..120 chars; `medicamento` → `nregistro` `^[A-Za-z0-9_-]{1,32}$`).
- Upstream fetch con `AbortSignal.timeout(8000)` / `AbortController`, devolviendo JSON con `Cache-Control: no-store, private`.

- [ ] **Step 4: Verificar tests GREEN, lint y build**

Run (desde `app/`): `npx vitest run functions/api/pharma/cima/cima.test.ts && npx oxlint functions/api/pharma && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/functions/api/pharma/cima/[[path]].ts app/functions/api/pharma/cima/cima.test.ts
git commit -m "feat(pharma): add authenticated allowlisted CIMA CORS proxy on Cloudflare Pages"
```

---

### Task 5: Visor de Monografías, Sugerencias Difusas, Búsqueda Online e Importador CSV en UI

**Files:**
- Create: `app/src/components/pharma/DrugMonographPanel.tsx`
- Modify: `app/src/components/pharma/PharmaMedicationPicker.tsx`

**Interfaces:**
- Consumes: `CatalogIndex`, `DrugEntry`, `PharmaSuggestion`, `ResolutionResult`, `splitPastedMedicationText`, `suggestClosestMedications`, `suggestMedications` (`../../domain/pharma`); `CLINICAL_FIELD_CLASS`, `PILL_BTN_PRIMARY`, `PILL_BTN_SECONDARY` (`../common/DialogModal`).
- Produces:
  - `DrugMonographPanelProps { drug: DrugEntry; onClose: () => void }`
  - `PharmaMedicationPickerProps` extendido con props opcionales limpias:
    - `onSelectMonograph?: (drugId: string) => void`
    - `selectedMonographDrugId?: string | null`
    - `onLookupOnline?: (query: string) => void`
    - `lookingUpQuery?: string | null`
    - `lookupNotice?: string | null`
    - `onImportIspCsv?: (csvText: string) => void`
    - `cachedCount?: { drugs: number; combinations: number }`
    - `onClearCache?: () => void`

- [ ] **Step 1: Crear `app/src/components/pharma/DrugMonographPanel.tsx`**

Renderiza tarjeta clínica accesible (`data-testid="pharma-monograph-panel"`) mostrando `drug.inn`, código(s) ATC, fuente (`drug.provenance.source` legible: `Core Pack`, `CIMA AEMPS`, `openFDA`, `RxClass`, `ISP Chile`), secciones presentes de `drug.monographText` (`indications`, `posology`, `contraindications`, `interactions`) con recorte seguro legible si son muy extensas, enlace seguro `target="_blank" rel="noopener noreferrer"` si existe `referenceUrl`, y botón `"Cerrar ficha"`.

- [ ] **Step 2: Extender `app/src/components/pharma/PharmaMedicationPicker.tsx`**

1. Navegación con teclado (`activeSuggestionIdx`): `ArrowDown` / `ArrowUp` mueven foco lógico en `suggestions`, `aria-activedescendant` o resaltado visual, `Enter` elige la sugerencia resaltada si existe (reseteando índice al cambiar `query`).
2. Chips resueltos: cuando el fármaco en `catalogIndex.drugsById` tiene `monographText` o `provenance.referenceUrl` (y `onSelectMonograph` fue pasado), agregar botón compacto `"Ver ficha"` (`aria-label={`Ver ficha de ${chipLabel}`}`) junto al botón quitar.
3. Bloque `pharma-unresolved-list`:
   - Calcular `closest = suggestClosestMedications(originalQuery, catalogIndex, 3)` y mostrar `"Quizás quisiste decir:"` con chips clickeables que llaman `onEditUnresolved(originalQuery, suggestion.label)`.
   - Botón `"Buscar online"` (`data-testid={`pharma-lookup-${idx}`}`) cuando `onLookupOnline` exista, mostrando `"Buscando…"` mientras `lookingUpQuery === originalQuery`.
4. Barra de utilidades del picker (junto a `"Pegar lista"`): botón `"Importar CSV ISP"` activando `<input type="file" accept=".csv,text/csv" className="hidden" />` que lee `file.text()` y llama `onImportIspCsv`, más badge de caché (`Caché: {drugs} fármacos · {combinations} combos`) y botón `"Limpiar caché"` si `drugs + combinations > 0`.
5. Mostrar `lookupNotice` en caja informativa/advertencia si está presente.

- [ ] **Step 3: Verificar compilación, lint y tests existentes**

Run (desde `app/`): `npx oxlint src/components/pharma && npm run build && npx vitest run src/components/pharma`
Expected: PASS (0 warnings, 0 errors).

- [ ] **Step 4: Commit**

```bash
git add app/src/components/pharma/DrugMonographPanel.tsx app/src/components/pharma/PharmaMedicationPicker.tsx
git commit -m "feat(pharma): add monograph panel, fuzzy typo chips, keyboard nav, online lookup trigger, and ISP CSV UI"
```

---

### Task 6: Orquestación en `PharmaCheckModal.tsx` y Contratos (`PharmaCheckModal.test.ts`)

**Files:**
- Modify: `app/src/components/pharma/PharmaCheckModal.tsx`
- Modify: `app/src/components/pharma/PharmaCheckModal.test.ts`

**Interfaces:**
- Consumes: `createDexiePharmaCatalogStore`, `loadMergedCatalogIndex`, `type DexiePharmaCatalogStore` (`../../db/pharmaCatalog`); `createOnlineIngestor`, `parseIspChileCsv`, `formatClinicalSummary`, `CORE_PHARMA_CATALOG`, `type PharmaTriState` (`../../domain/pharma`); `DrugMonographPanel` (`./DrugMonographPanel`).
- Produces: `PharmaCheckModal` sin cambios en `PharmaCheckModalProps` (`{ isOpen: boolean; onClose: () => void }`), manteniendo montaje síncrono inmediato en `CORE_PHARMA_CATALOG` + hidratación asíncrona de caché Dexie en navegador.

- [ ] **Step 1: Ampliar `app/src/components/pharma/PharmaCheckModal.test.ts` (RED)**

Agregar contratos `renderToStaticMarkup` verificando:
1. Los controles de `Embarazo` (`pharma-pregnant-select`) y `Lactancia` (`pharma-breastfeeding-select`) se renderizan como `<select>` con opción `"No evaluado"` seleccionada por defecto (y ya NO son checkboxes booleanos por defecto `false`).
2. El modal expone `aria-labelledby="pharma-check-modal-title"`, el botón `"Copiar resumen"` y `"Importar CSV ISP"`.
3. `DrugMonographPanel` renderiza secciones `contraindications` / `interactions` / `referenceUrl` y botón `"Cerrar ficha"`.
4. `PharmaMedicationPicker` renderiza `"Quizás quisiste decir"` para `"metfomina"` y botón `"Buscar online"` en `pharma-unresolved-list`.

- [ ] **Step 2: Ejecutar test para confirmar RED**

Run (desde `app/`): `npx vitest run src/components/pharma/PharmaCheckModal.test.ts`
Expected: FAIL (aún usa checkboxes para embarazo/lactancia y faltan botones/paneles nuevos).

- [ ] **Step 3: Actualizar `app/src/components/pharma/PharmaCheckModal.tsx`**

1. Sustituir `const catalogIndex = createCoreCatalogIndex()` global por `const fallbackIndex = createCoreCatalogIndex()` + estado `const [catalogIndex, setCatalogIndex] = useState<CatalogIndex>(fallbackIndex)` y `const [cachedCount, setCachedCount] = useState({ drugs: 0, combinations: 0 })` hidratados en `useEffect` al montar `PharmaCheckModalContent` (con flag `cancelled` para evitar updates post-unmount y `try/catch` seguro si IndexedDB no está disponible en SSR/Node).
2. Cambiar `pregnant` y `breastfeeding` a `useState<PharmaTriState>('')` y usar `<select>` con opciones `''` (`No evaluado`), `'yes'` (`Sí`), `'no'` (`No`), `data-testid="pharma-pregnant-select"` y `data-testid="pharma-breastfeeding-select"`. Resetear ambos a `''` en `handleReset`.
3. Handlers nuevos:
   - `handleLookupOnline(query)`: crea/reusa `createOnlineIngestor({ cimaProxyBaseUrl: '/api/pharma/cima' })` + `createDexiePharmaCatalogStore()`, ejecuta `ingestDrug(query, store)`, actualiza `catalogIndex` con `loadMergedCatalogIndex()` y `cachedCount`; si `warnings` incluye `HTTP 401`, formatea aviso claro indicando que CIMA requiere sesión Google mientras RxNorm/openFDA permanecen disponibles.
   - `handleImportIspCsv(csvText)`: parsea con `parseIspChileCsv`, llama `store.saveIngestedBatch`, recarga `catalogIndex` y muestra resumen de importación en `lookupNotice`.
   - `handleClearCache()`: `store.clearCache()`, restablece `catalogIndex` al `fallbackIndex` y limpia `selectedMonographDrugId`.
   - `handleCopySummary()`: usa `formatClinicalSummary(...)`, copia con `navigator.clipboard?.writeText`, y muestra confirmación temporal `"Resumen copiado"`.
4. Renderizar `<DrugMonographPanel>` cuando `selectedMonographDrug` exista, y pasar `titleId="pharma-check-modal-title"` a `<BaseModal>`.

- [ ] **Step 4: Verificar tests GREEN, lint y build**

Run (desde `app/`): `npx vitest run src/components/pharma/PharmaCheckModal.test.ts && npm test && npx oxlint src/components/pharma && npm run build`
Expected: PASS (todos los tests unitarios pasan, 0 errores de lint, build exitoso).

- [ ] **Step 5: Commit**

```bash
git add app/src/components/pharma/PharmaCheckModal.tsx app/src/components/pharma/PharmaCheckModal.test.ts
git commit -m "feat(pharma): integrate Dexie merged catalog, tri-state flags, monograph viewer, online lookup, and CSV import in PharmaCheckModal"
```

---

### Task 7: Playwright E2E y Verificación Integral (`app/e2e/pharma-check.spec.ts`)

**Files:**
- Modify: `app/e2e/pharma-check.spec.ts`

**Interfaces:**
- Consumes: UI completa de `PharmaCheckModal`, `PharmaMedicationPicker`, `DrugMonographPanel`, `KbDatabase v7`.
- Produces: Cobertura E2E en Chromium de Core Pack v2, tri-estado embarazo, sugerencias difusas, importación CSV ISP persistente en Dexie e ingestión online simulada con `page.route`.

- [ ] **Step 1: Ampliar `app/e2e/pharma-check.spec.ts`**

Mantener intactos los 4 tests existentes y agregar 3 nuevos flujos E2E:
1. **Core Pack v2 + tri-estado de embarazo (`Warfarina`):** agrega `Warfarina`, verifica que `Sin embarazo:` aparece cuando `pharma-pregnant-select` está en `''` (`No evaluado`), cambia a `'yes'` y verifica alerta crítica de teratogenicidad con `Fármacos: Warfarina`, luego cambia a `'no'` y verifica que desaparecen tanto la alerta de embarazo como `Sin embarazo:`.
2. **Sugerencias difusas `"¿Quisiste decir…?"` y navegación con teclado:** ingresa `'metfomina'` en no resueltos, pulsa el chip sugerido `'Metformina'` en `"Quizás quisiste decir"` sin reescribir texto y verifica resolución inmediata.
3. **Importación CSV ISP Chile en Dexie + Búsqueda online mockeada (`page.route`) + Visor de monografía:**
   - Sube un archivo CSV ISP sintético (`Producto;Principio Activo\nCardioX;Propranolol`), verifica que `'CardioX'` se resuelve inmediatamente a `'Propranolol'` y tras cerrar/reabrir el modal persiste en caché local hasta pulsar `'Limpiar caché'`.
   - Intercepta con `page.route` `/api/pharma/cima/**`, `rxnav.nlm.nih.gov/**` y `api.fda.gov/**`, pulsa `"Buscar online"` sobre un fármaco externo (`pregabalina`), verifica que pasa a resueltos con `CIMA AEMPS` y al pulsar `"Ver ficha"` se despliega el visor de monografía con su texto clínico.

- [ ] **Step 2: Ejecutar suite completa (Vitest + Oxlint + Build + Playwright E2E)**

Run (desde `app/`):
- `npm test`
- `npm run lint`
- `npm run build`
- `npx playwright test e2e/pharma-check.spec.ts --reporter=list`

Expected: todos en verde (`exit 0`), 0 errores en `oxlint`, 7/7 tests Playwright pasando en Chromium.

- [ ] **Step 3: Commit**

```bash
git add app/e2e/pharma-check.spec.ts
git commit -m "test(e2e): cover Core Pack v2, tri-state flags, fuzzy suggestions, ISP CSV import, and online lookup"
```
