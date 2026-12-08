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
  getSemanticSearchPreference,
  resolveSpecialtyContext,
  setSemanticSearchEnabled,
} from '../db/searchIndex'
import {
  createWorkerClinicalMlBackend,
  hasEmbeddingModelCached,
} from '../domain/ai/clinicalMlClient'
import { SYSTEM_TEMPLATES_FOLDER_ID } from '../db/templates'
import type { SearchResult } from 'minisearch'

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

/**
 * Construye un índice MiniSearch reactivo a partir de db.articles +
 * db.nodes (para los títulos). Memoiza por versiones de artículos/nodos,
 * así no se reconstruye en cada keystroke.
 */
export function useSearchIndex(): { articles: IndexedArticle[]; titleOf: Map<string, string> } {
  const articles = useLiveQuery(() => db.articles.toArray(), [], [])
  const nodes = useLiveQuery(
    () => db.nodes.filter((n) => n.deleted_at === null).toArray(),
    [],
    [],
  )
  return useMemo(() => {
    const titleOf = new Map<string, string>()
    const articleMap = new Map((articles ?? []).map((a) => [a.node_id, a]))
    const indexed: IndexedArticle[] = []

    for (const n of nodes ?? []) {
      if (n.kind === 'article') {
        titleOf.set(n.id, n.title)
        const a = articleMap.get(n.id)
        indexed.push({
          id: n.id,
          title: n.title,
          body: a?.body_md ?? '',
          tags: (a?.tags ?? []).join(' '),
        })
      }
    }
    return { articles: indexed, titleOf }
  }, [articles, nodes])
}

export function useSearchResults(query: string, limit = 15): SearchResult[] {
  const { articles } = useSearchIndex()
  return useMemo(() => {
    if (!query.trim()) return []
    const index = buildIndex(articles)
    return searchIndex(index, query, limit)
  }, [query, articles, limit])
}

/** Lista única de todos los tags en uso (orden alfabético). */
export function useAllTags(): string[] {
  const articles = useLiveQuery(() => db.articles.toArray(), [], [])
  return useMemo(() => {
    const set = new Set<string>()
    for (const a of articles ?? []) {
      for (const t of a.tags) if (t.trim()) set.add(t.trim())
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'es'))
  }, [articles])
}

/** Obtiene los IDs de artículos que contienen una etiqueta específica. */
export function useArticlesWithTag(tag: string | null): string[] {
  const articles = useLiveQuery(() => db.articles.toArray(), [], [])
  return useMemo(() => {
    if (!tag) return []
    const lower = tag.trim().toLowerCase()
    return (articles ?? [])
      .filter((a) => a.tags.some((t) => t.toLowerCase() === lower))
      .map((a) => a.node_id)
  }, [articles, tag])
}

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
  const [queryEmbeddingState, setQueryEmbeddingState] = useState<{
    query: string
    vector: number[]
  } | null>(null)
  const indexingRef = useRef(false)
  const backfillAbortRef = useRef<AbortController | null>(null)

  const rawChunks = useLiveQuery(() => db.search_chunks.toArray(), [], [] as SearchChunkRow[])
  const nodes = useLiveQuery(() => db.nodes.filter((n) => n.deleted_at === null).toArray(), [], [] as NodeRow[])
  const articles = useLiveQuery(() => db.articles.toArray(), [], [])

  useEffect(() => {
    return () => {
      backfillAbortRef.current?.abort()
      backfillAbortRef.current = null
    }
  }, [])

  useEffect(() => {
    let active = true
    void (async () => {
      const pref = await getSemanticSearchPreference()
      const cached = await hasEmbeddingModelCached()
      if (!active) return
      const shouldEnable = pref !== null ? pref : cached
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
    backfillAbortRef.current?.abort()
    const controller = new AbortController()
    backfillAbortRef.current = controller
    indexingRef.current = true
    setSemanticError(null)
    setSemanticStatus('downloading')
    try {
      const backend = createWorkerClinicalMlBackend({
        onProgress: (prog) => {
          if (controller.signal.aborted) return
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
        signal: controller.signal,
        onProgress: (done, total) => {
          if (controller.signal.aborted) return
          setSemanticStatus('indexing')
          setSemanticProgress(total > 0 ? Math.round((done / total) * 100) : 100)
        },
      })
      if (controller.signal.aborted) return
      setSemanticStatus('ready')
      setSemanticProgress(100)
    } catch {
      if (controller.signal.aborted) return
      setSemanticStatus('error')
      setSemanticError('Modelo conceptual no disponible offline; usando búsqueda textual.')
    } finally {
      if (backfillAbortRef.current === controller) {
        backfillAbortRef.current = null
        indexingRef.current = false
      }
    }
  }, [])

  useEffect(() => {
    if (!semanticEnabled) return
    const hasMissing = (rawChunks ?? []).some(
      (c) => c.text.trim().length >= 20 && (!c.embedding || c.embedding.length === 0),
    )
    if (hasMissing) {
      const timer = setTimeout(() => {
        void runEmbeddingBackfill()
      }, 0)
      return () => clearTimeout(timer)
    }
  }, [semanticEnabled, rawChunks, runEmbeddingBackfill])

  useEffect(() => {
    const trimmed = query.trim()
    if (!semanticEnabled || semanticStatus !== 'ready' || trimmed.length < 3) {
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const backend = createWorkerClinicalMlBackend()
          const [vec] = await backend.embed([trimmed], 'query: ')
          if (!cancelled && vec) {
            setQueryEmbeddingState({ query: trimmed, vector: vec })
          }
        } catch {
          if (!cancelled) {
            setQueryEmbeddingState(null)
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
    if (!next) {
      backfillAbortRef.current?.abort()
      backfillAbortRef.current = null
      indexingRef.current = false
      setQueryEmbeddingState(null)
      setSemanticStatus('idle')
      setSemanticError(null)
    }
    await setSemanticSearchEnabled(next)
    if (next) {
      await runEmbeddingBackfill()
    }
  }, [semanticEnabled, runEmbeddingBackfill])

  const trimmedQuery = query.trim()
  const queryEmbedding =
    semanticEnabled &&
    semanticStatus === 'ready' &&
    trimmedQuery.length >= 3 &&
    queryEmbeddingState?.query === trimmedQuery
      ? queryEmbeddingState.vector
      : null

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
