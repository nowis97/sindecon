# Diseño: Modal de Revisión Farmacoterapéutica en SINDECON (Fase 2)

**Fecha:** 2026-12-08  
**Base:** `master` (`1a3cc68`, merge del PR #25)  
**Alcance:** sub-proyecto 1 de la fase 2 — UI de sesión para el motor farmacoterapéutico, sin persistencia ni red.  
**Enfoque elegido:** modal de sesión con autocompletado + modo "pegar lista", desambiguación manual (Opción B), captura mínima de condiciones/flags con cobertura explícita (Opción C) y lista priorizada de alertas (Opción X).

---

## 1. Objetivo, Restricciones y Alcance

Exponer el motor farmacoterapéutico (`app/src/domain/pharma/`) dentro de SINDECON mediante un modal de sesión que permita:

1. Ingresar el esquema de medicación de un paciente/caso por autocompletado del catálogo o pegando una lista de texto libre.
2. Desambiguar entradas ambiguas y corregir entradas no reconocidas sin adivinar.
3. Capturar un perfil clínico mínimo (condiciones frecuentes + `eGFR`, `QTc`, edad, embarazo, Child-Pugh).
4. Mostrar en vivo el reporte del motor: resumen de polifarmacia, cobertura de la evaluación (reglas no evaluadas por falta de datos), alertas priorizadas por severidad y auditoría de indicaciones.

### Restricciones técnicas del repositorio
- **Stack:** React `^19.2.8`, TypeScript `~6.0.2` (`erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`, `noUnusedLocals: true`, `noUnusedParameters: true`), Vite `^8.2.0`, Dexie `^4.4.5`, Tailwind CSS `^4.3.5`, Vitest `^4.1.11` (`environment: 'node'`).
- **Patrones de UI existentes:** `BaseModal`, `PILL_BTN_PRIMARY`, `PILL_BTN_SECONDARY`, `PILL_BTN_DANGER`, `PILL_INPUT_CLASS`, `CLINICAL_FIELD_CLASS` de [DialogModal.tsx](../../../app/src/components/common/DialogModal.tsx#L13-L26); tokens CSS `--cl-*` y `--ch-*`; íconos `lucide-react`.
- **Motor ya disponible y síncrono:** `createCoreCatalogIndex()`, `resolveMedications()`, `evaluatePatientRegimen()` en `app/src/domain/pharma/`. La UI no requiere promesas, estado de carga ni capa de datos.
- **Cero migración de datos:** no se modifica `KbDatabase` ([db.ts](../../../app/src/db/db.ts#L170-L205)), ni el motor de sincronización, ni la exportación/importación, ni el service worker.
- **Cero red en esta fase:** no se invoca `OnlineIngestor` ni ningún endpoint externo.
- **Privacidad:** el estado de sesión es anónimo (sin nombre, RUT ni PII) y se descarta al cerrar el modal; no se registra en telemetría.

### Fuera de alcance (YAGNI)
- Persistir casos/perfiles en Dexie (`pharma_cases`), exportarlos o sincronizarlos con Google Drive.
- Ingesta online desde la app (proxy CORS en Cloudflare Functions para CIMA AEMPS) — sub-proyecto 2.
- Ampliación del catálogo (Core Pack v2) — sub-proyecto 3.
- Vista de alertas agrupadas "por fármaco" y filtros por categoría de alerta.
- Bloques de evaluación dentro de artículos Markdown.

---

## 2. Arquitectura Modular y Estructura de Archivos

```text
PharmaCheckModal (estado de sesión, useMemo)
  ├─ medicamentos crudos ──▶ resolveMedications() ──▶ resueltos / ambiguos / no reconocidos
  ├─ condiciones[] ────────▶ ┐
  ├─ flags (eGFR, QTc…) ───▶ ├─▶ evaluatePatientRegimen() ──▶ EvaluationReport
  └─ catálogo (Core Pack) ─▶ ┘        + describeUncoveredRules()
```

### Archivos nuevos

| Archivo | Responsabilidad |
|---|---|
| `app/src/domain/pharma/coverage.ts` | `describeUncoveredRules(patient, catalogIndex): UncoveredRule[]` — reglas de condición que no pudieron evaluarse por ausencia de un flag clínico. Pura y testeada. |
| `app/src/domain/pharma/conditions.ts` | `PHARMA_CONDITION_OPTIONS` — chips de condiciones frecuentes usando los `conditionCode` reales del catálogo. |
| `app/src/components/pharma/PharmaCheckModal.tsx` | Orquestador: estado de sesión, construcción del `PatientContext`, `useMemo` del índice del catálogo y de la evaluación, layout del modal. |
| `app/src/components/pharma/PharmaMedicationPicker.tsx` | Autocompletado sobre el catálogo, modo "pegar lista" con vista previa de resolución, y secciones de ambiguos/no reconocidos editables. |
| `app/src/components/pharma/PharmaReportPanel.tsx` | Render del `EvaluationReport`: resumen de polifarmacia, cobertura de la evaluación, alertas por severidad (`info` colapsadas) y auditoría de indicaciones. |

### Archivos modificados (solo adición de props/estado)
- [App.tsx](../../../app/src/App.tsx#L232): estado `isPharmaModalOpen` siguiendo el patrón de `isDecksModalOpen` / `isCalendarModalOpen` y render de `<PharmaCheckModal />`.
- [CommandPalette.tsx](../../../app/src/components/search/CommandPalette.tsx#L113-L179): acción `action-pharma-check` → *"Revisar interacciones de fármacos"*.
- [Dashboard.tsx](../../../app/src/components/dashboard/Dashboard.tsx#L1195-L1206): botón de acceso junto a los de estudio/mazos, vía prop opcional `onOpenPharmaCheck?: () => void`.

---

## 3. Contratos Nuevos

### 3.1 `describeUncoveredRules` (`coverage.ts`)

```ts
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

export function describeUncoveredRules(
  patient: PatientContext,
  catalogIndex: CatalogIndex,
): UncoveredRule[]
```

**Semántica:** por cada `ConditionRiskRule` del catálogo y cada fármaco activo cuyo `target` coincide, si la regla **habría sido evaluable con el dato presente** (la condición requerida —si existe— está en el perfil y `requiresConcomitantTarget` —si existe— se cumple) pero su `when` exige un flag ausente, se emite una entrada. El resultado se deduplica por `ruleId + drugId`.

**Ejemplo:** paciente con `metformina` e `ibuprofeno` sin `eGFR` → `renal-metformin-egfr-lt30` (`critical`), `stopp-nsaid-ckd` (`high`) y, si lleva TDF, `hiv-tdf-ckd-warning` (`high`), todas con `missingFlag: 'eGfr'`.

**Justificación de ubicación:** replica la lógica de `matchesConditionRule` ([engine.ts](../../../app/src/domain/pharma/engine.ts#L145-L187)); al vivir en el dominio, la UI refleja automáticamente cualquier regla nueva del Core Pack sin cambios.

### 3.2 `PHARMA_CONDITION_OPTIONS` (`conditions.ts`)

```ts
export interface PharmaConditionOption {
  code: string
  label: string
}

export const PHARMA_CONDITION_OPTIONS: PharmaConditionOption[]
```

Códigos derivados del catálogo: `hiv`, `t2dm`, `ckd`, `ckd_stage5`, `dyslipidemia`, `htn`, `pain`, `allergy`, `asthma`, `tb_active`, `epilepsy`, `depression`, `neuropathic_pain`, `gerd`, `peptic_ulcer`, `hf`, `angina`, `acs`, `cvd_prevention`, `hbv`, `mycosis`, `respiratory_infection`, `sedation`.

`ckd` y `ckd_stage5` se exponen como chips separados ("ERC" / "ERC estadio 5") porque `ckd_stage5` es el código que excluye la regla START de metformina ([corePack.ts](../../../app/src/domain/pharma/corePack.ts#L758)).

Un test verifica que todo `code` exista en `CORE_PHARMA_CATALOG` (en `indications[].conditionCode`, `startRules[].conditionCode` o `excludeIfConditionPresent`).

---

## 4. Estado de Sesión y Flujo de Interacción

### 4.1 Estado (en memoria, se descarta al cerrar)

```ts
interface PharmaSessionState {
  rawInputs: RawMedicationInput[]
  resolved: ResolvedMedicationItem[]
  ambiguous: AmbiguousResolution[]
  unresolved: string[]
  conditionCodes: string[]
  ageYears: string
  eGfr: string
  qtcMs: string
  pregnant: boolean
  breastfeeding: boolean
  childPugh: '' | 'A' | 'B' | 'C'
}
```

Los flags numéricos se almacenan como `string` y se convierten a `number | undefined` únicamente al construir el `PatientContext`. Un input vacío produce `undefined`, **nunca `0`** (un `eGFR = 0` dispararía falsamente las tres reglas renales).

`pregnant` y `breastfeeding` son `boolean` explícitos: `false` significa "descartado", no "dato faltante".

### 4.2 Paso 1 — Ingresar fármacos (dos modos, misma salida)

- **Autocompletado:** input con `onChange` que filtra `catalogIndex.drugsByNormalizedName` y `catalogIndex.combosByNormalizedName` (máximo 8 sugerencias, coincidencia por prefijo primero). `Enter` o clic agrega el ítem. Si el texto calza exacto se resuelve directo; si no, se agrega como entrada cruda y aparece en "Ambiguos" o "No reconocidos".
- **Pegar lista:** textarea donde se pega un bloque; se divide por líneas y, dentro de cada línea, por `,` y `;`. Cada fragmento pasa por `resolveMedications` (que aplica `stripTrailingDosageText`). Se muestra una **vista previa** con el conteo `N resueltos · M ambiguos · K no reconocidos` antes de confirmar; al confirmar se fusiona al estado.

### 4.3 Paso 2 — Desambiguar y corregir (sin red)

- **Ambiguos:** cada entrada muestra botones con sus `candidateDrugIds` (ej. `tenofovir` → `TDF` / `TAF`). Elegir uno lo mueve a resueltos; "Descartar" lo elimina.
- **No reconocidos:** cada entrada es editable inline. Al re-resolver, si ahora calza pasa a resueltos; si no, queda marcada como **"sin evaluar"** y se propaga al reporte final.

### 4.4 Paso 3 — Evaluar y leer

La evaluación corre automáticamente en cada cambio (`useMemo`), sin botón "Calcular". El panel de resultados se actualiza en vivo con este orden:

1. **Resumen de polifarmacia:** `activeIngredientCount` con badges `Polifarmacia ≥5` / `Hiperpolifarmacia ≥10`, `acbTotalScore` y `duplicateAtcGroups`.
2. **Cobertura de la evaluación:** reglas no evaluadas agrupadas por `missingFlag` (derivadas de `describeUncoveredRules`), fármacos no reconocidos y `coverageWarnings` del motor.
3. **Alertas priorizadas:** agrupadas por severidad (`critical` → `info`), cada una con título, fármacos involucrados, mecanismo, riesgo clínico, acción recomendada y fuente. Las `info` (típicamente `indication_gap`) se renderizan colapsadas con un control "Ver N más".
4. **Auditoría de indicaciones:** fármacos cubiertos (con qué diagnóstico), fármacos sin indicación documentada y omisiones `StartRule`.

### 4.5 Accesibilidad y cierre

- `BaseModal` aporta `role="dialog"`, `aria-modal="true"`, cierre con `Esc` y clic en el backdrop.
- `maxWidthClass="max-w-4xl"` y `bodyClassName` con scroll interno, porque el reporte puede ser largo.
- Al cerrar se descarta todo el estado; al reabrir el modal comienza vacío.

---

## 5. Casos Límite

| Caso | Comportamiento |
|---|---|
| Input de flag vacío | `undefined`, nunca `0` |
| Texto pegado con líneas vacías o solo espacios | Se descartan antes de resolver |
| Mismo fármaco dos veces (marca + genérico) | Se conserva; el motor emite `exact_duplication` y el conteo de polifarmacia lo cuenta una vez por `drugId` |
| Fármaco elegido desde "Ambiguos" | Reemplaza la entrada cruda por el candidato elegido, sin duplicar |
| Editar un "No reconocido" y que ahora calce | Pasa a resueltos y desaparece de "sin evaluar" |
| Lista de fármacos vacía | No se evalúa; el panel muestra el estado vacío con la guía de uso |
| `pregnant` / `breastfeeding` desmarcados | `false` (no `undefined`): la ausencia del dato no activa la regla |

---

## 6. Estrategia de Verificación

Todos los tests corren 100% offline con `vitest run` en `app/`.

1. **`coverage.test.ts` (nuevo):** reglas no cubiertas con `eGFR` ausente (metformina, AINE, TDF); flag presente ⇒ lista vacía; regla cuya condición falta no aparece; `requiresConcomitantTarget` respetado; deduplicación por `ruleId + drugId`.
2. **`conditions.test.ts` (nuevo):** todo `code` de `PHARMA_CONDITION_OPTIONS` existe en `CORE_PHARMA_CATALOG`; sin códigos duplicados; todo `label` no vacío.
3. **`PharmaCheckModal.test.ts` (nuevo, contrato de componente como en el resto del repo):** el módulo exporta `PharmaCheckModal` como componente funcional; el render estático con `react-dom/server` (`renderToStaticMarkup`) no revienta con el estado vacío.
4. **Regresión:** la suite completa del repositorio, `npm run lint` y `npm run build` deben seguir en verde.
