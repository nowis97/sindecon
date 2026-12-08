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
import type { ClinicalMlBackend, ClinicalMlProgress } from '../domain/ai/clinicalMlTypes'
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
      continue
    }
    const expectedRootFolderId = resolveSpecialtyContext(liveNodes, node.id).rootFolderId
    if (existing.some((c) => c.root_folder_id !== expectedRootFolderId)) {
      await db.search_chunks
        .where('node_id')
        .equals(node.id)
        .modify({ root_folder_id: expectedRootFolderId, updated_at: Date.now() })
      updated++
    }
  }

  return updated
}

export async function getSemanticSearchPreference(): Promise<boolean | null> {
  try {
    const meta = await db.meta.get(SEMANTIC_META_KEY)
    if (typeof meta?.value === 'boolean') return meta.value
  } catch {
    // fallback a localStorage
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(SEMANTIC_LS_KEY)
      if (raw === 'true') return true
      if (raw === 'false') return false
    } catch {
      return null
    }
  }
  return null
}

export async function getSemanticSearchEnabled(): Promise<boolean> {
  return (await getSemanticSearchPreference()) ?? false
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

interface BackfillProgressListener {
  onProgress?: (done: number, total: number) => void
  onModelProgress?: (progress: ClinicalMlProgress) => void
}

let activeBackfillPromise: Promise<number> | null = null
let activeBackfillController: AbortController | null = null
const activeBackfillListeners = new Set<BackfillProgressListener>()

export function abortActiveSearchEmbeddingBackfill(): void {
  activeBackfillController?.abort()
}

async function runEmbeddingBackfillPass(params: {
  backend: ClinicalMlBackend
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

  const pendingNodeIds = Array.from(new Set(pending.map((c) => c.node_id)))
  const pendingNodes = await db.nodes.where('id').anyOf(pendingNodeIds).toArray()
  const titleByNodeId = new Map(pendingNodes.map((n) => [n.id, n.title.trim()]))

  let processed = 0

  for (let i = 0; i < pending.length; i += EMBED_BATCH_SIZE) {
    if (params.signal?.aborted) break
    const batch = pending.slice(i, i + EMBED_BATCH_SIZE)
    const inputs = batch.map((c) => {
      const articleTitle = titleByNodeId.get(c.node_id)
      const label =
        articleTitle && articleTitle !== c.section_title
          ? `${articleTitle} · ${c.section_title}`
          : c.section_title
      return `${label}: ${c.text}`.slice(0, 1200)
    })
    const vectors = await params.backend.embed(inputs, 'passage: ')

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
    params.onProgress?.(processed, pending.length)
  }

  return processed
}

export async function ensureSearchEmbeddings(params?: {
  backend?: ClinicalMlBackend
  onProgress?: (done: number, total: number) => void
  onModelProgress?: (progress: ClinicalMlProgress) => void
  signal?: AbortSignal
}): Promise<number> {
  if (params?.backend || params?.signal) {
    const backend =
      params.backend ??
      createWorkerClinicalMlBackend(
        params.onModelProgress ? { onProgress: params.onModelProgress } : undefined,
      )
    return runEmbeddingBackfillPass({
      backend,
      onProgress: params.onProgress,
      signal: params.signal,
    })
  }

  const listener: BackfillProgressListener | null =
    params?.onProgress || params?.onModelProgress
      ? {
          onProgress: params?.onProgress,
          onModelProgress: params?.onModelProgress,
        }
      : null

  if (listener) {
    activeBackfillListeners.add(listener)
  }

  if (!activeBackfillPromise) {
    const controller = new AbortController()
    activeBackfillController = controller
    const backend = createWorkerClinicalMlBackend({
      onProgress: (prog) => {
        for (const sub of activeBackfillListeners) {
          sub.onModelProgress?.(prog)
        }
      },
    })
    const runPromise = runEmbeddingBackfillPass({
      backend,
      signal: controller.signal,
      onProgress: (done, total) => {
        for (const sub of activeBackfillListeners) {
          sub.onProgress?.(done, total)
        }
      },
    }).finally(() => {
      if (activeBackfillPromise === runPromise) {
        activeBackfillPromise = null
      }
      if (activeBackfillController === controller) {
        activeBackfillController = null
      }
    })
    activeBackfillPromise = runPromise
  }

  try {
    return await activeBackfillPromise
  } finally {
    if (listener) {
      activeBackfillListeners.delete(listener)
    }
  }
}
