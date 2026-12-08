# Diseño: Búsqueda Híbrida por Concepto y Especialidad (Subproyecto A)

**Fecha:** 2026-12-07  
**Base:** `master` (`v1.8.4`)  
**Enfoque elegido:** Enfoque 1 — Índice léxico por secciones en Dexie (`MiniSearch` normalizado) + embeddings incrementales con `Xenova/multilingual-e5-small` y fusión híbrida RRF

---

## 1. Objetivo, Alcance y Exclusiones

Permitir que el interno o profesional encuentre en milisegundos cualquier concepto clínico nombrado dentro de sus apuntes Markdown (encabezados, cuerpo, callouts, tablas, `#tags`) o dentro de los PDFs subidos, filtrable por especialidad (carpeta raíz) y con salto directo a la sección o página exacta, funcionando 100% offline.

### Qué entra en el índice
- Todos los nodos activos (`kind === 'article'`, `deleted_at === null`) que **no** pertenezcan a la carpeta de sistema `Plantillas` (`system !== 'templates'`).
- Apuntes Markdown (`db.articles`) particionados por secciones (`##`/`###`).
- Documentos PDF (`[pdf](asset://...)`) extraídos localmente página a página mediante `pdfjs-dist`.

### Fuera de alcance (YAGNI)
- No mezcla tarjetas de estudio / mazos EUNACOM (`db.flashcards`) en los resultados de búsqueda clínica.
- No realiza OCR sobre PDFs puramente escaneados (si un PDF no contiene capa de texto, se indexa por título, ruta y `#tags`).
- No utiliza LLMs generativos (`cloudAiClient` / `WebLLM`) durante la búsqueda; la capa conceptual opera exclusivamente con `Xenova/multilingual-e5-small` en el navegador.
- No aborda tareas/recordatorios, división Estudio/Laboral, fichas de pacientes ni interacciones farmacológicas (subproyectos B–E).

---

## 2. Arquitectura y Flujo de Datos

```text
[saveArticle / savePdfAsArticle / moveNode / deleteNodeCascade / importZip]
                                   │
                                   ▼
                [db/searchIndex.ts: sync + reconciliación]
                     ├── Markdown ──▶ clinicalChunker.ts (secciones ##/###)
                     └── PDF asset ─▶ pdfTextExtractor.ts (pdfjs getTextContent)
                                   │
                                   ▼
              [Dexie v6: tabla derivada `search_chunks`]
           (text + content_hash + root_folder_id + embedding?)
                     │                             │
      0 ms (siempre) │                             │ ~250 ms (opt-in e5-small)
                     ▼                             ▼
           [MiniSearch normalizado]      [clinicalMl.worker.ts (e5-small)]
                     │                             │
                     └──────────────┬──────────────┘
                                    ▼
                     [hybridSearch.ts: Fusión RRF + Agrupación]
                                    │
                                    ▼
              [useConceptSearch() -> Ctrl+K / Inicio / Carpeta]
                                    │
                                    ▼
       [selectArticle(id, { sectionAnchor | pageNumber }) -> Salto directo]
```

---

## 3. Modelo de Datos y Portabilidad (`app/src/db/`)

### 3.1 Migración Dexie `version(6)` en `app/src/db/db.ts`
Se añade una tabla derivada `search_chunks` en `KbDatabase`:

```ts
export type SearchChunkSourceKind = 'markdown' | 'pdf'

export interface SearchChunkRow {
  id: string // `${node_id}::${chunk_index}`
  node_id: string
  chunk_index: number
  root_folder_id: string | null // carpeta raíz de especialidad (null si está en raíz)
  source_kind: SearchChunkSourceKind
  section_title: string // título del encabezado o "Página N"
  section_anchor: string | null // 'reader-sec-...' para Markdown
  page_number: number | null // 1-indexado para PDF
  text: string // texto limpio sin Base64 ni ruido Markdown
  content_hash: string // hash FNV-1a hex de `${section_title}\n${text}`
  embedding?: number[] // vector de 384 floats de e5-small (opcional)
  embedding_model?: string // 'Xenova/multilingual-e5-small'
  updated_at: number
}
```

Esquema en `KbDatabase`:
- `this.version(6).stores({ search_chunks: 'id, node_id, root_folder_id, source_kind, updated_at' })`
- Como IndexedDB no indexa valores `null`, los filtros cuando `root_folder_id === null` ("Sin carpeta") o `'all'` se aplican en memoria sobre el conjunto activo (consistente con la convención de `parent_id` documentada en `app/src/db/db.ts`).

### 3.2 Aislamiento respecto a respaldos `.zip` y Google Drive
- `search_chunks` es una caché local **100% derivable** de `nodes`, `articles` y `assets`.
- `buildExportZip()` (`app/src/db/exportImport.ts`) y `syncEngine` (`app/src/pwa/syncEngine.ts`) **no** exportan ni suben `search_chunks`.
- Tras completar `importFromZip()` o una sincronización entrante de Drive, se dispara `reconcileSearchChunks()` en segundo plano para indexar notas o PDFs nuevos/modificados.

### 3.3 Preferencia de búsqueda semántica
- Se persiste `semantic_search_enabled` (`boolean`, por defecto `false`) en `db.meta` (y espejo ligero en `localStorage` para lectura síncrona inicial).

---

## 4. Extracción e Indexación Incremental

### 4.1 Resolución de especialidad raíz y exclusión de `Plantillas`
- `resolveSpecialtyContext(nodes, nodeId)` utiliza `pathTo(nodes, nodeId)` de `app/src/domain/tree.ts`:
  - Si algún ancestro tiene `system === 'templates'` o `id === SYSTEM_TEMPLATES_FOLDER_ID`, el nodo se excluye del índice (`[]`).
  - `root_folder_id`: primer ancestro con `kind === 'folder'` (o `null` si el artículo vive en raíz).
  - `folder_path`: ruta legible completa de carpetas (ej. `"Medicina Interna / Cardiología"`).

### 4.2 Helper compartido de anclas (`app/src/domain/headingSlug.ts`)
- Se extrae `slugifyHeading(text)` de `app/src/components/reader/ArticleWorkspaceView.tsx` a `app/src/domain/headingSlug.ts` para garantizar que los IDs `#reader-sec-${slugifyHeading(text)}` del lector y `section_anchor` en `search_chunks` sean idénticos sin duplicar código.

### 4.3 Chunking de Markdown y extracción de PDFs
- **Markdown (`source_kind: 'markdown'`):**
  - Reutiliza `chunkClinicalMarkdown(articleTitle, bodyMd)` de `app/src/domain/ai/clinicalChunker.ts`.
  - Limpia sintaxis Markdown residual (`**`, `` ` ``, callout markers `[!PERLA]`, URLs largas) manteniendo el texto clínico y las tablas legibles para snippets.
  - Si el cuerpo está vacío, crea un chunk mínimo (`chunk_index: 0`, `section_title: articleTitle`, `text: ''`) para mantener buscables título, especialidad y tags.
- **PDFs (`app/src/domain/pdfTextExtractor.ts`):**
  - Detecta el patrón `^\[pdf\]\(asset:\/\/([a-f0-9-]+)\)$` (mismo contrato de `app/src/db/pdfArticles.ts`).
  - Extrae el texto por página con `pdfjs-dist` (`getDocument` + `page.getTextContent()`), uniendo los ítems de texto en espacios limpios y cediendo el hilo entre páginas.
  - Si una página tiene texto útil, genera un chunk (`section_title: "Página N"`, `page_number: N`).
  - Si el PDF es puramente escaneado o está protegido/corrupto, guarda un único chunk marcador (`chunk_index: 0`, `section_title: 'Documento PDF'`, `page_number: 1`, `text: ''`) para no reintentar parsearlo en cada arranque.

### 4.4 Puntos de sincronización incremental (`app/src/db/searchIndex.ts`)
- **`syncArticleSearchChunks(nodeId)`:**
  - Calcula el `content_hash` de los chunks nuevos y los compara con los `search_chunks` previos de `nodeId`.
  - Si un chunk mantiene el mismo `content_hash` (por contenido o índice), **preserva `embedding` y `embedding_model`** existentes sin volver a ejecutar ONNX.
  - Escribe los cambios en transacción sobre `db.search_chunks`.
- **Hooks en mutaciones existentes:**
  - `saveArticle()` (`app/src/db/articles.ts`): llama `void syncArticleSearchChunks(nodeId)`.
  - `savePdfAsArticle()` (`app/src/db/pdfArticles.ts`): ejecuta `await syncArticleSearchChunks(node.id)` tras guardar el artículo (envuelto en `try/catch` para que un PDF corrupto o protegido nunca aborte el guardado), dejando el PDF indexado de inmediato al terminar la subida.
  - `renameNode()` / `moveNode()` (`app/src/db/nodes.ts`): actualiza `root_folder_id` de todos los nodos afectados (`id` y sus descendientes vía `collectDescendantIds`).
  - `deleteNodeCascade()` (`app/src/db/nodes.ts`): borra en cascada `db.search_chunks.where('node_id').anyOf(ids).delete()`.
  - `reconcileSearchChunks()`: se ejecuta en segundo plano tras montar la app autenticado para indexar notas/PDFs preexistentes a `v1.8.4` que aún no tengan filas en `search_chunks`.

---

## 5. Motor de Búsqueda Híbrida (`app/src/domain/search.ts` y `app/src/domain/hybridSearch.ts`)

### 5.1 Capa léxica (0 MB, instantánea)
- **Normalización sin tildes:** `normalizeSearchText(value)` aplica `.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()`.
- **`MiniSearch` sobre chunks:**
  - Campos indexados: `title` (`boost: 4`), `section_title` (`boost: 3`), `tags` (`boost: 2.5`), `specialty` (`boost: 1.5`), `text` (`boost: 1`).
  - Opciones: `prefix: true`, `fuzzy: 0.2`, `processTerm: normalizeSearchText`, `tokenize` amigable con guiones/siglas médicas (`CURB-65`, `HbA1c`, `Na+`).
  - Soporta filtro de alcance antes/durante la búsqueda: `specialtyId: string | 'all' | '__none__'` y opcionalmente `allowedNodeIds?: Set<string>` (para `"Solo en esta carpeta"`).

### 5.2 Capa semántica opcional (`Xenova/multilingual-e5-small`)
- Reutiliza `createWorkerClinicalMlBackend()` y `EMBEDDING_MODEL_ID` de `app/src/domain/ai/clinicalMlClient.ts`.
- Se añade `hasEmbeddingModelCached()` en `clinicalMlClient.ts` para detectar si `e5-small` ya está en `transformers-cache`.
- **`ensureSearchEmbeddings()` (`app/src/db/searchIndex.ts`):**
  - Busca `search_chunks` con `text.trim().length >= 20` cuyo `embedding_model !== EMBEDDING_MODEL_ID` o sin `embedding`.
  - Procesa en lotes de `16` chunks llamando `backend.embed(batchTexts, 'passage: ')`, guardando los vectores en `db.search_chunks` progresivamente (cediendo el control entre lotes).
- **Consulta semántica en dos tiempos:**
  - **0 ms:** la UI muestra de inmediato los resultados léxicos (`matchKind: 'lexical'`).
  - **~250 ms debounce** (solo si `semanticEnabled === true` y existen chunks vectorizados): el Worker calcula `backend.embed([normalizeSearchText(query)], 'query: ')`, evalúa similitud coseno sobre los chunks dentro del filtro de especialidad activo y retiene los candidatos con similitud `>= 0.72` (top 30).

### 5.3 Fusión RRF, agrupación y snippets
- **Reciprocal Rank Fusion (`k = 60`):**
  - Para cada chunk candidato: `score = (lexRank ? 1 / (60 + lexRank) : 0) + (semRank ? 1 / (60 + semRank) : 0)`.
  - `matchKind`: `'hybrid'` (presente en ambos rankings), `'lexical'` (solo MiniSearch) o `'semantic'` (solo similitud coseno `>= 0.72`).
- **Agrupación por artículo (`node_id`):**
  - Toma el chunk con mayor puntaje como resultado principal del artículo y conserva `extraMatchesCount` (y hasta 3 coincidencias secundarias del mismo apunte) para evitar duplicar el mismo artículo en la lista.
- **Snippet resaltado seguro:**
  - `buildHighlightedSnippet(text, normalizedQueryTokens, maxLength = 140)` ubica la primera coincidencia textual dentro del chunk (o el inicio del chunk en coincidencias puramente semánticas) y retorna un arreglo `Array<{ text: string; highlight: boolean }>` para renderizar con `<mark>` sin HTML crudo.

---

## 6. Experiencia Unificada en UI y Salto Directo

### 6.1 Hook `useConceptSearch` (`app/src/hooks/useSearch.ts`)
- Centraliza el índice reactivo sobre `db.search_chunks` + `db.nodes` + `db.articles` + marcas clínicas.
- Expone:
  - `results: GroupedConceptSearchResult[]`
  - `specialtyOptions: Array<{ id: string; title: string; count: number }>`
  - `activeSpecialtyId: string` (`'all'` por defecto o configurable por pantalla)
  - `semanticEnabled`, `semanticStatus` (`'idle' | 'downloading' | 'indexing' | 'ready' | 'error'`), `semanticProgress`, `semanticError`, `toggleSemanticSearch()`.

### 6.2 `CommandPalette.tsx` (`Ctrl+K`)
- Añade cabecera compacta debajo del input con:
  - Chips horizontales desplazables de **especialidad** (`Todas`, más carpetas raíz activas).
  - Botón discreto **`IA conceptual`** (muestra estado `Lista`, porcentaje de descarga/indexación o aviso de fallback si falló).
- Con consulta vacía: conserva acciones rápidas del sistema + favoritos (comportamiento actual).
- Con consulta activa: muestra acciones coincidentes + resultados de apuntes/PDFs con título, ruta de especialidad, sección/página (`## Tratamiento` o `Pág. 4`), snippet resaltado, badge `Concepto` (si entró vía semántica) y `+N secciones` si hay más hits en ese artículo.

### 6.3 `Dashboard.tsx` (Inicio)
- Mantiene el campo `"Buscar protocolos…"` filtrando carpetas por nombre al escribir.
- Cuando `searchQuery.trim().length >= 2`, muestra justo debajo un panel compacto **"Coincidencias en apuntes y PDFs"** (con selector rápido de especialidad, toggle `IA conceptual`, hasta 8 resultados clicables y botón *"Ver todos en Ctrl+K"* que abre `CommandPalette` precargando la misma consulta y especialidad).

### 6.4 `FolderExplorerView.tsx` (Dentro de una carpeta/especialidad)
- Reemplaza el filtro que solo revisaba títulos/tags directos por `useConceptSearch` con alcance inicial dentro de la carpeta actual y sus subcarpetas (`collectDescendantIds`).
- Cuando `filterText.trim()` está activo, sustituye temporalmente la lista plana de artículos de la carpeta por los resultados agrupados (mostrando subcarpeta, sección/página, snippet resaltado y marca clínica), evitando mostrar cada artículo duplicado en pantalla.
- Añade un pill de 1 clic **`Solo en {carpeta}` ↔ `Todo SINDECON`** junto al input para ampliar la búsqueda sin perder la consulta ni cambiar de vista, manteniendo el filtro por marca clínica (`Crítico`, `Prioridad`, `Verificado`).

### 6.5 Salto directo al fragmento (`App.tsx`, `ArticleWorkspaceView.tsx`, `PdfDocumentViewer.tsx`)
- `selectArticle(id, target?: { sectionAnchor?: string | null; pageNumber?: number | null })` almacena `pendingSearchTarget` en `App.tsx`.
- **Apunte Markdown (`ArticleWorkspaceView.tsx`):** al renderizar en vista lector con `targetSectionAnchor`, busca `#${targetSectionAnchor}` en el DOM, ejecuta `scrollIntoView({ behavior: 'smooth', block: 'start' })` y aplica durante `1500 ms` una clase temporal `.search-anchor-highlight` antes de limpiar el target.
- **Documento PDF (`PdfDocumentViewer.tsx`):** acepta `initialPage?: number | null` y, una vez cargadas las páginas (`numPages > 0`), hace scroll automático a `[data-page-number="${initialPage}"]`.

### 6.6 Limpieza en `AiSettingsModal.tsx`
- El botón existente `Limpiar caché ML (ONNX)` también limpia `embedding` y `embedding_model` de `db.search_chunks` (conservando el texto y el índice MiniSearch) y desactiva `semantic_search_enabled`.

---

## 7. Manejo de Errores y Resiliencia Offline

| Escenario | Comportamiento esperado |
| :--- | :--- |
| Sin internet al activar `IA conceptual` por primera vez (`e5-small` no cacheado) | Captura el error de descarga, desactiva el modo semántico temporalmente, muestra aviso no bloqueante y responde inmediatamente con MiniSearch léxico. |
| Fallo WebGPU / falta de RAM en móvil al ejecutar Worker ML | `clinicalMl.worker.ts` cae a WASM o devuelve error controlado; `useConceptSearch` degrada a búsqueda léxica sin romper `Ctrl+K`, Inicio ni Carpeta. |
| PDF escaneado sin texto, protegido con clave o corrupto | `extractPdfPageTexts` captura la excepción sin bloquear `savePdfAsArticle` y registra un chunk mínimo por título/tags para no re-procesar en bucle. |
| Edición rápida continua de apuntes | La sincronización incremental en Dexie recalcula solo chunks cuyo `content_hash` cambió; la indexación semántica en background corre con debounce y lotes de 16. |
| Importación de `.zip` antiguo o pull desde Drive | Reconcilia `search_chunks` en segundo plano sin exigir migración manual del usuario ni alterar el formato `.zip`. |

---

## 8. Estrategia de Pruebas

1. **Pruebas unitarias de dominio (`Vitest`):**
   - `app/src/domain/search.test.ts`: normalización de acentos (`hipertension` → `hipertensión`), ponderación de campos (`title`, `section_title`, `tags`, `specialty`, `text`), filtro por especialidad y scope de carpeta.
   - `app/src/domain/hybridSearch.test.ts`: fusión RRF determinista (`k = 60`), umbral coseno `>= 0.72`, agrupación por `node_id` con `extraMatchesCount` y generación de snippets resaltados sin HTML inseguro.
   - `app/src/domain/pdfTextExtractor.test.ts`: mock de `pdfjs-dist` verificando extracción multipágina, PDF vacío/escaneado y manejo de error controlado.
2. **Pruebas de persistencia (`Vitest` + `fake-indexeddb`):**
   - `app/src/db/searchIndex.test.ts`: migración `version(6)`, exclusión de `Plantillas`, preservación de `embedding` cuando `content_hash` no cambia, actualización de `root_folder_id` al mover nodos y borrado en cascada al eliminar.
   - `app/src/db/exportImport.test.ts`: verificar que `buildExportZip` no incluye `search_chunks` y que `importFromZip` reindexa el contenido importado.
3. **Pruebas de interfaz (`Vitest` + `Playwright`):**
   - Tests unitarios SSR/lógica para `CommandPalette`, `Dashboard`, `FolderExplorerView` y `ArticleWorkspaceView` (salto por ancla).
   - E2E Playwright (`app/e2e/concept-search.spec.ts`): crear apuntes en distintas especialidades, buscar un término solo presente dentro de una sección `## Tratamiento` desde `Ctrl+K` y desde `Inicio`, filtrar por especialidad y verificar apertura con scroll a `#reader-sec-...` en modo offline.
4. **Gate de verificación final:**
   - `npm test`, `npm run lint` (`0` errores) y `npm run build` (`tsc -b && vite build`) en verde.
