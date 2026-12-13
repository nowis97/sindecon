# Diseño: Motor de Polifarmacia v5 y Simulador Contrafactual de Desprescripción

**Fecha:** 2026-12-13
**Base:** SINDECON `v1.13.0` (`5bff5fb`)
**Alcance:** Evolutivo arquitectónico sobre `app/src/domain/pharma/`, `app/src/components/pharma/` y `app/e2e/pharma-check.spec.ts` (0 cambios de esquema en IndexedDB `Dexie v7`, 0 modificaciones a la estructura tabular de `packs/extendedCatalog.ts`, 0 nuevas dependencias npm).

---

## 1. Objetivos y Principios Rectores

1. **Cobertura clínica multi-dominio offline sobre los ~3.492+ fármacos:** extender la puntuación anticolinérgica (ACB) al catálogo extendido mediante inferencia determinista por prefijo WHO ATC, e incorporar dos cargas acumulativas críticas en polifarmacia: **carga sedante / riesgo de caídas (FRIDs)** y **carga serotoninérgica acumulada**.
2. **Mayor precisión y detección de cascadas de prescripción:** corregir la falsa duplicidad `SABA + LABA` bajo `R03AC` sin perder detección de duplicidad intra-subclase, introducir un detector declarativo de **cascadas / patrones multi-fármaco** (≥2–3 agentes, incluyendo *Triple Whammy*), y desglosar medicamentos **pautados** vs **solo SOS/PRN**.
3. **Priorizador y simulador contrafactual real (no heurístico):** evaluar qué fármaco conviene retirar primero re-ejecutando `evaluatePatientRegimen` en memoria (`< 1 ms`), exponiendo reducción real de alertas/cargas, omisiones **`START`** que podrían destaparse y pautas de descenso gradual (*tapering*) copiables sin alterar la prescripción activa hasta confirmación explícita.
4. **Invariantes estrictas:**
   - **Aislamiento del dominio:** ningún archivo bajo `app/src/domain/pharma/` importa `react`, `dexie`, `components/`, `db/`, `hooks/` ni APIs del DOM.
   - **TypeScript estricto:** `erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
   - **Cero llamadas de red y cero PII:** evaluación, cascadas, ranking y simulación son 100 % offline y deterministas; el plan copiado nunca incluye identificadores de paciente ni PII.

---

## 2. Arquitectura del Dominio (`app/src/domain/pharma/`)

### 2.1 Nuevos contratos en `types.ts`

- **`MultiDrugPatternRule`** (cascadas y combinaciones de ≥2–3 targets):
  ```ts
  export interface MultiDrugPatternRule {
    id: string
    requiredTargets: Array<{
      target: RuleTarget
      excludeTarget?: RuleTarget
      minCount?: number // por defecto 1 fármaco sistémico distinto
    }>
    excludeIfConditionPresent?: string[]
    requireConditionPresent?: string[]
    category: 'condition_risk' | 'polypharmacy_criteria' | 'ddi'
    severity: AlertSeverity
    title: string
    clinicalRisk: string
    recommendedAction: string
    source: string
  }
  ```
  - Cada slot de `requiredTargets` exige al menos un fármaco sistémico **distinto** que cumpla `target` sin cumplir `excludeTarget`. Un mismo principio activo con múltiples ATC no puede satisfacer dos slots distintos (matching bipartito / asignación greedy sin reutilizar `drugId`, o back-tracking exacto dado que `requiredTargets.length <= 4`).
- **`AtcDuplicationException`** (ampliación opcional para excepciones de pares entre subclases bajo Nivel 4):
  - Permite `allowedSubgroupPairs?: Array<[string, string]>` (p. ej. 1 SABA `R03AC02..11/15..17` + 1 LABA `R03AC12..14/18..20` cuando no hay `>= 2` miembros dentro de la misma subclase) para mantener `drugsByLevel4` (`engine.ts`) limpio y extensible.
- **`KnowledgeCatalog`:** agrega campo opcional `multiDrugRules?: MultiDrugPatternRule[]`.
- **`AlertCategory`:** añade `'fall_risk_burden' | 'serotonergic_burden'`.
- **`EvaluationReport.polypharmacySummary`:** amplía (retrocompatible con campos previos):
  ```ts
  polypharmacySummary: {
    activeIngredientCount: number
    scheduledIngredientCount: number
    prnOnlyIngredientCount: number
    isPolypharmacy: boolean
    isHyperPolypharmacy: boolean
    acbTotalScore: number
    sedativeFallScore: number
    serotonergicCount: number
    duplicateAtcGroups: string[]
  }
  ```

### 2.2 Perfiles ATC declarativos (`packs/polypharmacyProfiles.ts` + `polypharmacy.ts`)

En lugar de duplicar metadata dentro de las 3.492 tuplas de `extendedCatalog.ts`, un módulo puro consulta tablas compactas por `drugId` explícito y prefijo WHO ATC (aplicando el prefijo más específico cuando haya coincidencia):

1. **ACB efectivo (`resolveEffectiveAcbScore(drug)`):**
   - Retorna `{ score: 0 | 1 | 2 | 3, inferredFromAtc: boolean }`: calcula `Math.max(drug.acbScore, atcAcb)` usando prefijos validados:
     - **ACB 3:** `N05AA` (fenotiazinas alifáticas p. ej. clorpromazina/levomepromazina), `N05BB` (`hidroxizina`), `N06AA` (antidepresivos tricíclicos), `G04BD` (antiespasmódicos urinarios oxibutinina/tolterodina/solifenacina excepto mirabegrón `G04BD12`), `R06AA`/`R06AB`/`R06AX02` (antihistamínicos 1.ª gen / ciproheptadina), `A03BA` (atropina/escopolamina), `N04AA`/`N04AB`/`N04AC` (trihexifenidilo/biperideno), `M03BB`/`M03BA` (orfenadrina/metocarbamol).
     - **ACB 2:** `M03BX08` (ciclobenzaprina), `N03AF01` (carbamazepina), `N05AH02`/`N05AH03` (clozapina/olanzapina), `A03AA04`/`A03AB` (anticolinérgicos GI).
     - **ACB 1:** `N05BA` (benzodiazepinas), `N02A` (opioides), `N05AL01`/`N05AX08` (risperidona/sulpirida), `C03CA01` (furosemida), `C01AA05` (digoxina), `A07DA03` (loperamida), `R06AE07` (cetirizina), `R06AX13` (loratadina), `H02AB` (corticoides sistémicos).
   - Se aplica sobre `systemicDrugs` en `engine.ts` (`acbTotalScore`). Si alguno de los contribuyentes usó inferencia ATC (`inferredFromAtc === true`), el `clinicalRisk` de `acb-cumulative-burden` lo indica explícitamente (`"incluye puntuación estimada por clase WHO ATC"`).

2. **Carga Sedante / Riesgo de Caídas — FRIDs (`evaluateSedativeFallBurden`):**
   - Peso por fármaco sistémico (máximo por fármaco, sin doble conteo si tiene varios ATC):
     - **Peso 2 (alto riesgo FRID):** `N05BA`/`N05CD` (benzodiazepinas), `N05CF` (Z-drugs), `N06AA` (tricíclicos), `N05A` excepto `N05AN` litio (antipsicóticos), `M03B` (relajantes musculares centrales), `R06AA`/`R06AB`/`N05BB` (antihistamínicos sedantes de 1.ª generación).
     - **Peso 1 (riesgo moderado FRID):** `N02A` (opioides, incluyendo tramadol), `N06AB`/`N06AX` (ISRS/IRSN/mirtazapina/trazodona), `N03AX12`/`N03AX16` (gabapentina/pregabalina), `N03AA`/`N03AE` (fenobarbital/clonazepam).
   - Suma `sedativeFallScore` en `systemicDrugs`.
   - Emite alerta `id: 'fall-risk-cumulative-burden'`, `category: 'fall_risk_burden'`:
     - `severity: 'high'` si `sedativeFallScore >= 3` o (`sedativeFallScore >= 2` con `ageYears >= 65` o condición `falls`/`dementia`).
     - `severity: 'moderate'` si `sedativeFallScore === 2` sin criterio de edad/caídas.

3. **Carga Serotoninérgica Acumulada (`evaluateSerotonergicBurden`):**
   - Clasifica fármacos sistémicos con actividad serotoninérgica en clases:
     - `maoi_high`: `N06AF`, `N06AG`, `J01XX08` (`linezolid`), `V03AB17` (azul de metileno).
     - `sri_primary`: `N06AB` (ISRS), `N06AX16`/`N06AX21`/`N06AX23` (venlafaxina/duloxetina/desvenlafaxina), `N06AA04`/`N06AA09` (clomipramina/amitriptilina).
     - `serotonergic_adjunct`: `N02AX02` (tramadol), `N02AB03` (fentanilo), `N02CC` (triptanes), `N06AX05`/`N06AX11` (trazodona/mirtazapina), `N05AN01` (litio), `A04AA` (`ondansetron`/`granisetron`), `N06AX26` (`vortioxetina`).
   - Recuento de agentes serotoninérgicos activos `serotonergicCount`:
     - Si `serotonergicCount >= 2` y (`>= 1` `maoi_high` OR `serotonergicCount >= 3` OR combinación de `sri_primary` con `tramadol`/`fentanilo`/`litio`/`sri_primary`): emite `id: 'serotonergic-cumulative-burden'`, `category: 'serotonergic_burden'`, `severity: 'critical'` (si involucra `maoi_high` o `>= 3` fármacos) o `'high'` (si son 2 agentes mayores).
     - No reemplaza a `pairRules` explícitas; si existe una DDI par ya emitida entre exactamente los mismos 2 fármacos con foco serotoninérgico, `serotonergic-cumulative-burden` solo se agrega cuando hay `>= 3` agentes o un contribuyente adicional fuera de la regla par (evitando duplicar ruido idéntico).

4. **Guías de *Tapering* / Abstinencia (`resolveWithdrawalProfile(drug)`):**
   - Retorna `{ mode: 'taper' | 'direct', taperingNote?: string, monitoringNote?: string }` usando tabla declarativa por prefijo ATC (`N05BA`/`N05CD` BZD, `N05CF` Z-drugs, `N06AB`/`N06AX` antidepresivos, `N06AA` tricíclicos, `H02AB` corticoides sistémicos, `A02BC` IBP, `C07A` betabloqueadores, `N02A` opioides, `N03AX12/16` gabapentinoides, `N05A` antipsicóticos).

### 2.3 Separación `SABA` vs `LABA` (`R03AC`) y Cascadas Multi-Fármaco (`packs/rules.ts` + `engine.ts`)

1. **Separación SABA vs LABA en `duplicationGroups`:**
   - Reemplaza `{ id: 'laba-inhaled', label: 'LABA inhalados', atcPrefixes: ['R03AC'] }` por dos grupos explícitos:
     - `saba-inhaled`: `'Agonistas beta-2 de acción corta (SABA)'`, `atcPrefixes: ['R03AC02', 'R03AC03', 'R03AC04', 'R03AC05', 'R03AC06', 'R03AC07', 'R03AC08', 'R03AC09', 'R03AC10', 'R03AC11', 'R03AC15', 'R03AC16', 'R03AC17']`
     - `laba-inhaled`: `'Agonistas beta-2 de acción prolongada (LABA)'`, `atcPrefixes: ['R03AC12', 'R03AC13', 'R03AC14', 'R03AC18', 'R03AC19', 'R03AC20']`
   - En `drugsByLevel4` (`engine.ts`), si un subgrupo `R03AC` tiene exactamente miembros de subclase distinta (p. ej. 1 SABA rescate + 1 LABA mantención) según `CORE_DUPLICATION_EXCEPTIONS`, **se omite** la alerta genérica `atc-dup-l4-R03AC`. Si hay `>= 2` SABAs o `>= 2` LABAs, dispara el grupo explícito correspondiente.

2. **Reglas de Cascadas y Patrones Multi-Fármaco (`CORE_MULTI_DRUG_RULES` en `packs/rules.ts`):**
   - `cascade-triple-whammy`: `C09` (IECA/ARA-II/ARNI) + `C03` (diurético) + `M01A` (AINE sistémico) → `severity: 'critical'`, `category: 'ddi'`.
   - `cascade-dopamine-antagonist-antiparkinsonian`: (`N05A` excluyendo `N05AN` litio, o `A03FA` metoclopramida/domperidona) + `N04B` (`levodopa`/dopaminérgicos) → `severity: 'high'`, `category: 'polypharmacy_criteria'`.
   - `cascade-dhp-ccb-loop-diuretic`: `C08CA` (BCC dihidropiridínico) + `C03CA` (`furosemida`/`torasemida`) cuando `excludeIfConditionPresent: ['heart_failure']` → `severity: 'moderate'`, `category: 'polypharmacy_criteria'`.
   - `cascade-anticholinergic-cholinesterase`: fármaco con ACB efectivo `>= 2` (o `N06AA`/`G04BD`/`R06AA`/`N05AA`) + `N06DA` (donepezilo/rivastigmina/galantamina) → `severity: 'high'`, `category: 'polypharmacy_criteria'`.
   - `cascade-diuretic-antigout`: `C03AA`/`C03CA` (tiazida o asa) + `M04A` (`alopurinol`/`colchicina`/`febuxostat`) → `severity: 'info'`, `category: 'polypharmacy_criteria'`.

### 2.4 Conteo pautado vs SOS/PRN (`engine.ts`)

- A partir de `inputsByDrugId` y `doseSummaryByDrugId`:
  - `scheduledIngredientCount`: cantidad de fármacos únicos activos en `activeIngredientCount` que tienen al menos una entrada con `!entry.isPrn`; `prnOnlyIngredientCount` cuenta los `drugId` donde todas sus entradas tienen `entry.isPrn === true`, cumpliendo siempre `scheduledIngredientCount + prnOnlyIngredientCount === activeIngredientCount`.
  - `isPolypharmacy` (`>= 5`) e `isHyperPolypharmacy` (`>= 10`) mantienen su definición clásica sobre `activeIngredientCount` para compatibilidad clínica y con pruebas existentes, mientras la UI y `formatClinicalSummary` destacan el desglose (`p. ej. 4 pautados · 2 SOS`).

---

## 3. Simulador Contrafactual y Priorizador Top 3 (`domain/pharma/deprescribing.ts`)

### 3.1 Funciones puras exportadas

1. `simulateDeprescribingImpact(patient: PatientContext, catalogIndex: CatalogIndex, excludedDrugIds: readonly string[], baseReport?: EvaluationReport): DeprescribingSimulation`
   - Filtra `patient.medications` excluyendo `drugId ∈ excludedDrugIds` (si quedan 0 medicamentos, no invoca simulación vacía sin manejar reportes vacíos cleanly: `simulatedReport` devuelve 0 alertas salvo las omisiones `START` que correspondan a `patient.conditions`!).
   - Ejecuta `evaluatePatientRegimen(simulatedPatient, catalogIndex)`.
   - Retorna:
     ```ts
     export interface DeprescribingSimulation {
       excludedDrugIds: string[]
       baseReport: EvaluationReport
       simulatedReport: EvaluationReport
       resolvedAlerts: ClinicalAlert[]
       newlyTriggeredStartRules: EvaluationReport['indicationAudit']['missingStartTherapies']
       newlyTriggeredAlerts: ClinicalAlert[]
       deltas: {
         totalAlerts: number        // negativo = mejora
         criticalHighAlerts: number // negativo = mejora
         acbScore: number           // negativo = mejora
         sedativeFallScore: number  // negativo = mejora
         serotonergicCount: number  // negativo = mejora
         duplicateCount: number     // negativo = mejora
         activeIngredients: number  // negativo = mejora
       }
     }
     ```
2. `rankDeprescribingCandidates(patient: PatientContext, catalogIndex: CatalogIndex, baseReport: EvaluationReport): DeprescribingCandidate[]`
   - Simula retirar individualmente cada `drugId` único presente en `patient.medications` (`O(N)` llamadas a `evaluatePatientRegimen`, típicamente N <= 15).
   - Calcula un score de prioridad clínica:
     - Suma puntos positivos por cada alerta crítica (`+40`), alta (`+25`), moderada (`+12`), info (`+4`), duplicidad resuelta (`+18`), cascada resuelta (`+22`), punto ACB reducido (`+6`), punto FRIDs reducido (`+5`) y reducción serotoninérgica (`+8`), más bonus leve si es clase con `indicationAudit.drugsWithoutDocumentedIndication` (`+10`).
     - Penalización de seguridad (**guardia `START`**): si retirar el fármaco destapa una nueva omisión en `newlyTriggeredStartRules` o elimina la única cobertura de `coveredDrugs` para una condición crónica activa, aplica `-60` y marca `guardsStartOmission = true` con motivo explícito (`"Esencial para condición documentada (activaría omisión START)"`).
   - Descarta candidatos con beneficio neto `<= 0` y devuelve hasta los **3 mejores candidatos** ordenados de mayor a menor prioridad, cada uno con:
     - `drugId`, `inn`, `score`, `reasons: string[]`, `deltas` (alertas, ACB, caídas, serotonina), `guardsStartOmission`, `withdrawal: WithdrawalProfile`.
3. `formatDeprescribingPlan(patient, excludedDrugIds, simulation, catalogIndex): string`
   - Genera un resumen en español libre de PII con: fármacos propuestos a suspender/reducir, modalidad (`Descenso gradual` + `taperingNote` vs `Retiro directo`), advertencia si destapa `START`, y balance neto (`Alertas: X → Y · ACB: A → B · Caídas/FRIDs: F1 → F2`).
   - `formatClinicalSummary` (`input.ts`) incorpora el desglose `pautados/SOS` y métricas FRIDs/Serotonina cuando existan oportunidades.

---

## 4. Diseño de Interfaz (`PharmaCheckModal` y `PharmaReportPanel`)

1. **Estado en `PharmaCheckModal.tsx`:**
   - `const [simulatedDropDrugIds, setSimulatedDropDrugIds] = useState<string[]>([])`
   - Efecto/sincronización: cuando cambia `patientContext` (fármacos reales, condiciones o `clinicalFlags`) o se limpia la sesión, limpia los `drugId` que ya no están o resetea `simulatedDropDrugIds` a `[]` para evitar mostrar una simulación desfasada respecto al esquema real.
   - Handlers en modal:
     - `onToggleSimulateDrop(drugId: string)`: alterna `drugId` en `simulatedDropDrugIds`.
     - `onResetSimulation()`: vacía `simulatedDropDrugIds`.
     - `onApplySimulatedDrops()`: elimina del listado activo los ítems cuyos `drugId` están en `simulatedDropDrugIds` (actualizando `meds`) y limpia `simulatedDropDrugIds`.
2. **Visualización en `PharmaReportPanel.tsx`:**
   - **Pills de cabecera:**
     - Pill principal: `N principios activos` + subetiqueta `(X pautados · Y SOS)` si `prnOnlyIngredientCount > 0`.
     - Pills condicionales nuevas: `Caídas/FRIDs N` (si `sedativeFallScore >= 2`) y `Serotonina N` (si `serotonergicCount >= 2` con alerta activa).
   - **Tarjeta *"Oportunidades de desprescripción"* (`data-testid="pharma-deprescribing-summary"`):**
     - Conserva la línea resumen existente (`Polifarmacia activa · N duplicidades · M criterios Beers/STOPP · Carga ACB ...`) y añade conteos FRIDs/Serotonina cuando aplique.
     - Renderiza la sub-sección **Top 3 candidatos sugeridos** (cuando hay candidatos rankeados): nombre del fármaco, badge **`Descenso gradual`** (con tooltip/nota breve `taperingNote`) o **`Retiro directo`**, chips de impacto estimado (`−2 alertas`, `−3 ACB`, `−2 caídas`), nota si protege regla `START` y botón **`Simular retiro`** (`data-testid="pharma-simulate-toggle-<drugId>"`).
   - **Banner de Simulación Activa (`data-testid="pharma-simulation-banner"`):**
     - Visible solo cuando `simulatedDropDrugIds.length > 0`.
     - Muestra fármacos simulados fuera del esquema, comparativa **Antes → Después** (`Alertas`, `Críticas/Altas`, `ACB`, `Caídas/FRIDs`), advertencia visible si aparece una nueva omisión `START`, guía rápida de *tapering* para los fármacos seleccionados, y botones:
       - **`Copiar plan`** (`data-testid="pharma-copy-deprescribing-plan"`)
       - **`Aplicar al esquema`** (`data-testid="pharma-apply-simulation"`)
       - **`Restaurar`** (`data-testid="pharma-reset-simulation"`)

---

## 5. Pruebas y Verificación

1. **Suite de dominio (`app/src/domain/pharma/`):**
   - `polypharmacy.test.ts`:
     - Inferencia ACB sobre fármacos de `EXTENDED_PHARMA_DRUGS` (`extendedCatalog.ts`) sin mutar el catálogo extendido.
     - Cálculo de `sedativeFallScore` y alerta `fall-risk-cumulative-burden` (edad <65 vs >=65).
     - Cálculo de `serotonergicCount` y alerta `serotonergic-cumulative-burden` (`ISRS + tramadol`, `ISRS + linezolid`, `>=3` agentes).
     - Regresión `R03AC`: `Salbutamol` (`R03AC02`) + `Salmeterol` (`R03AC12`) **sin** duplicidad vs `Salmeterol` + `Formoterol` (`laba-inhaled`) y `Salbutamol` + `Terbutalina` (`saba-inhaled`).
     - Cascadas: *Triple Whammy* (`enalapril + furosemida + ibuprofeno`), `metoclopramida + levodopa`, `amlodipino + furosemida` con y sin `heart_failure`, `ACB>=2 + donepezilo`, `hidroclorotiazida + alopurinol`.
     - Desglose `scheduledIngredientCount` vs `prnOnlyIngredientCount` conservando `activeIngredientCount`.
   - `deprescribing.test.ts`:
     - `simulateDeprescribingImpact`: deltas exactos en alertas, ACB, caídas, serotonina y detección de omisión `START` al retirar fármaco esencial (p. ej. IECA en IC).
     - `rankDeprescribingCandidates`: devuelve Top 3 ordenado excluyendo/penalizando fármaco protegido por `START`, e incluye `withdrawal.mode === 'taper'` en BZD/IBP/ISRS.
     - `formatDeprescribingPlan`: salida estructurada sin PII con pautas de *tapering*.
2. **Pruebas SSR de componentes (`app/src/components/pharma/PharmaCheckModal.test.ts`):**
   - Presencia de pills `Caídas/FRIDs`, desglose `pautados · SOS`, candidatos Top 3 en `pharma-deprescribing-summary` y render del banner `pharma-simulation-banner` cuando existen ítems simulados.
3. **E2E Playwright (`app/e2e/pharma-check.spec.ts`):**
   - Flujo completo offline: cargar esquema con *Triple Whammy* + BZD (`Enalapril` + `Furosemida` + `Ibuprofeno` + `Diazepam`), verificar tarjeta de desprescripción, pulsar **`Simular retiro`** sobre candidato (`Ibuprofeno` / `Diazepam`), comprobar caída real en alertas críticas/cargas y aparición de `pharma-simulation-banner` sin borrar los chips reales; luego confirmar con **`Aplicar al esquema`** y verificar actualización real; más aserción negativa de falsa duplicidad con `Salbutamol` + `Salmeterol`.
   - Suite completa post-implementación: `npm test`, `npx oxlint ...` (0 errores / 0 warnings en `pharma`), `npm run build` (verificando que `dist/assets/extendedCatalog-*.js` siga separado y `< index-*.js`), y `npx playwright test e2e/pharma-check.spec.ts --reporter=list`.
