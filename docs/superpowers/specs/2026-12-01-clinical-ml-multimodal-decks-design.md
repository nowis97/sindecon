# Diseño: Reconocimiento Multimodal en Mazos ML Clínico (Mermaid + PDF + Imágenes/OCR + Oclusión Opcional)

**Fecha:** 2026-12-01
**Estado:** Borrador para revisión del usuario
**Base previa:** [`2026-11-29-clinical-ml-onnx-decks-design.md`](./2026-11-29-clinical-ml-onnx-decks-design.md) (implementado en `v1.8.0`)

---

## 1. Objetivo y Alcance

Ampliar el generador local **ML Clínico (ONNX)** (100% en navegador, sin entrenamiento ni LLM externo) para extraer conocimiento clínico desde las tres fuentes no textuales presentes en los apuntes reales de SINDECON:

1. **Diagramas Mermaid (` ```mermaid ... ``` `):** parseo determinístico del código fuente del diagrama hacia enunciados clínicos de decisión/flujo (`0 MB` extra) integrados al extractor estructural y al pipeline `e5-small` + NER clínico.
2. **Adjuntos PDF (`[pdf](asset://...)`):** extracción nativa de texto seleccionable ordenada respetando diseño editorial a **2 columnas** con `pdfjs-dist`, con fallback a renderizado + OCR por página si la página carece de capa textual.
3. **Imágenes de apuntes (`![alt](asset://...)` y pies `*FIGURA:*`):**
   - Extracción de texto y coordenadas (`bounding boxes`) dentro de píxeles mediante **OCR offline en español (`tesseract.js`)** ejecutado bajo demanda en navegador.
   - Soporte visual en flashcards (`FlashcardMarkdown`) para renderizar imágenes `asset://` y diagramas Mermaid.
   - **Oclusión opcional en vista previa (opción C):** las tarjetas visuales se generan limpias por defecto (`asset://<id>`) y ofrecen activación en 1 clic ("Tapar rótulos detectados") + selección visual de cajas OCR antes de guardar (`asset://<id>#occ=...`).

---

## 2. Arquitectura General y Flujo de Datos

```
Artículo Markdown / Nota [pdf](asset://...)
   │
   ├── 1. Mermaid (`mermaidExtractor.ts`, síncrono, 0 MB)
   │      flowchart / graph / stateDiagram / sequenceDiagram
   │      → pasos/decisiones clínicas → `extractStructuredAtomsAndProse()`
   │
   ├── 2. PDF (`pdfTextExtractor.ts`, async `pdfjs-dist`)
   │      capa textual por página (ordenado a 2 columnas)
   │      └─ página sin texto (< 25 palabras) → canvas Blob (máx. 10 págs/lote) ──┐
   │                                                                           ▼
   ├── 3. Imágenes (`asset://` + pies `*FIGURA:*` + contexto) ────► 4. `clinicalOcrClient.ts`
   │      (solo se ejecuta si existen imágenes o págs escaneadas       (`tesseract.js` `spa`,
   │       y el usuario mantiene activo el análisis OCR)                worker dedicado secuencial)
   │                                                                           │
   │                                            ┌──────────────────────────────┴──────────────────┐
   │                                            ▼                                                 ▼
   │                              Texto OCR normalizado (`ocrText`)                 Cajas OCR `%` (`ocrRegions`)
   │                                            │                                                 │
   ▼                                            ▼                                                 ▼
`buildClinicalMlDeck()` ◄── `e5-small` (q8) + NER español ONNX (int8) ──► Tarjetas textuales + Tarjeta visual
   │                                                                           (toggle `#occ=...` en preview)
   ▼
Previsualización + Edición en `GenerateFlashcardsModal` → `db.flashcards` → `StudyModal` (`FlashcardMarkdown`)
```

### Invariantes Operativas
- **Secuencialidad estricta de memoria:** el OCR (`clinicalOcrClient.ts`) termina o se libera **antes** de inicializar `clinicalMl.worker.ts` (embeddings + NER), y el worker ONNX mantiene `dispose()` entre `e5-small` y NER.
- **Activación perezosa (0 MB cuando no hace falta):** si un artículo o carpeta contiene únicamente Markdown y diagramas Mermaid (sin `asset://` ni páginas escaneadas), **no** se descarga ni inicializa Tesseract OCR ni `pdfjs-dist`.
- **Compatibilidad Cloudflare Workers Assets (`<= 25 MiB` por archivo):** ni modelos ONNX ni diccionarios/WASM de Tesseract ni `pdf.worker.min.mjs` superan `25 MiB` por asset.

---

## 3. Especificación por Módulo

### 3.1 `app/src/domain/mermaidExtractor.ts` (puro TS, síncrono)
- **Responsabilidad:** extraer y transformar bloques ```` ```mermaid ```` en tarjetas/enunciados estructurados antes de que `parseCleanLines` elimine los bloques de código.
- **Tipos soportados:**
  - `flowchart` / `graph` (`TD`, `TB`, `LR`, `RL`): captura nodos con etiquetas (`A[Texto]`, `A(Texto)`, `A{Decisión}`, `A(["Texto"])`, `A((Texto))`), limpia comillas/HTML mínimo (`<br/>`), conserva bloques `subgraph Nombre` y parsea aristas (`-->`, `-.->`, `==>`) con etiquetas opcionales (`|Sí|`, `-- "Positivo" -->`).
  - `stateDiagram` / `stateDiagram-v2`: transiciones `EstadoA --> EstadoB : evento`.
  - `sequenceDiagram`: mensajes `ParticipanteA ->> ParticipanteB : acción`.
- **Salida por bloque:**
  - **Átomos estructurales de bifurcación/secuencia** (para `structuralItems` con `h2Section`/`leafSection` heredados del encabezado inmediatamente anterior al bloque):
    - Nodo de decisión con ramas etiquetadas (`Sí` / `No` / condición):
      - `front`: `*<Sección>:* Según el algoritmo, ante **<nodo decisión>** con resultado **<etiqueta arista>**, ¿cuál es la conducta o paso siguiente?`
      - `back`: `**<nodo destino>**\n\n*Flujo:* <origen> → (<condición>) → <destino>`
    - Secuencia lineal multi-paso (sin bifurcaciones): resumen ordenado `Paso 1 → Paso 2 → Paso 3` cuando tenga 3–7 nodos.
  - **Enunciados declarativos para prosa ML (`ProseCandidateInput`):** cada transición relevante genera una oración clínica natural (p. ej. `"Ante VPH 16 o 18 positivo con resultado Sí, la conducta indicada es Colposcopía."`) para que `e5-small` y la deduplicación semántica eviten repetir lo ya cubierto por una tabla o párrafo vecino y el NER clínico cree clozes adicionales cuando aporte valor.
- **Integración:** `extractStructuredAtomsAndProse()` en [`cardExtractor.ts`](file:///c:/Users/NOWIS/Documents/sindecon/app/src/domain/cardExtractor.ts) incorpora estos resultados (protegiendo `tableDedupTexts`/duplicados por normalización) tanto para `Extractor Rápido` como para `ML Clínico`.

### 3.2 `app/src/domain/pdfTextExtractor.ts` (puro TS + inyección/driver `pdfjs-dist`)
- **Responsabilidad:** convertir el contenido de una nota `[pdf](asset://...)` en texto Markdown estructurado por secciones y detectar páginas escaneadas que requieran OCR.
- **Lectura ordenada en diseño a 2 columnas:**
  1. Lee cada página mediante `getTextContent()`.
  2. Detecta si la página tiene distribución a 2 columnas comparando la distribución horizontal `transform[4]` (`x`) respecto al punto medio de la página (si existen bloques significativos claramente separados a izquierda y derecha por un canal central vacío).
  3. Cuando hay 2 columnas, lee íntegramente la **columna izquierda** de arriba hacia abajo (`y` descendente) y luego la **columna derecha** (preservando anchos completos como títulos principales o tablas horizontales que cruzan ambas columnas encima/debajo de las columnas).
  4. Agrupa líneas contiguas por umbral de altura/espaciado vertical en encabezados (`##`), párrafos y listas, filtrando números de pie (`Página X de Y`).
- **Manejo de páginas escaneadas / imágenes sin capa de texto:**
  - Si una página produce `< 25` palabras útiles tras `getTextContent()`, la marca para OCR visual, renderizándola a `Blob` (`image/png`, escala ~1.5x) hasta un máximo de **10 páginas escaneadas por ejecución** (emitiendo un *warning* si el PDF supera ese tope de páginas sin texto).
- **Límites y errores:** si el PDF falla al abrir (corrupto o cifrado), retorna un *warning* por ese archivo sin abortar el resto de la carpeta.

### 3.3 `app/src/domain/ai/clinicalOcrClient.ts` (Worker `tesseract.js` español `spa`)
- **Responsabilidad:** ejecutar OCR offline sobre `Blob`s de imágenes (`![alt](asset://...)` de notas Markdown o páginas PDF escaneadas) y devolver texto limpio + regiones (`bounding boxes`) normalizadas.
- **Contrato de salida:**
  ```ts
  export interface OcrBoxRegion {
    id: string
    text: string
    confidence: number
    /** Coordenadas normalizadas en porcentaje [0..100] relativas a la imagen original */
    x: number
    y: number
    w: number
    h: number
  }

  export interface ImageOcrResult {
    text: string
    regions: OcrBoxRegion[]
    width: number
    height: number
  }
  ```
- **Agrupación de cajas:** agrupa líneas detectadas por Tesseract con `confidence >= 55` y texto `>= 3` caracteres alfanuméricos, agrega un padding seguro (~`1.5%`) en `[0..100]` para cubrir bordes tipográficos al tapar, y limita a un máximo razonable (p. ej. las 12 regiones más informativas ordenadas por área/confianza) para no saturar imágenes muy densas.
- **Ciclo de vida y cancelación:** cliente single-flight (`disposeClinicalOcrWorker()`) equivalente a `clinicalMlClient.ts`, abortando inmediatamente si el usuario cierra el modal o cancela la generación.
- **Offline:** `tesseract.js` almacena sus artefactos (`spa.traineddata.gz`, core WASM/JS ~4–8 MB total) en la caché del navegador/Workbox (`cacheName: 'ocr-tesseract-runtime'`, `CacheFirst`), con funciones `hasClinicalOcrCached()` y `clearClinicalOcrCache()`.

### 3.4 Integración Multimodal en `clinicalMlDeckBuilder.ts`
Se amplía `FolderDeckArticleInput` de forma retrocompatible con campos opcionales:
```ts
export interface ArticleImageInput {
  assetId: string
  src: string           // ej. 'asset://uuid'
  alt: string
  caption?: string      // ej. pie *FIGURA:* asociado
  nearbyContext?: string // encabezado + párrafo vecino
  ocrText?: string
  ocrRegions?: OcrBoxRegion[]
}

export interface FolderDeckArticleInput {
  nodeId: string
  articleTitle: string
  bodyMd: string
  images?: ArticleImageInput[]
  sourceKind?: 'markdown' | 'pdf'
}
```
Además `ClinicalMlDeckCandidate` incorpora metadatos visuales opcionales (sin cambiar `FlashcardRow` ni la base de datos):
```ts
export interface VisualCardMeta {
  assetId: string
  baseSrc: string            // 'asset://<id>'
  baseFrontQuestion: string  // texto de la pregunta sin la línea markdown de imagen
  availableRegions: OcrBoxRegion[]
  occludedRegionIds: string[] // vacío por defecto según opción C
}
```
- **Para imágenes con rótulos/pasos abundantes** (esquemas como *Cono LEEP*, *Zona de transformación*, *Progresión NIE*):
  1. Su `ocrText` (limpiando ruido) se envía como prosa candidata a `e5-small` + NER clínico, **deduplicado** contra tablas (`>= 0.88`), prosa vecina (`>= 0.90`) y tarjetas existentes (`>= 0.90`). Así solo genera Cloze/Q&A textual si el esquema aporta información que no está repetida tal cual en el texto.
  2. Si tiene pie `*FIGURA:*`, `alt` descriptivo o `ocrText` clínico (>= 12 caracteres), genera además **1 tarjeta visual**:
     - `front`: pregunta concisa + `![${alt}](asset://${assetId})`
     - `back`: hallazgo/descripción construida desde `caption` (`FIGURA:`), rótulos clave de `ocrText` y contexto cercano de la sección.
     - `visualMeta`: adjunta `availableRegions` con `occludedRegionIds: []` (desactivado por defecto según **C**).
- **Para fotos clínicas con mínimo/nulo texto** (p. ej. *Figura 8. Cáncer Cervicouterino*, *Lesiones aceto-blancas*, *Test de Schiller*):
  - No inventa texto ni cajas si OCR no supera confianza; usa su título/pie/párrafo vinculado para armar la tarjeta visual y adjunta `availableRegions` solo cuando OCR haya detectado rótulos reales dentro de la foto (como `"Test de Schiller: tinción con lugol"`).

### 3.5 Formato Portable de Oclusión en Markdown + `AssetImage.tsx` + `FlashcardMarkdown.tsx`
- **Sin migración Dexie:** la persistencia en `db.flashcards` (`front`, `back`, `source_type: 'local_ml'`) no cambia de esquema. Cuando el usuario activa tapar una o más cajas sobre la vista previa de una tarjeta visual, el constructor reescribe el link de imagen en `front` como:
  `![${alt}](asset://${assetId}#occ=x1,y1,w1,h1;x2,y2,w2,h2)`
  (enteros o 1 decimal en porcentaje `0..100`).
- **Carga de blobs en `AssetImage.tsx`:** `useAssetDisplayUrl(src)` extrae el UUID limpiando el hash (`src.slice('asset://'.length).split('#')[0]`), de modo que tanto imágenes con `#occ=` como sin hash carguen normalmente desde `db.assets`.
- **Renderizado visual en `FlashcardMarkdown.tsx`:**
  - `parseMarkdownBlocks` reconoce líneas de imagen standalone (`![alt](src)`), extrae `#occ=...` (validando y acotando a `[0..100]`) y delega en `OccludedFlashcardImage` (soportando `asset://` vía `useAssetDisplayUrl` en navegador y URLs `data:`/`https:` directamente para render determinístico y tests SSR).
  - Se añade prop opcional `revealOcclusions?: boolean` en `FlashcardMarkdownProps`:
    - Cuando `revealOcclusions === false` (cara Pregunta en `StudyModal` cuando `!isFlipped`, y cara Pregunta en `FlashcardLivePreview`): dibuja la imagen con los rectángulos opacos `[ ? ]` superpuestos en posición absoluta `%`.
    - Cuando `revealOcclusions === true` (cara Respuesta / tarjeta girada): muestra la imagen limpia con un borde sutil translúcido donde estaban las cajas para reforzar la memoria visual.
  - En `case 'code'`, si `block.lang.toLowerCase() === 'mermaid'`, renderiza `<MermaidViewer code={block.code} />` igual que el lector de artículos.
- **Compatibilidad de respaldo ZIP (`exportImport.ts`):** `a.body_md.includes('asset://' + asset.id)` ya asocia cada `asset://id` al artículo dueño mientras la imagen viva en la nota; si una flashcard referencia `asset://id` y el artículo también existe en el árbol, el blob queda respaldado automáticamente en `assets/<id>.<ext>`.

### 3.6 Cache Offline PWA (`vite.config.ts`)
- Asegurar funcionamiento 100% offline tras el primer uso sin superar `25 MiB` por archivo ni inflar el precache:
  - Precaching / runtime caching para `pdf.worker.min.mjs` (cubriendo `.mjs` de `assets/` generado por Vite sin incluir `/ort/`).
  - Regla `CacheFirst` en `workbox.runtimeCaching` para artefactos de `tesseract.js` (`cacheName: 'ocr-tesseract-runtime'`, `maxEntries: 16`, `maxAgeSeconds: 90 días`).

### 3.7 UI y Orquestación (`App.tsx`, `GenerateFlashcardsModal.tsx`, `StudyModal.tsx`, `ArticleFlashcardsModal.tsx`, `AiSettingsModal.tsx`)
1. **`App.tsx` (`handleOpenFolderDeck`):** deja de descartar notas que contienen `[pdf](asset://...)`; únicamente omite notas totalmente vacías (`!bodyMd.trim()`), marcando `sourceKind: 'pdf'` cuando corresponda. En modo artículo individual (`ArticleFlashcardsModal` → `GenerateFlashcardsModal`), si `bodyMd` contiene `matchPdfBlock(...)`, `GenerateFlashcardsModal` también lo procesa automáticamente con `pdfTextExtractor`.
2. **`GenerateFlashcardsModal.tsx`:**
   - Al ejecutar **ML Clínico (ONNX)** sobre artículos con imágenes `asset://` o `[pdf](asset://...)`, muestra el checkbox *"Incluir lectura OCR de imágenes y PDFs escaneados"* (activado por defecto cuando se detectan imágenes/PDFs; oculto/inactivo si el lote es solo texto/Mermaid).
   - Orquesta en cadena limpia con barra de progreso unificada:
     1) Extracción de PDF (`pdfTextExtractor`)
     2) OCR secuencial sobre imágenes/páginas escaneadas (`clinicalOcrClient`), liberando el worker OCR al finalizar
     3) `buildClinicalMlDeck(...)` (`e5-small` → `dispose` → NER clínico)
   - En la lista de candidatos para tarjetas visuales (`card.visualMeta`):
     - Muestra la miniatura real de la imagen con el botón **"Tapar rótulos OCR (N)"** (apagado por defecto según **C**).
     - Al activarlo, muestra las cajas detectadas directamente sobre la imagen permitiendo **activar/desactivar cada caja individual con un clic**, actualizando automáticamente `card.front` (`#occ=...`) y reflejándose en tiempo real al abrir el `FlashcardLivePreview`.
3. **`StudyModal.tsx` y `FlashcardLivePreview.tsx`:**
   - `StudyModal`: pasa `revealOcclusions={isFlipped}` en el frente y `revealOcclusions={true}` en el reverso.
   - `FlashcardLivePreview`: pasa `revealOcclusions={false}` en `.preview-card-front` y `revealOcclusions={true}` en `.preview-card-back`.
4. **`ArticleFlashcardsModal.tsx`:** actualiza el badge de la lista de tarjetas guardadas para mostrar `"ML Clínico"` cuando `source_type === 'local_ml'` (alineado con `FlashcardLivePreview`).
5. **`AiSettingsModal.tsx`:** dentro de la tarjeta *"ML Clínico Local (ONNX)"*, añade el estado y botón de limpieza para la caché OCR (`tesseract.js`) junto a `transformers-cache`.

---

## 4. Plan de Pruebas

1. **Unit tests Vitest (`environment: 'node'`):**
   - `mermaidExtractor.test.ts`: parseo de `flowchart` con decisiones (`Sí`/`No`), subgraphs, `sequenceDiagram`, `stateDiagram` y limpieza de HTML/comillas.
   - `pdfTextExtractor.test.ts`: reordenamiento correcto de páginas editoriales a 2 columnas vs 1 columna, reconstrucción de líneas/secciones, detección de página escaneada (`< 25` palabras) y tope de páginas/manejo de PDF inválido.
   - `cardExtractor.test.ts` & `clinicalMlDeckBuilder.test.ts`: inclusión de Mermaid en `extractStructuredAtomsAndProse`, deduplicación semántica entre texto OCR de esquemas y tablas/prosa existente, generación de tarjetas visuales con `visualMeta` (`occludedRegionIds: []` inicial) y degradación elegante cuando OCR falla o devuelve vacío.
   - `FlashcardMarkdown.test.ts`: render HTML vía `renderToStaticMarkup` comprobando parsing de `![alt](asset://id#occ=...)`, ocultamiento de cajas cuando `revealOcclusions={false}`, revelado cuando `revealOcclusions={true}`, clamping `[0..100]` y render de bloques Mermaid.
2. **E2E Playwright (`app/e2e/clinical-ml-decks.spec.ts` o spec multimodal dedicado):**
   - Simular nota con diagrama Mermaid + imagen `asset://` + adjunto PDF mínimo.
   - Ejecutar `ML Clínico (ONNX)` (worker ML + worker OCR/PDF mockeados determinísticamente), activar en 1 clic **"Tapar rótulos OCR"**, guardar mazo en IndexedDB y verificar en `StudyModal` la presencia de las máscaras `[ ? ]` en el frente y su revelado al mostrar respuesta.
3. **Verificación integral:** `npx vitest run`, `npx tsc -p tsconfig.app.json --noEmit`, `npx oxlint`, `npm run build` (verificando `0` `.wasm` en `dist/assets/` y todos los assets `<= 25 MiB` para Cloudflare) y Playwright E2E.
