# Enriquecimiento Clínico Core Pack v3, Códigos WHO ATC en ISP Chile y Transparencia de Cobertura

**Fecha:** 2026-12-08  
**Base:** `master` (`05095ab`)  
**Enfoque:** Core Pack v3 modular (`packs/psychiatryGeriatrics.ts` + ampliación de `acuteInternal.ts`, `hivInfectious.ts` y `rules.ts`), asignación de códigos WHO ATC de 5.º nivel en `ispCatalog.ts`, niveles explícitos de cobertura en `engine.ts` y botón de enriquecimiento *"Buscar ficha"* en chips resueltos sin monografía dentro de `PharmaCheckModal`.

---

## 1. Problema y Objetivos

Tras integrar el registro oficial del ISP Chile en [ispCatalog.ts](../../../app/src/domain/pharma/packs/ispCatalog.ts) (`279` fármacos y `39` combinaciones), `52` fármacos coinciden con el Core Pack v2 mientras que **`227` fármacos ISP-only** carecen de código WHO ATC, perfil CYP450, puntaje anticolinérgico (ACB), riesgo QT e indicaciones (`atcCodes: []`, `cypRoles: []`, `acbScore: 0`, `indications: []`). Como consecuencia:

1. Medicamentos de altísima prevalencia en Chile (`acenocumarol`, `valsartan`, `candesartan`, `escitalopram`, `citalopram`, `risperidona`, `olanzapina`, `clozapina`, `clonazepam`, `celecoxib`, `esomeprazol`, `carvedilol`, `voriconazol`, `metamizol`) se resuelven por marca comercial, pero **no disparan reglas de clase** (duplicidad terapéutica, teratogenicidad SRAA/AVK, Beers/STOPP en adulto mayor, ERC o prolongación QTc).
2. Un chip ya resuelto desde `isp_cens` sin monografía (`monographText` / `referenceUrl`) no ofrece acción directa para consultar su ficha técnica en CIMA/RxNorm/openFDA.
3. Por cada fármaco sin curado completo, [engine.ts](../../../app/src/domain/pharma/engine.ts) emite dos avisos genéricos separados (`sin perfil CYP450` y `sin indicaciones`), sin distinguir si las reglas de clase WHO ATC están activas o si el fármaco solo existe a nivel nominal.

Este diseño resuelve las tres brechas manteniendo el enfoque *offline-first*, cero llamadas de red automáticas y **0 restricciones `NC`** (únicamente terminología abierta WHO ATC/RxClass, guías clínicas abiertas/FDA/AEMPS/MINSAL y registros públicos ISP).

---

## 2. Arquitectura de Datos: Core Pack v3 + WHO ATC en `ispCatalog.ts`

### 2.1 Separación regenerable ISP vs conocimiento curado

Se conserva la frontera explícita entre:
- **Catálogo nominal + WHO ATC (`packs/ispCatalog.ts`):** datos generados desde los listados públicos del ISP Chile (`datos.gob.cl`).
  - Se extiende `IspDrugRow` a tupla de 4 elementos: `[id, inn, synonyms, atcCodes]`.
  - Se corrigen y unifican las variantes detectadas en los CSV originales del ISP: `amitriptina` → `amitriptilina` (mismo `drugId` del Core Pack) y `trimebutino` + `trimebutina` → `trimebutina`.
  - Los fármacos ISP-only no promovidos a fichas curadas completas reciben su código **WHO ATC de 5.º nivel verificado** (`atcCodes: [...]`), manteniendo `coverage: { hasStructuredIndications: false, hasCypProfile: false }` y `provenance: { source: 'isp_cens' }`.
- **Conocimiento clínico curado (`packs/` + `corePack.ts` `version: '3.0.0-core'`):** fichas farmacológicas completas (`provenance: { source: 'core' }`) con `atcCodes`, `cypRoles`, `acbScore`, `qtRisk`, `indications` y `coverage: { hasStructuredIndications: true, hasCypProfile: true }` (o la bandera específica según aplique en el dominio), sobre las cuales `mergeCatalogWithIngested` continúa fusionando automáticamente todos los sinónimos comerciales del ISP.

### 2.2 Nuevo submódulo `packs/psychiatryGeriatrics.ts` y ampliación de packs existentes

1. **Nuevo módulo `app/src/domain/pharma/packs/psychiatryGeriatrics.ts`:**
   - **Antidepresivos (ISRS/IRSN/ATC):** `escitalopram` (`N06AB10`, `qtRisk: 'known'`, sustrato CYP2C19), `citalopram` (`N06AB04`, `qtRisk: 'known'`, sustrato CYP2C19), `paroxetina` (`N06AB05`, inhibidor fuerte CYP2D6, `acbScore: 3`), `venlafaxina` (`N06AX16`, sustrato CYP2D6), `mirtazapina` (`N06AX11`, `acbScore: 1`), `clomipramina` (`N06AA04`, `acbScore: 3`, `qtRisk: 'possible'`).
   - **Antipsicóticos:** `clozapina` (`N05AH02`, sustrato sensible CYP1A2, `acbScore: 3`, `qtRisk: 'possible'`), `olanzapina` (`N05AH03`, sustrato CYP1A2, `acbScore: 2`), `risperidona` (`N05AX08`, sustrato CYP2D6, `acbScore: 1`, `qtRisk: 'possible'`), `aripiprazol` (`N05AX12`, sustrato CYP2D6/CYP3A4), `clorpromazina` (`N05AA01`, inhibidor moderado CYP2D6, `acbScore: 3`, `qtRisk: 'known'`).
   - **Benzodiazepinas e hipnóticos Z:** `clonazepam` (`N03AE01` / alias `N05BA` para evaluación Beers/BZD — o regla explícita por `N03AE01` + `N05BA`/`N05CD`), `alprazolam` (`N05BA12`, `acbScore: 1`, sustrato CYP3A4), `diazepam` (`N05BA01`, `acbScore: 1`), `zolpidem` (`N05CF02`), `zopiclona` (`N05CF01`).
   - **Demencia / Neurología / Antiepilépticos:** `donepezilo` (`N06DA02`), `memantina` (`N06DX01`), `rivastigmina` (`N06DA03`), `pregabalina` (`N02BF02`), `gabapentina` (`N02BF01`), `lamotrigina` (`N03AX09`), `levetiracetam` (`N03AX14`), `metilfenidato` (`N06BA04`).
   - Los fármacos ya presentes en `chronicMental.ts` (`sertralina`, `fluoxetina`, `quetiapina`, `haloperidol`, `valproato`, `lorazepam`, `amitriptilina`, `clorfenamina`, `hidroxicina`, `tramadol`) permanecen en `chronicMental.ts` para evitar duplicación de IDs o churn innecesario.

2. **Ampliación de `app/src/domain/pharma/packs/acuteInternal.ts`:**
   - **Anticoagulación y Cardiovascular:** `acenocumarol` (`B01AA07`, sustrato CYP2C9), `valsartan` (`C09CA03`), `candesartan` (`C09CA06`), `irbesartan` (`C09CA04`, sustrato CYP2C9), `olmesartan` (`C09CA08`), `telmisartan` (`C09CA07`), `carvedilol` (`C07AG02`, sustrato CYP2D6), `bisoprolol` (`C07AB07`), `propranolol` (`C07AA05`, sustrato CYP2D6/1A2), `diltiazem` (`C08DB01`, inhibidor moderado CYP3A4 + PGP), `verapamilo` (`C08DA01`, inhibidor moderado CYP3A4 + inhibidor PGP), `nifedipino` (`C08CA05`, sustrato CYP3A4), `ezetimiba` (`C10AX09`), `indapamida` (`C03BA11`).
   - **Analgesia, Antiinflamatorios y GI:** `celecoxib` (`M01AH01`, sustrato CYP2C9), `etoricoxib` (`M01AH05`), `meloxicam` (`M01AC06`, sustrato CYP2C9), `ketoprofeno` (`M01AE03`), `metamizol` (`N02BB02`), `codeina` (`R05DA04` / `N02AJ`, sustrato CYP2D6, `acbScore: 1`), `esomeprazol` (`A02BC05`, inhibidor CYP2C19), `lansoprazol` (`A02BC03`), `domperidona` (`A03FA03`, sustrato CYP3A4, `qtRisk: 'known'`), `ondansetron` (`A04AA01`, `qtRisk: 'known'`), `metoclopramida` (`A03FA01`).

3. **Ampliación de `app/src/domain/pharma/packs/hivInfectious.ts`:**
   - **Antifúngicos y Antimicrobianos:** `voriconazol` (`J02AC03`, inhibidor fuerte CYP3A4 / CYP2C19 / CYP2C9, `qtRisk: 'possible'`), `ketoconazol` (`J02AB02`, inhibidor fuerte CYP3A4 + PGP), `moxifloxacino` (`J01MA14`, `qtRisk: 'known'`), `doxiciclina` (`J01AA02`), `cloxacilina` (`J01CF02`), `ceftriaxona` (`J01DD04`), `meropenem` (`J01DH02`), `vancomicina` (`J01XA01`).

4. **Actualización de condiciones (`conditions.ts`) y preservación de `referenceUrl` (`catalog.ts`):**
   - Asegurar que toda nueva condición usada en `indications` (si se añaden p. ej. `neuropathic_pain`, `dementia`, `bipolar_disorder`, `fungal_infection`) exista en `PHARMA_CONDITION_OPTIONS` o usar el vocabulario validado actual en [conditions.ts](../../../app/src/domain/pharma/conditions.ts).
   - En `mergeIntoExistingDrug` ([catalog.ts](../../../app/src/domain/pharma/catalog.ts)), cuando `existing.provenance.source === 'core'`, conservar `provenance.referenceUrl` entrante (de CIMA u openFDA) si `existing.provenance.referenceUrl` está vacío, permitiendo que `"Ver ficha"` muestre enlace oficial sin alterar `source: 'core'`.

---

## 3. Reglas Clínicas, Duplicidades y Cobertura Derivada

### 3.1 Reglas clínicas nuevas y generalización AVK (`packs/rules.ts`)

1. **Antagonistas de Vitamina K (`B01AA`):** actualizar las reglas actuales de `warfarina` (`ddi-warfarin-cotrimoxazole`, `ddi-warfarin-amiodarone`, `ddi-warfarin-nsaid`, `ddi-warfarin-aspirin`, `ddi-warfarin-azoles`, `ddi-warfarin-metronidazole`, `pregnancy-warfarin-teratogenic`) para apuntar a `{ atcPrefix: 'B01AA' }` manteniendo sus `id` existentes, cubriendo automáticamente **Acenocumarol** y **Warfarina**.
2. **Interacciones críticas adicionales (`CORE_PAIR_RULES`):**
   - `ddi-bb-non-dhp-ccb`: `{ atcPrefix: 'C07A' }` + `{ atcPrefix: 'C08D' }` (`major`, bradicardia severa / bloqueo AV con beta-bloqueador + verapamilo/diltiazem).
   - `ddi-clopidogrel-cyp2c19-ppi`: `clopidogrel` + `esomeprazol` (complementa la regla existente con `omeprazol`, recomendando `pantoprazol` o `famotidina`).
   - `ddi-clozapine-ciprofloxacin`: `clozapina` + `ciprofloxacino` (`contraindicated` / `major`: inhibición CYP1A2 con aumento marcado de clozapinemia y riesgo de convulsiones/sedación/miocarditis).
   - `ddi-opioid-benzo`: `{ atcPrefix: 'N02A' }` / `codeina` + `{ atcPrefix: 'N05BA' }` y `{ atcPrefix: 'N02BF' }` (FDA Boxed Warning: depresión respiratoria severa).
   - `ddi-tramadol-snri` / ampliación ISRS (`venlafaxina`, `escitalopram`, `citalopram`, `paroxetina`, `clomipramina`): cubierta vía `{ atcPrefix: 'N06AB' }` + `{ drugId: 'venlafaxina' }` + `{ drugId: 'clomipramina' }` con `tramadol` (riesgo serotoninérgico y convulsivo).
   - `ddi-azoles-cyp3a4-substrates` / `voriconazol` con sustratos críticos (`simvastatina`, `atorvastatina`, `midazolam`, `apixaban`, `tacrolimus` cuando aplique).
   - `ddi-domperidone-cyp3a4-qt`: `domperidona` con inhibidores fuertes CYP3A4 (`claritromicina`, `itraconazol`, `voriconazol`, `ketoconazol`, `ritonavir`, `cobicistat`) → riesgo de torsades de pointes (AEMPS/ISP Chile).
3. **Condición / Geriatría / Renal (`CORE_CONDITION_RULES`):**
   - Asegurar que `clonazepam` (`N03AE01`), `zolpidem`/`zopiclona` (`N05CF`) y todas las BZD (`N05BA`) disparen `beers-benzodiazepines-elderly` o regla homóloga en `ageYears >= 65`.
   - Verificar `stopp-nsaid-ckd` (`{ atcPrefix: 'M01A' }` con `eGfr <= 59`) sobre `celecoxib`, `etoricoxib`, `meloxicam`, `ketoprofeno`, `acido-mefenamico`, `piroxicam` e `indometacina`.
   - Verificar `domperidona` y `metoclopramida` en adulto mayor (`ageYears >= 65` o `qtcMs >= 470` para QT).
4. **Nuevos grupos de duplicidad ATC (`CORE_DUPLICATION_GROUPS`):**
   - `vkas` (`['B01AA']`)
   - `beta-blockers` (`['C07A']`)
   - `non-dhp-ccb` (`['C08D']`)
   - `benzodiazepines` (`['N05BA', 'N05CD', 'N03AE01']`)
   - `antipsychotics` (`['N05A']`)
   - `gabapentinoids` (`['N02BF']`)
   - *(Verificar explícitamente en tests que fármacos psiquiátricos/antiepilépticos combinados de distinta clase ATC, p. ej. `valproato` + `levetiracetam` o `escitalopram` + `mirtazapina`, no generen duplicidad falsa.)*

### 3.2 Niveles de cobertura explícitos en `engine.ts` (`evaluatePatientRegimen`)

Se agrega un helper puro `classifyDrugCoverage(drug: DrugEntry): 'full' | 'atc_only' | 'name_only'` (exportado desde [index.ts](../../../app/src/domain/pharma/index.ts)):
- `'full'`: `drug.coverage.hasCypProfile && drug.coverage.hasStructuredIndications`
- `'atc_only'`: falta `hasCypProfile` o `hasStructuredIndications`, pero `drug.atcCodes.length > 0`
- `'name_only'`: falta perfil estructurado y `drug.atcCodes.length === 0`

En `evaluatePatientRegimen` ([engine.ts](../../../app/src/domain/pharma/engine.ts)):
- En lugar de emitir dos `coverageWarnings` separados por cada fármaco incompleto, se emite **un único aviso consolidado** según su nivel:
  - `'full'`: no agrega warning de brecha.
  - `'atc_only'`: `"Cobertura parcial por clase WHO ATC (<códigos>): evalúa duplicidad y reglas de clase; sin perfil CYP450 ni indicaciones individuales offline."`
  - `'name_only'`: `"Solo catálogo nominal ISP: sin código ATC ni reglas clínicas; usa «Buscar ficha» para enriquecer."`

---

## 4. Flujo UI/UX y Verificación

### 4.1 Cambios en interfaz (`app/src/components/pharma/`)

1. **`PharmaMedicationPicker.tsx`:**
   - Calcular `coverageLevel = classifyDrugCoverage(drug)` para cada chip resuelto:
     - `'full'`: sin badge extra.
     - `'atc_only'`: badge sutil `ATC` (`title="Cobertura parcial por clase WHO ATC"`).
     - `'name_only'`: badge sutil `ISP` (`title="Solo catálogo nominal; usa Buscar ficha para enriquecer"`).
   - Cuando `onLookupOnline` esté definido y `!hasMonograph` (`!drug?.monographText && !drug?.provenance.referenceUrl`), mostrar junto al chip un botón compacto con ícono `<Globe />`:
     - `aria-label="Buscar ficha de ${chipLabel}"`
     - `data-testid="pharma-chip-lookup-${item.medication.drugId}"`
     - Al hacer clic, llama `onLookupOnline(drug?.inn ?? chipLabel)`, muestra estado de carga si `lookingUpQuery` coincide y, al terminar, el chip actualiza `hasMonograph` y habilita `Ver ficha de ${chipLabel}`.
2. **`PharmaReportPanel.tsx`:**
   - Conserva `data-testid="pharma-coverage"` mostrando los avisos consolidados de `report.coverageWarnings` con redacción clara por nivel.
3. **Respeto estricto de restricciones:** ninguna llamada de red automática en `onChange` o apertura del modal; toda consulta a `/api/pharma/cima`, `rxnav.nlm.nih.gov` y `api.fda.gov` ocurre solo ante clic explícito del clínico.

### 4.2 Verificación esperada

1. **Unitarios (`vitest`):**
   - [corePack.test.ts](../../../app/src/domain/pharma/corePack.test.ts): validar `version === '3.0.0-core'`, integridad de todos los `id`/`componentDrugIds`/`source`, cobertura ATC de `ispCatalog.ts`, escenarios clínicos en Chile (*Acenocumarol + Celecoxib + embarazo*, *Clozapina + Ciprofloxacino*, *Carvedilol + Diltiazem*, *Escitalopram + Ondansetrón + QTc*, *Pregabalina + Gabapentina*, *Domperidona + Claritromicina*) y ausencia de duplicidad falsa en combinaciones válidas (`valproato + levetiracetam`, `escitalopram + mirtazapina`).
   - [engine.test.ts](../../../app/src/domain/pharma/engine.test.ts): validar `classifyDrugCoverage` y los mensajes consolidados de `coverageWarnings` para `'full'`, `'atc_only'` y `'name_only'`.
   - [catalog.test.ts](../../../app/src/domain/pharma/catalog.test.ts) / [PharmaCheckModal.test.ts](../../../app/src/components/pharma/PharmaCheckModal.test.ts): verificar preservación de `referenceUrl` al enriquecer un fármaco `core` y contrato de badges/botón `Buscar ficha`.
2. **E2E (`playwright`, `app/e2e/pharma-check.spec.ts`):**
   - Comprobar que marcas ISP resueltas offline (`Acebron` → `Acenocumarol` + `Celecoxib`, o `Plenica` → `Pregabalina`) muestran reglas clínicas offline y badge `ATC` cuando corresponda, y permiten pulsar `Buscar ficha de …` sobre el chip ya resuelto para cargar la monografía simulada vía proxy CIMA y abrir `DrugMonographPanel`.
3. **Suite completa del proyecto:** `npm test`, `npm run lint` (`0` errores y `0` warnings en `pharma`), `npm run build` (`tsc -b && vite build`) y `npx playwright test e2e/pharma-check.spec.ts`.
