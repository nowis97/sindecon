# Diseño: Generación de Mazos Clínicos con ML/DL Pre-entrenado en Navegador (ONNX INT8)

**Fecha:** 2026-11-29  
**Base:** `master` (`v1.7.13`)  
**Enfoque elegido:** Enfoque 1 — `@huggingface/transformers` en 1 Web Worker con ejecución secuencial + flujo unificado por Artículo y por Carpeta

---

## 1. Objetivo, Restricciones y Alcance

Permitir que SINDECON genere flashcards y mazos de estudio de alto rendimiento **sin usar LLMs y sin entrenar ni etiquetar modelos propios**, utilizando modelos ML/DL pre-entrenados ("listos de fábrica") directamente en el navegador (`WebGPU` con fallback automático a `WASM/CPU` para dispositivos sin GPU).

### Modelos seleccionados
1. **Embeddings semánticos (`~135 MB` totales):** `Xenova/multilingual-e5-small` (`dtype: 'q8'`, `onnx/model_int8.onnx` de `118.1 MB` + tokenizer), ya publicado en Hugging Face listo para navegador.
2. **NER clínico en español (`~110–120 MB` en INT8):** `lcampillos/roberta-es-clinical-trials-ner` (`ANAT`, `CHEM`, `DISO`, `PROC`), convertido una sola vez a ONNX INT8 mediante un script reproducible en Python y alojado en un repositorio público de Hugging Face (configurable por entorno/ajustes, p. ej. `nowis97/roberta-es-clinical-trials-ner-onnx`).

### Restricciones técnicas del repositorio
- **Stack:** React `^19.2.8`, TypeScript `~6.0.2` (`erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`, `noUnusedLocals: true`, `noUnusedParameters: true`), Vite `^8.2.0`, `vite-plugin-pwa`, Tailwind CSS `^4.3.5`, Dexie `^4.4.5`.
- **Límite de assets estáticos:** Cloudflare Assets limita tamaño por archivo y Workbox precachea hasta `15 MiB` ([vite.config.ts](../../../app/vite.config.ts#L49)). Los pesos ONNX (`~250 MB` acumulados) **nunca** van en `dist/` ni en el precache inicial; se descargan bajo demanda en Cache API del navegador.
- **Uso offline en redes hospitalarias:** los binarios `.wasm`/`.mjs` de ONNX Runtime Web no deben depender de CDNs externas (como jsDelivr); se servirán desde `app/public/ort/` y se cachearán con Workbox (`CacheFirst`).
- **Esquema IndexedDB:** `FlashcardRow.node_id` ya vincula cada tarjeta a su artículo dueño ([db.ts](../../../app/src/db/db.ts#L57-L60)). No se requiere migración de versión de `KbDatabase`.

### Fuera de alcance (YAGNI)
- Entrenamiento supervisado o etiquetado de datasets propios.
- Ejecución de modelos generativos Seq2Seq (`mT5`) o WebLLM sobre carpetas completas.
- Cambios en el catálogo remoto D1 de mazos EUNACOM ([decks.ts](../../../app/functions/api/decks.ts)).

---

## 2. Arquitectura Modular y Archivos Involucrados

### Herramienta única de exportación (fuera del bundle web)
- **Crear** `scripts/export_clinical_ner_onnx.py`: exporta `lcampillos/roberta-es-clinical-trials-ner` a ONNX, aplica cuantización INT8 y verifica paridad contra PyTorch antes de subir a Hugging Face.
- **Crear** `scripts/requirements-onnx.txt`: dependencias puntuales (`torch`, `transformers`, `optimum[onnxruntime]`, `huggingface-hub`).

### Runtime ML / Web Worker (`app/src/domain/ai/`)
- **Crear** `app/src/domain/ai/clinicalMlTypes.ts`: contratos RPC entre hilo principal y Worker, interfaz inyectable `ClinicalMlBackend`, tipos de progreso (`downloading`, `loading`, `inferring`, `complete`, `error`) y estructuras de salida (`ClinicalNerEntity`, `ClinicalMlDeckCandidate`, `ClinicalMlClusterGroup`).
- **Crear** `app/src/domain/ai/clinicalMlWorker.ts`: Web Worker con `@huggingface/transformers`, backend `webgpu` con fallback `wasm`, `wasmPaths = '/ort/'`, carga *lazy* y ejecución secuencial (`EMBED_BATCH`, `NER_BATCH`).
- **Crear** `app/src/domain/ai/clinicalMlClient.ts`: cliente single-flight que gestiona el Worker, caché (`hasClinicalMlModelsCached`, `clearClinicalMlCache`), cancelación/limpieza (`disposeClinicalMlWorker`) y lectura de configuración del repo NER.

### Dominio puro de armado de mazos (`app/src/domain/`)
- **Modificar** [app/src/domain/cardExtractor.ts](../../../app/src/domain/cardExtractor.ts): extraer y exportar `extractStructuredAtomsAndProse(articleTitle, markdown)` para reutilizar exactamente el mismo parseo de `Q:/A:`, callouts, listas en negrita, tablas, listas `:` y prosa limpia sin duplicar lógica ni activar el fallback genérico `##`.
- **Modificar** [app/src/domain/cardProseExtractor.ts](../../../app/src/domain/cardProseExtractor.ts): exportar `scoreSentenceSalience`, `tryReverseQg` y `tryBuildClozeCard` para reutilizar las señales de saliencia clínica, patrones `Reverse QG` y formato Cloze sin duplicación.
- **Crear** `app/src/domain/clinicalMlDeckBuilder.ts`: orquestador puro (`buildClinicalMlDeck`) que recibe `{ articles, existingCards, backend, options }` y ejecuta ranking híbrido con embeddings, deduplicación semántica en 2 capas, expansión nominal TS sobre entidades NER para `{{c1::cloze}}` y clustering K-Means++ para mazos de carpeta.

### Persistencia, Build y PWA (`app/src/db/`, `app/`)
- **Modificar** [app/src/db/db.ts](../../../app/src/db/db.ts): ampliar `FlashcardSourceType` con `'local_ml'` y `AiConfig` con `clinicalNerModelId?: string`.
- **Modificar** [app/src/db/flashcards.ts](../../../app/src/db/flashcards.ts): agregar `getFlashcardsByNodes(nodeIds: string[])` usando `.where('node_id').anyOf(nodeIds)` y valor por defecto `clinicalNerModelId` leyendo `import.meta.env.VITE_CLINICAL_NER_MODEL_ID || 'nowis97/roberta-es-clinical-trials-ner-onnx'`.
- **Modificar** [app/package.json](../../../app/package.json): añadir `@huggingface/transformers` y ejecutar copia automática de artefactos WASM de `onnxruntime-web` hacia `app/public/ort/` en `predev` y `prebuild`.
- **Modificar** [app/vite.config.ts](../../../app/vite.config.ts): agregar `workbox.runtimeCaching` (`CacheFirst`) para `/ort/.*` y asegurar que los modelos `.onnx` cacheados por `@huggingface/transformers` no interfieran con `navigateFallback`.

### Interfaz de Usuario (`app/src/components/`, `app/src/App.tsx`)
- **Modificar** [app/src/components/flashcards/FlashcardLivePreview.tsx](../../../app/src/components/flashcards/FlashcardLivePreview.tsx): añadir badge para `'local_ml'` (`ML Clínico`).
- **Modificar** [app/src/components/flashcards/GenerateFlashcardsModal.tsx](../../../app/src/components/flashcards/GenerateFlashcardsModal.tsx): añadir 4.º modo `'local_ml'` (`ML Clínico (ONNX)`), prop opcional `folderDeckContext` para operación multi-artículo, agrupación visual por clúster temático, sección colapsable de omitidas por duplicado frente al mazo ya guardado y guardado batch preservando el `node_id` de cada tarjeta.
- **Modificar** [app/src/components/tree/FolderExplorerView.tsx](../../../app/src/components/tree/FolderExplorerView.tsx) y [app/src/App.tsx](../../../app/src/App.tsx): añadir `onGenerateFolderDeck(folderId, selectedIds?)` siguiendo el mismo patrón de `onBulkExportPdf`.
- **Modificar** [app/src/components/settings/AiSettingsModal.tsx](../../../app/src/components/settings/AiSettingsModal.tsx): añadir indicador de caché ONNX (`~250 MB`), botón `Limpiar caché ML (ONNX)` y campo opcional `Repo Hugging Face para NER clínico`.

---

## 3. Exportación Única ONNX INT8 (`scripts/export_clinical_ner_onnx.py`)

El usuario no entrena ni etiqueta nada; únicamente ejecuta este script una vez en PC para generar el artefacto web:

1. Carga `lcampillos/roberta-es-clinical-trials-ner` con `optimum.onnxruntime.ORTModelForTokenClassification.from_pretrained(..., export=True)`.
2. Cuantiza a INT8 con `ORTQuantizer` (`AutoQuantizationConfig.avx2(is_static=False, per_channel=False)`) generando `onnx/model_int8.onnx` (`~110–120 MB`).
3. Guarda en una carpeta de salida autocontenida `onnx/model_int8.onnx`, `config.json` (con `id2label` `B/I-ANAT`, `B/I-CHEM`, `B/I-DISO`, `B/I-PROC`), `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json` y `vocab.json`/`merges.txt`.
4. **Verificación automática de paridad:** ejecuta PyTorch FP32 y ONNX INT8 sobre 10 oraciones clínicas de [Agitacion_Psicomotora.md](../../../Agitacion_Psicomotora.md) y falla si la coincidencia de entidades (`score >= 0.65`) cae por debajo del 95%.
5. Imprime el comando exacto `hf upload <usuario>/roberta-es-clinical-trials-ner-onnx <carpeta> .` para publicarlo en Hugging Face.

---

## 4. Worker ML, Secuencialidad de Memoria y Offline PWA

```text
[UI Modal] ─▶ [clinicalMlClient.ts] ─▶ [clinicalMlWorker.ts]
                                           ├─ Fase 1: load e5-small (q8) ─▶ EMBED_BATCH ─▶ dispose()
                                           └─ Fase 2: load roberta-ner (q8) ─▶ NER_BATCH ─▶ dispose()
```

1. **Secuencialidad estricta:** para evitar picos de `~250+ MB` de tensores vivos en celulares, `clinicalMlWorker.ts` nunca mantiene ambos pipelines cargados simultáneamente. Al pasar de `EMBED_BATCH` a `NER_BATCH` (y viceversa), invoca `await activePipeline.dispose()` antes de instanciar el segundo pipeline; los pesos permanecen en Cache API (`transformers-cache`) para recargas rápidas sin volver a descargar.
2. **Selección de acelerador:** detecta `navigator.gpu` dentro del Worker (`requestAdapter()`):
   - Si existe adaptador WebGPU válido, usa `device: 'webgpu'`.
   - En caso contrario (Safari antiguo, Android/PC sin WebGPU), usa `device: 'wasm'`.
   - Si WebGPU falla al compilar shaders para un modelo específico, reintenta automáticamente una vez en `'wasm'`.
3. **Binarios WASM offline en `app/public/ort/`:**
   - Un script Node ligero ejecutado en `predev` y `prebuild` en `app/package.json` copia los artefactos `.wasm` y `.mjs` de `node_modules/onnxruntime-web/dist/` hacia `app/public/ort/` (carpeta agregada a `.gitignore` para no versionar binarios de `node_modules`).
   - El Worker configura `env.backends.onnx.wasm.wasmPaths = '/ort/'`.
   - En `vite.config.ts`, `globPatterns` sigue excluyendo `.wasm` del precache inicial obligatorio y `workbox.runtimeCaching` agrega una regla `CacheFirst` para `/^\/ort\/.*/` (`maxEntries: 10`, `maxAgeSeconds: 60 * 60 * 24 * 90`), logrando que tras el primer uso del modo ML también opere 100% sin red.

---

## 5. Pipeline de Dominio (`clinicalMlDeckBuilder.ts`)

`buildClinicalMlDeck(params)` es una función pura asíncrona que recibe `ClinicalMlBackend` (`embed` y `ner`) y devuelve `{ candidates, skippedDuplicates, clusters, warnings }`.

### Paso 1: Extracción estructural determinista
Por cada artículo en `articles`:
- Ejecuta `extractStructuredAtomsAndProse(articleTitle, bodyMd)` de `cardExtractor.ts`:
  - Obtiene tarjetas estructurales (`Q:/A:`, callouts, listas en negrita con definición, tablas sin pérdida por colisión de nombre, listas con `:`).
  - Obtiene `proseSentences`: oraciones limpias (`>= 30` chars) con `{ nodeId, articleTitle, h2Section, leafSection, rawSentence, prevPlainSentence }`.

### Paso 2: Embeddings (`e5-small`) → Scoring semántico híbrido
Si existen oraciones de prosa:
- Llama a `backend.embed(texts, 'passage: ')` para todas las oraciones de prosa, tarjetas estructurales generadas en Paso 1 y tarjetas ya guardadas en Dexie (`existingCards`).
- Llama a `backend.embed(sectionQueries, 'query: ')` para cada par único `articleTitle — leafSection`.
- Calcula el puntaje por oración combinando:
  $$\text{score} = 0.35 \cdot \cos(\text{oración}, \text{sección}) + 0.25 \cdot \text{centralidadIntraArtículo} + \text{cuesClínicos} + \text{ajusteLongitud}$$
  donde `cuesClínicos` y `ajusteLongitud` reutilizan exactamente las señales ponderadas ya definidas en `cardProseExtractor.ts`.
- Selecciona por artículo hasta `estimateFlashcardsFromWords(bodyMd).estimatedCards` candidatas por encima del umbral (`>= 0.42`), acotando el lote total de carpeta a un máximo configurable (`maxTotalCards = 60`) ordenando globalmente por `score`.

### Paso 3: Deduplicación semántica en 2 capas
1. **Contra tarjetas ya guardadas en Dexie (`existingCards`) y estructurales del Paso 1:**
   - Si una candidata tiene $\cos \ge 0.90$ con cualquier tarjeta existente del mismo artículo (o $\ge 0.88$ más contención ponderada $\ge 0.78$ contra una fila de tabla), se separa en `skippedDuplicates` con etiqueta `reason: 'already_in_deck' | 'covered_by_table'`.
2. **Deduplicación cruzada entre artículos (en modo carpeta):**
   - Entre candidatas sobrevivientes ordenadas de mayor a menor `score`, si $\cos \ge 0.92$ con una candidata ya aceptada, se omite la redundante (`reason: 'duplicate_across_articles'`).

### Paso 4: Generación de tarjeta (Reverse QG → Negrita → NER Cloze sin `spaCy`)
Para cada oración de prosa sobreviviente:
1. Si calza en `tryReverseQg` (`cardProseExtractor.ts`), emite esa tarjeta `Q/A` (conservando `sourceType: 'local_ml'`).
2. Si no calza y tiene un énfasis `**...**` conciso (`4..85` chars), emite tarjeta Cloze `{{c1::...}}`.
3. Las oraciones restantes (texto plano sin negritas) se envían en un único lote a `backend.ner(plainSentences)`.
4. **Expansión nominal ligera en TypeScript (`expandSpanishClinicalSpan`):**
   - Filtra entidades NER con `score >= 0.65` (`CHEM`, `DISO`, `PROC`, `ANAT`).
   - Prioriza tipo de entidad según sección (`treatment` → `CHEM`, `diagnosis` → `DISO`, `alert` → `DISO`/`CHEM`, general → mayor `score` y longitud multi-palabra).
   - Toma el span `(start, end)` y expande hacia la derecha sin cruzar puntuación (`, . ; : ( )`) ni verbos conjugados frecuentes, absorbiendo hasta 5 tokens entre:
     - adjetivos/participios calificativos contiguos (`intravenoso`, `intramuscular`, `hepática`, `agudo`, `convencional`, `parenterales`),
     - dosis/unidades adyacentes (`\d+(?:[–-]\d+)?\s*(?:mg|mcg|g|ml|min)`),
     - un complemento preposicional corto `(?:de|del|en|sin|con)\s+<1–2 palabras>`.
   - Emite `front` con `{{c1::spanExpandido}}` (anteponiendo `prevPlainSentence` si hay anáfora inicial y `prevPlainSentence` no es anafórica) y `back` con la respuesta + contexto de sección.
   - Si una oración no devuelve entidad NER confiable, intenta el fallback regex de dosis/entidades clínicas de `cardProseExtractor.ts`.

### Paso 5: Clustering temático para mazos de carpeta
Cuando `articles.length > 1` y hay al menos `6` candidatas finales con embedding:
- Calcula $k = \min(6, \max(2, \text{round}(\sqrt{N / 4})))$.
- Ejecuta K-Means++ (hasta 15 iteraciones, distancia coseno) sobre los vectores de las candidatas finales (calculando embedding para tarjetas estructurales si aún no lo tenían).
- Asigna un nombre legible a cada clúster usando el `h2Section` (o `articleTitle` si hay empate) más frecuente dentro del clúster.
- Ordena las candidatas finales agrupadas por clúster (`clusterId`, `clusterLabel`).

---

## 6. Flujos UI y Contrato de Datos

### 6.1 Modo Artículo y Modo Carpeta en `GenerateFlashcardsModal.tsx`
- Prop actual (`nodeId`, `articleTitle`, `bodyMd`) se mantiene 100% compatible hacia atrás.
- Nuevo prop opcional:
  ```ts
  export interface FolderDeckArticleInput {
    nodeId: string
    articleTitle: string
    bodyMd: string
  }
  ```
  `folderDeckContext?: { folderTitle: string; articles: FolderDeckArticleInput[] }`
- En modo **artículo**: muestra 4 pestañas (`Extractor Rápido`, `ML Clínico (ONNX)`, `IA Local (WebGPU)`, `IA Cloud`).
- En modo **carpeta**: muestra 2 pestañas (`ML Clínico (ONNX)`, `Extractor Rápido`) y un resumen del alcance (`X artículos seleccionados`).
- Cada candidata almacena `{ ...ExtractedCard, nodeId: string, articleTitle?: string, clusterLabel?: string, selected: boolean }`.
- Si hubo tarjetas omitidas por existir ya en Dexie (`skippedDuplicates.length > 0`), muestra un bloque informativo colapsable (*"Se omitieron N tarjeta(s) que ya existen en tu mazo"* con opción de revisarlas/incluirlas manualmente).
- En modo carpeta, las candidatas se renderizan agrupadas bajo encabezados de clúster (`clusterLabel`), mostrando una píldora discreta con el `articleTitle` origen en cada tarjeta.
- Al pulsar **"Guardar X Tarjetas en Mazo"**, mapea cada tarjeta seleccionada usando su `card.nodeId` propio (`source_type: card.sourceType`) y llama a `upsertFlashcards(rows)`.

### 6.2 Entrada en `FolderExplorerView.tsx` y `App.tsx`
- `FolderExplorerViewProps` añade `onGenerateFolderDeck?: (folderId: string, selectedIds?: string[]) => void`.
- Se muestra botón **"Crear mazo"** junto a las acciones masivas de carpeta (usando `selectedIds` si hay selección múltiple activa, o todos los artículos no-PDF descendientes de la carpeta —incluyendo subcarpetas mediante `collectDescendantIds` de `tree.ts`— excluyendo plantillas y PDFs puros sin texto Markdown).
- `App.tsx` resuelve los `ArticleRow` de los nodos válidos y abre `GenerateFlashcardsModal` pasando `folderDeckContext`.

### 6.3 Configuración en `AiSettingsModal.tsx`
- Bloque **"ML Clínico Local (ONNX)"**:
  - Muestra estado del caché (`Listo offline` vs `Sin descargar (~250 MB bajo demanda)`).
  - Botón `Limpiar caché ML` (`clearClinicalMlCache()`).
  - Input avanzado colapsable para `clinicalNerModelId` (por defecto `DEFAULT_AI_CONFIG.clinicalNerModelId`).

---

## 7. Manejo de Errores y Degradación Elegante

| Escenario | Comportamiento esperado |
| :--- | :--- |
| Sin internet y modelos ONNX no cacheados | Mensaje claro en español explicando que requiere conexión la primera vez (~250 MB) + botón de 1 clic **"Usar Extractor Rápido (0 MB)"**. |
| Fallo descargando/cargando el NER (Fase 2) tras éxito de `e5-small` (Fase 1) | No aborta la generación: emite las tarjetas estructurales + `Reverse QG` + clozes por negritas/dosis ya deduplicados por `e5-small` y muestra aviso no bloqueante de degradación parcial. |
| Carpeta sin artículos con texto Markdown (solo vacía o PDFs) | Aviso inmediato en el modal sin inicializar el Worker ML. |
| Usuario cierra el modal durante descarga/inferencia | Marca petición cancelada en UI y libera sesión activa (`disposeClinicalMlWorker()` si aplica) sin escribir en Dexie. |
| Todas las candidatas ya existían en Dexie | Muestra mensaje positivo claro (*"Tu mazo ya está al día con todo el contenido clave detectado"*) y lista colapsable de las omitidas por si quiere forzar alguna. |

---

## 8. Estrategia de Pruebas y Criterios de Éxito

1. **Pruebas unitarias puras (`Vitest` en Node):**
   - `app/src/domain/clinicalMlDeckBuilder.test.ts` (con `ClinicalMlBackend` determinista mockeado):
     - Verifica ranking semántico sobre prosa clínica.
     - Verifica deduplicación contra tarjetas guardadas (`already_in_deck`, `cos >= 0.90`) y entre artículos de una carpeta (`duplicate_across_articles`, `cos >= 0.92`).
     - Verifica `expandSpanishClinicalSpan` en casos reales (`haloperidol` → `haloperidol intravenoso`, `encefalopatía` → `encefalopatía hepática`, `cocaína` → `metabolitos de cocaína`, corte estricto en comas).
     - Verifica clustering K-Means++ y etiquetado de grupos en mazos multi-artículo.
     - Verifica preservación exacta de `nodeId` por tarjeta y degradación elegante si `backend.ner` falla.
   - `app/src/db/flashcards.test.ts`: pruebas de `getFlashcardsByNodes` y persistencia de `clinicalNerModelId` en `AiConfig`.
2. **Pruebas de UI / E2E (`Vitest` + `Playwright`):**
   - Mockear `clinicalMlClient` para verificar selector de 4 modos, barras de progreso por fase, badge `ML Clínico`, renderizado de `{{c1::...}}` en preview, agrupación por clústeres desde carpeta y guardado multi-`node_id` en IndexedDB.
3. **Validación del script de exportación Python:**
   - Ejecución de `scripts/export_clinical_ner_onnx.py` con verificación automática de paridad $\ge 95\%$ contra PyTorch sobre [Agitacion_Psicomotora.md](../../../Agitacion_Psicomotora.md).
4. **Gate final de código:**
   - `npm run test`, `npm run lint` (`0` errores/warnings en archivos tocados) y `npm run build` (`tsc -b && vite build` con precache PWA válido) en verde.
