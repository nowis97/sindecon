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
  semanticTopBand?: number
  limit?: number
}

export const DEFAULT_SEMANTIC_THRESHOLD = 0.84
export const DEFAULT_SEMANTIC_TOP_BAND = 0.025
const RRF_K = 60

export function rankSemanticChunks(
  chunks: SemanticCandidateChunk[],
  queryEmbedding: number[],
  filter?: ChunkSearchFilter,
  threshold = DEFAULT_SEMANTIC_THRESHOLD,
  limit = 30,
  topBand = DEFAULT_SEMANTIC_TOP_BAND,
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
  if (hits.length === 0) return []

  const minAccepted =
    Number.isFinite(topBand) && topBand >= 0
      ? Math.max(threshold, hits[0]!.similarity - topBand)
      : threshold

  return hits.filter((hit) => hit.similarity >= minAccepted).slice(0, limit)
}

function findNormalizedMatchWindow(text: string, tokens: string[]): { start: number; end: number } | null {
  if (!text || tokens.length === 0) return null
  const normalizedChars: string[] = []
  const indexMap: number[] = []

  for (let i = 0; i < text.length; i++) {
    const norm = normalizeSearchText(text[i] ?? '')
    for (let j = 0; j < norm.length; j++) {
      normalizedChars.push(norm[j] ?? '')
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
    semanticTopBand = DEFAULT_SEMANTIC_TOP_BAND,
    limit = 20,
  } = params

  const trimmed = query.trim()
  if (!trimmed) return []

  const lexicalHits = searchChunkIndex(chunkIndex, trimmed, filter, 45)
  const semanticHits =
    queryEmbedding && queryEmbedding.length > 0
      ? rankSemanticChunks(allChunks, queryEmbedding, filter, semanticThreshold, 35, semanticTopBand)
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
