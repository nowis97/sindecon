# Diseño: Motor Farmacoterapéutico de Interacciones, Polifarmacia e Indicaciones

**Fecha:** 2026-12-07  
**Base:** `master` (`v1.8.4`)  
**Enfoque elegido:** Motor determinístico puro en TypeScript (`app/src/domain/pharma/`) con núcleo offline síncrono, resolvedor desacoplado e ingestor online separado sobre fuentes gratuitas sin restricción no-comercial (`NC`).

---

## 1. Objetivo, Restricciones y Alcance

Construir un motor farmacoterapéutico independiente de la interfaz y persistencia de SINDECON, capaz de evaluar el esquema de medicación de un paciente/caso clínico para:
1. Detectar **interacciones fármaco–fármaco** críticas (reglas explícitas y matriz farmacocinética CYP450).
2. Prevenir **polifarmacia inapropiada** (conteo, duplicidad por principio activo y por clase ATC, carga anticolinérgica acumulada y criterios explícitos STOPP/START / Beers).
3. Emitir **alertas contextuales por perfil de riesgo del paciente** (priorizando pacientes con **VIH/TARV**, adulto mayor $\ge 65$ años, insuficiencia renal/hepática, embarazo y riesgo QTc).
4. Auditar **indicaciones clínicas** frente a los diagnósticos registrados del paciente (fármacos sin indicación documentada y omisiones terapéuticas relevantes).
5. Enriquecer y cachear fichas desde **APIs gratuitas online** (RxNorm/RxClass, CIMA AEMPS, openFDA y adaptador local ISP/CENS Chile) sin perder determinismo ni funcionamiento offline en la evaluación.

### Restricciones técnicas y legales
- **Compatibilidad estricta con el stack del repo:** TypeScript `~6.0.2` (`erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`, `noUnusedLocals: true`, `noUnusedParameters: true`) como se define en [tsconfig.app.json](../../../app/tsconfig.app.json). Prohibido usar `enum` o sintaxis no borrable; usar `import type`.
- **Aislamiento de dominio:** ningún archivo bajo `app/src/domain/pharma/` puede importar `react`, `dexie`, APIs del DOM ni módulos de UI (`components/`), permitiendo ejecutarlo tanto en Vite/Browser como en Node/Vitest o Cloudflare Functions.
- **Limpieza legal de licencias (`0` cláusulas `NC` en el núcleo):** el núcleo distribuido y el `OnlineIngestor` solo consumen e incluyen fuentes de dominio público o datos abiertos sin prohibición comercial (tablas FDA CYP450, RxNorm/RxClass, openFDA SPL, CIMA AEMPS con atribución, CENS/ISP Chile, AHRQ `ddi-cds.org` y criterios clínicos publicados). Datasets con licencia `CC BY-NC` / `CC BY-NC-SA` (como DDInter 2.0 o DrugBank académico) **no** forman parte del repositorio ni de los adaptadores incluidos; el formato del catálogo admite cargar packs locales externos provistos por el usuario solo si desea usarlos en ámbito personal privado.
- **Privacidad:** el perfil de entrada (`PatientContext`) es estrictamente anónimo (sin nombre, RUT ni identificadores personales), alineado con [README.md](../../../README.md#L46-L48).

### Fuera de alcance en esta fase (YAGNI)
- Interfaz de usuario en React, pantallas de ficha de paciente o tablas nuevas en Dexie (`KbDatabase` de [db.ts](../../../app/src/db/db.ts)) — se integrarán en una fase posterior una vez validado el motor.
- Despliegue del proxy CORS en Cloudflare Functions (`app/functions/api/`), aunque el ingestor acepta un `fetcher` inyectable preparado para ello.
- Cálculo automático de dosis exactas pediátricas/UCI por peso o posología personalizada por paciente.
- Uso de LLMs o modelos ONNX como decisores clínicos primarios de seguridad (las alertas de riesgo son 100% determinísticas).

---

## 2. Arquitectura Modular y Estructura de Archivos

```text
  [Fuentes Online Gratuitas]            [Core Pack Curado]
  (RxNorm/RxClass, CIMA AEMPS*,         (VIH/TARV, CYP450 FDA,
   openFDA, ISP/CENS Chile)              STOPP/START, Beers, ACB)
              │                                    │
              ▼                                    ▼
     ┌──────────────────┐               ┌─────────────────────┐
     │  OnlineIngestor  │ ─(normaliza)─▶│  KnowledgeCatalog   │
     │  (async / red)   │  & valida     │ (JSON tipado local) │
     └──────────────────┘               └──────────┬──────────┘
                                                   │
  Entrada cruda ──▶ ┌────────────────────┐         │
  (marcas/combos)   │ MedicationResolver │─────────┤
                    │ (DCI + ATC + dudas)│         │
                    └─────────┬──────────┘         │
                              ▼                    ▼
  Perfil paciente ──▶ ┌────────────────────────────────────┐
  (VIH, ERC, edad,    │        ClinicalRiskEngine          │
   diagnósticos...)   │  (puro, síncrono, 100% offline)    │
                      └─────────────────┬──────────────────┘
                                        ▼
                      EvaluationReport (Alertas + Polifarmacia + Indicaciones)
```
*\*CIMA AEMPS puede requerir enrutamiento por proxy en entorno navegador debido a CORS.*

### Mapa de archivos bajo `app/src/domain/pharma/`
1. **`types.ts`:** contratos TypeScript del catálogo, reglas clínicas, perfil de paciente, reporte de evaluación, resolución e ingesta.
2. **`catalog.ts`:** construcción e indexación en memoria de `KnowledgeCatalog` (`createCatalogIndex`), fusión segura `mergeCatalogWithIngested` (preservando prioridad absoluta del Core Pack) y utilidades de prefijos ATC.
3. **`corePack.ts`:** catálogo semilla curado en TypeScript/JSON tipado (fármacos VIH/TARV prioritarios, inhibidores/inductores/sustratos CYP450 FDA, familias crónicas prevalentes en Chile, combinaciones a dosis fijas comunes, carga ACB, reglas STOPP/START v3 / Beers y `StartRule`).
4. **`resolver.ts`:** `resolveMedications(inputs, catalogIndex)` — normalización de texto (minúsculas, sin tildes, espacios), resolución por `id`/DCI, sinónimos, marcas locales y expansión de `CombinationProduct` hacia principios activos DCI + ATC, exponiendo explícitamente `unresolved` y `ambiguous`.
5. **`engine.ts`:** `evaluatePatientRegimen(patient, catalogIndex)` — evaluador puro y síncrono en 5 pasos (duplicidad exacta, polifarmacia ATC/ACB/STOPP-Beers, DDI explícitas + CYP450 + supresión de potenciación PK intencional + riesgo por condición, auditoría de indicaciones/omisiones, priorización y cobertura).
6. **`ingestor.ts`:** `OnlineIngestor` asíncrono con interfaz inyectable `HttpFetcher`, clientes desacoplados para RxNorm/RxClass, CIMA AEMPS, openFDA y normalizador CSV/JSON de ISP/CENS Chile, más interfaz `CatalogStore` para persistencia caché offline.
7. **`index.ts`:** fachada pública de exportación del módulo.
8. **Tests (`*.test.ts`):** `catalog.test.ts`, `resolver.test.ts`, `engine.test.ts`, `ingestor.test.ts` ejecutables con `vitest run`.

---

## 3. Contratos de Datos (`types.ts`)

### 3.1 Entidades de conocimiento (`KnowledgeCatalog`)

- **`CypEnzyme`:** `'CYP3A4' | 'CYP2D6' | 'CYP2C19' | 'CYP2C9' | 'CYP1A2' | 'PGP'`
- **`CypRoleType`:** `'strong_inhibitor' | 'moderate_inhibitor' | 'weak_inhibitor' | 'strong_inducer' | 'moderate_inducer' | 'sensitive_substrate' | 'substrate'`
- **`CypRole`:** `{ enzyme: CypEnzyme; role: CypRoleType }`
- **`DrugIndication`:**
  ```ts
  export interface DrugIndication {
    conditionCode: string // ej. 'hiv', 't2dm', 'htn', 'afib', 'dyslipidemia', 'tb_active'
    label: string
    firstLine?: boolean
  }
  ```
- **`Provenance`:**
  ```ts
  export type KnowledgeSource = 'core' | 'cima' | 'openfda' | 'rxclass' | 'isp_cens' | 'external_pack'

  export interface Provenance {
    source: KnowledgeSource
    fetchedAt?: string // ISO-8601
    referenceUrl?: string
  }
  ```
- **`DrugEntry`:**
  ```ts
  export interface DrugEntry {
    id: string // slug normalizado DCI en minúsculas, ej. 'ritonavir'
    inn: string // Denominación Común Internacional legible
    atcCodes: string[] // códigos WHO ATC (hasta nivel 5, ej. 'J05AE03')
    synonyms: string[] // variantes de nombre y marcas locales
    cypRoles: CypRole[]
    acbScore: 0 | 1 | 2 | 3 // Anticholinergic Cognitive Burden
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
  ```
- **`CombinationProduct`:**
  ```ts
  export interface CombinationProduct {
    id: string
    displayName: string // ej. 'Lopinavir / Ritonavir' o marca comercial local
    synonyms: string[]
    componentDrugIds: string[] // al menos 2 drugId normalizados
    atcCode?: string
    provenance: Provenance
  }
  ```

### 3.2 Reglas clínicas (`ClinicalRule`)

- **`AlertSeverity`:** `'critical' | 'high' | 'moderate' | 'info'` (en `DrugPairRule`, mapeado desde `'contraindicated' -> 'critical'`, `'major' -> 'high'`, `'moderate' -> 'moderate'`, `'minor' -> 'info'`).
- **`RuleTarget`:** `{ drugId: string } | { atcPrefix: string }` (permite apuntar tanto a un principio activo exacto como a una familia ATC, p. ej. `M01A` para AINEs).
- **`DrugPairRule`:**
  ```ts
  export interface DrugPairRule {
    id: string
    targetA: RuleTarget
    targetB: RuleTarget
    severity: 'contraindicated' | 'major' | 'moderate' | 'minor'
    kind: 'ddi' | 'intentional_pk_boost'
    suppressGenericCyp?: boolean // true en potenciación PK intencional (ej. ritonavir + IP en VIH)
    mechanism: string
    clinicalRisk: string
    recommendation: string
    source: string
  }
  ```
- **`ConditionRiskRule`:**
  ```ts
  export interface ConditionTrigger {
    conditionCodes?: string[] // coincide si el paciente tiene al menos una condición
    minAgeYears?: number // ej. 65 para Beers / STOPP
    maxEgfr?: number // ej. 30 o 60 para ajuste/contraindicación renal
    childPughIn?: Array<'A' | 'B' | 'C'>
    pregnant?: boolean
    breastfeeding?: boolean
    minQtcMs?: number
    requiresConcomitantTarget?: RuleTarget // ej. STOPP cuando coexisten 2 grupos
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
  ```
- **`StartRule` (omisiones terapéuticas / auditoría `B`):**
  ```ts
  export interface StartRule {
    id: string
    conditionCode: string
    expectedAnyOf: RuleTarget[] // cubierto si el paciente toma al menos uno
    excludeIfConditionPresent?: string[]
    excludeIfTargetPresent?: RuleTarget[] // no sugerir si está contraindicado o ya cubierto por alternativa
    severity: 'moderate' | 'info'
    title: string
    rationale: string
    source: string
  }
  ```
- **`AtcDuplicationGroup` & `AtcDuplicationException`:**
  ```ts
  export interface AtcDuplicationGroup {
    id: string
    label: string // ej. 'AINEs sistémicos', 'IBP', 'Benzodiacepinas'
    atcPrefixes: string[] // ej. ['M01A'] o ['N05BA', 'N05CD']
  }

  export interface AtcDuplicationException {
    id: string
    atcPrefix: string
    requiredPatientCondition?: string // ej. 'hiv' para combinaciones TARV estándar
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
  ```

### 3.3 Entrada del paciente y reporte de salida

- **`PatientMedicationInput` & `PatientContext`:**
  ```ts
  export interface PatientMedicationInput {
    drugId: string
    sourceLabel?: string // nombre original resuelto para trazabilidad en UI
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
  ```
- **`EvaluationReport`:**
  ```ts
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
      isPolypharmacy: boolean // >= 5 principios activos únicos
      isHyperPolypharmacy: boolean // >= 10 principios activos únicos
      acbTotalScore: number
      duplicateAtcGroups: string[]
    }
    indicationAudit: {
      coveredDrugs: Array<{ drugId: string; matchedConditions: string[] }>
      drugsWithoutDocumentedIndication: Array<{ drugId: string; reason: 'no_matching_condition' | 'unmapped_indications' }>
      missingStartTherapies: Array<{ ruleId: string; conditionCode: string; title: string; rationale: string }>
    }
    coverageWarnings: Array<{ drugId: string; message: string }>
  }
  ```

---

## 4. Resolución Desacoplada (`resolver.ts`) y Evaluación Clínica (`engine.ts`)

### 4.1 `resolveMedications(rawInputs, catalogIndex)`
1. Acepta una lista de entradas (`string | { query: string; doseText?: string; linkedConditionCode?: string }`).
2. Normaliza cada cadena (trim, minúsculas, eliminación de diacríticos, colapso de espacios y retiro opcional de sufijos simples de dosis tipo `500 mg` al buscar coincidencia exacta).
3. Orden de resolución determinístico:
   - Coincidencia exacta contra `DrugEntry.id` o `DrugEntry.inn` normalizado.
   - Coincidencia exacta contra `CombinationProduct` (por nombre o sinónimo) → expande en N `PatientMedicationInput` individuales conservando `sourceLabel` para rastrear qué marca introdujo cada principio activo.
   - Coincidencia exacta contra `DrugEntry.synonyms` (marcas comerciales locales o nombres alternativos).
   - Coincidencia parcial segura solo si produce **1 único candidato**; si hay 2+ candidatos posibles, **no elige al azar**: lo envía a `ambiguous: Array<{ query: string; candidateDrugIds: string[] }>`.
   - Si no hay coincidencia, lo envía a `unresolved: string[]`.

### 4.2 `evaluatePatientRegimen(patient, catalogIndex)` (5 pasos síncronos)
1. **Inventario y duplicidad exacta:**
   - Cuenta principios activos únicos (`activeIngredientCount`).
   - Si un mismo `drugId` aparece 2+ veces (ej. duplicado directo o repetido dentro de dos comprimidos combinados), emite `ClinicalAlert` (`category: 'exact_duplication'`, `severity: 'high'`, mencionando ambos `sourceLabel`).
2. **Polifarmacia (ATC + ACB + criterios geriátricos):**
   - **Conteo:** marca `isPolypharmacy` ($\ge 5$) e `isHyperPolypharmacy` ($\ge 10$).
   - **Duplicidad terapéutica por familia ATC:** agrupa principios activos distintos que comparten una familia terapéutica equivalente. Usa dos niveles de detección para evitar falsos negativos clínicos:
     1. **Grupos terapéuticos explícitos por prefijo ATC** (incluyendo nivel 3 de 4 caracteres cuando las subclases químicas comparten riesgo, como AINEs `M01A`, y nivel 4 de 5 caracteres para familias como `A02BC`, `C09AA`, `C10AA`, `N05BA`, `N06AB`).
     2. **Respaldo genérico por ATC Nivel 4** (primeros 5 caracteres del código ATC) para cualquier fármaco nuevo ingerido online.
     Si existe una `AtcDuplicationException` aplicable (condición del paciente o lista permitida, como esquemas TARV combinados en `hiv`), se omite el falso positivo; de lo contrario emite `atc_duplication` (`severity: 'moderate'`). Si un fármaco se registra explícitamente con `route === 'topical'`, queda excluido del conteo sistémico de duplicidad ATC y carga anticolinérgica.
   - **Carga Anticolinérgica (ACB):** suma `acbScore` por principio activo único. Emite alerta `moderate` si `acbTotalScore >= 2` (o `high` si `acbTotalScore >= 3`, y eleva de `moderate` a `high` si `ageYears >= 65`).
3. **Interacciones (DDI explícitas + Matriz CYP450 + Riesgo por condición):**
   - **Reglas explícitas (`DrugPairRule`):** evalúa todos los pares únicos `(i < j)`. Si `kind === 'intentional_pk_boost'`, registra el par como suprimido para inferencia genérica CYP y no emite alerta DDI negativa.
   - **Inferencia CYP450 (tablas FDA):** para cada par `(A, B)` no suprimido por regla explícita, detecta choque en la misma `enzyme` entre:
     - `strong_inhibitor` / `moderate_inhibitor` $\times$ `sensitive_substrate` / `substrate` $\rightarrow$ riesgo de **acumulación / toxicidad** (`high` cuando involucra `strong_inhibitor` + `sensitive_substrate`, `moderate` en los demás pares aplicables).
     - `strong_inducer` / `moderate_inducer` $\times$ `sensitive_substrate` / `substrate` $\rightarrow$ riesgo de **pérdida de eficacia / fallo terapéutico** (`high` con `strong_inducer`, `moderate` con `moderate_inducer`).
   - **Riesgo QT aditivo:** si 2+ fármacos activos tienen `qtRisk === 'known'` (o `clinicalFlags.qtcMs >= 500` con 1+ fármaco `known`), emite alerta `ddi`/`condition_risk` (`high`).
   - **Reglas por condición (`ConditionRiskRule`):** evalúa edad (`minAgeYears`), función renal (`eGfr <= maxEgfr`), función hepática (`childPugh`), embarazo/lactancia y condiciones como `hiv` o `tb_active` (incluyendo reglas **STOPP v3** y **Beers 2023**).
4. **Auditoría de indicaciones (`B`):**
   - Si `patient.conditions` no está vacío:
     - Para cada fármaco único con `coverage.hasStructuredIndications === true`: verifica intersección entre `drug.indications[].conditionCode` (o `linkedConditionCode` si coincide con una condición del paciente) y `patient.conditions`. Si no hay intersección, registra en `indicationAudit.drugsWithoutDocumentedIndication` (`reason: 'no_matching_condition'`) y genera alerta `indication_gap` (`severity: 'info'`).
     - Si `hasStructuredIndications === false`, lo marca como `'unmapped_indications'` (sin acusar falta clínica) y agrega un `coverageWarning`.
   - Evalúa `StartRule` sobre `patient.conditions` verificando exclusiones (`excludeIfConditionPresent`, `excludeIfTargetPresent`) y añade las brechas en `missingStartTherapies` + alertas `omission_start` (`info`/`moderate`).
5. **Ordenamiento, deduplicación y cobertura:**
   - Orden determinístico final: `critical` > `high` > `moderate` > `info`, luego por `category` e `id`.
   - Emite `coverageWarnings` para cualquier `drugId` inexistente en el catálogo o con `hasCypProfile === false` / `hasStructuredIndications === false`.

---

## 5. Ingesta Online (`ingestor.ts`), Precedencia y Caché Offline

### 5.1 Transporte inyectable y fuentes gratuitas
`OnlineIngestor` recibe `{ fetcher, timeoutMs = 8000, cimaProxyBaseUrl? }` (por defecto `globalThis.fetch` envuelto con `AbortController`):
1. **`fetchRxNormAndAtc(drugQuery)`:**
   - Consulta `https://rxnav.nlm.nih.gov/REST/rxcui.json?name=...` (o `approximateTerm.json` si no hay match exacto).
   - Con el `rxcui`, consulta `https://rxnav.nlm.nih.gov/REST/rxclass/class/byRxcui.json?rxcui=...&relaSource=ATC` para extraer `atcCodes` oficiales.
2. **`fetchCimaAemps(drugQuery)`:**
   - Consulta `<cimaBase>/medicamentos?nombre=...` y `/medicamento?nregistro=...` (donde `cimaBase` apunta a `https://cima.aemps.es/cima/rest` en Node/CLI o al proxy configurado en navegador para sortear CORS).
   - Extrae `principiosActivos`, códigos ATC y enlaces/secciones oficiales hacia `monographText` en español, guardando atribución (`source: 'cima'`).
3. **`fetchOpenFdaLabel(drugQuery)` (respaldo):**
   - Consulta `https://api.fda.gov/drug/label.json?search=...&limit=1` cuando CIMA no arroja resultados.
   - Extrae `indications_and_usage`, `contraindications` y `drug_interactions` hacia `monographText` (`source: 'openfda'`).
4. **Adaptador local ISP Chile / CENS (`parseIspChileCsv` / mapper FHIR):**
   - Módulo puro para transformar listados abiertos de registros/bioequivalentes del ISP o conceptos CENS Pharma en `synonyms` y `CombinationProduct` vinculados al `drugId` DCI correspondiente.

### 5.2 Regla estricta de fusión (`mergeCatalogWithIngested`)
- Si el `drugId` **ya existe en el Core Pack (`provenance.source === 'core'`)**:
  - **Conserva intactos:** `cypRoles`, `acbScore`, `qtRisk`, `indications` estructuradas y todas las reglas (`DrugPairRule`, `ConditionRiskRule`, `StartRule`).
  - **Solo enriquece** campos vacíos o aditivos: agrega `atcCodes` faltantes, `synonyms` nuevos y rellena `monographText` si no existía.
- Si el `drugId` **es nuevo**:
  - Se inserta con `coverage: { hasStructuredIndications: false, hasCypProfile: false }` para que el motor pueda detectar duplicidades ATC e informar `monographText` al usuario, manteniendo un `coverageWarning` explícito de que su perfil CYP e indicaciones aún no están estructurados.

### 5.3 Resiliencia y almacenamiento (`CatalogStore`)
- `ingestDrug(query, store)` retorna `{ status: 'ok' | 'partial' | 'not_found' | 'offline_or_error'; drugEntry?: DrugEntry; warnings: string[] }`.
- Ante timeout, falta de red, error CORS o `HTTP 429`, jamás lanza excepción no controlada hacia el flujo de evaluación clínica; registra el aviso en `warnings` y persiste solo respuestas válidas a través de la interfaz `CatalogStore` (`load()`, `saveDrugEntry(entry)`).

---

## 6. Core Pack Curado v1 (`corePack.ts`)

Para que el motor sea clínicamente útil desde el primer día en guardia/consulta (y valide **VIH + polifarmacia + indicaciones** sin esperar descargas externas), `corePack.ts` incluirá un conjunto acotado y verificado basado en fuentes públicas (tablas FDA CYP450, guías públicas MINSAL/SOCHINF/ClinicalInfo VIH, STOPP/START v3, AGS Beers 2023 y escala ACB):
- **Núcleo VIH/TARV y coinfecciones:** `ritonavir`, `cobicistat`, `darunavir`, `atazanavir`, `efavirenz`, `dolutegravir`, `bictegravir`, `tenofovir disoproxil` (`TDF`), `tenofovir alafenamida` (`TAF`), `emtricitabina`, `lamivudina`, `rifampicina`, más combinaciones a dosis fijas habituales y excepciones de duplicidad ATC para esquemas TARV.
- **Interacciones y sustratos críticos frecuentes:** estatinas (`simvastatina`, `atorvastatina`, `rosuvastatina`), bloqueadores de canales de calcio (`amlodipino`), benzodiazepinas (`midazolam`, `diazepam`), corticoides inhalados/sistémicos (`fluticasona`, `budesonida`, `dexametasona`), anticoagulantes/antiagregantes (`warfarina`, `clopidogrel`, `ácido acetilsalicílico`), antifúngicos/macrólidos (`fluconazol`, `claritromicina`, `itraconazol`), anticonvulsivantes (`carbamazepina`, `fenitoína`) y suplementos/antiácidos con cationes polivalentes.
- **Polifarmacia y crónicos prevalentes en Chile:** AINEs (`ibuprofeno`, `ketorolaco`, `naproxeno`), antihipertensivos (`losartán`, `enalapril`, `hidroclorotiazida`), hipoglicemiantes (`metformina`, `glibenclamida`), anticolinérgicos / antihistamínicos 1.ª gen (`clorfenamina`, `hidroxicina`, `amitriptilina`), IBP (`omeprazol`).
- **Reglas base:** matriz CYP3A4/CYP2C19/CYP2D6/CYP2C9, reglas `intentional_pk_boost` para TARV potenciado, reglas `ConditionRiskRule` para VIH, ERC (`eGFR < 30 / < 60`), adulto mayor (`>= 65` con Beers/STOPP) y `StartRule` representativas para auditar omisiones.

Todas las reglas y códigos ATC incluidos en `corePack.ts` referenciarán explícitamente en su campo `source` el documento oficial de respaldo (FDA CYP450, WHO ATC/RxClass, guías MINSAL/SOCHINF/ClinicalInfo, STOPP/START v3 o AGS Beers 2023).

---

## 7. Estrategia de Verificación (`vitest run`)

Todos los tests corren 100% offline con `vitest run` en `app/`:
1. **`catalog.test.ts`:** indexación por ID/sinónimo/ATC, fusión `mergeCatalogWithIngested` garantizando que datos crudos de CIMA/openFDA nunca sobreescriben `cypRoles`, `acbScore` ni `indications` del Core Pack.
2. **`resolver.test.ts`:** normalización con/sin tildes y dosis en el string, expansión de `CombinationProduct` en principios activos individuales, detección de entrada ambigua (sin adivinar) y reporte de entradas no resueltas.
3. **`engine.test.ts`:**
   - **Escenario VIH potenciado:** `darunavir + ritonavir + tenofovir + emtricitabina + simvastatina` → **NO** genera falsa alerta negativa entre `darunavir` y `ritonavir` ni duplicidad falsa de esquema TARV, **SÍ** dispara alerta `critical/high` por `ritonavir + simvastatina` (CYP3A4).
   - **Escenario VIH + TBC:** `efavirenz` o `dolutegravir` + `rifampicina` → alerta de inducción/ajuste crítico.
   - **Escenario polifarmacia adulto mayor:** 6 fármacos incluyendo dos AINEs de distinta subclase química (duplicidad terapéutica por prefijo ATC `M01A`) + antihistamínico de 1.ª generación + antidepresivo tricíclico + `edad: 74` → activa `isPolypharmacy`, duplicidad ATC, ACB $\ge 3$ y regla Beers/STOPP.
   - **Escenario duplicidad oculta en combos:** dos marcas comerciales distintas que comparten el mismo principio activo → alerta `exact_duplication`.
   - **Escenario auditoría de indicaciones (`B`):** fármaco sin diagnóstico coincidente reportado en `drugsWithoutDocumentedIndication`, fármaco ingerido sin mapa estructurado reportado en `coverageWarnings` y omisión `StartRule` cuando falta terapia esperada sin contraindicación.
4. **`ingestor.test.ts`:** `fetch` mockeado con fixtures representativos de RxNorm/RxClass, CIMA AEMPS (incluyendo enrutamiento por `cimaProxyBaseUrl`) y openFDA; pruebas de timeout, error HTTP `429`, respuesta parcial y persistencia vía `CatalogStore` en memoria.
5. **Verificación de build/tipos del repo:** `npm run test`, `npm run lint` y `npm run build` en `app/` para asegurar cumplimiento con `tsc -b` (`erasableSyntaxOnly` y `verbatimModuleSyntax`).
