# Catálogo Farmacoterapéutico Extendido Masivo y Prevención de Polifarmacia v4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Escalar el catálogo farmacéutico offline de SINDECON de 278 a **~2.500–5.000+ principios activos** combinando `AEMPS CIMA Nomenclátor` (`prescripcion.zip`), `RxNav/RxClass` (WHO ATC) y `openFDA NDC` (CC0) en un chunk *lazy* separado (`extendedCatalog.ts` vía `import()` dinámico), manteniendo `0` bytes extra en el bundle crítico `index.js`, evitando falsas ambigüedades/latencia al escalar y ampliando reglas de polifarmacia/desprescripción en `rules.ts` y UI.

**Architecture:** Un script reproducible Node ESM (`app/scripts/build-extended-pharma.mjs`, solo módulos estándar + `fetch` nativo) genera `app/src/domain/pharma/packs/extendedCatalog.ts` (`EXTENDED_PHARMA_DRUGS`). `app/src/domain/pharma/extendedLoader.ts` expone `loadExtendedPharmaDrugs()` cacheando en memoria `import('./packs/extendedCatalog')`, que `app/src/db/pharmaCatalog.ts` fusiona con prioridad estricta `Core v3 > ISP Chile > Extended > Dexie v7`. `input.ts`, `resolver.ts` y `coverage.ts` añaden poda rápida Damerau-Levenshtein, matching por límite de palabra en tokens cortos, ranking `Core > ATC > Nominal`, y helper compartido `summarizeDeprescribing`. `rules.ts` añade 7 grupos de duplicidad cruzada, blindaje de Litio (`N05AN01`) y ticagrelor/prasugrel, y reglas DDI/Beers/Renal para DOACs, ARNI, Litio, Metotrexato y relajantes musculares/urológicos.

**Tech Stack:** Node ESM (`node:zlib`, `node:fs`, `node:child_process`/`tar`), React `^19.2.8`, TypeScript `~6.0.2` (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`), Vite/Workbox PWA, Dexie `^4.4.5`, Vitest `^4.1.11`, Playwright `^1.62.1`, oxlint `^1.75.0`.

**Spec:** [docs/superpowers/specs/2026-12-08-pharma-v4-extended-catalog-design.md](../specs/2026-12-08-pharma-v4-extended-catalog-design.md)

## Global Constraints

- **Strict TypeScript (`app/tsconfig.app.json`):** `erasableSyntaxOnly: true`, `verbatimModuleSyntax: true` (`import type` obligatorio), `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Aislamiento del dominio:** ningún archivo bajo `app/src/domain/pharma/` puede importar `react`, `dexie`, `components/`, `db/`, `hooks/` ni APIs del DOM.
- **Sin nuevas dependencias npm:** no modificar `package.json` ni `package-lock.json` para instalar librerías ZIP/XML/fuzzy.
- **Disparo manual online:** cero llamadas de red en `onChange` o montaje del modal (`import()` dinámico es carga de asset local precacheado por PWA).
- **Licencias y privacidad:** 0 fuentes `NC`, 0 PII en sesiones o consultas.
- **Comandos:** ejecutar siempre desde `app/` (`Set-Location app; npx vitest run ...`, `npm test`, `npm run lint`, `npm run build`).

---

### Task 1: Generador reproducible multi-fuente (`build-extended-pharma.mjs`) y `packs/extendedCatalog.ts`

**Files:**
- Create: `app/scripts/build-extended-pharma.mjs`
- Create: `app/src/domain/pharma/packs/extendedCatalog.ts`
- Create: `app/src/domain/pharma/extendedCatalog.test.ts`

**Interfaces:**
- Produces en `app/src/domain/pharma/packs/extendedCatalog.ts`:
  - `export const EXTENDED_PHARMA_DRUGS: readonly DrugEntry[]` (formato tabular interno `[id, inn, synonyms, atcCodes]` expandido con `provenance: { source: 'external_pack' }`, `coverage: { hasStructuredIndications: false, hasCypProfile: false }`).

- [ ] **Step 1: Escribir `app/src/domain/pharma/extendedCatalog.test.ts` fallido**

```ts
import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested } from './catalog'
import { CORE_PHARMA_CATALOG } from './corePack'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import { resolveMedications } from './resolver'

describe('EXTENDED_PHARMA_DRUGS', () => {
  it('aporta al menos 2000 fármacos únicos con formato ATC válido sin romper el Core Pack', () => {
    expect(EXTENDED_PHARMA_DRUGS.length).toBeGreaterThanOrEqual(2000)

    const ids = EXTENDED_PHARMA_DRUGS.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)

    const atcRegex = /^[A-Z]\d{2}[A-Z]{2}\d{2}$/
    for (const drug of EXTENDED_PHARMA_DRUGS) {
      expect(drug.inn.trim().length).toBeGreaterThan(0)
      expect(drug.provenance.source).toBe('external_pack')
      expect(drug.coverage.hasCypProfile).toBe(false)
      expect(drug.coverage.hasStructuredIndications).toBe(false)
      for (const code of drug.atcCodes) {
        expect(code).toMatch(atcRegex)
      }
    }

    const merged = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS)
    const index = createCatalogIndex(merged)

    // Core Pack conserva fuente 'core' y perfil clínico curado
    expect(index.drugsById.get('atorvastatina')?.provenance.source).toBe('core')
    expect(index.drugsById.get('atorvastatina')?.cypRoles.length).toBeGreaterThan(0)

    // Nuevos fármacos internacionales resuelven en español o inglés y traen código ATC
    const resolved = resolveMedications(
      ['Empagliflozina', 'Rivaroxaban', 'Dabigatran', 'Semaglutida', 'Sitagliptina', 'Litio', 'Ciclobenzaprina', 'Ticagrelor', 'Prasugrel', 'Adalimumab'],
      index,
    )
    expect(resolved.unresolved).toEqual([])
    expect(resolved.ambiguous).toEqual([])
    for (const item of resolved.resolved) {
      const entry = index.drugsById.get(item.medication.drugId)
      expect(entry?.atcCodes.length).toBeGreaterThan(0)
    }
  })
})
```

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/domain/pharma/extendedCatalog.test.ts`
Expected: FAIL (`Cannot find module './packs/extendedCatalog'`).

- [ ] **Step 3: Escribir `app/scripts/build-extended-pharma.mjs` y generar `extendedCatalog.ts`**

El script debe:
1. Descargar `https://listadomedicamentos.aemps.gob.es/prescripcion.zip` con cabecera `User-Agent: Mozilla/5.0` y extraer (`tar -xf` en directorio temporal o lector ZIP estándar de Node) `DICCIONARIO_ATC.xml`, `DICCIONARIO_PRINCIPIOS_ACTIVOS.xml` y `Prescripcion.xml`.
   - De `DICCIONARIO_ATC.xml` (`<atc><codigoatc>A01AA01</codigoatc><descatc>A01AA01 - Fluoruro de sodio</descatc></atc>`): obtener el mapa maestro completo de ~6.000 códigos WHO ATC de nivel 5 (`^[A-Z]\d{2}[A-Z]{2}\d{2}$`) con su denominación oficial en español. Filtrar combinaciones explícitas con `,` / ` y ` / `/` / `comb` cuando correspondan a asociaciones multifármaco (manteniendo las combinaciones clásicas si ya tienen entrada única, o mejor aún: limitar a monofármacos y combinaciones relevantes con ATC propio como `C09DX04` Sacubitrilo y valsartán).
   - De `DICCIONARIO_PRINCIPIOS_ACTIVOS.xml` (`<codigoprincipioactivo>`, `<principioactivo>`) + `Prescripcion.xml` (`<prescription>` con `<cod_sitreg>1</cod_sitreg>` y `<nro_pactiv>1</nro_pactiv>`): asociar marcas comerciales vigentes españolas (`<des_nomco>`, limpiando forma farmacéutica/dosis/laboratorio/EFG) al principio activo y código `<cod_atc>`.
2. Descargar `https://download.open.fda.gov/drug/ndc/drug-ndc-0001-of-0001.json.zip` (CC0) y extraer `drug-ndc-0001-of-0001.json`:
   - Filtrar `finished === true`, excluir `product_type === 'HUMAN OTC DRUG'` homeopáticos/cosméticos/bloqueadores (`HOMEOPATHIC`, `SUNSCREEN`, `TOOTHPASTE`) o multi-ingrediente (`active_ingredients.length !== 1`) y capturar `generic_name` + hasta **4 marcas comerciales** (`brand_name` / `brand_name_base`, `length >= 4`, sin stop-words genéricas).
3. Consultar `https://rxnav.nlm.nih.gov/REST/rxclass/allClasses.json?classTypes=ATC1-4` + `classMembers.json` (opcionalmente si `DICCIONARIO_ATC.xml` no cubre nombres en inglés, enlazar nombres RxNorm `IN` con su código ATC para mejorar sinónimos en inglés y unificar variantes ES↔EN comunes como `acetaminophen`↔`paracetamol`, `epinephrine`↔`epinefrina`, `albuterol`↔`salbutamol`, `-ole`↔`-ol`, `-prazole`↔`-prazol`, `litio`/`lithium` -> `N05AN01`, `ticagrelor`, `prasugrel`, `rivaroxaban`, `dabigatran`, `empagliflozina`, `semaglutida`, `sitagliptina`, `sacubitrilo-valsartan`, `ciclobenzaprina`).
4. **Cero colisiones:**
   - Leer `CORE_PHARMA_CATALOG` IDs/INNs/sinónimos existentes (o `packs/*.ts`) para: (a) cuando un principio activo ya existe en Core/ISP, no duplicar ni contaminar con ID distinto (solo aportar sinónimos limpios si no colisionan, o usar el `id` existente para que `mergeCatalogWithIngested` preserve Core); (b) descartar cualquier sinónimo que pertenezca a `>= 2` fármacos distintos o coincida con algún nombre/sinónimo de otro fármaco en Core/ISP/Extended.
5. Ejecutar `node app/scripts/build-extended-pharma.mjs` para generar `app/src/domain/pharma/packs/extendedCatalog.ts` y verificar conteo (~2.500–5.000 fármacos) y tamaño.

- [ ] **Step 4: Verificar `extendedCatalog.test.ts` y `oxlint`**

Run: `Set-Location app; npx vitest run src/domain/pharma/extendedCatalog.test.ts; npx oxlint src/domain/pharma/packs/extendedCatalog.ts src/domain/pharma/extendedCatalog.test.ts`
Expected: PASS y `0 warnings, 0 errors`.

- [ ] **Step 5: Commit**

```bash
git add app/scripts/build-extended-pharma.mjs app/src/domain/pharma/packs/extendedCatalog.ts app/src/domain/pharma/extendedCatalog.test.ts
git commit -m "feat(pharma): add reproducible multi-source generator and extended WHO ATC catalog"
```

---

### Task 2: Escalabilidad del motor a ~3.500+ fármacos (`input.ts`, `resolver.ts`, `coverage.ts`, `index.ts`)

**Files:**
- Modify: `app/src/domain/pharma/input.ts`
- Modify: `app/src/domain/pharma/resolver.ts:49-62`
- Modify: `app/src/domain/pharma/coverage.ts`
- Modify: `app/src/domain/pharma/index.ts`
- Test: `app/src/domain/pharma/input.test.ts`
- Test: `app/src/domain/pharma/resolver.test.ts`

**Interfaces:**
- Produces en `input.ts` / `index.ts`:
  - `export type PharmaSuggestionTier = 'core' | 'atc' | 'nominal'`
  - `PharmaSuggestion.sourceTier?: PharmaSuggestionTier`
  - `suggestMedications` prioriza `core` sobre `atc` y `nominal` dentro de cada grupo (`prefix` primero, `substring` después) usando `classifyDrugCoverage`.
  - `suggestClosestMedications` aplica poda previa a `damerauLevenshtein`: `Math.abs(indexedName.length - key.length) > maxDist` y filtro de al menos 1 bigrama (o primer carácter si longitud 3) compartido cuando `drugsByNormalizedName.size > 500`.
  - `findPartialDrugCandidates` en `resolver.ts` exige límite de palabra cuando `indexedName.length < 6` al evaluar `key.includes(indexedName)`.
- Produces en `coverage.ts` / `index.ts`:
  - `export interface DeprescribingSummary { isPolypharmacy: boolean; duplicateCount: number; beersStoppCount: number; acbTotalScore: number; hasOpportunities: boolean }`
  - `export function summarizeDeprescribing(report: EvaluationReport): DeprescribingSummary`
  - `formatClinicalSummary` en `input.ts` añade línea de oportunidades de desprescripción cuando `summarizeDeprescribing(report).hasOpportunities` es `true`.

- [ ] **Step 1: Escribir tests fallidos en `input.test.ts` y `resolver.test.ts`**

En `app/src/domain/pharma/input.test.ts`:
- Verificar que `suggestMedications('ator', mergedIndex)` retorna `sourceTier: 'core'` para `Atorvastatina` y lo prioriza sobre coincidencias no-core (`sourceTier: 'atc'` / `'nominal'`).
- Verificar que `suggestClosestMedications('empagliflozna', largeIndex)` devuelve `Empagliflozina` correctamente con la poda rápida activa y en `< 50 ms`.
- Verificar que `formatClinicalSummary` incluye `"Oportunidades de desprescripción"` cuando hay duplicidades o alertas `beers_2023`/`stopp_v3`/`anticholinergic_burden` o polifarmacia.

En `app/src/domain/pharma/resolver.test.ts`:
- Verificar que una marca corta de 4–5 letras (ej. `'cura'` o `'oral'`) asociada a otro fármaco no vuelve ambiguo un texto como `'Amoxicilina oral'` (`findPartialDrugCandidates` exige límite de palabra, y si coincide por subcadena dentro de palabra como `'curacion'`, no dispara falso match).

- [ ] **Step 2: Ejecutar tests para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/domain/pharma/input.test.ts src/domain/pharma/resolver.test.ts`
Expected: FAIL (`sourceTier` undefined, resumen sin desprescripción, subcadena corta match erróneo).

- [ ] **Step 3: Implementar mejoras en `coverage.ts`, `input.ts`, `resolver.ts` e `index.ts`**

En `coverage.ts`:
- Implementar y exportar `DeprescribingSummary` y `summarizeDeprescribing(report: EvaluationReport)` contando:
  - `duplicateCount = report.polypharmacySummary.duplicateAtcGroups.length + report.alerts.filter((a) => a.category === 'exact_duplication').length`
  - `beersStoppCount = report.alerts.filter((a) => a.category === 'beers_2023' || a.category === 'stopp_v3').length`
  - `acbTotalScore = report.polypharmacySummary.acbTotalScore`
  - `hasOpportunities = report.polypharmacySummary.isPolypharmacy || duplicateCount > 0 || beersStoppCount > 0 || acbTotalScore >= 2`

En `input.ts`:
- Añadir `sourceTier` (`'core' | 'atc' | 'nominal'`) a `PharmaSuggestion` y ordenar en `suggestMedications` poniendo `'core'` antes que `'atc'` y `'nominal'` en `prefix` y `remaining`.
- En `suggestClosestMedications`: antes de `damerauLevenshtein(key, indexedName, maxDist)`, comprobar `if (Math.abs(indexedName.length - key.length) > maxDist) continue` y, cuando `catalogIndex.drugsByNormalizedName.size > 500`, verificar que compartan al menos un bigrama (o carácter inicial para longitud `< 4`).
- En `formatClinicalSummary`: cuando `summarizeDeprescribing(parts.report).hasOpportunities`, añadir línea resumen con conteos de duplicidades, criterios Beers/STOPP y ACB.

En `resolver.ts`:
- En `findPartialDrugCandidates`: reemplazar `key.includes(indexedName)` para `indexedName.length < 6` por regex de límite de palabra escapado (`new RegExp(\`(?:^|[\\s/-])\${escapeRegex(indexedName)}(?:$|[\\s/-])\`)`), y en `indexedName.includes(key)` mantener `key.length >= 4`.

En `index.ts`:
- Exportar `summarizeDeprescribing`, `type DeprescribingSummary` y `type PharmaSuggestionTier`.

- [ ] **Step 4: Ejecutar tests y lint**

Run: `Set-Location app; npx vitest run src/domain/pharma/input.test.ts src/domain/pharma/resolver.test.ts src/domain/pharma/coverage.test.ts; npx oxlint src/domain/pharma`
Expected: PASS y `0 warnings, 0 errors`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/coverage.ts app/src/domain/pharma/input.ts app/src/domain/pharma/resolver.ts app/src/domain/pharma/index.ts app/src/domain/pharma/input.test.ts app/src/domain/pharma/resolver.test.ts
git commit -m "feat(pharma): optimize fuzzy lookup, rank suggestions by coverage tier, and add deprescribing summary"
```

---

### Task 3: Reglas v4 de polifarmacia y clases ATC (`packs/rules.ts` + `extendedCatalog.test.ts` / `corePack.test.ts`)

**Files:**
- Modify: `app/src/domain/pharma/packs/rules.ts`
- Modify: `app/src/domain/pharma/corePack.test.ts`
- Modify: `app/src/domain/pharma/extendedCatalog.test.ts`

**Interfaces:**
- En `CORE_DUPLICATION_GROUPS`:
  - Añadir: `anticoagulants` (`['B01AA', 'B01AE', 'B01AF']`), `opioids` (`['N02A']`), `incretins` (`['A10BJ', 'A10BH']`), `dhp-ccb` (`['C08CA']`), `muscle-relaxants` (`['M03B']`), `laba-inhaled` (`['R03AC']`), `lama-inhaled` (`['R03BB']`).
  - Ajustar `antipsychotics` de `['N05A']` a `['N05AA', 'N05AB', 'N05AC', 'N05AD', 'N05AE', 'N05AF', 'N05AG', 'N05AH', 'N05AL', 'N05AX']` (excluye Litio `N05AN01`).
- En `CORE_DUPLICATION_EXCEPTIONS`:
  - Ampliar `acs-dual-antiplatelet` `allowedDrugIds` con `'prasugrel'`, `'ticagrelor'`.
- En `CORE_PAIR_RULES` y `CORE_CONDITION_RULES`:
  - `ddi-vka-doac-xa` (`B01AA` + `B01AF`), `ddi-vka-doac-thrombin` (`B01AA` + `B01AE`), `ddi-doac-dual-mechanism` (`B01AE` + `B01AF`).
  - `ddi-arni-acei` (`C09DX04` + `C09AA`, `contraindicated`), `ddi-aliskiren-raas` (`C09XA02` + `C09AA` / `C09CA`, `major`).
  - `ddi-lithium-nsaid` (`N05AN01` + `M01A`), `ddi-lithium-raas` (`N05AN01` + `C09AA`/`C09CA`), `ddi-lithium-thiazide` (`N05AN01` + `C03AA`/`C03BA`).
  - `ddi-methotrexate-cotrimoxazole` (`L01BA01`/`L04AX03` + `trimetoprim-sulfametoxazol`), `ddi-methotrexate-nsaid` (`L01BA01`/`L04AX03` + `M01A`).
  - `beers-antipsychotics-elderly`: actualizar `target` usando excepción o cubrir antipsicóticos sin Litio (como `ConditionRiskRule` acepta un solo `RuleTarget`, verificar si `target` requiere mantener `{ atcPrefix: 'N05AH' }` / reglas específicas o añadir soporte en `types.ts`? Si `types.ts` no cambia, reemplazar `beers-antipsychotics-elderly` con `{ atcPrefix: 'N05A' }`? Espera: si un usuario adulto mayor toma `Litio` (`N05AN01`), `{ atcPrefix: 'N05A' }` dispararía `beers-antipsychotics-elderly`! Solución limpia y cero bloat: agregar `excludeTargets?: RuleTarget[]` opcional en `ConditionRiskRule` o usar una regla para `N05AA`/`N05AD`/`N05AH`/`N05AX` — **aún más simple (YAGNI)**: soportar `target` o `targets?: RuleTarget[]` en `ConditionRiskRule`, o reglas por subclase `N05AA`, `N05AD`, `N05AH`, `N05AX`? Mejor: añadir `excludeDrugIds?: string[]` o `targets?: RuleTarget[]` en `ConditionRiskRule`? No — comprobar `coverage.ts` y `engine.ts`! Ambos leen `rule.target`. Si dejamos `beers-antipsychotics-elderly` apuntando a `{ atcPrefix: 'N05AH' }` perdería `risperidona` (`N05AX08`) y `haloperidol` (`N05AD01`)! En cambio, añadir un campo opcional `excludeTarget?: RuleTarget` en `ConditionRiskRule` (`matchesConditionRule` + `describeUncoveredRules`, ~4 líneas en total!) hace que `{ atcPrefix: 'N05A' }` excluya `{ atcPrefix: 'N05AN' }` en **4 líneas** con zero rules duplicated!). *(Aprobar este detalle en `types.ts`, `engine.ts` y `coverage.ts`.)*
  - `beers-muscle-relaxants-elderly` (`M03B`), `beers-urologic-anticholinergics-elderly` (`G04BD`), `renal-dabigatran-egfr-lt30` (`B01AE07`, `maxEgfr: 29`).

- [ ] **Step 1: Escribir tests fallidos en `extendedCatalog.test.ts` y `corePack.test.ts`**

En `extendedCatalog.test.ts`:
- Escenarios integrando `CORE_PHARMA_CATALOG` + `EXTENDED_PHARMA_DRUGS`:
  1. `Rivaroxabán` + `Dabigatrán` → alerta crítica `ddi-doac-dual-mechanism` y duplicidad `Anticoagulantes`.
  2. `Semaglutida` + `Sitagliptina` → duplicidad `Incretinas (GLP-1 / iDPP-4)`.
  3. `Litio` + `Olanzapina` en `>= 65` años → **NO** dispara `antipsychotics` duplicidad ni `beers-antipsychotics-elderly` sobre `Litio` (sí sobre `Olanzapina`); `Litio + Ibuprofeno` → alerta `ddi-lithium-nsaid`.
  4. `Sacubitrilo/Valsartán` (`C09DX04`) + `Enalapril` → alerta crítica `ddi-arni-acei`.
  5. `Metotrexato` + `Cotrimoxazol` → alerta `ddi-methotrexate-cotrimoxazole`.
  6. `Ciclobenzaprina` en `72` años → alerta `beers-muscle-relaxants-elderly`.
  7. `AAS + Ticagrelor` en `acs` → **NO** dispara falsa duplicidad `B01AC`.

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/domain/pharma/extendedCatalog.test.ts src/domain/pharma/corePack.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar `excludeTarget` opcional (`types.ts`, `engine.ts`, `coverage.ts`) y todas las reglas/grupos en `rules.ts`**

Actualizar `ConditionRiskRule` con `excludeTarget?: RuleTarget`, respetarlo en `engine.ts` (`evaluatePatientRegimen`) y `coverage.ts` (`describeUncoveredRules`), y agregar los grupos, excepciones y reglas en `packs/rules.ts` con citas abiertas (`AGS Beers Criteria 2023`, `STOPP/START v3`, `FDA Drug Label / Boxed Warning`, `WHO ATC`).

- [ ] **Step 4: Verificar `src/domain/pharma` completo + `oxlint`**

Run: `Set-Location app; npx vitest run src/domain/pharma; npx oxlint src/domain/pharma`
Expected: PASS y `0 warnings, 0 errors`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/types.ts app/src/domain/pharma/engine.ts app/src/domain/pharma/coverage.ts app/src/domain/pharma/packs/rules.ts app/src/domain/pharma/corePack.test.ts app/src/domain/pharma/extendedCatalog.test.ts
git commit -m "feat(pharma): add cross-subclass polypharmacy groups, DOAC/ARNI/lithium rules, and lithium N05AN exclusion"
```

---

### Task 4: Carga *lazy* (`extendedLoader.ts`) y fusión ordenada en `db/pharmaCatalog.ts`

**Files:**
- Create: `app/src/domain/pharma/extendedLoader.ts`
- Modify: `app/src/domain/pharma/index.ts`
- Modify: `app/src/db/pharmaCatalog.ts`
- Modify: `app/src/db/pharmaCatalog.test.ts`

**Interfaces:**
- Produces en `app/src/domain/pharma/extendedLoader.ts` (reexportado en `index.ts`):
  - `export function loadExtendedPharmaDrugs(): Promise<readonly DrugEntry[]>` (cachea promesa en memoria tras `await import('./packs/extendedCatalog')`).
- En `app/src/db/pharmaCatalog.ts`:
  - `loadMergedCatalogIndex(store)` carga `[loadExtendedPharmaDrugs(), store.load(), store.loadCombinations()]`, fusiona `mergeCatalogWithIngested(CORE_PHARMA_CATALOG, extendedDrugs)` primero y luego `cachedDrugs` de Dexie encima, manteniendo todas las combinaciones.

- [ ] **Step 1: Escribir tests fallidos en `app/src/db/pharmaCatalog.test.ts`**

- Verificar que `loadMergedCatalogIndex()` resuelve fármacos del pack extendido (`Empagliflozina`, `Rivaroxabán`) sin nada en Dexie (`countCached()` sigue en `{ drugs: 0, combinations: 0 }`), preserva el orden `Core > ISP > Extended > Dexie`, y permite enriquecer encima vía Dexie `v7` y limpiar caché sin perder los fármacos extendidos.

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/db/pharmaCatalog.test.ts`
Expected: FAIL (`Empagliflozina` unresolved).

- [ ] **Step 3: Crear `extendedLoader.ts`, reexportar en `index.ts` y actualizar `pharmaCatalog.ts`**

En `extendedLoader.ts`:
```ts
import type { DrugEntry } from './types'

let cachedExtendedPromise: Promise<readonly DrugEntry[]> | null = null

export function loadExtendedPharmaDrugs(): Promise<readonly DrugEntry[]> {
  if (!cachedExtendedPromise) {
    cachedExtendedPromise = import('./packs/extendedCatalog').then(
      (mod) => mod.EXTENDED_PHARMA_DRUGS,
    )
  }
  return cachedExtendedPromise
}
```
En `pharmaCatalog.ts` (`loadMergedCatalogIndex`):
```ts
export async function loadMergedCatalogIndex(
  store: DexiePharmaCatalogStore = createDexiePharmaCatalogStore(),
): Promise<CatalogIndex> {
  const [extendedDrugs, cachedDrugs, cachedCombos] = await Promise.all([
    loadExtendedPharmaDrugs(),
    store.load(),
    store.loadCombinations(),
  ])
  const withExtended = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, extendedDrugs)
  const merged = mergeCatalogWithIngested(withExtended, cachedDrugs)
  return createCatalogIndex({
    ...merged,
    combinations: mergeCombinationsPreservingCore(merged.combinations, cachedCombos),
  })
}
```

- [ ] **Step 4: Verificar `pharmaCatalog.test.ts` y `exportImport.test.ts`**

Run: `Set-Location app; npx vitest run src/db/pharmaCatalog.test.ts src/db/exportImport.test.ts src/domain/pharma; npx oxlint src/domain/pharma src/db/pharmaCatalog.ts src/db/pharmaCatalog.test.ts`
Expected: PASS y `0 warnings, 0 errors`.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pharma/extendedLoader.ts app/src/domain/pharma/index.ts app/src/db/pharmaCatalog.ts app/src/db/pharmaCatalog.test.ts
git commit -m "feat(pharma): lazy-load extended catalog chunk into merged catalog index without polluting Dexie"
```

---

### Task 5: UI de ranking/fuente (`Core`/`ATC`/`EXT`), desprescripción y `handleClearCache` (`PharmaMedicationPicker.tsx`, `PharmaReportPanel.tsx`, `PharmaCheckModal.tsx`)

**Files:**
- Modify: `app/src/components/pharma/PharmaMedicationPicker.tsx`
- Modify: `app/src/components/pharma/PharmaReportPanel.tsx`
- Modify: `app/src/components/pharma/PharmaCheckModal.tsx`
- Modify: `app/src/components/pharma/PharmaCheckModal.test.ts`

**Interfaces:**
- En `PharmaMedicationPicker.tsx`:
  - Desplegable de sugerencias muestra indicador `Core` / `ATC` según `suggestion.sourceTier` (y prop opcional `isLoadingCatalog?: boolean` mostrando estado sutil mientras carga el chunk extendido la primera vez).
  - Chips `'name_only'` muestran `'EXT'` si `drug?.provenance.source === 'external_pack'`, sino `'ISP'`.
- En `PharmaReportPanel.tsx`:
  - Tarjeta `data-testid="pharma-deprescribing-summary"` usando `summarizeDeprescribing(report)` cuando `hasOpportunities` es `true`.
- En `PharmaCheckModal.tsx`:
  - `handleClearCache` llama a `await refreshMergedCatalog()` (después de `await store.clearCache()`) para recargar `Core + Extended` sin perder el catálogo extendido.

- [ ] **Step 1: Escribir tests fallidos en `PharmaCheckModal.test.ts`**

- Verificar:
  1. `PharmaMedicationPicker` renderiza `EXT` (`data-testid="pharma-chip-tier-..."`) para entrada `external_pack` sin ATC, e `ISP` para `isp_cens` sin ATC.
  2. `PharmaReportPanel` renderiza `data-testid="pharma-deprescribing-summary"` cuando hay polifarmacia, duplicidad ATC o alertas Beers/STOPP/ACB, y lo omite cuando el esquema es limpio con `< 5` fármacos.

- [ ] **Step 2: Ejecutar test para confirmar falla inicial**

Run: `Set-Location app; npx vitest run src/components/pharma/PharmaCheckModal.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar cambios en `PharmaMedicationPicker.tsx`, `PharmaReportPanel.tsx` y `PharmaCheckModal.tsx`**

Implementar `sourceTier` pill en sugerencias, etiqueta `ISP`/`EXT`, estado `isLoadingCatalog` discreto, `pharma-deprescribing-summary` y `refreshMergedCatalog()` dentro de `handleClearCache`.

- [ ] **Step 4: Verificar `src/components/pharma` y `oxlint`**

Run: `Set-Location app; npx vitest run src/components/pharma; npx oxlint src/components/pharma`
Expected: PASS y `0 warnings, 0 errors`.

- [ ] **Step 5: Commit**

```bash
git add app/src/components/pharma/PharmaMedicationPicker.tsx app/src/components/pharma/PharmaReportPanel.tsx app/src/components/pharma/PharmaCheckModal.tsx app/src/components/pharma/PharmaCheckModal.test.ts
git commit -m "feat(pharma): display deprescribing summary, Core/ATC suggestion badges, EXT tier, and keep extended catalog on cache clear"
```

---

### Task 6: Verificación E2E Playwright, chunking Vite y suite integral (`app/e2e/pharma-check.spec.ts`)

**Files:**
- Modify: `app/e2e/pharma-check.spec.ts`

**Interfaces:**
- Verificar en Chromium:
  1. Al abrir `PharmaCheckModal` offline se carga el chunk extendido (`Rivaroxaban` + `Dabigatran` + `Atrial Fibrillation` → alerta crítica de doble anticoagulación y tarjeta `pharma-deprescribing-summary`).
  2. Mantener la cobertura de `"Buscar online"` sobre un fármaco sintético no catalogado (`farmacoxtest99`, en caso de que `dapagliflozina` ahora resuelva offline desde `extendedCatalog.ts`).
  3. Confirmar en `npm run build` que `dist/assets/` contiene el chunk separado `extendedCatalog-*.js` fuera de `index-*.js`.

- [ ] **Step 1: Actualizar `app/e2e/pharma-check.spec.ts`**

- En el test existente de `"Buscar online"` (`dapagliflozina`), cambiar el fármaco sintético no catalogado a `farmacoxtest99` (mockeando CIMA respuesta `FORXIGA 10 mg` / `FARMACOX99` o medicamento externo no incluido en ATC) si `dapagliflozina` ya está en `extendedCatalog`.
- Agregar test E2E verificando resolución offline del catálogo extendido (`Rivaroxaban` + `Dabigatran` → badge `ATC`, `pharma-deprescribing-summary` visible y alerta crítica de doble anticoagulación sin llamadas de red).

- [ ] **Step 2: Ejecutar Playwright E2E**

Run: `Set-Location app; npx playwright test e2e/pharma-check.spec.ts --reporter=list`
Expected: todos los tests pasan (`0` fallos).

- [ ] **Step 3: Ejecutar suite completa + build PWA + verificación de chunks**

Run: `Set-Location app; npm test; npx oxlint src/domain/pharma src/components/pharma src/db/pharmaCatalog.test.ts e2e/pharma-check.spec.ts; npm run lint; npm run build`
Expected: `vitest` (`0` fallos), `oxlint` (`0` warnings/errors en pharma/E2E), `vite build` exit `0` con chunk separado `extendedCatalog-*.js`.

- [ ] **Step 4: Commit**

```bash
git add app/e2e/pharma-check.spec.ts
git commit -m "test(e2e): verify lazy extended catalog, dual anticoagulation polypharmacy alerts, and deprescribing card"
```

---

## Plan Self-Review

- **Cobertura del spec:**
  - Generador `build-extended-pharma.mjs` (`AEMPS prescripcion.zip` + `openFDA NDC` + `RxClass`) y `extendedCatalog.ts`: **Task 1**
  - Poda Damerau-Levenshtein (`suggestClosestMedications`), matching por límite de palabra (`findPartialDrugCandidates`), ranking `Core > ATC > Nominal` y `summarizeDeprescribing` en `formatClinicalSummary`: **Task 2**
  - Grupos cruzados de polifarmacia (`anticoagulants`, `opioids`, `incretins`, `dhp-ccb`, `muscle-relaxants`, `laba-inhaled`, `lama-inhaled`), exclusión `Litio N05AN01`, ampliación `ticagrelor`/`prasugrel`, y reglas DOAC/ARNI/Litio/Metotrexato/Beers/Renal: **Task 3**
  - `extendedLoader.ts` vía `import()` dinámico + fusión `Core > ISP > Extended > Dexie` en `pharmaCatalog.ts`: **Task 4**
  - Badges `Core`/`ATC`/`ISP`/`EXT`, tarjeta `pharma-deprescribing-summary`, `handleClearCache` conservando catálogo extendido: **Task 5**
  - E2E + build separado en Vite + verificación integral: **Task 6**
- **Consistencia de tipos:** `PharmaSuggestionTier`, `DeprescribingSummary`, `summarizeDeprescribing`, `loadExtendedPharmaDrugs` y `excludeTarget` definidos en Tasks 2–4 y consumidos sin discrepancias en Tasks 5–6.
