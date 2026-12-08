import MiniSearch, { type SearchResult } from 'minisearch'
import type { SearchChunkSourceKind } from '../db/db'

/**
 * Tupla que MiniSearch indexa. Tags se aplanan a string porque MiniSearch
 * no indexa arrays nativos; el array original vive en db.articles.
 */
export interface IndexedArticle {
  id: string // node_id
  title: string
  body: string
  tags: string // joined, ej "fiebre dolor torácico"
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

export function buildIndex(
  articles: IndexedArticle[],
): MiniSearch<IndexedArticle> {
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

export function shouldShowDashboardEmptyRepoState(params: {
  hasRepoMatches: boolean
  searchQuery: string
  conceptResultsCount: number
}): boolean {
  if (params.hasRepoMatches) return false
  if (params.searchQuery.trim().length >= 2 && params.conceptResultsCount > 0) return false
  return true
}
