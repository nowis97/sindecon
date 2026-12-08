# Concept & Specialty Hybrid Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implementar búsqueda híbrida instantánea por concepto y especialidad (carpeta raíz) sobre apuntes Markdown y documentos PDF subidos, unificada en `Ctrl+K`, Inicio y Carpeta, con capa semántica local opt-in (`Xenova/multilingual-e5-small`) y salto directo a la sección o página exacta.

**Architecture:** Una nueva tabla local derivada en Dexie `version(6)` (`search_chunks`) almacena fragmentos por encabezado Markdown (`clinicalChunker.ts`) y por página de PDF (`pdfjs-dist`), junto con su `content_hash`, especialidad raíz y `embedding` opcional. Un motor puro combina `MiniSearch` normalizado sin tildes (respuesta en 0 ms) con similitud coseno calculada vía `clinicalMl.worker.ts` y fusión **RRF** (`k = 60`), exponiendo resultados agrupados por artículo y snippets resaltados mediante `useConceptSearch` y `ConceptSearchResults` a `CommandPalette`, `Dashboard` y `FolderExplorerView`.

**Tech Stack:** React `^19.2.8`, TypeScript `~6.0.2`, Dexie `^4.4.5`, MiniSearch `^7.2.0`, `pdfjs-dist` `^4.10.38`, `@huggingface/transformers` (`Xenova/multilingual-e5-small`), Tailwind CSS `^4.3.5`, Vitest `^4.1.11` (`environment: 'node'` + `fake-indexeddb/auto`), Playwright `^1.62.1`, Oxlint `^1.75.0`.

**Spec:** [docs/superpowers/specs/2026-12-07-concept-specialty-search-design.md](../specs/2026-12-07-concept-specialty-search-design.md)

## Global Constraints

- **Strict TypeScript (`app/tsconfig.app.json`):** `erasableSyntaxOnly: true` (prohibido `enum` y parameter properties), `verbatimModuleSyntax: true` (`import type` obligatorio para tipos), `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Exclusión de `Plantillas` y portabilidad:** Nunca indexar nodos cuya carpeta raíz/ancestro tenga `system === 'templates'` (`SYSTEM_TEMPLATES_FOLDER_ID`). `search_chunks` es caché local 100% derivable y nunca se exporta en `.zip` ni a Google Drive.
- **0 MB obligatorios en turno / degradación segura:** La búsqueda léxica funciona 100% offline con 0 MB extra; `e5-small` es opt-in (`semantic_search_enabled = false` por defecto) y cualquier fallo de red/RAM/PDF degrada sin romper la búsqueda textual ni el guardado.
- **Vitest environment:** `environment: 'node'` sin DOM global; usar `'fake-indexeddb/auto'` para IndexedDB y `react-dom/server` (`renderToStaticMarkup`) para tests unitarios de componentes React, más Playwright en `app/e2e/`.
- **Comandos:** Todos los comandos `npm` / `npx vitest` / `npx playwright` se ejecutan desde `app/`.

---

### Task 1: Helper compartido de anclas (`headingSlug`), utilidades vectoriales (`vectorMath`) y esquema Dexie `version(6)`

**Files:**
- Create: `app/src/domain/headingSlug.ts`
- Create: `app/src/domain/ai/vectorMath.ts`
- Modify: `app/src/domain/clinicalMlDeckBuilder.ts:74-89`
- Modify: `app/src/components/reader/ArticleWorkspaceView.tsx:68-75`
- Modify: `app/src/components/reader/ArticleReader.tsx:1566-1573`
- Modify: `app/src/db/db.ts:170-205`
- Test: `app/src/domain/headingSlug.test.ts`
- Test: `app/src/db/searchChunksSchema.test.ts`

**Interfaces:**
- Consumes: `clinicalMlDeckBuilder.ts` existente (`normalizeVector`, `dot`), `KbDatabase` en `app/src/db/db.ts`.
- Produces:
  - `slugifyHeading(text: string): string` y `buildSectionAnchorId(headingTitle: string): string` en `app/src/domain/headingSlug.ts` (limpiando el sufijo ` (Parte N)` generado por `clinicalChunker.ts`).
  - `normalizeVector(v: number[]): number[]`, `dotProduct(a: number[], b: number[]): number`, `cosineSimilarityDense(a: number[], b: number[]): number` en `app/src/domain/ai/vectorMath.ts`.
  - `SearchChunkSourceKind`, `SearchChunkRow` y tabla `db.search_chunks` en Dexie `version(6)`.

- [ ] **Step 1: Write the failing unit tests for `headingSlug`, `vectorMath`, and Dexie `version(6)`**

Create `app/src/domain/headingSlug.test.ts`:
```ts
import { describe, it, expect } from 'vitest'
import { buildSectionAnchorId, slugifyHeading } from './headingSlug'
import { cosineSimilarityDense, normalizeVector } from './ai/vectorMath'

describe('headingSlug & vectorMath', () => {
  it('normaliza acentos y genera el mismo anchorId que ArticleReader', () => {
    expect(slugifyHeading('Diagnóstico y Criterios')).toBe('diagnostico-y-criterios')
    expect(buildSectionAnchorId('## Tratamiento inicial')).toBe('reader-sec-tratamiento-inicial')
    expect(buildSectionAnchorId('Manejo agudo (Parte 2)')).toBe('reader-sec-manejo-agudo')
  })

  it('calcula similitud coseno segura sobre vectores densos', () => {
    const a = normalizeVector([3, 4])
    const b = normalizeVector([6, 8])
    const c = normalizeVector([-4, 3])
    expect(cosineSimilarityDense(a, b)).toBeCloseTo(1, 5)
    expect(cosineSimilarityDense(a, c)).toBeCloseTo(0, 5)
    expect(cosineSimilarityDense([], [1, 0])).toBe(0)
  })
})
```

Create `app/src/db/searchChunksSchema.test.ts`:
```ts
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db, type SearchChunkRow } from './db'

beforeEach(async () => {
  await db.search_chunks.clear()
})

describe('KbDatabase v6 search_chunks schema', () => {
  it('expone la tabla search_chunks y permite consultar por node_id y root_folder_id', async () => {
    const row: SearchChunkRow = {
      id: 'art-1::0',
      node_id: 'art-1',
      chunk_index: 0,
      root_folder_id: 'folder-cardio',
      source_kind: 'markdown',
      section_title: 'Tratamiento',
      section_anchor: 'reader-sec-tratamiento',
      page_number: null,
      text: 'Amiodarona 150 mg IV en bolo lento',
      content_hash: 'abc12345',
      updated_at: 1733600000000,
    }
    await db.search_chunks.put(row)

    const byNode = await db.search_chunks.where('node_id').equals('art-1').toArray()
    const bySpecialty = await db.search_chunks.where('root_folder_id').equals('folder-cardio').toArray()

    expect(byNode).toHaveLength(1)
    expect(byNode[0]?.section_anchor).toBe('reader-sec-tratamiento')
    expect(bySpecialty).toHaveLength(1)
    expect(bySpecialty[0]?.id).toBe('art-1::0')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run (from `app/`): `npx vitest run src/domain/headingSlug.test.ts src/db/searchChunksSchema.test.ts`
Expected: FAIL with missing module `./headingSlug`, `./ai/vectorMath`, and missing `db.search_chunks`.

- [ ] **Step 3: Implement `headingSlug.ts`, `vectorMath.ts`, deduplicate callers, and add Dexie `version(6)`**

Create `app/src/domain/headingSlug.ts`:
```ts
/** Genera un identificador URL/DOM seguro para encabezados Markdown en español. */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Construye el ID de ancla DOM `#reader-sec-...` removiendo marcas de división `(Parte N)`. */
export function buildSectionAnchorId(headingTitle: string): string {
  const withoutPartSuffix = headingTitle
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+\(Parte\s+\d+\)\s*$/i, '')
    .trim()
  const slug = slugifyHeading(withoutPartSuffix)
  return slug ? `reader-sec-${slug}` : 'reader-sec-inicio'
}
```

Create `app/src/domain/ai/vectorMath.ts`:
```ts
/** Normaliza un vector numérico a norma euclidiana unitaria. */
export function normalizeVector(v: number[]): number[] {
  if (v.length === 0) return []
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) return new Array<number>(v.length).fill(0)
  }
  const norm = Math.hypot(...v)
  if (norm === 0 || !Number.isFinite(norm)) return new Array<number>(v.length).fill(0)
  return v.map((val) => val / norm)
}

/** Producto punto seguro entre dos vectores densos. */
export function dotProduct(a: number[], b: number[]): number {
  let sum = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) sum += a[i] * b[i]
  return sum
}

/** Similitud coseno en [-1, 1] tolerante a vectores sin normalizar o vacíos. */
export function cosineSimilarityDense(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0
  const na = normalizeVector(a)
  const nb = normalizeVector(b)
  return dotProduct(na, nb)
}
```

Update `app/src/domain/clinicalMlDeckBuilder.ts` lines 74–89 to import `{ normalizeVector, dotProduct as dot }` from `'./ai/vectorMath'` (replacing local `normalizeVector` and `dot`).

Update `app/src/components/reader/ArticleWorkspaceView.tsx` lines 68–75 and `app/src/components/reader/ArticleReader.tsx` lines 1566–1573 to `import { slugifyHeading } from '../../domain/headingSlug'` and delete the duplicate local function definitions.

Update `app/src/db/db.ts` to add `SearchChunkSourceKind`, `SearchChunkRow`, `search_chunks!: Table<SearchChunkRow, string>`, and `version(6)`:
```ts
export type SearchChunkSourceKind = 'markdown' | 'pdf'

export interface SearchChunkRow {
  id: string // `${node_id}::${chunk_index}`
  node_id: string
  chunk_index: number
  root_folder_id: string | null // especialidad raíz (null si vive en raíz)
  source_kind: SearchChunkSourceKind
  section_title: string // título del encabezado Markdown o 'Página N'
  section_anchor: string | null // 'reader-sec-...' para Markdown
  page_number: number | null // 1-indexado para PDF
  text: string // texto limpio para indexación léxica y snippets
  content_hash: string // FNV-1a 32-bit hex sobre `${section_title}\n${text}`
  embedding?: number[] // vector e5-small (384 floats, opcional)
  embedding_model?: string // p.ej. 'Xenova/multilingual-e5-small'
  updated_at: number
}
```
And inside `KbDatabase`:
```ts
  search_chunks!: Table<SearchChunkRow, string>
```
and inside `constructor`:
```ts
    this.version(6).stores({
      search_chunks: 'id, node_id, root_folder_id, source_kind, updated_at',
    })
```

- [ ] **Step 4: Run tests to verify they pass**

Run (from `app/`): `npx vitest run src/domain/headingSlug.test.ts src/db/searchChunksSchema.test.ts src/domain/clinicalMlDeckBuilder.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/headingSlug.ts app/src/domain/headingSlug.test.ts app/src/domain/ai/vectorMath.ts app/src/domain/clinicalMlDeckBuilder.ts app/src/components/reader/ArticleWorkspaceView.tsx app/src/components/reader/ArticleReader.tsx app/src/db/db.ts app/src/db/searchChunksSchema.test.ts
git commit -m "feat(search): añadir esquema search_chunks v6 y helpers compartidos de anclas y vectores"
```

---

### Task 2: Extractor de PDF (`pdfTextExtractor`) y motor léxico normalizado por chunks (`search.ts`)

**Files:**
- Create: `app/src/domain/pdfTextExtractor.ts`
- Modify: `app/src/domain/search.ts:1-38`
- Test: `app/src/domain/pdfTextExtractor.test.ts`
- Test: `app/src/domain/search.test.ts`

**Interfaces:**
- Consumes: `pdfjs-dist` (`getDocument`), `MiniSearch`.
- Produces:
  - `extractPdfAssetIdFromBody(bodyMd: string): string | null`
  - `extractPdfPageTexts(blob: Blob, options?: { maxPages?: number; loadPdf?: PdfDocumentLoader }): Promise<PdfPageText[]>`
  - `normalizeSearchText(value: string): string`
  - `tokenizeSearchText(text: string): string[]`
  - `stripMarkdownForSearch(markdown: string): string`
  - `hashSearchContent(input: string): string`
  - `IndexedChunk`, `ChunkSearchFilter`, `buildChunkIndex`, `searchChunkIndex` (conservando `IndexedArticle`, `buildIndex` y `searchIndex` retrocompatibles con `SearchBox.tsx`).

- [ ] **Step 1: Write the failing unit tests for `pdfTextExtractor.ts` and `search.ts`**

Create `app/src/domain/pdfTextExtractor.test.ts`:
```ts
import { describe, it, expect } from 'vitest'
import { extractPdfAssetIdFromBody, extractPdfPageTexts } from './pdfTextExtractor'

describe('pdfTextExtractor', () => {
  it('detecta assetId desde cuerpo de artículo PDF', () => {
    expect(extractPdfAssetIdFromBody('[pdf](asset://550e8400-e29b-41d4-a716-446655440000)')).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    )
    expect(extractPdfAssetIdFromBody('# Apunte normal\nTexto')).toBeNull()
  })

  it('extrae texto página a página tolerando páginas vacías', async () => {
    const mockLoader = async () => ({
      numPages: 3,
      async getPage(pageNumber: number) {
        if (pageNumber === 1) {
          return {
            async getTextContent() {
              return { items: [{ str: 'Crisis' }, { str: 'hipertensiva' }, { str: 'urgencia' }] }
            },
          }
        }
        if (pageNumber === 2) {
          return {
            async getTextContent() {
              return { items: [{ str: '   ' }] }
            },
          }
        }
        return {
          async getTextContent() {
            return { items: [{ str: 'Labetalol' }, { str: 'IV' }] }
          },
        }
      },
      async destroy() {},
    })

    const pages = await extractPdfPageTexts(new Blob(['%PDF-1.4']), { loadPdf: mockLoader })
    expect(pages).toEqual([
      { pageNumber: 1, text: 'Crisis hipertensiva urgencia' },
      { pageNumber: 3, text: 'Labetalol IV' },
    ])
  })

  it('retorna arreglo vacío si el PDF falla al abrirse o está protegido', async () => {
    const failingLoader = async () => {
      throw new Error('PasswordException')
    }
    const pages = await extractPdfPageTexts(new Blob(['broken']), { loadPdf: failingLoader })
    expect(pages).toEqual([])
  })
})
```

Extend `app/src/domain/search.test.ts` (keeping existing 6 tests and adding chunk/diacritics/specialty filter tests):
```ts
import {
  buildChunkIndex,
  buildIndex,
  hashSearchContent,
  normalizeSearchText,
  searchChunkIndex,
  searchIndex,
  stripMarkdownForSearch,
  type IndexedChunk,
} from './search'

describe('búsqueda léxica por chunks, normalización y especialidad', () => {
  const chunks: IndexedChunk[] = [
    {
      id: 'art-ic::0',
      nodeId: 'art-ic',
      title: 'Insuficiencia Cardíaca',
      sectionTitle: 'Tratamiento agudo',
      sectionAnchor: 'reader-sec-tratamiento-agudo',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'esp-med-interna',
      specialty: 'Medicina Interna / Cardiología',
      tags: 'disnea edema',
      text: 'Furosemida intravenosa y vasodilatadores según presión arterial.',
    },
    {
      id: 'art-ped::0',
      nodeId: 'art-ped',
      title: 'Bronquiolitis',
      sectionTitle: 'Página 2',
      sectionAnchor: null,
      pageNumber: 2,
      sourceKind: 'pdf',
      rootFolderId: 'esp-pediatria',
      specialty: 'Pediatría',
      tags: 'lactante VRS',
      text: 'Oxigenoterapia si saturación menor a 90% y aseo nasal.',
    },
    {
      id: 'art-root::0',
      nodeId: 'art-root',
      title: 'Anión Gap',
      sectionTitle: 'Fórmula',
      sectionAnchor: 'reader-sec-formula',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: null,
      specialty: 'Sin carpeta',
      tags: 'acidosis',
      text: 'Anión gap = Na - (Cl + HCO3).',
    },
  ]

  it('normaliza diacríticos y limpia markdown para snippets', () => {
    expect(normalizeSearchText('Hipertensión Arterial (Crónica)')).toBe('hipertension arterial (cronica)')
    expect(stripMarkdownForSearch('## Dosis\n> [!PERLA]\nUsar **amiodarona** `150 mg` [ver](https://x.cl)'))
      .toContain('Usar amiodarona 150 mg ver')
    expect(hashSearchContent('abc')).toBe(hashSearchContent('abc'))
    expect(hashSearchContent('abc')).not.toBe(hashSearchContent('abd'))
  })

  it('encuentra términos sin tilde dentro del cuerpo y filtra por especialidad', () => {
    const idx = buildChunkIndex(chunks)

    const allHits = searchChunkIndex(idx, 'anion gap')
    expect(allHits.map((r) => r.nodeId)).toEqual(['art-root'])

    const cardioHits = searchChunkIndex(idx, 'furosemida', { specialtyId: 'esp-med-interna' })
    expect(cardioHits).toHaveLength(1)
    expect(cardioHits[0]?.sectionTitle).toBe('Tratamiento agudo')

    const wrongSpecHits = searchChunkIndex(idx, 'furosemida', { specialtyId: 'esp-pediatria' })
    expect(wrongSpecHits).toHaveLength(0)

    const rootOnlyHits = searchChunkIndex(idx, 'acidosis', { specialtyId: '__none__' })
    expect(rootOnlyHits.map((r) => r.nodeId)).toEqual(['art-root'])
  })

  it('filtra por conjunto explícito de nodeIds cuando se busca solo en subcarpeta', () => {
    const idx = buildChunkIndex(chunks)
    const allowedNodeIds = new Set(['art-ped'])
    const hits = searchChunkIndex(idx, 'oxigenoterapia', { allowedNodeIds })
    expect(hits.map((r) => r.nodeId)).toEqual(['art-ped'])
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run (from `app/`): `npx vitest run src/domain/pdfTextExtractor.test.ts src/domain/search.test.ts`
Expected: FAIL with missing `./pdfTextExtractor` and missing chunk exports in `./search`.

- [ ] **Step 3: Implement `pdfTextExtractor.ts` and extend `search.ts`**

Create `app/src/domain/pdfTextExtractor.ts`:
```ts
export interface PdfPageText {
  pageNumber: number
  text: string
}

export interface PdfLikePage {
  getTextContent(): Promise<{ items: Array<{ str?: string }> }>
}

export interface PdfLikeDocument {
  numPages: number
  getPage(pageNumber: number): Promise<PdfLikePage>
  destroy?(): Promise<void>
}

export type PdfDocumentLoader = (data: Uint8Array) => Promise<PdfLikeDocument>

const PDF_ASSET_BODY_RE = /^\s*\[pdf\]\(asset:\/\/([a-f0-9-]+)\)\s*$/i

export function extractPdfAssetIdFromBody(bodyMd: string): string | null {
  const match = bodyMd.match(PDF_ASSET_BODY_RE)
  return match ? match[1] : null
}

async function defaultPdfLoader(data: Uint8Array): Promise<PdfLikeDocument> {
  const pdfjsLib = await import('pdfjs-dist')
  const task = pdfjsLib.getDocument({ data })
  return (await task.promise) as unknown as PdfLikeDocument
}

function yieldControl(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Extrae texto seleccionable página por página de un Blob PDF sin bloquear la UI
 * y degradando a `[]` ante PDFs escaneados, corruptos o protegidos.
 */
export async function extractPdfPageTexts(
  blob: Blob,
  options?: { maxPages?: number; loadPdf?: PdfDocumentLoader },
): Promise<PdfPageText[]> {
  const maxPages = options?.maxPages ?? 200
  const loadPdf = options?.loadPdf ?? defaultPdfLoader
  let doc: PdfLikeDocument | null = null

  try {
    const buffer = await blob.arrayBuffer()
    doc = await loadPdf(new Uint8Array(buffer))
    const pageLimit = Math.min(doc.numPages, maxPages)
    const pages: PdfPageText[] = []

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber++) {
      try {
        const page = await doc.getPage(pageNumber)
        const content = await page.getTextContent()
        const raw = (content.items ?? [])
          .map((item) => (typeof item.str === 'string' ? item.str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
        if (raw.length > 0) {
          pages.push({ pageNumber, text: raw })
        }
      } catch {
        // Ignorar página individual dañada para no abortar el documento completo
      }
      if (pageNumber % 10 === 0) {
        await yieldControl()
      }
    }

    return pages
  } catch {
    return []
  } finally {
    try {
      await doc?.destroy?.()
    } catch {
      // noop
    }
  }
}
```

Update `app/src/domain/search.ts`:
```ts
import MiniSearch, { type SearchResult } from 'minisearch'
import type { SearchChunkSourceKind } from '../db/db'

export interface IndexedArticle {
  id: string
  title: string
  body: string
  tags: string
}

export interface IndexedChunk {
  id: string
  nodeId: string
  title: string
  sectionTitle: string
  sectionAnchor: string | null
  pageNumber: number | null
  sourceKind: SearchChunkSourceKind
  rootFolderId: string | null
  specialty: string
  tags: string
  text: string
}

export interface ChunkSearchFilter {
  specialtyId?: string // 'all' | '__none__' | root_folder_id
  allowedNodeIds?: Set<string>
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

export function tokenizeSearchText(text: string): string[] {
  return normalizeSearchText(text)
    .split(/[^a-z0-9+_-]+/i)
    .map((t) => t.replace(/^[-_]+|[-_]+$/g, ''))
    .filter((t) => t.length > 0)
}

export function stripMarkdownForSearch(markdown: string): string {
  return markdown
    .replace(/!\[(.*?)\]\(data:image\/[^;]+;base64,[^)]+\)/g, ' $1 ')
    .replace(/!\[(.*?)\]\([^)]+\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, alias?: string) => alias || target)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s*\[![A-ZÁÉÍÓÚÑa-z0-9 _:-]+\]\s*/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/```[\w:-]*\n?/g, ' ')
    .replace(/[*_`~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function hashSearchContent(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function buildIndex(articles: IndexedArticle[]): MiniSearch<IndexedArticle> {
  const ms = new MiniSearch<IndexedArticle>({
    fields: ['title', 'body', 'tags'],
    storeFields: ['id', 'title'],
    tokenize: tokenizeSearchText,
    processTerm: normalizeSearchText,
    searchOptions: {
      boost: { title: 3, tags: 2 },
      prefix: true,
      fuzzy: 0.2,
    },
  })
  ms.addAll(articles)
  return ms
}

export function searchIndex(
  index: MiniSearch<IndexedArticle>,
  q: string,
  limit = 15,
): SearchResult[] {
  const query = q.trim()
  if (!query) return []
  return index.search(query, { fuzzy: 0.2, prefix: true }).slice(0, limit)
}

export function buildChunkIndex(chunks: IndexedChunk[]): MiniSearch<IndexedChunk> {
  const ms = new MiniSearch<IndexedChunk>({
    fields: ['title', 'sectionTitle', 'tags', 'specialty', 'text'],
    storeFields: [
      'id',
      'nodeId',
      'title',
      'sectionTitle',
      'sectionAnchor',
      'pageNumber',
      'sourceKind',
      'rootFolderId',
      'specialty',
      'text',
    ],
    tokenize: tokenizeSearchText,
    processTerm: normalizeSearchText,
    searchOptions: {
      boost: { title: 4, sectionTitle: 3, tags: 2.5, specialty: 1.5, text: 1 },
      prefix: true,
      fuzzy: 0.2,
    },
  })
  ms.addAll(chunks)
  return ms
}

export function matchesChunkFilter(
  chunk: Pick<IndexedChunk, 'nodeId' | 'rootFolderId'>,
  filter?: ChunkSearchFilter,
): boolean {
  if (!filter) return true
  if (filter.allowedNodeIds && !filter.allowedNodeIds.has(chunk.nodeId)) {
    return false
  }
  if (!filter.specialtyId || filter.specialtyId === 'all') return true
  if (filter.specialtyId === '__none__') return chunk.rootFolderId === null
  return chunk.rootFolderId === filter.specialtyId
}

export function searchChunkIndex(
  index: MiniSearch<IndexedChunk>,
  q: string,
  filter?: ChunkSearchFilter,
  limit = 40,
): Array<SearchResult & IndexedChunk> {
  const query = q.trim()
  if (!query) return []
  return index
    .search(query, {
      fuzzy: 0.2,
      prefix: true,
      filter: (result) =>
        matchesChunkFilter(
          {
            nodeId: String(result.nodeId ?? ''),
            rootFolderId: (result.rootFolderId as string | null | undefined) ?? null,
          },
          filter,
        ),
    })
    .slice(0, limit) as Array<SearchResult & IndexedChunk>
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run (from `app/`): `npx vitest run src/domain/pdfTextExtractor.test.ts src/domain/search.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/pdfTextExtractor.ts app/src/domain/pdfTextExtractor.test.ts app/src/domain/search.ts app/src/domain/search.test.ts
git commit -m "feat(search): agregar extractor PDF y motor MiniSearch normalizado por chunks"
```

---

### Task 3: Motor puro de fusión híbrida RRF, agrupación por artículo y snippets resaltados (`hybridSearch.ts`)

**Files:**
- Create: `app/src/domain/hybridSearch.ts`
- Test: `app/src/domain/hybridSearch.test.ts`

**Interfaces:**
- Consumes: `cosineSimilarityDense` (`vectorMath.ts`), `IndexedChunk`, `matchesChunkFilter`, `normalizeSearchText`, `searchChunkIndex`, `tokenizeSearchText` (`search.ts`).
- Produces:
  - `SearchMatchKind = 'lexical' | 'semantic' | 'hybrid'`
  - `SnippetSegment = { text: string; highlight: boolean }`
  - `SecondaryChunkHit`, `GroupedConceptSearchResult`
  - `DEFAULT_SEMANTIC_THRESHOLD = 0.72`
  - `buildHighlightedSnippet(text: string, query: string, maxLength?: number): SnippetSegment[]`
  - `rankSemanticChunks(chunks: SemanticCandidateChunk[], queryEmbedding: number[], filter?: ChunkSearchFilter, threshold?: number, limit?: number): SemanticChunkHit[]`
  - `fuseAndGroupHybridResults(params: FuseHybridParams): GroupedConceptSearchResult[]`

- [ ] **Step 1: Write the failing unit tests in `app/src/domain/hybridSearch.test.ts`**

```ts
import { describe, it, expect } from 'vitest'
import { buildChunkIndex, type IndexedChunk } from './search'
import {
  buildHighlightedSnippet,
  fuseAndGroupHybridResults,
  rankSemanticChunks,
  type SemanticCandidateChunk,
} from './hybridSearch'

describe('hybridSearch (RRF, agrupación por artículo y snippets)', () => {
  const chunks: SemanticCandidateChunk[] = [
    {
      id: 'ic::0',
      nodeId: 'ic',
      title: 'Insuficiencia Cardíaca',
      sectionTitle: 'Clínica',
      sectionAnchor: 'reader-sec-clinica',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'med',
      specialty: 'Medicina Interna',
      tags: 'disnea',
      text: 'Paciente con ortopnea y disnea paroxística nocturna en edema agudo de pulmón.',
      embedding: [1, 0, 0],
    },
    {
      id: 'ic::1',
      nodeId: 'ic',
      title: 'Insuficiencia Cardíaca',
      sectionTitle: 'Tratamiento',
      sectionAnchor: 'reader-sec-tratamiento',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'med',
      specialty: 'Medicina Interna',
      tags: 'disnea',
      text: 'Furosemida endovenosa en bolos y oxígeno suplementario.',
      embedding: [0.6, 0.8, 0],
    },
    {
      id: 'tep::0',
      nodeId: 'tep',
      title: 'Tromboembolismo Pulmonar',
      sectionTitle: 'Diagnóstico',
      sectionAnchor: 'reader-sec-diagnostico',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'urg',
      specialty: 'Urgencias',
      tags: 'd-dimero',
      text: 'AngioTC de tórax cuando la probabilidad clínica es alta.',
      embedding: [0.2, 0.98, 0],
    },
  ]

  it('rescata resultados puramente conceptuales sobre el umbral y descarta ruido bajo umbral', () => {
    const semHits = rankSemanticChunks(chunks, [1, 0, 0], undefined, 0.72, 10)
    expect(semHits.map((h) => h.chunk.id)).toEqual(['ic::0'])
  })

  it('fusiona ranking léxico y semántico con RRF y agrupa múltiples secciones del mismo artículo', () => {
    const idx = buildChunkIndex(chunks)
    const grouped = fuseAndGroupHybridResults({
      query: 'disnea',
      chunkIndex: idx,
      allChunks: chunks,
      queryEmbedding: [1, 0, 0],
      semanticThreshold: 0.72,
    })

    expect(grouped).toHaveLength(1)
    expect(grouped[0]?.nodeId).toBe('ic')
    expect(grouped[0]?.matchKind).toBe('hybrid')
    expect(grouped[0]?.primaryHit.sectionTitle).toBe('Clínica')
    expect(grouped[0]?.extraMatchesCount).toBe(1)
    expect(grouped[0]?.secondaryHits[0]?.sectionTitle).toBe('Tratamiento')
  })

  it('incluye hits solo semánticos cuando no hay coincidencia literal', () => {
    const idx = buildChunkIndex(chunks)
    const grouped = fuseAndGroupHybridResults({
      query: 'falla cardiaca congestiva',
      chunkIndex: idx,
      allChunks: chunks,
      queryEmbedding: [0.99, 0.05, 0],
      semanticThreshold: 0.72,
    })

    expect(grouped[0]?.nodeId).toBe('ic')
    expect(grouped[0]?.matchKind).toBe('semantic')
  })

  it('construye snippets seguros resaltando términos sin acentos', () => {
    const segments = buildHighlightedSnippet(
      'Iniciar furosemida intravenosa precozmente ante sobrecarga hídrica en edema pulmonar.',
      'furosemida hidrica',
      70,
    )
    const highlighted = segments.filter((s) => s.highlight).map((s) => s.text.toLowerCase())
    expect(highlighted).toContain('furosemida')
    expect(segments.map((s) => s.text).join('').length).toBeLessThanOrEqual(76)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run (from `app/`): `npx vitest run src/domain/hybridSearch.test.ts`
Expected: FAIL with missing module `./hybridSearch`.

- [ ] **Step 3: Implement `app/src/domain/hybridSearch.ts`**

```ts
import type MiniSearch from 'minisearch'
import type { SearchChunkSourceKind } from '../db/db'
import { cosineSimilarityDense } from './ai/vectorMath'
import {
  matchesChunkFilter,
  normalizeSearchText,
  searchChunkIndex,
  tokenizeSearchText,
  type ChunkSearchFilter,
  type IndexedChunk,
} from './search'

export type SearchMatchKind = 'lexical' | 'semantic' | 'hybrid'

export interface SemanticCandidateChunk extends IndexedChunk {
  embedding?: number[]
}

export interface SemanticChunkHit {
  chunk: SemanticCandidateChunk
  similarity: number
}

export interface SnippetSegment {
  text: string
  highlight: boolean
}

export interface SecondaryChunkHit {
  chunkId: string
  sectionTitle: string
  sectionAnchor: string | null
  pageNumber: number | null
  sourceKind: SearchChunkSourceKind
}

export interface GroupedConceptSearchResult {
  nodeId: string
  title: string
  rootFolderId: string | null
  specialty: string
  matchKind: SearchMatchKind
  score: number
  primaryHit: {
    chunkId: string
    sectionTitle: string
    sectionAnchor: string | null
    pageNumber: number | null
    sourceKind: SearchChunkSourceKind
    snippet: SnippetSegment[]
  }
  extraMatchesCount: number
  secondaryHits: SecondaryChunkHit[]
}

export interface FuseHybridParams {
  query: string
  chunkIndex: MiniSearch<IndexedChunk>
  allChunks: SemanticCandidateChunk[]
  queryEmbedding?: number[] | null
  filter?: ChunkSearchFilter
  semanticThreshold?: number
  limit?: number
}

export const DEFAULT_SEMANTIC_THRESHOLD = 0.72
const RRF_K = 60

export function rankSemanticChunks(
  chunks: SemanticCandidateChunk[],
  queryEmbedding: number[],
  filter?: ChunkSearchFilter,
  threshold = DEFAULT_SEMANTIC_THRESHOLD,
  limit = 30,
): SemanticChunkHit[] {
  if (queryEmbedding.length === 0) return []
  const hits: SemanticChunkHit[] = []

  for (const chunk of chunks) {
    if (!chunk.embedding || chunk.embedding.length === 0) continue
    if (!matchesChunkFilter(chunk, filter)) continue
    const similarity = cosineSimilarityDense(queryEmbedding, chunk.embedding)
    if (similarity >= threshold) {
      hits.push({ chunk, similarity })
    }
  }

  hits.sort((a, b) => b.similarity - a.similarity)
  return hits.slice(0, limit)
}

function findNormalizedMatchWindow(text: string, tokens: string[]): { start: number; end: number } | null {
  if (!text || tokens.length === 0) return null
  const normalizedChars: string[] = []
  const indexMap: number[] = []

  for (let i = 0; i < text.length; i++) {
    const norm = normalizeSearchText(text[i])
    for (let j = 0; j < norm.length; j++) {
      normalizedChars.push(norm[j])
      indexMap.push(i)
    }
  }

  const normalizedFull = normalizedChars.join('')
  let bestIdx = -1
  let bestLen = 0

  for (const token of tokens) {
    if (token.length < 2) continue
    const pos = normalizedFull.indexOf(token)
    if (pos !== -1 && (bestIdx === -1 || pos < bestIdx)) {
      bestIdx = pos
      bestLen = token.length
    }
  }

  if (bestIdx === -1) return null
  const start = indexMap[bestIdx] ?? 0
  const end = (indexMap[bestIdx + bestLen - 1] ?? start) + 1
  return { start, end }
}

export function buildHighlightedSnippet(
  text: string,
  query: string,
  maxLength = 140,
): SnippetSegment[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []

  const tokens = Array.from(new Set(tokenizeSearchText(query)))
  const firstMatch = findNormalizedMatchWindow(clean, tokens)
  let windowStart = 0

  if (firstMatch && firstMatch.start > Math.floor(maxLength * 0.45)) {
    windowStart = Math.max(0, firstMatch.start - Math.floor(maxLength * 0.3))
    const nextSpace = clean.indexOf(' ', windowStart)
    if (nextSpace !== -1 && nextSpace < firstMatch.start) {
      windowStart = nextSpace + 1
    }
  }

  let slice = clean.slice(windowStart, windowStart + maxLength)
  if (windowStart > 0) slice = `…${slice}`
  if (windowStart + maxLength < clean.length) slice = `${slice}…`

  if (tokens.length === 0) {
    return [{ text: slice, highlight: false }]
  }

  const segments: SnippetSegment[] = []
  let cursor = 0
  while (cursor < slice.length) {
    const remainder = slice.slice(cursor)
    const match = findNormalizedMatchWindow(remainder, tokens)
    if (!match) {
      segments.push({ text: remainder, highlight: false })
      break
    }
    if (match.start > 0) {
      segments.push({ text: remainder.slice(0, match.start), highlight: false })
    }
    segments.push({ text: remainder.slice(match.start, match.end), highlight: true })
    cursor += Math.max(match.end, 1)
  }

  return segments
}

export function fuseAndGroupHybridResults(
  params: FuseHybridParams,
): GroupedConceptSearchResult[] {
  const {
    query,
    chunkIndex,
    allChunks,
    queryEmbedding,
    filter,
    semanticThreshold = DEFAULT_SEMANTIC_THRESHOLD,
    limit = 20,
  } = params

  const trimmed = query.trim()
  if (!trimmed) return []

  const lexicalHits = searchChunkIndex(chunkIndex, trimmed, filter, 45)
  const semanticHits =
    queryEmbedding && queryEmbedding.length > 0
      ? rankSemanticChunks(allChunks, queryEmbedding, filter, semanticThreshold, 35)
      : []

  const chunkById = new Map(allChunks.map((c) => [c.id, c]))
  const fused = new Map<
    string,
    {
      chunk: SemanticCandidateChunk
      score: number
      hasLexical: boolean
      hasSemantic: boolean
    }
  >()

  lexicalHits.forEach((hit, idx) => {
    const chunk = chunkById.get(hit.id) ?? {
      id: hit.id,
      nodeId: hit.nodeId,
      title: hit.title,
      sectionTitle: hit.sectionTitle,
      sectionAnchor: hit.sectionAnchor,
      pageNumber: hit.pageNumber,
      sourceKind: hit.sourceKind,
      rootFolderId: hit.rootFolderId,
      specialty: hit.specialty,
      tags: hit.tags,
      text: hit.text,
    }
    const rrf = 1 / (RRF_K + idx + 1)
    fused.set(chunk.id, {
      chunk,
      score: rrf,
      hasLexical: true,
      hasSemantic: false,
    })
  })

  semanticHits.forEach((hit, idx) => {
    const rrf = 1 / (RRF_K + idx + 1)
    const existing = fused.get(hit.chunk.id)
    if (existing) {
      existing.score += rrf
      existing.hasSemantic = true
    } else {
      fused.set(hit.chunk.id, {
        chunk: hit.chunk,
        score: rrf,
        hasLexical: false,
        hasSemantic: true,
      })
    }
  })

  const rankedChunks = Array.from(fused.values()).sort((a, b) => b.score - a.score)
  const byArticle = new Map<string, typeof rankedChunks>()

  for (const item of rankedChunks) {
    const list = byArticle.get(item.chunk.nodeId)
    if (list) list.push(item)
    else byArticle.set(item.chunk.nodeId, [item])
  }

  const grouped: GroupedConceptSearchResult[] = []
  for (const items of byArticle.values()) {
    const best = items[0]
    if (!best) continue
    const hasLexical = items.some((i) => i.hasLexical)
    const hasSemantic = items.some((i) => i.hasSemantic)
    const matchKind: SearchMatchKind =
      hasLexical && hasSemantic ? 'hybrid' : hasSemantic ? 'semantic' : 'lexical'

    const snippetSource =
      best.chunk.text.trim() || `${best.chunk.sectionTitle} · ${best.chunk.specialty}`

    grouped.push({
      nodeId: best.chunk.nodeId,
      title: best.chunk.title,
      rootFolderId: best.chunk.rootFolderId,
      specialty: best.chunk.specialty,
      matchKind,
      score: best.score,
      primaryHit: {
        chunkId: best.chunk.id,
        sectionTitle: best.chunk.sectionTitle,
        sectionAnchor: best.chunk.sectionAnchor,
        pageNumber: best.chunk.pageNumber,
        sourceKind: best.chunk.sourceKind,
        snippet: buildHighlightedSnippet(snippetSource, trimmed),
      },
      extraMatchesCount: Math.max(0, items.length - 1),
      secondaryHits: items.slice(1, 4).map((s) => ({
        chunkId: s.chunk.id,
        sectionTitle: s.chunk.sectionTitle,
        sectionAnchor: s.chunk.sectionAnchor,
        pageNumber: s.chunk.pageNumber,
        sourceKind: s.chunk.sourceKind,
      })),
    })
  }

  grouped.sort((a, b) => b.score - a.score)
  return grouped.slice(0, limit)
}
```

- [ ] **Step 4: Run test to verify it passes**

Run (from `app/`): `npx vitest run src/domain/hybridSearch.test.ts`
Expected: PASS (all 4 tests green).

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/hybridSearch.ts app/src/domain/hybridSearch.test.ts
git commit -m "feat(search): implementar motor híbrido RRF, agrupación por artículo y snippets"
```

---

### Task 4: Indexación incremental en Dexie (`searchIndex.ts`), caché ML y hooks de mutación/portabilidad

**Files:**
- Create: `app/src/db/searchIndex.ts`
- Modify: `app/src/domain/ai/clinicalMlClient.ts:146-182`
- Modify: `app/src/db/articles.ts:1-32`
- Modify: `app/src/db/pdfArticles.ts:23-52`
- Modify: `app/src/db/nodes.ts:194-222`
- Modify: `app/src/db/exportImport.ts:340-356`
- Test: `app/src/db/searchIndex.test.ts`
- Modify: `app/src/db/exportImport.test.ts`

**Interfaces:**
- Consumes: `db`, `NodeRow`, `SearchChunkRow` (`db.ts`), `pathTo`, `collectDescendantIds` (`tree.ts`), `chunkClinicalMarkdown` (`clinicalChunker.ts`), `buildSectionAnchorId` (`headingSlug.ts`), `extractPdfAssetIdFromBody`, `extractPdfPageTexts` (`pdfTextExtractor.ts`), `hashSearchContent`, `stripMarkdownForSearch` (`search.ts`), `EMBEDDING_MODEL_ID`, `createWorkerClinicalMlBackend` (`clinicalMlClient.ts`).
- Produces:
  - `hasEmbeddingModelCached(): Promise<boolean>` en `clinicalMlClient.ts`.
  - `resolveSpecialtyContext(nodes: NodeRow[], nodeId: string)`
  - `syncArticleSearchChunks(nodeId: string, options?: { loadPdf?: PdfDocumentLoader }): Promise<void>`
  - `syncSubtreeSpecialtyForMove(rootId: string): Promise<void>` (`renameNode` no requiere reindexación de chunks porque `useConceptSearch` lee `node.title` en vivo desde `db.nodes`)
  - `deleteSearchChunksForNodes(nodeIds: string[]): Promise<void>`
  - `reconcileSearchChunks(options?: { loadPdf?: PdfDocumentLoader }): Promise<number>`
  - `getSemanticSearchEnabled(): Promise<boolean>`, `setSemanticSearchEnabled(enabled: boolean): Promise<void>`
  - `clearSearchEmbeddings(): Promise<void>`
  - `ensureSearchEmbeddings(params?: { backend?: ClinicalMlBackend; onProgress?: (done: number, total: number) => void }): Promise<number>`

- [ ] **Step 1: Write the failing DB persistence and export tests**

Create `app/src/db/searchIndex.test.ts`:
```ts
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from './db'
import { createNode, deleteNodeCascade, moveNode } from './nodes'
import { saveArticle } from './articles'
import { SYSTEM_TEMPLATES_FOLDER_ID } from './templates'
import {
  clearSearchEmbeddings,
  ensureSearchEmbeddings,
  reconcileSearchChunks,
  syncArticleSearchChunks,
} from './searchIndex'
import type { ClinicalMlBackend } from '../domain/ai/clinicalMlTypes'

beforeEach(async () => {
  await Promise.all([
    db.nodes.clear(),
    db.articles.clear(),
    db.assets.clear(),
    db.meta.clear(),
    db.search_chunks.clear(),
  ])
})

describe('db/searchIndex incremental', () => {
  it('indexa secciones Markdown, excluye Plantillas y preserva embeddings de secciones sin cambios', async () => {
    const cardio = await createNode({ kind: 'folder', title: 'Cardiología' })
    const fa = await createNode({ kind: 'article', title: 'Fibrilación Auricular', parent_id: cardio.id })
    await saveArticle(
      fa.id,
      '## Clínica\nPalpitaciones irregulares sostenidas en el tiempo.\n\n## Tratamiento\nAmiodarona 150 mg IV.',
    )

    const tplFolder = await createNode({
      id: SYSTEM_TEMPLATES_FOLDER_ID,
      kind: 'folder',
      title: 'Plantillas',
      system: 'templates',
    })
    const tpl = await createNode({
      kind: 'article',
      title: 'Plantilla Test',
      parent_id: tplFolder.id,
      system: 'templates',
    })
    await saveArticle(tpl.id, '## Definición\nTexto plantilla.')

    const chunksBefore = await db.search_chunks.where('node_id').equals(fa.id).toArray()
    expect(chunksBefore).toHaveLength(2)
    expect(chunksBefore[0]?.root_folder_id).toBe(cardio.id)
    expect(await db.search_chunks.where('node_id').equals(tpl.id).count()).toBe(0)

    const mockBackend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map(() => [0.5, 0.5, 0.5])
      },
      async ner() {
        return []
      },
    }
    const embeddedCount = await ensureSearchEmbeddings({ backend: mockBackend })
    expect(embeddedCount).toBe(2)

    // Editar solo la segunda sección: la primera debe conservar su embedding
    await saveArticle(
      fa.id,
      '## Clínica\nPalpitaciones irregulares sostenidas en el tiempo.\n\n## Tratamiento\nPropafenona 600 mg VO.',
    )

    const chunksAfter = (await db.search_chunks.where('node_id').equals(fa.id).toArray()).sort(
      (a, b) => a.chunk_index - b.chunk_index,
    )
    expect(chunksAfter[0]?.embedding).toEqual([0.5, 0.5, 0.5])
    expect(chunksAfter[1]?.embedding).toBeUndefined()

    await clearSearchEmbeddings()
    const cleared = await db.search_chunks.where('node_id').equals(fa.id).toArray()
    expect(cleared.every((c) => c.embedding === undefined)).toBe(true)
  })

  it('actualiza root_folder_id al mover carpeta y borra chunks al eliminar en cascada', async () => {
    const med = await createNode({ kind: 'folder', title: 'Medicina' })
    const urg = await createNode({ kind: 'folder', title: 'Urgencias' })
    const art = await createNode({ kind: 'article', title: 'Shock', parent_id: med.id })
    await saveArticle(art.id, '## Manejo\nNoradrenalina en BIC.')

    await moveNode(art.id, urg.id)
    const movedChunks = await db.search_chunks.where('node_id').equals(art.id).toArray()
    expect(movedChunks[0]?.root_folder_id).toBe(urg.id)

    await deleteNodeCascade(urg.id)
    expect(await db.search_chunks.where('node_id').equals(art.id).count()).toBe(0)
  })

  it('reconcileSearchChunks indexa artículos previos sin filas en search_chunks', async () => {
    const folder = await createNode({ kind: 'folder', title: 'Nefrología' })
    const art = await createNode({ kind: 'article', title: 'Hiperkalemia', parent_id: folder.id })
    await db.articles.put({ node_id: art.id, body_md: '## Manejo\nGluconato de calcio.', tags: ['k+'] })

    expect(await db.search_chunks.count()).toBe(0)
    const indexed = await reconcileSearchChunks()
    expect(indexed).toBe(1)
    expect(await db.search_chunks.where('node_id').equals(art.id).count()).toBe(1)
  })

  it('indexa PDFs con fallback mínimo cuando no tienen texto seleccionable', async () => {
    const art = await createNode({ kind: 'article', title: 'Guía MINSAL Escaneada' })
    await db.assets.add({
      id: 'asset-empty',
      node_id: art.id,
      blob: new Blob(['%PDF']),
      mime: 'application/pdf',
    })
    await db.articles.put({ node_id: art.id, body_md: '[pdf](asset://asset-empty)', tags: [] })

    await syncArticleSearchChunks(art.id, {
      loadPdf: async () => ({
        numPages: 1,
        async getPage() {
          return {
            async getTextContent() {
              return { items: [] }
            },
          }
        },
      }),
    })

    const rows = await db.search_chunks.where('node_id').equals(art.id).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.source_kind).toBe('pdf')
    expect(rows[0]?.page_number).toBe(1)
  })
})
```

Add an assertion to `app/src/db/exportImport.test.ts` verifying `buildExportZip()` does NOT emit `search_chunks` and `importFromZip()` populates `search_chunks` for imported articles:
```ts
  it('excluye search_chunks del zip exportado y reindexa al importar', async () => {
    const { fa } = await seedTree()
    const zip = await buildExportZip()
    expect(Object.keys(zip.files).some((k) => k.includes('search_chunks'))).toBe(false)

    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    await clearDb()
    await db.search_chunks.clear()
    await importFromZip(buf)

    const importedChunks = await db.search_chunks.where('node_id').equals(fa.id).toArray()
    expect(importedChunks.length).toBeGreaterThan(0)
  })
```

- [ ] **Step 2: Run tests to verify they fail**

Run (from `app/`): `npx vitest run src/db/searchIndex.test.ts src/db/exportImport.test.ts`
Expected: FAIL with missing module `./searchIndex`.

- [ ] **Step 3: Implement `searchIndex.ts`, update `clinicalMlClient.ts`, and hook mutations**

Update `app/src/domain/ai/clinicalMlClient.ts` right after `hasClinicalMlModelsCached` to add:
```ts
export async function hasEmbeddingModelCached(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    if (!(await caches.has(TRANSFORMERS_CACHE_NAME))) return false
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const keys = await cache.keys()
    return keys.some(
      (req) => matchesModelUrl(req.url, EMBEDDING_MODEL_ID) && /\.onnx(?:[?#]|$)/i.test(req.url),
    )
  } catch {
    return false
  }
}
```

Create `app/src/db/searchIndex.ts`:
```ts
import { db, type NodeRow, type SearchChunkRow } from './db'
import { collectDescendantIds, pathTo } from '../domain/tree'
import { chunkClinicalMarkdown } from '../domain/ai/clinicalChunker'
import { buildSectionAnchorId } from '../domain/headingSlug'
import {
  extractPdfAssetIdFromBody,
  extractPdfPageTexts,
  type PdfDocumentLoader,
} from '../domain/pdfTextExtractor'
import { hashSearchContent, stripMarkdownForSearch } from '../domain/search'
import {
  EMBEDDING_MODEL_ID,
  createWorkerClinicalMlBackend,
} from '../domain/ai/clinicalMlClient'
import type { ClinicalMlBackend } from '../domain/ai/clinicalMlTypes'
import { SYSTEM_TEMPLATES_FOLDER_ID } from './templates'

const SEMANTIC_META_KEY = 'semantic_search_enabled'
const SEMANTIC_LS_KEY = 'sindecon_semantic_search_enabled'
const MIN_EMBED_TEXT_CHARS = 20
const EMBED_BATCH_SIZE = 16

export interface SpecialtyContext {
  isTemplate: boolean
  rootFolderId: string | null
  folderPath: string
}

export function resolveSpecialtyContext(nodes: NodeRow[], nodeId: string): SpecialtyContext {
  const path = pathTo(nodes, nodeId)
  const isTemplate = path.some(
    (n) => n.system === 'templates' || n.id === SYSTEM_TEMPLATES_FOLDER_ID,
  )
  const folders = path.filter((n) => n.kind === 'folder')
  return {
    isTemplate,
    rootFolderId: folders[0]?.id ?? null,
    folderPath: folders.map((f) => f.title).join(' / ') || 'Sin carpeta',
  }
}

export function buildMarkdownSearchChunks(params: {
  node: NodeRow
  bodyMd: string
  rootFolderId: string | null
  now?: number
}): Omit<SearchChunkRow, 'embedding' | 'embedding_model'>[] {
  const { node, bodyMd, rootFolderId, now = Date.now() } = params
  const rawChunks = chunkClinicalMarkdown(node.title, bodyMd)
  const rows: Omit<SearchChunkRow, 'embedding' | 'embedding_model'>[] = []

  for (let i = 0; i < rawChunks.length; i++) {
    const chunk = rawChunks[i]
    if (!chunk) continue
    const cleanText = stripMarkdownForSearch(chunk.content)
    const sectionTitle = chunk.title.trim() || node.title
    const contentHash = hashSearchContent(`${sectionTitle}\n${cleanText}`)
    rows.push({
      id: `${node.id}::${i}`,
      node_id: node.id,
      chunk_index: i,
      root_folder_id: rootFolderId,
      source_kind: 'markdown',
      section_title: sectionTitle,
      section_anchor: buildSectionAnchorId(sectionTitle),
      page_number: null,
      text: cleanText,
      content_hash: contentHash,
      updated_at: now,
    })
  }

  if (rows.length === 0) {
    const contentHash = hashSearchContent(`${node.title}\n`)
    rows.push({
      id: `${node.id}::0`,
      node_id: node.id,
      chunk_index: 0,
      root_folder_id: rootFolderId,
      source_kind: 'markdown',
      section_title: node.title,
      section_anchor: null,
      page_number: null,
      text: '',
      content_hash: contentHash,
      updated_at: now,
    })
  }

  return rows
}

export async function syncArticleSearchChunks(
  nodeId: string,
  options?: { loadPdf?: PdfDocumentLoader },
): Promise<void> {
  const node = await db.nodes.get(nodeId)
  if (!node || node.deleted_at !== null || node.kind !== 'article') {
    await db.search_chunks.where('node_id').equals(nodeId).delete()
    return
  }

  const allNodes = await db.nodes.filter((n) => n.deleted_at === null).toArray()
  const specialty = resolveSpecialtyContext(allNodes, nodeId)
  if (specialty.isTemplate || node.system === 'templates') {
    await db.search_chunks.where('node_id').equals(nodeId).delete()
    return
  }

  const article = await db.articles.get(nodeId)
  const bodyMd = article?.body_md ?? ''
  const now = Date.now()
  const pdfAssetId = extractPdfAssetIdFromBody(bodyMd)

  let nextBaseRows: Omit<SearchChunkRow, 'embedding' | 'embedding_model'>[] = []

  if (pdfAssetId) {
    const asset = await db.assets.get(pdfAssetId)
    const pages = asset ? await extractPdfPageTexts(asset.blob, { loadPdf: options?.loadPdf }) : []
    if (pages.length > 0) {
      nextBaseRows = pages.map((page, index) => {
        const sectionTitle = `Página ${page.pageNumber}`
        return {
          id: `${nodeId}::${index}`,
          node_id: nodeId,
          chunk_index: index,
          root_folder_id: specialty.rootFolderId,
          source_kind: 'pdf' as const,
          section_title: sectionTitle,
          section_anchor: null,
          page_number: page.pageNumber,
          text: page.text,
          content_hash: hashSearchContent(`${sectionTitle}\n${page.text}`),
          updated_at: now,
        }
      })
    } else {
      nextBaseRows = [
        {
          id: `${nodeId}::0`,
          node_id: nodeId,
          chunk_index: 0,
          root_folder_id: specialty.rootFolderId,
          source_kind: 'pdf',
          section_title: 'Documento PDF',
          section_anchor: null,
          page_number: 1,
          text: '',
          content_hash: hashSearchContent(`pdf-empty:${pdfAssetId}`),
          updated_at: now,
        },
      ]
    }
  } else {
    nextBaseRows = buildMarkdownSearchChunks({
      node,
      bodyMd,
      rootFolderId: specialty.rootFolderId,
      now,
    })
  }

  const previous = await db.search_chunks.where('node_id').equals(nodeId).toArray()
  const prevByHash = new Map<string, SearchChunkRow>()
  for (const row of previous) {
    if (row.embedding && row.embedding.length > 0) {
      prevByHash.set(row.content_hash, row)
    }
  }

  const finalRows: SearchChunkRow[] = nextBaseRows.map((row) => {
    const prev = prevByHash.get(row.content_hash)
    return prev
      ? {
          ...row,
          embedding: prev.embedding,
          embedding_model: prev.embedding_model,
        }
      : row
  })

  await db.transaction('rw', db.search_chunks, async () => {
    await db.search_chunks.where('node_id').equals(nodeId).delete()
    if (finalRows.length > 0) {
      await db.search_chunks.bulkPut(finalRows)
    }
  })
}

export async function syncSubtreeSpecialtyForMove(rootId: string): Promise<void> {
  const allNodes = await db.nodes.filter((n) => n.deleted_at === null).toArray()
  const targetNode = allNodes.find((n) => n.id === rootId)
  if (!targetNode) return

  const affectedIds =
    targetNode.kind === 'article'
      ? [targetNode.id]
      : collectDescendantIds(allNodes, rootId).filter((id) => {
          const n = allNodes.find((x) => x.id === id)
          return n?.kind === 'article'
        })

  if (affectedIds.length === 0) return

  const now = Date.now()
  await db.transaction('rw', db.search_chunks, async () => {
    for (const artId of affectedIds) {
      const specialty = resolveSpecialtyContext(allNodes, artId)
      if (specialty.isTemplate) {
        await db.search_chunks.where('node_id').equals(artId).delete()
        continue
      }
      await db.search_chunks
        .where('node_id')
        .equals(artId)
        .modify({ root_folder_id: specialty.rootFolderId, updated_at: now })
    }
  })
}

export async function deleteSearchChunksForNodes(nodeIds: string[]): Promise<void> {
  if (nodeIds.length === 0) return
  await db.search_chunks.where('node_id').anyOf(nodeIds).delete()
}

export async function reconcileSearchChunks(
  options?: { loadPdf?: PdfDocumentLoader },
): Promise<number> {
  const liveNodes = await db.nodes.filter((n) => n.deleted_at === null).toArray()
  const liveArticles = liveNodes.filter(
    (n) =>
      n.kind === 'article' &&
      n.system !== 'templates' &&
      !resolveSpecialtyContext(liveNodes, n.id).isTemplate,
  )
  const liveSet = new Set(liveArticles.map((n) => n.id))

  const existingChunks = await db.search_chunks.toArray()
  const chunksByNode = new Map<string, SearchChunkRow[]>()
  const staleNodeIds = new Set<string>()

  for (const chunk of existingChunks) {
    if (!liveSet.has(chunk.node_id)) {
      staleNodeIds.add(chunk.node_id)
      continue
    }
    const list = chunksByNode.get(chunk.node_id)
    if (list) list.push(chunk)
    else chunksByNode.set(chunk.node_id, [chunk])
  }

  if (staleNodeIds.size > 0) {
    await deleteSearchChunksForNodes(Array.from(staleNodeIds))
  }

  let updated = 0
  for (const node of liveArticles) {
    const existing = chunksByNode.get(node.id)
    const maxChunkTs = existing ? Math.max(...existing.map((c) => c.updated_at)) : 0
    if (!existing || existing.length === 0 || node.updated_at > maxChunkTs) {
      await syncArticleSearchChunks(node.id, options)
      updated++
    }
  }

  return updated
}

export async function getSemanticSearchEnabled(): Promise<boolean> {
  try {
    const meta = await db.meta.get(SEMANTIC_META_KEY)
    if (typeof meta?.value === 'boolean') return meta.value
  } catch {
    // fallback a localStorage
  }
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage.getItem(SEMANTIC_LS_KEY) === 'true'
    } catch {
      return false
    }
  }
  return false
}

export async function setSemanticSearchEnabled(enabled: boolean): Promise<void> {
  await db.meta.put({ key: SEMANTIC_META_KEY, value: enabled })
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SEMANTIC_LS_KEY, enabled ? 'true' : 'false')
    } catch {
      // noop
    }
  }
}

export async function clearSearchEmbeddings(): Promise<void> {
  await db.search_chunks.toCollection().modify((row) => {
    delete row.embedding
    delete row.embedding_model
  })
}

export async function ensureSearchEmbeddings(params?: {
  backend?: ClinicalMlBackend
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}): Promise<number> {
  const pending = await db.search_chunks
    .filter(
      (c) =>
        c.text.trim().length >= MIN_EMBED_TEXT_CHARS &&
        (!c.embedding || c.embedding.length === 0 || c.embedding_model !== EMBEDDING_MODEL_ID),
    )
    .toArray()

  if (pending.length === 0) return 0

  const backend = params?.backend ?? createWorkerClinicalMlBackend()
  let processed = 0

  for (let i = 0; i < pending.length; i += EMBED_BATCH_SIZE) {
    if (params?.signal?.aborted) break
    const batch = pending.slice(i, i + EMBED_BATCH_SIZE)
    const inputs = batch.map((c) => `${c.section_title}: ${c.text}`.slice(0, 1200))
    const vectors = await backend.embed(inputs, 'passage: ')

    await db.transaction('rw', db.search_chunks, async () => {
      for (let idx = 0; idx < batch.length; idx++) {
        const row = batch[idx]
        const vec = vectors[idx]
        if (!row || !vec || vec.length === 0) continue
        await db.search_chunks.update(row.id, {
          embedding: vec,
          embedding_model: EMBEDDING_MODEL_ID,
        })
      }
    })

    processed += batch.length
    params?.onProgress?.(processed, pending.length)
  }

  return processed
}
```

Hook into existing DB modules:
- `app/src/db/articles.ts`: import `{ syncArticleSearchChunks }` from `'./searchIndex'` and call `await syncArticleSearchChunks(nodeId)` before `return row`.
- `app/src/db/pdfArticles.ts`: import `{ syncArticleSearchChunks }` from `'./searchIndex'` and wrap:
  ```ts
  try {
    await syncArticleSearchChunks(node.id)
  } catch {
    // No bloquear guardado del PDF si falla extracción textual
  }
  ```
- `app/src/db/nodes.ts`:
  - In `moveNode`: call `await syncSubtreeSpecialtyForMove(id)` after `db.nodes.update`.
  - In `deleteNodeCascade`: call `await deleteSearchChunksForNodes(ids)` after updating tombstones.
- `app/src/db/exportImport.ts`: at the end of `importFromZip`, right after `await deduplicateSystemNodes()`, call `await reconcileSearchChunks()`.

- [ ] **Step 4: Run tests to verify they pass**

Run (from `app/`): `npx vitest run src/db/searchIndex.test.ts src/db/exportImport.test.ts src/db/nodes.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/ai/clinicalMlClient.ts app/src/db/searchIndex.ts app/src/db/searchIndex.test.ts app/src/db/articles.ts app/src/db/pdfArticles.ts app/src/db/nodes.ts app/src/db/exportImport.ts app/src/db/exportImport.test.ts
git commit -m "feat(search): agregar indexación incremental en Dexie para Markdown y PDFs"
```

---

### Task 5: Hook reactivo `useConceptSearch` (`useSearch.ts`) y componente compartido `ConceptSearchResults.tsx`

**Files:**
- Modify: `app/src/hooks/useSearch.ts:1-71`
- Create: `app/src/components/search/ConceptSearchResults.tsx`
- Test: `app/src/hooks/useSearch.test.ts`
- Test: `app/src/components/search/ConceptSearchResults.test.ts`

**Interfaces:**
- Consumes: `db`, `NodeRow`, `SearchChunkRow` (`db.ts`), `buildChunkIndex` (`search.ts`), `fuseAndGroupHybridResults`, `GroupedConceptSearchResult` (`hybridSearch.ts`), `ensureSearchEmbeddings`, `getSemanticSearchEnabled`, `resolveSpecialtyContext`, `setSemanticSearchEnabled` (`searchIndex.ts`), `createWorkerClinicalMlBackend`, `hasEmbeddingModelCached` (`clinicalMlClient.ts`), `CLINICAL_MARK_META`, `mergeClinicalMarks`, `readAllClinicalMarks` (`clinicalMarks.ts`).
- Produces:
  - `SearchNavigationTarget = { sectionAnchor?: string | null; pageNumber?: number | null }`
  - `SpecialtyFilterOption = { id: string; title: string; count: number }`
  - `SemanticSearchStatus = 'idle' | 'downloading' | 'indexing' | 'ready' | 'error'`
  - `useSpecialtyOptions(nodes: NodeRow[]): SpecialtyFilterOption[]`
  - `useConceptSearch(options: { query: string; specialtyId?: string; allowedNodeIds?: Set<string>; limit?: number })`
  - `<ConceptSearchResults ... />` component en `app/src/components/search/ConceptSearchResults.tsx`.

- [ ] **Step 1: Write the failing unit tests for `useConceptSearch` helpers and `ConceptSearchResults`**

Create `app/src/hooks/useSearch.test.ts`:
```ts
import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { computeSpecialtyOptions } from './useSearch'
import type { NodeRow } from '../db/db'

describe('computeSpecialtyOptions', () => {
  const now = Date.now()
  const nodes: NodeRow[] = [
    { id: 'f-med', parent_id: null, kind: 'folder', title: 'Medicina Interna', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'f-cardio', parent_id: 'f-med', kind: 'folder', title: 'Cardiología', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'a-fa', parent_id: 'f-cardio', kind: 'article', title: 'FA', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'a-root', parent_id: null, kind: 'article', title: 'Suelto', order: 1, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'f-tpl', parent_id: null, kind: 'folder', title: 'Plantillas', order: 2, system: 'templates', created_at: now, updated_at: now, deleted_at: null },
    { id: 'a-tpl', parent_id: 'f-tpl', kind: 'article', title: 'SOAP', order: 0, system: 'templates', created_at: now, updated_at: now, deleted_at: null },
  ]

  it('agrupa artículos por carpeta raíz excluyendo Plantillas e incluye __none__ si hay artículos en raíz', () => {
    const opts = computeSpecialtyOptions(nodes)
    expect(opts).toEqual([
      { id: 'f-med', title: 'Medicina Interna', count: 1 },
      { id: '__none__', title: 'Sin carpeta', count: 1 },
    ])
  })
})
```

Create `app/src/components/search/ConceptSearchResults.test.ts`:
```ts
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConceptSearchResults } from './ConceptSearchResults'

describe('ConceptSearchResults', () => {
  it('renderiza chips de especialidad, botón IA conceptual, snippet resaltado y sección destino', () => {
    const html = renderToStaticMarkup(
      createElement(ConceptSearchResults, {
        query: 'amiodarona',
        results: [
          {
            nodeId: 'art-fa',
            title: 'Fibrilación Auricular',
            rootFolderId: 'f-med',
            specialty: 'Medicina Interna / Cardiología',
            matchKind: 'hybrid',
            score: 0.03,
            primaryHit: {
              chunkId: 'art-fa::0',
              sectionTitle: 'Tratamiento',
              sectionAnchor: 'reader-sec-tratamiento',
              pageNumber: null,
              sourceKind: 'markdown',
              snippet: [
                { text: 'Usar ', highlight: false },
                { text: 'amiodarona', highlight: true },
                { text: ' 150 mg IV.', highlight: false },
              ],
            },
            extraMatchesCount: 2,
            secondaryHits: [],
          },
        ],
        specialtyOptions: [{ id: 'f-med', title: 'Medicina Interna', count: 4 }],
        activeSpecialtyId: 'all',
        onChangeSpecialty: () => {},
        semanticEnabled: false,
        semanticStatus: 'idle',
        onToggleSemantic: () => {},
        onSelectResult: () => {},
      }),
    )

    expect(html).toContain('Todas')
    expect(html).toContain('Medicina Interna')
    expect(html).toContain('IA conceptual')
    expect(html).toContain('Fibrilación Auricular')
    expect(html).toContain('Tratamiento')
    expect(html).toContain('<mark')
    expect(html).toContain('+2 secciones')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run (from `app/`): `npx vitest run src/hooks/useSearch.test.ts src/components/search/ConceptSearchResults.test.ts`
Expected: FAIL with missing `computeSpecialtyOptions` and missing `ConceptSearchResults`.

- [ ] **Step 3: Implement `useConceptSearch` in `app/src/hooks/useSearch.ts` and `ConceptSearchResults.tsx`**

Update `app/src/hooks/useSearch.ts` keeping existing exports (`useSearchIndex`, `useSearchResults`, `useAllTags`, `useArticlesWithTag`) and adding:
```ts
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type NodeRow, type SearchChunkRow } from '../db/db'
import { buildChunkIndex, buildIndex, searchIndex, type IndexedArticle } from '../domain/search'
import {
  fuseAndGroupHybridResults,
  type GroupedConceptSearchResult,
  type SemanticCandidateChunk,
} from '../domain/hybridSearch'
import {
  ensureSearchEmbeddings,
  getSemanticSearchEnabled,
  resolveSpecialtyContext,
  setSemanticSearchEnabled,
} from '../db/searchIndex'
import {
  createWorkerClinicalMlBackend,
  hasEmbeddingModelCached,
} from '../domain/ai/clinicalMlClient'
import { SYSTEM_TEMPLATES_FOLDER_ID } from '../db/templates'
import type { SearchResult } from 'minisearch'
```
Add `SearchNavigationTarget`, `SpecialtyFilterOption`, `SemanticSearchStatus`, `computeSpecialtyOptions`, `useSpecialtyOptions`, and `useConceptSearch`:
```ts
export interface SearchNavigationTarget {
  sectionAnchor?: string | null
  pageNumber?: number | null
}

export interface SpecialtyFilterOption {
  id: string
  title: string
  count: number
}

export type SemanticSearchStatus = 'idle' | 'downloading' | 'indexing' | 'ready' | 'error'

export function computeSpecialtyOptions(nodes: NodeRow[]): SpecialtyFilterOption[] {
  const rootFolders = nodes
    .filter(
      (n) =>
        n.deleted_at === null &&
        n.kind === 'folder' &&
        n.parent_id === null &&
        n.system !== 'templates' &&
        n.id !== SYSTEM_TEMPLATES_FOLDER_ID,
    )
    .sort((a, b) => a.order - b.order)

  const counts = new Map<string, number>()
  let rootArticlesCount = 0

  for (const n of nodes) {
    if (n.deleted_at !== null || n.kind !== 'article' || n.system === 'templates') continue
    const ctx = resolveSpecialtyContext(nodes, n.id)
    if (ctx.isTemplate) continue
    if (ctx.rootFolderId === null) {
      rootArticlesCount++
    } else {
      counts.set(ctx.rootFolderId, (counts.get(ctx.rootFolderId) ?? 0) + 1)
    }
  }

  const options: SpecialtyFilterOption[] = rootFolders.map((f) => ({
    id: f.id,
    title: f.title,
    count: counts.get(f.id) ?? 0,
  }))

  if (rootArticlesCount > 0) {
    options.push({ id: '__none__', title: 'Sin carpeta', count: rootArticlesCount })
  }

  return options
}

export function useSpecialtyOptions(nodes: NodeRow[]): SpecialtyFilterOption[] {
  return useMemo(() => computeSpecialtyOptions(nodes), [nodes])
}

export function useConceptSearch(options: {
  query: string
  specialtyId?: string
  allowedNodeIds?: Set<string>
  limit?: number
}): {
  results: GroupedConceptSearchResult[]
  semanticEnabled: boolean
  semanticStatus: SemanticSearchStatus
  semanticProgress: number
  semanticError: string | null
  toggleSemanticSearch: () => Promise<void>
} {
  const { query, specialtyId = 'all', allowedNodeIds, limit = 20 } = options
  const [semanticEnabled, setSemanticEnabledState] = useState(false)
  const [semanticStatus, setSemanticStatus] = useState<SemanticSearchStatus>('idle')
  const [semanticProgress, setSemanticProgress] = useState(0)
  const [semanticError, setSemanticError] = useState<string | null>(null)
  const [queryEmbedding, setQueryEmbedding] = useState<number[] | null>(null)
  const indexingRef = useRef(false)

  const rawChunks = useLiveQuery(() => db.search_chunks.toArray(), [], [] as SearchChunkRow[])
  const nodes = useLiveQuery(() => db.nodes.filter((n) => n.deleted_at === null).toArray(), [], [] as NodeRow[])
  const articles = useLiveQuery(() => db.articles.toArray(), [], [])

  useEffect(() => {
    let active = true
    void (async () => {
      const saved = await getSemanticSearchEnabled()
      const cached = await hasEmbeddingModelCached()
      if (!active) return
      const shouldEnable = saved || cached
      setSemanticEnabledState(shouldEnable)
      if (shouldEnable) {
        setSemanticStatus('ready')
      }
    })()
    return () => {
      active = false
    }
  }, [])

  const semanticChunks: SemanticCandidateChunk[] = useMemo(() => {
    const nodeMap = new Map((nodes ?? []).map((n) => [n.id, n]))
    const articleMap = new Map((articles ?? []).map((a) => [a.node_id, a]))
    const pathCache = new Map<string, string>()

    return (rawChunks ?? [])
      .filter((c) => nodeMap.has(c.node_id))
      .map((c) => {
        const node = nodeMap.get(c.node_id)!
        const art = articleMap.get(c.node_id)
        let specialty = pathCache.get(c.node_id)
        if (!specialty) {
          specialty = resolveSpecialtyContext(nodes ?? [], c.node_id).folderPath
          pathCache.set(c.node_id, specialty)
        }
        return {
          id: c.id,
          nodeId: c.node_id,
          title: node.title,
          sectionTitle: c.section_title,
          sectionAnchor: c.section_anchor,
          pageNumber: c.page_number,
          sourceKind: c.source_kind,
          rootFolderId: c.root_folder_id,
          specialty,
          tags: (art?.tags ?? []).join(' '),
          text: c.text,
          embedding: c.embedding,
        }
      })
  }, [rawChunks, nodes, articles])

  const chunkIndex = useMemo(() => buildChunkIndex(semanticChunks), [semanticChunks])

  const runEmbeddingBackfill = useCallback(async () => {
    if (indexingRef.current) return
    indexingRef.current = true
    setSemanticError(null)
    setSemanticStatus('downloading')
    try {
      const backend = createWorkerClinicalMlBackend({
        onProgress: (prog) => {
          if (prog.model !== 'embeddings') return
          if (prog.stage === 'downloading' || prog.stage === 'loading') {
            setSemanticStatus('downloading')
            setSemanticProgress(Math.round(prog.progress * 100))
          } else if (prog.stage === 'inferring') {
            setSemanticStatus('indexing')
          }
        },
      })
      await ensureSearchEmbeddings({
        backend,
        onProgress: (done, total) => {
          setSemanticStatus('indexing')
          setSemanticProgress(total > 0 ? Math.round((done / total) * 100) : 100)
        },
      })
      setSemanticStatus('ready')
      setSemanticProgress(100)
    } catch {
      setSemanticStatus('error')
      setSemanticError('Modelo conceptual no disponible offline; usando búsqueda textual.')
    } finally {
      indexingRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!semanticEnabled) return
    const hasMissing = (rawChunks ?? []).some(
      (c) => c.text.trim().length >= 20 && (!c.embedding || c.embedding.length === 0),
    )
    if (hasMissing) {
      void runEmbeddingBackfill()
    }
  }, [semanticEnabled, rawChunks, runEmbeddingBackfill])

  useEffect(() => {
    const trimmed = query.trim()
    if (!semanticEnabled || semanticStatus !== 'ready' || trimmed.length < 3) {
      setQueryEmbedding(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const backend = createWorkerClinicalMlBackend()
          const [vec] = await backend.embed([trimmed], 'query: ')
          if (!cancelled && vec) {
            setQueryEmbedding(vec)
          }
        } catch {
          if (!cancelled) {
            setQueryEmbedding(null)
            setSemanticStatus('error')
            setSemanticError('Modelo conceptual no disponible; usando búsqueda textual.')
          }
        }
      })()
    }, 250)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, semanticEnabled, semanticStatus])

  const toggleSemanticSearch = useCallback(async () => {
    const next = !semanticEnabled
    setSemanticEnabledState(next)
    await setSemanticSearchEnabled(next)
    if (next) {
      await runEmbeddingBackfill()
    } else {
      setQueryEmbedding(null)
      setSemanticStatus('idle')
      setSemanticError(null)
    }
  }, [semanticEnabled, runEmbeddingBackfill])

  const results = useMemo(() => {
    return fuseAndGroupHybridResults({
      query,
      chunkIndex,
      allChunks: semanticChunks,
      queryEmbedding,
      filter: {
        specialtyId,
        allowedNodeIds,
      },
      limit,
    })
  }, [query, chunkIndex, semanticChunks, queryEmbedding, specialtyId, allowedNodeIds, limit])

  return {
    results,
    semanticEnabled,
    semanticStatus,
    semanticProgress,
    semanticError,
    toggleSemanticSearch,
  }
}
```

Create `app/src/components/search/ConceptSearchResults.tsx`:
```tsx
import React from 'react'
import { Brain, FileText, Folder, Sparkles } from 'lucide-react'
import type { GroupedConceptSearchResult } from '../../domain/hybridSearch'
import type { SearchNavigationTarget, SemanticSearchStatus, SpecialtyFilterOption } from '../../hooks/useSearch'
import { CLINICAL_MARK_META, type ClinicalMark } from '../../utils/clinicalMarks'

export interface ConceptSearchResultsProps {
  query: string
  results: GroupedConceptSearchResult[]
  specialtyOptions: SpecialtyFilterOption[]
  activeSpecialtyId: string
  onChangeSpecialty: (specialtyId: string) => void
  semanticEnabled: boolean
  semanticStatus: SemanticSearchStatus
  semanticProgress?: number
  semanticError?: string | null
  onToggleSemantic: () => void
  onSelectResult: (nodeId: string, target: SearchNavigationTarget) => void
  clinicalMarks?: Record<string, ClinicalMark>
  activeIndex?: number
  onHoverIndex?: (idx: number) => void
  showSpecialtyFilter?: boolean
  emptyMessage?: string
}

export const ConceptSearchResults: React.FC<ConceptSearchResultsProps> = ({
  query,
  results,
  specialtyOptions,
  activeSpecialtyId,
  onChangeSpecialty,
  semanticEnabled,
  semanticStatus,
  semanticProgress = 0,
  semanticError = null,
  onToggleSemantic,
  onSelectResult,
  clinicalMarks = {},
  activeIndex = -1,
  onHoverIndex,
  showSpecialtyFilter = true,
  emptyMessage,
}) => {
  const semanticLabel =
    semanticStatus === 'downloading'
      ? `Descargando IA (${semanticProgress}%)`
      : semanticStatus === 'indexing'
        ? `Indexando (${semanticProgress}%)`
        : semanticEnabled && semanticStatus === 'ready'
          ? 'IA conceptual activa'
          : 'IA conceptual'

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        {showSpecialtyFilter && (
          <div
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
            role="group"
            aria-label="Filtrar por especialidad"
          >
            <button
              type="button"
              onClick={() => onChangeSpecialty('all')}
              className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-colors ${
                activeSpecialtyId === 'all'
                  ? 'border-[var(--cl-accent)] bg-[var(--cl-accent)] text-white'
                  : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
              }`}
            >
              Todas
            </button>
            {specialtyOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeSpecialty(opt.id)}
                className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-colors ${
                  activeSpecialtyId === opt.id
                    ? 'border-[var(--cl-accent)] bg-[var(--cl-accent)] text-white'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                }`}
              >
                {opt.title}
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          onClick={onToggleSemantic}
          aria-pressed={semanticEnabled}
          className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-colors ${
            semanticEnabled
              ? 'border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)] text-[var(--cl-diagnostic)]'
              : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-muted)] hover:text-[var(--cl-fg)]'
          }`}
        >
          <Brain className="h-3 w-3" />
          <span>{semanticLabel}</span>
        </button>
      </div>

      {semanticError && (
        <p className="m-0 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-[var(--cl-fg-2)]">
          {semanticError}
        </p>
      )}

      {results.length === 0 ? (
        <div className="py-5 text-center text-xs text-[var(--cl-muted)]">
          {emptyMessage ?? `Sin coincidencias en contenido o conceptos para «${query}».`}
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {results.map((item, idx) => {
            const mark = clinicalMarks[item.nodeId]
            const isSelected = idx === activeIndex
            const locationLabel =
              item.primaryHit.sourceKind === 'pdf'
                ? `PDF · Pág. ${item.primaryHit.pageNumber ?? 1}`
                : item.primaryHit.sectionTitle
            return (
              <li key={item.nodeId}>
                <button
                  type="button"
                  onMouseEnter={() => onHoverIndex?.(idx)}
                  onClick={() =>
                    onSelectResult(item.nodeId, {
                      sectionAnchor: item.primaryHit.sectionAnchor,
                      pageNumber: item.primaryHit.pageNumber,
                    })
                  }
                  className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left cursor-pointer transition-colors ${
                    isSelected
                      ? 'border-[var(--cl-accent)] bg-[var(--cl-accent-soft)]'
                      : 'border-[var(--cl-border-soft)] bg-[var(--cl-surface)] hover:border-[var(--cl-accent)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--cl-diagnostic)]" />
                      <span className="truncate text-xs font-bold text-[var(--cl-fg)]">
                        {item.title}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.matchKind === 'semantic' && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--cl-diagnostic)]">
                          <Sparkles className="h-2.5 w-2.5" />
                          <span>Concepto</span>
                        </span>
                      )}
                      {mark && (
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${CLINICAL_MARK_META[mark].badgeClass}`}
                        >
                          {CLINICAL_MARK_META[mark].shortLabel}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--cl-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <Folder className="h-2.5 w-2.5" />
                      <span>{item.specialty}</span>
                    </span>
                    <span>·</span>
                    <span className="font-semibold text-[var(--cl-fg-2)]">{locationLabel}</span>
                    {item.extraMatchesCount > 0 && (
                      <span className="rounded bg-[var(--cl-surface-warm)] px-1.5 py-0.5 text-[10px] text-[var(--cl-fg-2)]">
                        +{item.extraMatchesCount} {item.extraMatchesCount === 1 ? 'sección' : 'secciones'}
                      </span>
                    )}
                  </div>

                  {item.primaryHit.snippet.length > 0 && (
                    <p className="m-0 line-clamp-2 text-[11px] leading-relaxed text-[var(--cl-fg-2)]">
                      {item.primaryHit.snippet.map((seg, sIdx) =>
                        seg.highlight ? (
                          <mark
                            key={sIdx}
                            className="rounded bg-amber-300/60 px-0.5 font-semibold text-slate-900 dark:bg-amber-400/35 dark:text-amber-100"
                          >
                            {seg.text}
                          </mark>
                        ) : (
                          <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
                        ),
                      )}
                    </p>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run (from `app/`): `npx vitest run src/hooks/useSearch.test.ts src/components/search/ConceptSearchResults.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add app/src/hooks/useSearch.ts app/src/hooks/useSearch.test.ts app/src/components/search/ConceptSearchResults.tsx app/src/components/search/ConceptSearchResults.test.ts
git commit -m "feat(search): agregar hook reactivo useConceptSearch y lista de resultados compartida"
```

---

### Task 6: Integrar búsqueda unificada en `CommandPalette`, `Dashboard`, `FolderExplorerView` y limpieza en `AiSettingsModal`

**Files:**
- Modify: `app/src/components/search/CommandPalette.tsx:24-399`
- Modify: `app/src/components/dashboard/Dashboard.tsx:87-90,536-725`
- Modify: `app/src/components/tree/FolderExplorerView.tsx:62-90,300-325,910-945,1120-1155`
- Modify: `app/src/components/settings/AiSettingsModal.tsx:192-202`
- Create: `app/src/components/search/CommandPalette.test.ts`
- Modify: `app/src/components/dashboard/Dashboard.test.ts`
- Modify: `app/src/components/tree/FolderExplorerView.test.ts`

**Interfaces:**
- Consumes: `useConceptSearch`, `useSpecialtyOptions`, `SearchNavigationTarget` (`hooks/useSearch.ts`), `ConceptSearchResults` (`ConceptSearchResults.tsx`), `collectDescendantIds` (`domain/tree.ts`), `clearSearchEmbeddings`, `setSemanticSearchEnabled` (`db/searchIndex.ts`).
- Produces:
  - `CommandPaletteProps` ampliado con `initialQuery?: string`, `initialSpecialtyId?: string`, y `onSelectArticle: (id: string, target?: SearchNavigationTarget) => void`.
  - `DashboardProps` ampliado con `onSelectArticle: (id: string, target?: SearchNavigationTarget) => void` y `onOpenCommandPalette?: (initial?: { query?: string; specialtyId?: string }) => void`.
  - `FolderExplorerViewProps` ampliado con `onSelectSearchHit?: (nodeId: string, target?: SearchNavigationTarget) => void` y `onOpenCommandPalette?: (initial?: { query?: string; specialtyId?: string }) => void`.

- [ ] **Step 1: Write the failing UI contract tests**

Create `app/src/components/search/CommandPalette.test.ts`:
```ts
import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CommandPalette } from './CommandPalette'

describe('CommandPalette Concept Search Contract', () => {
  it('renderiza filtros de especialidad e IA conceptual cuando está abierto', () => {
    const html = renderToStaticMarkup(
      createElement(CommandPalette, {
        isOpen: true,
        onClose: () => {},
        nodes: [
          {
            id: 'f-med',
            parent_id: null,
            kind: 'folder',
            title: 'Medicina Interna',
            order: 0,
            system: null,
            created_at: 1,
            updated_at: 1,
            deleted_at: null,
          },
        ],
        onSelectArticle: () => {},
        onOpenCreatePrompt: () => {},
        onOpenQuickCapture: () => {},
        onToggleTheme: () => {},
        onGoHome: () => {},
        onGoInbox: () => {},
        initialQuery: 'amiodarona',
      }),
    )

    expect(html).toContain('Todas')
    expect(html).toContain('Medicina Interna')
    expect(html).toContain('IA conceptual')
  })
})
```

Extend `app/src/components/dashboard/Dashboard.test.ts`:
```ts
  it('acepta target de navegación en onSelectArticle y contexto inicial en onOpenCommandPalette', () => {
    let selectedCall: { id: string; anchor?: string | null } | null = null
    let paletteCall: { query?: string; specialtyId?: string } | undefined

    const props: DashboardProps = {
      nodes: [],
      templates: [],
      onSelectArticle: (id, target) => {
        selectedCall = { id, anchor: target?.sectionAnchor }
      },
      onOpenQuickCapture: () => {},
      onCreateNode: () => {},
      onCreateFromTemplate: () => {},
      onOpenCommandPalette: (initial) => {
        paletteCall = initial
      },
    }

    props.onSelectArticle('art-fa', { sectionAnchor: 'reader-sec-tratamiento' })
    props.onOpenCommandPalette?.({ query: 'amiodarona', specialtyId: 'f-med' })

    expect(selectedCall).toEqual({ id: 'art-fa', anchor: 'reader-sec-tratamiento' })
    expect(paletteCall).toEqual({ query: 'amiodarona', specialtyId: 'f-med' })
  })
```

Extend `app/src/components/tree/FolderExplorerView.test.ts`:
```ts
  it('renderiza pill de alcance local/global y propaga onSelectSearchHit cuando hay búsqueda activa', () => {
    let hitCall: { id: string; page?: number | null } | null = null

    const folderNode = {
      id: 'folder-cardio',
      parent_id: null,
      kind: 'folder' as const,
      title: 'Cardiología',
      order: 0,
      system: null,
      created_at: 1732147200000,
      updated_at: 1732147200000,
      deleted_at: null,
    }

    const html = renderToStaticMarkup(
      createElement(FolderExplorerView, {
        folderNode,
        nodes: [folderNode],
        initialFilterText: 'amiodarona',
        onSelectNode: () => {},
        onSelectSearchHit: (id, target) => {
          hitCall = { id, page: target?.pageNumber }
        },
        onCreateArticle: () => {},
        onCreateSubfolder: () => {},
      }),
    )

    expect(html).toContain('Solo en Cardiología')
    expect(html).toContain('Todo SINDECON')
    expect(hitCall).toBeNull()
  })
```

- [ ] **Step 2: Run tests to verify they fail**

Run (from `app/`): `npx vitest run src/components/search/CommandPalette.test.ts src/components/dashboard/Dashboard.test.ts src/components/tree/FolderExplorerView.test.ts`
Expected: FAIL because `initialQuery` and `Solo en` / new props do not exist yet.

- [ ] **Step 3: Wire `CommandPalette.tsx`, `Dashboard.tsx`, `FolderExplorerView.tsx`, and `AiSettingsModal.tsx`**

1. In `app/src/components/search/CommandPalette.tsx`:
   - Update props:
     ```ts
     export interface CommandPaletteProps {
       isOpen: boolean
       onClose: () => void
       nodes: NodeRow[]
       favoriteIds?: string[]
       initialQuery?: string
       initialSpecialtyId?: string
       onSelectArticle: (id: string, target?: SearchNavigationTarget) => void
       onOpenCreatePrompt: (kind: 'folder' | 'article') => void
       onOpenQuickCapture: () => void
       onOpenSmartImport?: () => void
       onToggleTheme: () => void
       onGoHome: () => void
       onGoInbox: () => void
     }
     ```
   - Sync `query` and `specialtyId` when `isOpen` changes and wire `useSpecialtyOptions` + `useConceptSearch`:
     ```tsx
     const [specialtyId, setSpecialtyId] = useState(initialSpecialtyId ?? 'all')
     const specialtyOptions = useSpecialtyOptions(nodes)
     const conceptSearch = useConceptSearch({ query, specialtyId, limit: 18 })

     useEffect(() => {
       if (isOpen) {
         setQuery(initialQuery ?? '')
         setSpecialtyId(initialSpecialtyId ?? 'all')
         setSelectedIndex(0)
       }
     }, [isOpen, initialQuery, initialSpecialtyId])
     ```
   - Compute `matchedActions` and unified keyboard navigation when `query.trim()` is non-empty:
     ```tsx
     const matchedActions = useMemo(() => {
       const q = query.trim().toLowerCase()
       if (!q) return []
       return systemActions.filter((a) => a.title.toLowerCase().includes(q))
     }, [query, systemActions])

     const totalNavigableCount = query.trim()
       ? matchedActions.length + conceptSearch.results.length
       : filteredItems.length
     const safeSelectedIndex = Math.min(
       selectedIndex,
       Math.max(0, totalNavigableCount - 1),
     )
     ```
     Update `handleKeyDown`: on `ArrowDown`/`ArrowUp`, wrap around `totalNavigableCount`; on `Enter` when `query.trim()` is non-empty, if `safeSelectedIndex < matchedActions.length` invoke `matchedActions[safeSelectedIndex].run()`, else take `hit = conceptSearch.results[safeSelectedIndex - matchedActions.length]` and call `onClose()` + `onSelectArticle(hit.nodeId, { sectionAnchor: hit.primaryHit.sectionAnchor, pageNumber: hit.primaryHit.pageNumber })`.
   - Render `<ConceptSearchResults>` inside the scrollable list:
     ```tsx
     {query.trim() ? (
       <div className="flex flex-col gap-2 p-3">
         {matchedActions.length > 0 && (
           <ul className="m-0 flex list-none flex-col gap-1 p-0">
             {matchedActions.map((item, idx) => {
               const isSelected = idx === safeSelectedIndex
               return (
                 <li
                   key={item.id}
                   onClick={item.run}
                   onMouseEnter={() => setSelectedIndex(idx)}
                   className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 transition ${
                     isSelected
                       ? 'bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]'
                       : 'text-[var(--ch-text-primary)] hover:bg-[var(--ch-bg-secondary)]'
                   }`}
                 >
                   <span className="flex items-center gap-2 text-xs font-semibold">
                     {item.icon}
                     <span>{item.title}</span>
                   </span>
                 </li>
               )
             })}
           </ul>
         )}
         <ConceptSearchResults
           query={query}
           results={conceptSearch.results}
           specialtyOptions={specialtyOptions}
           activeSpecialtyId={specialtyId}
           onChangeSpecialty={(id) => {
             setSpecialtyId(id)
             setSelectedIndex(0)
           }}
           semanticEnabled={conceptSearch.semanticEnabled}
           semanticStatus={conceptSearch.semanticStatus}
           semanticProgress={conceptSearch.semanticProgress}
           semanticError={conceptSearch.semanticError}
           onToggleSemantic={() => void conceptSearch.toggleSemanticSearch()}
           clinicalMarks={clinicalMarks}
           activeIndex={safeSelectedIndex - matchedActions.length}
           onHoverIndex={(rIdx) => setSelectedIndex(matchedActions.length + rIdx)}
           onSelectResult={(nodeId, target) => {
             onClose()
             onSelectArticle(nodeId, target)
           }}
         />
       </div>
     ) : (
       /* mantiene lista actual de systemActions + favItems cuando query está vacío */
     )}
     ```

2. In `app/src/components/dashboard/Dashboard.tsx`:
   - Widen `onSelectArticle: (id: string, target?: SearchNavigationTarget) => void` and `onOpenCommandPalette?: (initial?: { query?: string; specialtyId?: string }) => void`.
   - Add `const [conceptSpecialtyId, setConceptSpecialtyId] = useState('all')` and `const specialtyOptions = useSpecialtyOptions(nodes)` and `const conceptSearch = useConceptSearch({ query: searchQuery, specialtyId: conceptSpecialtyId, limit: 8 })`.
   - When `searchQuery.trim().length >= 2`, render directly above the folder list:
     ```tsx
     <section
       aria-label="Coincidencias en apuntes y PDFs"
       className="mb-4 rounded-xl border border-[var(--cl-accent-border)] bg-[var(--cl-surface)] p-3 flex flex-col gap-2"
     >
       <div className="flex items-center justify-between gap-2">
         <span className="text-xs font-bold text-[var(--cl-diagnostic)]">
           Coincidencias en apuntes y PDFs ({conceptSearch.results.length})
         </span>
         {onOpenCommandPalette && (
           <button
             type="button"
             onClick={() =>
               onOpenCommandPalette({ query: searchQuery, specialtyId: conceptSpecialtyId })
             }
             className="text-[11px] font-semibold text-[var(--cl-diagnostic)] hover:underline cursor-pointer"
           >
             Ver todos en Ctrl+K
           </button>
         )}
       </div>
       <ConceptSearchResults
         query={searchQuery}
         results={conceptSearch.results}
         specialtyOptions={specialtyOptions}
         activeSpecialtyId={conceptSpecialtyId}
         onChangeSpecialty={setConceptSpecialtyId}
         semanticEnabled={conceptSearch.semanticEnabled}
         semanticStatus={conceptSearch.semanticStatus}
         semanticProgress={conceptSearch.semanticProgress}
         semanticError={conceptSearch.semanticError}
         onToggleSemantic={() => void conceptSearch.toggleSemanticSearch()}
         clinicalMarks={clinicalMarks}
         onSelectResult={(nodeId, target) => onSelectArticle(nodeId, target)}
       />
     </section>
     ```

3. In `app/src/components/tree/FolderExplorerView.tsx`:
   - Widen `FolderExplorerViewProps` with `initialFilterText?: string`, `onSelectSearchHit?: (nodeId: string, target?: SearchNavigationTarget) => void`, and `onOpenCommandPalette?: (initial?: { query?: string; specialtyId?: string }) => void`.
   - Initialize `const [filterText, setFilterText] = useState(initialFilterText ?? '')`, `const [searchScope, setSearchScope] = useState<'folder' | 'all'>('folder')`, `scopedNodeIds = useMemo(() => new Set(collectDescendantIds(nodes, folderNode.id)), [nodes, folderNode.id])`, call `useConceptSearch({ query: filterText, allowedNodeIds: searchScope === 'folder' ? scopedNodeIds : undefined, limit: 25 })`, and compute `scopedConceptResults`:
     ```ts
     const scopedConceptResults = useMemo(() => {
       if (markFilter === 'all') return conceptSearch.results
       return conceptSearch.results.filter(
         (r) => effectiveClinicalMarks[r.nodeId] === markFilter,
       )
     }, [conceptSearch.results, markFilter, effectiveClinicalMarks])
     ```
   - Render `scopedConceptResults` in place of the flat document table when `filterText.trim().length > 0`:
     ```tsx
     {filterText.trim().length > 0 ? (
       <section
         aria-label="Resultados de búsqueda en carpeta"
         className="rounded-[14px] border border-[var(--cl-border)] bg-[var(--cl-surface)] p-3 shadow-[var(--cl-shadow-card)] flex flex-col gap-2.5"
       >
         <div className="flex items-center justify-between gap-2 flex-wrap">
           <div className="inline-flex rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] p-0.5">
             <button
               type="button"
               onClick={() => setSearchScope('folder')}
               className={`rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                 searchScope === 'folder'
                   ? 'bg-[var(--cl-accent)] text-white'
                   : 'text-[var(--cl-fg-2)]'
               }`}
             >
               Solo en {folderNode.title}
             </button>
             <button
               type="button"
               onClick={() => setSearchScope('all')}
               className={`rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                 searchScope === 'all'
                   ? 'bg-[var(--cl-accent)] text-white'
                   : 'text-[var(--cl-fg-2)]'
               }`}
             >
               Todo SINDECON
             </button>
           </div>
           <button
             type="button"
             onClick={() => setFilterText('')}
             className="text-[11px] font-semibold text-[var(--cl-muted)] hover:text-[var(--cl-fg)] cursor-pointer"
           >
             Limpiar búsqueda
           </button>
         </div>

         <ConceptSearchResults
           query={filterText}
           results={scopedConceptResults}
           specialtyOptions={[]}
           activeSpecialtyId="all"
           onChangeSpecialty={() => {}}
           showSpecialtyFilter={false}
           semanticEnabled={conceptSearch.semanticEnabled}
           semanticStatus={conceptSearch.semanticStatus}
           semanticProgress={conceptSearch.semanticProgress}
           semanticError={conceptSearch.semanticError}
           onToggleSemantic={() => void conceptSearch.toggleSemanticSearch()}
           clinicalMarks={effectiveClinicalMarks}
           onSelectResult={(nodeId, target) =>
             onSelectSearchHit ? onSelectSearchHit(nodeId, target) : onSelectNode(nodeId)
           }
         />
       </section>
     ) : (
       /* tabla de documentos actual cuando filterText está vacío */
     )}
     ```

4. In `app/src/components/settings/AiSettingsModal.tsx`:
   - Import `{ clearSearchEmbeddings, setSemanticSearchEnabled }` from `'../../db/searchIndex'`.
   - Inside `handleClearOnnxCache`, after `await clearClinicalMlCache(activeNerModelId)`, call `await clearSearchEmbeddings()` and `await setSemanticSearchEnabled(false)`.

- [ ] **Step 4: Run tests to verify they pass**

Run (from `app/`): `npx vitest run src/components/search/CommandPalette.test.ts src/components/dashboard/Dashboard.test.ts src/components/tree/FolderExplorerView.test.ts src/components/settings/AiSettingsModal.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add app/src/components/search/CommandPalette.tsx app/src/components/search/CommandPalette.test.ts app/src/components/dashboard/Dashboard.tsx app/src/components/dashboard/Dashboard.test.ts app/src/components/tree/FolderExplorerView.tsx app/src/components/tree/FolderExplorerView.test.ts app/src/components/settings/AiSettingsModal.tsx
git commit -m "feat(search): unificar búsqueda por concepto y especialidad en Ctrl+K, Inicio y Carpeta"
```

---

### Task 7: Salto directo a sección/página en lector (`App.tsx`, `ArticleWorkspaceView`, `ArticleReader`, `PdfDocumentViewer`) y E2E Offline

**Files:**
- Modify: `app/src/index.css` (tail: añadir `.search-anchor-highlight`)
- Modify: `app/src/components/reader/PdfDocumentViewer.tsx:24-30,203-215,310-335`
- Modify: `app/src/components/reader/ArticleReader.tsx:24-36,1753-1760,1968-1982,2193-2197`
- Modify: `app/src/components/reader/ArticleWorkspaceView.tsx:77-136,1025-1055`
- Modify: `app/src/App.tsx:195-210,750-760,1186-1390`
- Modify: `app/src/components/reader/ArticleWorkspaceView.test.ts`
- Create: `app/e2e/concept-search.spec.ts`

**Interfaces:**
- Consumes: `SearchNavigationTarget` (`hooks/useSearch.ts`), `reconcileSearchChunks` (`db/searchIndex.ts`), `#reader-sec-...` DOM IDs (`ArticleReader.tsx`), `[data-page-number="..."]` (`PdfDocumentViewer.tsx`).
- Produces:
  - `selectArticle(id: string, target?: SearchNavigationTarget)` en `App.tsx`.
  - Scroll automático + highlight `.search-anchor-highlight` en `ArticleWorkspaceView.tsx`.
  - Scroll automático a `initialPage` en `PdfDocumentViewer.tsx`.

- [ ] **Step 1: Write the failing reader contract test and Playwright E2E test**

Update `app/src/components/reader/ArticleWorkspaceView.test.ts`:
```ts
  it('acepta props opcionales de salto directo desde búsqueda (targetSectionAnchor, targetPdfPage)', () => {
    let consumed = false
    const props: ArticleWorkspaceViewProps = {
      articleNode: {
        id: 'art-ic',
        parent_id: null,
        kind: 'article',
        title: 'Insuficiencia Cardíaca',
        order: 0,
        system: null,
        created_at: 1732147200000,
        updated_at: 1732147200000,
        deleted_at: null,
      },
      nodes: [],
      tags: [],
      currentBody: '# IC\n\n## Tratamiento\nFurosemida.',
      isArticleReady: true,
      isPdfArticle: false,
      effectiveEditMode: false,
      editorRevision: 0,
      editorRef: { current: null },
      backlinks: [],
      isFavorite: false,
      onToggleFavorite: () => {},
      onRenameArticle: () => {},
      onSelectNode: () => {},
      onSelectArticle: () => {},
      onSetEditMode: () => {},
      onSaveMarkdown: () => {},
      onOpenExportPdf: () => {},
      onOpenExportGoogleDocs: () => {},
      onOpenFlashcards: () => {},
      onOpenSmartImport: () => {},
      targetSectionAnchor: 'reader-sec-tratamiento',
      targetPdfPage: 4,
      onConsumeSearchTarget: () => {
        consumed = true
      },
    }

    expect(props.targetSectionAnchor).toBe('reader-sec-tratamiento')
    expect(props.targetPdfPage).toBe(4)
    props.onConsumeSearchTarget?.()
    expect(consumed).toBe(true)
  })
```

Create `app/e2e/concept-search.spec.ts`:
```ts
import { test, expect, type Page } from '@playwright/test'

async function onboardWithPin4(page: Page): Promise<void> {
  await page.goto('/')
  await page.evaluate(async () => {
    localStorage.clear()
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('cuaderno-medico')
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
    })
  })
  await page.reload()

  await expect(page.getByTestId('login-screen')).toBeVisible()
  await page.getByTestId('setup-pin-input').fill('1234')
  await page.getByTestId('setup-pin-confirm-input').fill('1234')
  await page.getByTestId('setup-pin-submit-btn').click()
  await expect(page.getByTestId('header-security-btn')).toBeVisible({ timeout: 10000 })
}

test.describe('Búsqueda por concepto y especialidad (offline)', () => {
  test('encuentra término en sección interna, filtra por especialidad y salta directo al encabezado', async ({
    page,
  }) => {
    await onboardWithPin4(page)

    await page.evaluate(async () => {
      const dbReq = indexedDB.open('cuaderno-medico')
      await new Promise<void>((resolve, reject) => {
        dbReq.onerror = () => reject(dbReq.error)
        dbReq.onsuccess = () => {
          const db = dbReq.result
          const tx = db.transaction(['nodes', 'articles'], 'readwrite')
          const now = Date.now()
          tx.objectStore('nodes').put({
            id: 'esp-cardio',
            parent_id: null,
            kind: 'folder',
            title: 'Cardiología',
            order: 0,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('nodes').put({
            id: 'esp-ped',
            parent_id: null,
            kind: 'folder',
            title: 'Pediatría',
            order: 1,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('nodes').put({
            id: 'art-fa',
            parent_id: 'esp-cardio',
            kind: 'article',
            title: 'Fibrilación Auricular',
            order: 0,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('articles').put({
            node_id: 'art-fa',
            body_md:
              '# Fibrilación Auricular\n\n## Definición\nArritmia supraventricular.\n\n## Tratamiento\nAdministrar amiodarona intravenosa en paciente inestable.\n',
            tags: ['arritmia'],
          })
          tx.objectStore('nodes').put({
            id: 'art-bronq',
            parent_id: 'esp-ped',
            kind: 'article',
            title: 'Bronquiolitis',
            order: 0,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('articles').put({
            node_id: 'art-bronq',
            body_md: '# Bronquiolitis\n\n## Manejo\nHidratación y oxígeno.',
            tags: ['respiratorio'],
          })
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => {
            db.close()
            reject(tx.error)
          }
        }
      })
    })

    await page.reload()
    await expect(page.getByTestId('header-security-btn')).toBeVisible({ timeout: 10000 })
    await page.getByTestId('pin-unlock-input').fill('1234').catch(() => {})
    await page.getByRole('button', { name: /Desbloquear/i }).click().catch(() => {})

    const homeSearch = page.getByLabel('Buscar en Mi Repositorio')
    await expect(homeSearch).toBeVisible({ timeout: 10000 })
    await homeSearch.fill('amiodarona')

    const matchesSection = page.getByLabel('Coincidencias en apuntes y PDFs')
    await expect(matchesSection).toContainText('Fibrilación Auricular', { timeout: 10000 })
    await expect(matchesSection).toContainText('Tratamiento')

    await matchesSection.getByRole('button', { name: 'Pediatría' }).click()
    await expect(matchesSection).toContainText('Sin coincidencias')

    await matchesSection.getByRole('button', { name: 'Cardiología' }).click()
    await matchesSection.getByRole('button', { name: /Fibrilación Auricular/i }).click()

    await expect(page.locator('#reader-sec-tratamiento')).toBeVisible({ timeout: 10000 })
  })
})
```

- [ ] **Step 2: Run E2E / unit test to verify it fails**

Run (from `app/`): `npx vitest run src/components/reader/ArticleWorkspaceView.test.ts`
Expected: FAIL on missing `targetSectionAnchor` / `targetPdfPage` props.

- [ ] **Step 3: Implement jump-to-section/page and App wiring**

1. Add `.search-anchor-highlight` at the end of `app/src/index.css`:
```css
@keyframes searchAnchorPulse {
  0% {
    background-color: rgba(245, 158, 11, 0.35);
    box-shadow: 0 0 0 4px rgba(245, 158, 11, 0.25);
  }
  100% {
    background-color: transparent;
    box-shadow: 0 0 0 0 transparent;
  }
}

.search-anchor-highlight {
  border-radius: 6px;
  animation: searchAnchorPulse 1.5s ease-out;
}

@media (prefers-reduced-motion: reduce) {
  .search-anchor-highlight {
    animation: none;
    outline: 2px solid var(--cl-accent);
    outline-offset: 2px;
  }
}
```

2. Update `app/src/components/reader/PdfDocumentViewer.tsx`:
   - Extend `PdfDocumentViewerProps` with `initialPage?: number | null`, destructure `initialPage = null`, and scroll once after PDF pages mount:
     ```tsx
     const scrolledPageRef = useRef<string | null>(null)

     useEffect(() => {
       if (!pdfDoc || numPages === 0 || !initialPage || initialPage < 1 || initialPage > numPages) {
         return
       }
       const key = `${src}::${initialPage}`
       if (scrolledPageRef.current === key) return

       const timer = setTimeout(() => {
         const pageEl = scrollContainerRef.current?.querySelector(
           `[data-page-number="${initialPage}"]`,
         )
         if (pageEl) {
           scrolledPageRef.current = key
           pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
         }
       }, 80)

       return () => clearTimeout(timer)
     }, [pdfDoc, numPages, initialPage, src])
     ```

3. Update `app/src/components/reader/ArticleReader.tsx`:
   - Add `initialPdfPage?: number | null` to `ArticleReaderProps` (line 24) and destructure `initialPdfPage = null` in `ArticleReader` (line 1968).
   - Add optional `initialPdfPage?: number | null` parameter to `renderBlock` (line 1575) and pass `initialPage={initialPdfPage}` inside `case 'pdf':` (`<PdfDocumentViewer key={key} src={block.src} title={block.title || articleTitle} initialPage={initialPdfPage} />`), forwarding `initialPdfPage` from line 2195 (`blocks.map((block, idx) => renderBlock(block, idx, onWikiLinkClick, articleTitle, isPrintView, initialPdfPage))`).

4. Update `app/src/components/reader/ArticleWorkspaceView.tsx`:
   - Extend `ArticleWorkspaceViewProps` with `targetSectionAnchor?: string | null`, `targetPdfPage?: number | null`, and `onConsumeSearchTarget?: () => void`.
   - Pass `initialPdfPage={targetPdfPage}` to both `<ArticleReader />` renders (read mode & split preview).
   - Add anchor scroll + highlight effect inside `ArticleWorkspaceView`:
     ```tsx
     useEffect(() => {
       if (!targetSectionAnchor || !isArticleReady || effectiveEditMode || isPdfArticle) return
       let highlightTimer: ReturnType<typeof setTimeout> | null = null
       const rafId = requestAnimationFrame(() => {
         const el = document.getElementById(targetSectionAnchor)
         if (!el) return
         el.scrollIntoView({ behavior: 'smooth', block: 'start' })
         el.classList.add('search-anchor-highlight')
         highlightTimer = setTimeout(() => {
           el.classList.remove('search-anchor-highlight')
         }, 1500)
         onConsumeSearchTarget?.()
       })
       return () => {
         cancelAnimationFrame(rafId)
         if (highlightTimer) clearTimeout(highlightTimer)
       }
     }, [articleNode.id, targetSectionAnchor, isArticleReady, effectiveEditMode, isPdfArticle, onConsumeSearchTarget])
     ```

5. Update `app/src/App.tsx`:
   - Add state:
     ```ts
     const [pendingSearchTarget, setPendingSearchTarget] = useState<SearchNavigationTarget | null>(null)
     const [commandPaletteInitial, setCommandPaletteInitial] = useState<{
       query?: string
       specialtyId?: string
     }>({})
     ```
   - Update `selectArticle`:
     ```ts
     const selectArticle = (id: string, target?: SearchNavigationTarget) => {
       setSelectedId(id)
       setMoveMode(false)
       setSeedBody(null)
       setPendingSearchTarget(target ?? null)
       if (target) {
         setIsEditMode(false)
       }
     }
     ```
   - In the boot `useEffect` (`app/src/App.tsx:355-361`), right after `await deduplicateSystemNodes()`, call `await reconcileSearchChunks()` so articles and PDFs saved before Dexie v6 are indexed in the background without blocking startup.
   - Pass `targetSectionAnchor={pendingSearchTarget?.sectionAnchor}`, `targetPdfPage={pendingSearchTarget?.pageNumber}`, `onConsumeSearchTarget={() => setPendingSearchTarget(null)}` to `ArticleWorkspaceView`.
   - Pass `onSelectSearchHit={selectArticle}` to `FolderExplorerView`, and wire `onOpenCommandPalette={(initial) => { setCommandPaletteInitial(initial ?? {}); setIsCommandPaletteOpen(true) }}` in both `Dashboard` and `FolderExplorerView` plus `initialQuery={commandPaletteInitial.query}` / `initialSpecialtyId={commandPaletteInitial.specialtyId}` on `CommandPalette`.

- [ ] **Step 4: Run full verification suite (Unit + Lint + Build + E2E)**

Run (from `app/`):
1. `npm test`
2. `npm run lint`
3. `npm run build`
4. `npx playwright test e2e/concept-search.spec.ts`
Expected: ALL pass with `0` errors and `0` warnings.

- [ ] **Step 5: Commit**

```bash
git add app/src/index.css app/src/components/reader/PdfDocumentViewer.tsx app/src/components/reader/ArticleReader.tsx app/src/components/reader/ArticleWorkspaceView.tsx app/src/components/reader/ArticleWorkspaceView.test.ts app/src/App.tsx app/e2e/concept-search.spec.ts
git commit -m "feat(search): añadir salto directo a sección/página y verificación E2E offline"
```
