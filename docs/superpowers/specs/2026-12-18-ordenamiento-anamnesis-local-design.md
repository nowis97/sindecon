# Diseño: Subproyecto 3 — Ordenamiento Local de Anamnesis Desordenada (IA/ML 100% Offline)

**Fecha:** 2026-12-18  
**Alcance:** Reorganizar el relato libre y desordenado que el médico escribe en `encounter.anamnesis_raw_text` hacia las secciones definidas en `encounter.sections_snapshot.anamnesis_sections`, ejecutando 100% localmente en el navegador (cero salida de datos del paciente a servidores ni APIs externas).  
**Precondición completada:** Subproyecto 1 + 2 (`v1.14.0`, PR #32) ya expone `anamnesis_raw_text`, `anamnesis_sections_data` y `sections_snapshot.anamnesis_sections` en `ClinicalEncounterView`.  
**Fuera de alcance:**
- Motores en la nube (Gemini / Groq / OpenAI) — descartados explícitamente para proteger privacidad clínica.
- Extracción automática hacia signos vitales (`vital_signs_data`) — se mantiene exclusivamente sobre `anamnesis_sections` para evitar confundir valores antiguos con actuales.
- Subproyecto 4 (CIE-11 y sugerencia dinámica de exámenes pertinentes).
- Notas menores diferidas de `v1.14.0` (se abordarán en una tarea posterior tras este subproyecto).

---

## 1. Decisiones de Diseño Aprobadas

| Eje | Decisión |
| :--- | :--- |
| **Privacidad y ejecución** | 100% local en navegador (WebLLM + ONNX Runtime WASM/WebGPU + reglas locales). Cero salida de texto del paciente a internet. |
| **Arquitectura (Enfoque A + C)** | Pipeline modular local tras un contrato único con 4 motores: `rules` (0 MB), `e5_small` (ONNX compartido), `zero_shot_nli` (`Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7` bajo demanda) y `webllm` (`Qwen 2.5` opcional con WebGPU). |
| **Aplicación al formulario** | Modal de revisión previa (`AnamnesisOrderModal`) con modos *Añadir / Reemplazar / Omitir* por sección, bloque **"Sin clasificar"** para baja confianza y preservación intacta de `anamnesis_raw_text`. |
| **Motor predeterminado** | `e5_small` si ya está en caché del navegador; si no hay ningún modelo ONNX cacheado, `rules` (respuesta inmediata offline sin obligar descarga previa). |
| **Alcance semántico** | Solo `anamnesis_sections` (no modifica signos vitales ni examen físico segmentario). |

---

## 2. Arquitectura y Contrato Único

### 2.1 Nuevos módulos y archivos
- `app/src/domain/clinical/anamnesis/types.ts` — contrato unificado (`AnamnesisEngineId`, `AnamnesisSegment`, `AnamnesisOrderingResult`, `AnamnesisApplyMode`, `AnamnesisSectionProposal`).
- `app/src/domain/clinical/anamnesis/segmenter.ts` — `segmentClinicalAnamnesis(rawText)` puro, respetando abreviaciones médicas, decimales y viñetas.
- `app/src/domain/clinical/anamnesis/rulesEngine.ts` — `orderAnamnesisWithRules(segments, sections, encounterType)` puro (0 MB, instantáneo).
- `app/src/domain/clinical/anamnesis/e5SmallEngine.ts` — `orderAnamnesisWithE5Small(segments, sections, encounterType, backend)` con `cosineSimilarityDense`, umbral/margen exportados y desempate con `rulesEngine`.
- `app/src/domain/clinical/anamnesis/zeroShotEngine.ts` — `orderAnamnesisWithZeroShot(segments, sections, backend)` usando `ZERO_SHOT_MODEL_ID` (`Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7`).
- `app/src/domain/clinical/anamnesis/webLlmEngine.ts` — `orderAnamnesisWithWebLlm(rawText, sections, encounterType, deps)` con prompt JSON estricto, parser tolerante y validación de claves.
- `app/src/domain/clinical/anamnesis/applyProposal.ts` — `applyAnamnesisProposal(currentData, sections, proposal)` puro para aplicar `add | replace | skip` sin mutar `anamnesis_raw_text`.
- `app/src/domain/ai/clinicalMlTypes.ts` — ampliar `model` en `ClinicalMlProgress` con `'zero_shot'`, añadir `ZeroShotResult`, `classifyZeroShot?` opcional en `ClinicalMlBackend`, y mensajes RPC `ZERO_SHOT_BATCH`.
- `app/src/workers/clinicalMl.worker.ts` — soportar `ActiveKind = 'zero_shot'` con `pipeline('zero-shot-classification', modelId)` y fallback `webgpu → wasm` / `int8 → q8`.
- `app/src/domain/ai/clinicalMlClient.ts` — exportar `ZERO_SHOT_MODEL_ID`, `hasZeroShotModelCached()`, implementar `classifyZeroShot` en `createWorkerClinicalMlBackend()`, y considerar `ZERO_SHOT_MODEL_ID` en `hasClinicalMlModelsCached` y `clearClinicalMlCache`.
- `app/src/components/clinical/AnamnesisOrderModal.tsx` — UI de selección de motor, progreso/cancelación, revisión editable por sección + *"Sin clasificar"* y confirmación.
- `app/src/components/clinical/ClinicalEncounterView.tsx` — añadir botón **`Ordenar anamnesis`** en la caja de relato desordenado y cablear `AnamnesisOrderModal` con `updateDraft`.
- `app/src/components/settings/AiSettingsModal.tsx` — reflejar que el borrado/estado de caché ONNX también cubre `mDeBERTa-v3` zero-shot (sin añadir paneles complejos).

### 2.2 Tipos base (`app/src/domain/clinical/anamnesis/types.ts`)

```ts
export type AnamnesisEngineId = 'rules' | 'e5_small' | 'zero_shot_nli' | 'webllm'

export type AnamnesisApplyMode = 'add' | 'replace' | 'skip'

export interface AnamnesisSegment {
  id: string
  text: string
  sectionKey: string | null // null => bloque "Sin clasificar"
  confidence: number // 0..1
  source: AnamnesisEngineId
}

export interface AnamnesisOrderingResult {
  engine: AnamnesisEngineId
  segments: AnamnesisSegment[]
  warnings: string[]
  /** Solo usado por WebLLM cuando entrega texto reescrito/separado por sección. */
  draftBySection?: Record<string, string>
}

export interface AnamnesisSectionProposal {
  sectionKey: string
  text: string
  mode: AnamnesisApplyMode
}
```

### 2.3 Compatibilidad hacia atrás
- `classifyZeroShot?` es opcional en `ClinicalMlBackend`, evitando romper mocks y tests existentes de `clinicalMlClient` y `clinicalMlDeckBuilder`.
- `ZERO_SHOT_MODEL_ID = 'Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7'` se almacena en la misma caché `transformers-cache` existente y **solo se descarga cuando el usuario ejecuta `zero_shot_nli` por primera vez**.

---

## 3. Segmentación y Lógica de Clasificación

### 3.1 `segmenter.ts`
- Normaliza saltos de línea `\r\n` → `\n`.
- Protege abreviaciones frecuentes y números con punto antes de dividir: `Dr.`, `Dra.`, `Sr.`, `Sra.`, `p.ej.`, `ej.`, `aprox.`, `máx.`, `mín.`, `hrs.`, `hr.`, `mg.`, `kg.`, `cm.`, `mm.`, `etc.`, `N°`, `vs.`, y decimales (`\d+\.\d+`).
- Divide por saltos de línea, punto seguido y `;`, limpia viñetas iniciales (`-`, `*`, `•`) y descarta fragmentos vacíos o solo puntuación.
- Límites de seguridad: `MAX_ANAMNESIS_CHARS = 12_000` y `MAX_ANAMNESIS_SEGMENTS = 200`. Si se exceden, conserva todo en `rules` o trunca con advertencia explícita en `warnings` (para ONNX/WebLLM) indicando qué parte debe revisarse manualmente.

### 3.2 `rulesEngine.ts` (0 MB, instantáneo)
- Normaliza texto (minúsculas, sin diacríticos) y evalúa un diccionario clínico en español agrupado por categorías canónicas (`motivo`, `anamnesis_proxima`, `antecedentes`, `farmacos_alergias`, `embarazo`, `contexto_habitos`, `revision_sistemas`, `adherencia_control`):
  - **Motivo:** `consulta por`, `viene por`, `acude por`, `motivo`, `control por`.
  - **Anamnesis próxima / evolución:** `hace \d+`, `desde ayer`, `desde hace`, `inicia`, `inicio`, `dolor`, `fiebre`, `disnea`, `empezo`, `evolucion`, `eva`, `empeora`, `alivia`, `acompana`, `tos`, `vomito`, `diarrea`, `cefalea`.
  - **Antecedentes:** `antecedente`, `hta`, `hipertens`, `dm2`, `diabetes`, `dislipidem`, `hipotiroid`, `operad`, `cirug`, `hospitaliz`, `familia`, `padre`, `madre`, `hermano`, `epoc`, `asma`, `erc`.
  - **Fármacos / alergias:** `toma`, `usa`, `recib`, `adherenc`, `alergi`, `ram\b`, `intoleranc`, `suplement`, `acido folico`, `hierro`, `calcio`, `\bmg\b`, `losartan`, `metformina`, `paracetamol`, `enalapril`, `insulina`, `omeprazol`, `ibuprofeno`, `amoxicilina`.
  - **Embarazo:** `\bfur\b`, `\bfpp\b`, `\beg\b`, `semanas`, `gesta`, `\bg\d+p\d+`, `parto`, `cesarea`, `aborto`, `lcf`, `movimientos fetales`, `metrorragia`, `liquido`, `contracc`, `dinamica uterina`, `ecograf`.
  - **Contexto / hábitos:** `fuma`, `tabaco`, `alcohol`, `droga`, `viaje`, `contacto`, `trabajo`, `vive`, `actividad fisica`, `dieta`, `sueno`.
  - **Revisión por sistemas:** `niega`, `sin otros`, `interrogatorio`, `revision por sistemas`, `deposicion`, `diuresis`, `nicturia`.
  - **Adherencia / automonitoreo:** `adherenc`, `olvida dosis`, `automonitoreo`, `glicemia capilar`, `mapa`, `pa domiciliaria`, `efectos adversos`.
- Vincula cada categoría canónica con la sección real de la plantilla usando coincidencia contra `section.key`, `section.label` y `section.hint` (soporta secciones creadas por el usuario). Además puntúa palabras significativas compartidas entre el fragmento y `label`/`hint` como señal secundaria.
- Si el puntaje máximo es `0` o hay empate exacto entre dos secciones con igual puntaje, el fragmento queda en **"Sin clasificar"** (`sectionKey: null`, `confidence: 0`).

### 3.3 `e5SmallEngine.ts` (ML extractivo compartido)
- Constantes calibrables exportadas: `E5_MIN_SCORE = 0.78`, `E5_MIN_MARGIN = 0.03`.
- Construye un prototipo por sección concatenando `section.label`, `section.hint` y términos semilla canónicos cuando aplique.
- Ejecuta `backend.embed(prototypes, 'passage: ')` y `backend.embed(texts, 'query: ')`.
- Por cada fragmento calcula `cosineSimilarityDense` contra cada prototipo:
  - Si `best >= E5_MIN_SCORE && best - second >= E5_MIN_MARGIN`: asigna `bestSection.key` con `confidence = best`.
  - Si `best >= E5_MIN_SCORE` pero `best - second < E5_MIN_MARGIN`: usa `rulesEngine` como desempate únicamente si coincide con una de las secciones empatadas; de lo contrario va a **"Sin clasificar"**.
  - Si `best < E5_MIN_SCORE`: va a **"Sin clasificar"**.

### 3.4 `zeroShotEngine.ts` (`mDeBERTa-v3-xnli` bajo demanda)
- Constantes calibrables exportadas:
  - `ZERO_SHOT_HYPOTHESIS_TEMPLATE = 'Esta frase clínica corresponde a {}.'`
  - `ZERO_SHOT_MIN_SCORE = 0.35`
  - `ZERO_SHOT_MIN_MARGIN = 0.08` (aplicado cuando hay 3 o más secciones).
- Construye etiquetas candidatas únicas por sección (`Map<labelCandidate, sectionKey>`): usa `section.label`, y si hay labels duplicados añade `(${section.hint})` o `#${idx + 1}` para garantizar mapeo biyectivo hacia `section.key`.
- Envía lotes de tamaño acotado (`BATCH_SIZE = 4`) al worker `ZERO_SHOT_BATCH` con `multi_label: false` y `hypothesis_template`.
- Si `bestScore >= ZERO_SHOT_MIN_SCORE` y (si `sections.length >= 3`) `bestScore - secondScore >= ZERO_SHOT_MIN_MARGIN`, asigna `sectionKey`; de lo contrario va a **"Sin clasificar"**.

### 3.5 `webLlmEngine.ts` (`Qwen 2.5` WebGPU opcional)
- Comprueba `checkWebGPUSupport()`; si no hay soporte, lanza error descriptivo en español.
- Reutiliza `getOrInitLocalEngine(modelId, onProgress)` (`modelId` tomado de `getAiConfig().localModelId || DEFAULT_LOCAL_MODEL`).
- Prompt en español con `temperature: 0.1` y `max_tokens: Math.min(1200, Math.max(400, sections.length * 140))`, instruyendo devolver **únicamente JSON** con las claves exactas de `sections_snapshot.anamnesis_sections` más `"unclassified"` (array de strings), prohibiendo inventar síntomas, dosis, valores o antecedentes no presentes en el texto original.
- Parser tolerante: extrae el primer objeto JSON válido (con o sin fences ```json). Claves desconocidas o valores no-string se preservan en `segments` con `sectionKey: null` (**"Sin clasificar"**) y se agrega advertencia en `warnings`. Si el output no es JSON válido, devuelve `warnings` claros y coloca el texto segmentado en `"Sin clasificar"` (nunca pierde datos).

### 3.6 `applyProposal.ts`
- Función pura `applyAnamnesisProposal(currentData, sections, proposals)`:
  - `mode === 'skip'`: conserva `currentData[key]`.
  - `mode === 'replace'`: escribe `proposal.text.trim()` directamente (en UI, si una sección no recibe texto propuesto, el selector inicia en `'skip'` para evitar borrar por accidente).
  - `mode === 'add'`: si `currentData[key]` ya tiene texto no vacío y `proposal.text.trim()` es no vacío, concatena `${prev.trim()}\n${next.trim()}`; si no, conserva el texto no vacío existente o el nuevo.
- Nunca toca `anamnesis_raw_text`.

---

## 4. UI: `AnamnesisOrderModal.tsx` y Puntos de Integración

### 4.1 Botón en `ClinicalEncounterView.tsx`
- En la caja `Notas rápidas / relato desordenado`, se reemplaza el texto *"próximo módulo"* por:
  - Etiqueta: *"Notas rápidas / relato desordenado (100% local en tu navegador)"*
  - Botón primario **`Ordenar anamnesis`** (`data-testid="encounter-order-anamnesis-btn"`), deshabilitado si `draft.anamnesis_raw_text.trim().length === 0`.

### 4.2 `AnamnesisOrderModal.tsx`
1. **Badge de privacidad:** *"100% local · ningún dato del paciente sale de tu dispositivo"*.
2. **Selector de motor** (radio cards con estado real consultado al abrir: `hasEmbeddingModelCached()`, `hasZeroShotModelCached()`, `checkWebGPUSupport()`, `isLocalModelCached()`):
   - `Reglas rápidas` (*0 MB · Instantáneo*)
   - `ML Extractivo (e5-small)` (*~100 MB · Caché compartida*) — preseleccionado si está cacheado; de lo contrario `Reglas rápidas`.
   - `Zero-Shot NLI (mDeBERTa-v3)` (*~300–600 MB cuantizado · Alta precisión*) — muestra aviso de tamaño antes de primera descarga.
   - `IA Redacción (Qwen 2.5)` (*WebGPU local*) — deshabilitado si `!webGpuSupported` + aviso visible: *"Revisa que el modelo no haya omitido ni parafraseado datos clínicos"*.
3. **Ejecución y progreso:** botón **`Analizar relato`**, barra de progreso (`downloading` / `loading` / `inferring`), y botón **`Cancelar`** que invalida `runIdRef` y llama `disposeClinicalMlWorker()` para motores ONNX (en WebLLM invalida `runIdRef` y limpia la barra de progreso).
4. **Vista previa editable:**
   - Para cada sección en `sections_snapshot.anamnesis_sections`:
     - Selector **`Añadir | Reemplazar | Omitir`** (`Añadir` por defecto si ya existe texto en `currentData[key]`, `Reemplazar` si está vacía).
     - En motores extractivos: tarjetas de fragmentos con `%` de confianza (cuando aplique) y selector *"Mover a…"* para reasignar a otra sección o a *"Sin clasificar"*.
     - En `webllm`: `<textarea>` editable por sección.
   - Bloque **"Sin clasificar"** (destacado si tiene elementos) con desplegable *"Mover a…"* por cada fragmento (en `webllm`, mover un fragmento desde *"Sin clasificar"* lo concatena al `<textarea>` editable de la sección destino).
5. **Confirmación:** botón **`Aplicar a la anamnesis`** construye `AnamnesisSectionProposal[]` y llama `onApply(proposals)` → `updateDraft` en `ClinicalEncounterView` (respetando debounce `400 ms` y `saveChainRef`).

### 4.3 `AiSettingsModal.tsx`
- El estado de caché y el botón existente de limpiar caché ONNX (`hasClinicalMlModelsCached` / `clearClinicalMlCache`) cubren automáticamente también `ZERO_SHOT_MODEL_ID`, actualizando el texto descriptivo para mencionar `mDeBERTa-v3`.

---

## 5. Manejo de Errores y Casos Borde

- **Offline sin modelo descargado:** error claro en español + botón **`Usar Reglas rápidas ahora`** en 1 clic sin cerrar el modal ni perder el relato.
- **WebGPU perdido o memoria insuficiente en `mDeBERTa` / `Qwen`:** `clinicalMl.worker.ts` degrada `webgpu → wasm` e `int8 → q8`; si falla igual, se libera el pipeline (`releasePipeline()`) y se ofrece cambiar a `e5_small` o `rules`.
- **Resultados tardíos tras cancelar/cerrar:** todo callback verifica `runId === activeRunIdRef.current` antes de tocar estado.
- **Cero pérdida de datos:** `anamnesis_raw_text` jamás se modifica ni limpia; claves desconocidas en WebLLM y fragmentos ambiguos van a **"Sin clasificar"**.
- **Seguridad:** renderizado 100% declarativo en React (sin `dangerouslySetInnerHTML`).

---

## 6. Estrategia de Pruebas

### 6.1 Unitarias (Vitest)
- `app/src/domain/clinical/anamnesis/segmenter.test.ts` — abreviaciones médicas, decimales, viñetas, saltos de línea, `;`, vacío/puntuación y límites de longitud.
- `app/src/domain/clinical/anamnesis/rulesEngine.test.ts` — relatos desordenados de *Agudo*, *Crónico* y *Embarazo*, secciones personalizadas, negaciones y *"Sin clasificar"*.
- `app/src/domain/clinical/anamnesis/e5SmallEngine.test.ts` — mock de `embed` probando similitud coseno, umbral, margen, desempate por reglas y *"Sin clasificar"*.
- `app/src/domain/clinical/anamnesis/zeroShotEngine.test.ts` — mock de `classifyZeroShot` probando desambiguación de labels duplicados, `hypothesis_template`, umbral/margen y propagación de errores.
- `app/src/domain/clinical/anamnesis/webLlmEngine.test.ts` — mock de motor WebLLM probando JSON limpio, JSON con fences ```json, claves desconocidas → *"Sin clasificar"*, y respuesta corrupta con warning.
- `app/src/domain/clinical/anamnesis/applyProposal.test.ts` — `add`, `replace`, `skip`, preservación de `currentData` y sin tocar vacíos inesperadamente.
- `app/src/domain/ai/clinicalMlClient.test.ts` — ampliar cobertura para `ZERO_SHOT_BATCH`, `hasZeroShotModelCached()` y limpieza de caché de `ZERO_SHOT_MODEL_ID`.
- `app/src/components/clinical/AnamnesisOrderModal.test.ts` — renderizado SSR de los 4 motores, badge de privacidad y estado deshabilitado sin WebGPU.

### 6.2 End-to-End (Playwright)
- Nuevo spec `app/e2e/anamnesis-order.spec.ts`: abrir atención `Agudo`, pegar relato desordenado con datos de motivo, anamnesis próxima, fármacos/alergias, antecedentes y una frase ambigua; abrir **Ordenar anamnesis**; ejecutar **Reglas rápidas**; verificar distribución y *"Sin clasificar"*; mover la frase ambigua; pulsar **Aplicar a la anamnesis**; verificar que `anamnesis_raw_text` sigue intacto; recargar la página y confirmar persistencia en IndexedDB sin errores de consola.
*(Los motores ONNX/WebGPU se cubren mediante fakes inyectados en Vitest para evitar descargas de cientos de MB en E2E.)*
