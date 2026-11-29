import {
  extractStructuredAtomsAndProse,
  estimateFlashcardsFromWords,
  type ExtractedCard,
} from './cardExtractor'
import {
  scoreSentenceSalience,
  stripMarkdownBold,
  tryBuildClozeCard,
  tryReverseQg,
  type ProseCandidateInput,
} from './cardProseExtractor'
import type { ClinicalMlBackend, ClinicalNerEntity } from './ai/clinicalMlTypes'

export interface FolderDeckArticleInput {
  nodeId: string
  articleTitle: string
  bodyMd: string
}

export interface ExistingDeckCardRef {
  id: string
  node_id: string
  front: string
  back: string
}

export interface ClinicalMlDeckCandidate extends ExtractedCard {
  nodeId: string
  articleTitle: string
  sectionTitle: string
  clusterId?: number
  clusterLabel?: string
  score: number
}

export interface SkippedDuplicateCandidate {
  nodeId: string
  articleTitle: string
  front: string
  back: string
  reason: 'already_in_deck' | 'covered_by_table' | 'duplicate_across_articles'
}

export interface BuildClinicalMlDeckParams {
  articles: FolderDeckArticleInput[]
  existingCards: ExistingDeckCardRef[]
  backend: ClinicalMlBackend
  maxTotalCards?: number
}

export interface BuildClinicalMlDeckResult {
  candidates: ClinicalMlDeckCandidate[]
  skippedDuplicates: SkippedDuplicateCandidate[]
  warnings: string[]
}

interface CandidateWithEmb extends ClinicalMlDeckCandidate {
  emb?: number[]
}

const STOP_VERBS_RE =
  /^(?:es|son|fue|eran|puede|pueden|pudo|debe|deben|debi[oó]|tiene|tienen|presenta|causa|produce|indica|evita|asocia|constituye|detecta|metaboliza|requiere|obliga|empeora|agravar?|est[aá]n?|ser|suele|suelen|hay|haber)\b/i

const SHORT_PREP_RE = /^(?:de|del|en|sin|con|por|para)$/i
const SHORT_ART_RE = /^(?:el|la|los|las|un|una|unos|unas)$/i
const CONJUNCTION_RE = /^(?:y|o|e|u|ni|que|como|cuando|donde|pero|aunque)$/i
const UNIT_RE = /^(?:mg|mcg|g|ml|min|minutos|horas|h|ui|meq|%|mmhg|qtc?)$/i
const ADJ_MODIFIER_RE =
  /(?:os[oa]s?|ic[oa]s?|al(?:es)?|ar(?:es)?|e?ntes?|ad[oa]s?|id[oa]s?|ud[oa]s?|tiv[oa]s?|gen[oa]s?)$/i

const ALLOWED_NER_GROUPS = new Set(['CHEM', 'DISO', 'PROC', 'ANAT'])

function normalizeVector(v: number[]): number[] {
  if (v.length === 0) return []
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) return new Array<number>(v.length).fill(0)
  }
  const norm = Math.hypot(...v)
  if (norm === 0 || !Number.isFinite(norm)) return new Array<number>(v.length).fill(0)
  return v.map((val) => val / norm)
}

function dot(a: number[], b: number[]): number {
  let sum = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) sum += a[i] * b[i]
  return sum
}

/**
 * Expande una entidad NER en español hacia modificadores clínicos inmediatos a la derecha
 * sin cruzar signos de puntuación, verbos conjugados ni dejar preposiciones/artículos colgando.
 */
export function expandSpanishClinicalSpan(
  sentence: string,
  entity: ClinicalNerEntity,
): { start: number; end: number; text: string } {
  if (!Number.isInteger(entity.start) || !Number.isInteger(entity.end)) {
    return { start: 0, end: 0, text: '' }
  }
  const safeStart = Math.max(0, Math.min(sentence.length, entity.start))
  const safeEnd = Math.max(safeStart, Math.min(sentence.length, entity.end))
  if (safeEnd <= safeStart) {
    return { start: safeStart, end: safeStart, text: '' }
  }

  const tail = sentence.slice(safeEnd)
  const boundaryMatch = tail.match(/[.,;:!?()[\]]/)
  const boundedTail =
    boundaryMatch && boundaryMatch.index !== undefined ? tail.slice(0, boundaryMatch.index) : tail

  const tokenMatches = [...boundedTail.matchAll(/(\s+)([^\s.,;:!?()[\]]+)/g)]
  let endOffset = safeEnd
  let absorbed = 0
  let pendingPrepLen = 0
  let prepHasArticle = false

  for (const m of tokenMatches) {
    if (absorbed >= 4) break
    const word = m[2]
    const low = word.toLowerCase()
    if (STOP_VERBS_RE.test(low)) break

    if (SHORT_PREP_RE.test(low)) {
      if (pendingPrepLen === 0 && absorbed <= 2) {
        pendingPrepLen = m[0].length
        prepHasArticle = false
        continue
      }
      break
    }

    const inPrep = pendingPrepLen > 0
    if (inPrep && !prepHasArticle && SHORT_ART_RE.test(low)) {
      pendingPrepLen += m[0].length
      prepHasArticle = true
      continue
    }

    if (CONJUNCTION_RE.test(low) || (inPrep && (low === 'no' || SHORT_ART_RE.test(low)))) {
      break
    }

    const looksLikeModifier =
      inPrep || UNIT_RE.test(low) || /^\d/.test(low) || ADJ_MODIFIER_RE.test(low)

    if (!looksLikeModifier) break

    endOffset += pendingPrepLen + m[0].length
    absorbed += inPrep ? (prepHasArticle ? 3 : 2) : 1
    pendingPrepLen = 0
    prepHasArticle = false
  }

  const rawSpan = sentence.slice(safeStart, endOffset)
  const leadTrim = rawSpan.length - rawSpan.trimStart().length
  const finalStart = safeStart + leadTrim
  const trimmedText = rawSpan.trim()
  return {
    start: finalStart,
    end: finalStart + trimmedText.length,
    text: trimmedText,
  }
}

/**
 * Agrupación K-Means++ por similitud coseno para ordenar mazos multi-artículo.
 */
export function clusterEmbeddingsKMeans(vectors: number[][], k: number, maxIters = 15): number[] {
  const n = vectors.length
  if (n === 0) return []
  const dim = vectors[0]?.length ?? 0
  if (dim === 0) return new Array<number>(n).fill(0)

  const clusters = Math.max(1, Math.min(k, n))
  if (clusters === 1) return new Array<number>(n).fill(0)

  const normVectors = vectors.map(normalizeVector)
  const centroids: number[][] = [normVectors[0]]
  const chosenIndices = new Set<number>([0])

  while (centroids.length < clusters) {
    let bestIdx = -1
    let bestDist = -Infinity
    for (let i = 0; i < n; i++) {
      if (chosenIndices.has(i)) continue
      let maxSim = -Infinity
      for (const c of centroids) {
        const sim = dot(normVectors[i], c)
        if (sim > maxSim) maxSim = sim
      }
      const dist = 1 - maxSim
      if (dist > bestDist) {
        bestDist = dist
        bestIdx = i
      }
    }
    if (bestIdx === -1) break
    chosenIndices.add(bestIdx)
    centroids.push(normVectors[bestIdx])
  }

  const labels = new Array<number>(n).fill(0)
  for (let iter = 0; iter < maxIters; iter++) {
    let changed = false
    for (let i = 0; i < n; i++) {
      let bestC = 0
      let bestSim = -Infinity
      for (let c = 0; c < centroids.length; c++) {
        const sim = dot(normVectors[i], centroids[c])
        if (sim > bestSim) {
          bestSim = sim
          bestC = c
        }
      }
      if (labels[i] !== bestC) {
        labels[i] = bestC
        changed = true
      }
    }
    if (!changed && iter > 0) break

    for (let c = 0; c < centroids.length; c++) {
      const sum = new Array<number>(dim).fill(0)
      let count = 0
      for (let i = 0; i < n; i++) {
        if (labels[i] !== c) continue
        count++
        const vec = normVectors[i]
        for (let d = 0; d < dim; d++) sum[d] += vec[d] ?? 0
      }
      if (count > 0) {
        centroids[c] = normalizeVector(sum)
      }
    }
  }

  return labels
}

function buildClozeFromEntities(
  plainSentence: string,
  prevPlain: string | undefined,
  sectionTitle: string,
  entities: ClinicalNerEntity[],
): { front: string; back: string } | null {
  const valid = entities
    .filter(
      (e) =>
        Number.isInteger(e.start) &&
        Number.isInteger(e.end) &&
        e.start >= 0 &&
        e.end > e.start &&
        e.end <= plainSentence.length &&
        e.score >= 0.65 &&
        ALLOWED_NER_GROUPS.has(e.entity_group),
    )
    .map((e) => {
      const exp = expandSpanishClinicalSpan(plainSentence, e)
      const bonus = exp.text.includes(' ') ? 0.15 : 0
      return { exp, weight: e.score + bonus }
    })
    .filter((x) => x.exp.text.length >= 4 && x.exp.text.length <= 75)

  if (valid.length === 0) return null
  valid.sort((a, b) => b.weight - a.weight)
  const chosen = valid[0].exp
  const prefixCtx =
    prevPlain && /^(?:sin embargo|no obstante|por lo tanto)\b/i.test(plainSentence)
      ? `${prevPlain.trim()} `
      : ''
  const clozeSent =
    plainSentence.slice(0, chosen.start) +
    `{{c1::${chosen.text}}}` +
    plainSentence.slice(chosen.end)

  return {
    front: `${prefixCtx}${clozeSent}`.trim(),
    back: `**${chosen.text}**\n\n*${sectionTitle}:* ${prefixCtx}${plainSentence}`,
  }
}

function assignClustersAndSort(acceptedCandidates: CandidateWithEmb[]): void {
  const vecs = acceptedCandidates
    .map((c) => c.emb)
    .filter((v): v is number[] => Boolean(v && v.length > 0))
  if (vecs.length !== acceptedCandidates.length) return

  const k = Math.min(6, Math.max(2, Math.round(Math.sqrt(acceptedCandidates.length / 4))))
  const clusterIds = clusterEmbeddingsKMeans(vecs, k)

  const membersByCluster = new Map<number, number[]>()
  clusterIds.forEach((cid, i) => {
    const list = membersByCluster.get(cid) ?? []
    list.push(i)
    membersByCluster.set(cid, list)
  })

  const orderedClusterIds = [...membersByCluster.keys()].sort((a, b) => {
    const sizeDiff = (membersByCluster.get(b)?.length ?? 0) - (membersByCluster.get(a)?.length ?? 0)
    return sizeDiff !== 0 ? sizeDiff : a - b
  })

  const usedLabels = new Set<string>()
  const labelForCluster = new Map<number, string>()

  for (const cid of orderedClusterIds) {
    const indices = membersByCluster.get(cid) ?? []
    const articleCounts = new Map<string, number>()
    const sectionCounts = new Map<string, number>()
    const pairCounts = new Map<string, number>()

    for (const idx of indices) {
      const cand = acceptedCandidates[idx]
      const art = cand.articleTitle.trim()
      const sec = cand.sectionTitle.trim()
      if (art) articleCounts.set(art, (articleCounts.get(art) ?? 0) + 1)
      if (sec) sectionCounts.set(sec, (sectionCounts.get(sec) ?? 0) + 1)
      if (art && sec && sec !== art) {
        const pair = `${art} — ${sec}`
        pairCounts.set(pair, (pairCounts.get(pair) ?? 0) + 1)
      }
    }

    const byFreqDesc = (a: [string, number], b: [string, number]) =>
      b[1] - a[1] || a[0].localeCompare(b[0])

    const candidateLabels = [
      ...[...articleCounts.entries()].sort(byFreqDesc).map(([name]) => name),
      ...[...pairCounts.entries()].sort(byFreqDesc).map(([name]) => name),
      ...[...sectionCounts.entries()].sort(byFreqDesc).map(([name]) => name),
    ]

    let chosen = candidateLabels.find((lbl) => !usedLabels.has(lbl))
    if (!chosen) {
      const baseFallback = `Bloque ${cid + 1}`
      if (!usedLabels.has(baseFallback)) {
        chosen = baseFallback
      } else {
        let suffix = 2
        while (usedLabels.has(`${baseFallback} (${suffix})`)) suffix++
        chosen = `${baseFallback} (${suffix})`
      }
    }

    usedLabels.add(chosen)
    labelForCluster.set(cid, chosen)
  }

  acceptedCandidates.forEach((c, i) => {
    c.clusterId = clusterIds[i]
    c.clusterLabel = labelForCluster.get(clusterIds[i])
  })
  acceptedCandidates.sort((a, b) => (a.clusterId ?? 0) - (b.clusterId ?? 0) || b.score - a.score)
}

export async function buildClinicalMlDeck(
  params: BuildClinicalMlDeckParams,
): Promise<BuildClinicalMlDeckResult> {
  const { articles, existingCards, backend, maxTotalCards = 60 } = params
  const safeMaxTotalCards =
    Number.isFinite(maxTotalCards) && maxTotalCards > 0 ? Math.floor(maxTotalCards) : 60
  const warnings: string[] = []
  const skippedDuplicates: SkippedDuplicateCandidate[] = []

  interface TaggedProse extends ProseCandidateInput {
    nodeId: string
    budgetForArticle: number
  }

  const structuralCandidates: Array<ClinicalMlDeckCandidate & { plainForEmbed: string }> = []
  const tableEmbedTexts: Array<{ nodeId: string; text: string }> = []
  const allProse: TaggedProse[] = []

  for (const art of articles) {
    const parsed = extractStructuredAtomsAndProse(art.articleTitle, art.bodyMd)
    const budget = Math.max(6, estimateFlashcardsFromWords(parsed.cleanMarkdown).estimatedCards)
    for (const item of parsed.structuralItems) {
      structuralCandidates.push({
        ...item.card,
        sourceType: 'local_ml',
        nodeId: art.nodeId,
        articleTitle: art.articleTitle,
        sectionTitle: item.leafSection || item.h2Section || art.articleTitle,
        score: 1.0,
        plainForEmbed: `${item.card.front} ${item.card.back}`,
      })
    }
    for (const tText of parsed.tableDedupTexts) {
      tableEmbedTexts.push({ nodeId: art.nodeId, text: tText })
    }
    for (const p of parsed.proseInputs) {
      allProse.push({ ...p, nodeId: art.nodeId, budgetForArticle: budget })
    }
  }

  if (structuralCandidates.length === 0 && allProse.length === 0) {
    return { candidates: [], skippedDuplicates: [], warnings: [] }
  }

  const existingTexts = existingCards.map((c) => `${c.front} ${c.back}`)
  const existingVecs =
    existingTexts.length > 0
      ? (await backend.embed(existingTexts, 'passage: ')).map(normalizeVector)
      : []
  const tableVecs =
    tableEmbedTexts.length > 0
      ? (
          await backend.embed(
            tableEmbedTexts.map((t) => t.text),
            'passage: ',
          )
        ).map(normalizeVector)
      : []

  const acceptedCandidates: CandidateWithEmb[] = []

  if (structuralCandidates.length > 0) {
    const structVecs = (
      await backend.embed(
        structuralCandidates.map((s) => s.plainForEmbed),
        'passage: ',
      )
    ).map(normalizeVector)
    for (let i = 0; i < structuralCandidates.length; i++) {
      const cand = structuralCandidates[i]
      const vec = structVecs[i] ?? []
      const dupExisting =
        existingVecs.length > 0 &&
        vec.length > 0 &&
        existingCards.some((ex, idx) => {
          const ev = existingVecs[idx]
          return ev !== undefined && ev.length > 0 && ex.node_id === cand.nodeId && dot(vec, ev) >= 0.9
        })
      if (dupExisting) {
        skippedDuplicates.push({
          nodeId: cand.nodeId,
          articleTitle: cand.articleTitle,
          front: cand.front,
          back: cand.back,
          reason: 'already_in_deck',
        })
        continue
      }

      if (acceptedCandidates.length >= safeMaxTotalCards) break

      acceptedCandidates.push({
        front: cand.front,
        back: cand.back,
        sourceType: 'local_ml',
        nodeId: cand.nodeId,
        articleTitle: cand.articleTitle,
        sectionTitle: cand.sectionTitle,
        score: cand.score,
        emb: vec,
      })
    }
  }

  if (allProse.length > 0 && acceptedCandidates.length < safeMaxTotalCards) {
    const proseVecs = (
      await backend.embed(
        allProse.map((p) => stripMarkdownBold(p.rawSentence)),
        'passage: ',
      )
    ).map(normalizeVector)
    const sectionKeys = Array.from(
      new Set(allProse.map((p) => `${p.articleTitle} — ${p.sectionTitle}`)),
    )
    const sectionVecList = (await backend.embed(sectionKeys, 'query: ')).map(normalizeVector)
    const sectionVecMap = new Map(sectionKeys.map((k, idx) => [k, sectionVecList[idx] ?? []]))

    // Centralidad intra-artículo y score híbrido
    const scored = allProse.map((p, idx) => {
      const vec = proseVecs[idx] ?? []
      let centSum = 0
      let centCount = 0
      for (let j = 0; j < allProse.length; j++) {
        if (j !== idx && allProse[j].nodeId === p.nodeId) {
          centSum += Math.max(0, dot(vec, proseVecs[j] ?? []))
          centCount++
        }
      }
      const centrality = centCount > 0 ? centSum / centCount : 1
      const secVec = sectionVecMap.get(`${p.articleTitle} — ${p.sectionTitle}`)
      const secSim = secVec && secVec.length > 0 ? Math.max(0, dot(vec, secVec)) : 0
      const baseSalience = scoreSentenceSalience(p.rawSentence, centrality)
      return { prose: p, vec, score: 0.35 * secSim + baseSalience }
    })

    scored.sort((a, b) => b.score - a.score)

    const usedPerArticle = new Map<string, number>()
    const proseSurviving: typeof scored = []

    for (const item of scored) {
      const dupExisting =
        existingVecs.length > 0 &&
        item.vec.length > 0 &&
        existingCards.some((ex, idx) => {
          const ev = existingVecs[idx]
          return (
            ev !== undefined &&
            ev.length > 0 &&
            ex.node_id === item.prose.nodeId &&
            dot(item.vec, ev) >= 0.9
          )
        })
      if (dupExisting) {
        skippedDuplicates.push({
          nodeId: item.prose.nodeId,
          articleTitle: item.prose.articleTitle,
          front: stripMarkdownBold(item.prose.rawSentence),
          back: item.prose.sectionTitle,
          reason: 'already_in_deck',
        })
        continue
      }

      const dupTable =
        tableVecs.length > 0 &&
        item.vec.length > 0 &&
        tableEmbedTexts.some((tb, idx) => {
          const tv = tableVecs[idx]
          return (
            tv !== undefined &&
            tv.length > 0 &&
            tb.nodeId === item.prose.nodeId &&
            dot(item.vec, tv) >= 0.88
          )
        })
      if (dupTable) {
        skippedDuplicates.push({
          nodeId: item.prose.nodeId,
          articleTitle: item.prose.articleTitle,
          front: stripMarkdownBold(item.prose.rawSentence),
          back: item.prose.sectionTitle,
          reason: 'covered_by_table',
        })
        continue
      }

      if (item.score < 0.42) continue
      const currentCount = usedPerArticle.get(item.prose.nodeId) ?? 0
      if (currentCount >= item.prose.budgetForArticle) continue

      const dupAccepted =
        item.vec.length > 0 &&
        (proseSurviving.some((prev) => prev.vec.length > 0 && dot(item.vec, prev.vec) >= 0.92) ||
          acceptedCandidates.some(
            (prev) =>
              prev.nodeId !== item.prose.nodeId &&
              prev.emb !== undefined &&
              prev.emb.length > 0 &&
              dot(item.vec, prev.emb) >= 0.92,
          ))
      if (dupAccepted) {
        skippedDuplicates.push({
          nodeId: item.prose.nodeId,
          articleTitle: item.prose.articleTitle,
          front: stripMarkdownBold(item.prose.rawSentence),
          back: item.prose.sectionTitle,
          reason: 'duplicate_across_articles',
        })
        continue
      }

      if (acceptedCandidates.length + proseSurviving.length >= safeMaxTotalCards) break

      proseSurviving.push(item)
      usedPerArticle.set(item.prose.nodeId, currentCount + 1)
    }

    // Identificar oraciones que requieren NER (ni Reverse QG ni negrita explícita)
    const pendingNerIndices: number[] = []
    const builtContent = new Array<{ front: string; back: string } | null>(
      proseSurviving.length,
    ).fill(null)

    for (let i = 0; i < proseSurviving.length; i++) {
      const p = proseSurviving[i].prose
      const plain = stripMarkdownBold(p.rawSentence)
      const qg = tryReverseQg(plain, p.articleTitle, p.sectionTitle)
      if (qg) {
        builtContent[i] = qg
        continue
      }
      if (/\*\*[^*]{4,85}\*\*/.test(p.rawSentence)) {
        const boldCloze = tryBuildClozeCard(p.rawSentence, p.prevPlainSentence, p.sectionTitle)
        if (boldCloze) {
          builtContent[i] = boldCloze
          continue
        }
      }
      pendingNerIndices.push(i)
    }

    let nerEntitiesByPendingIdx: ClinicalNerEntity[][] = []
    if (pendingNerIndices.length > 0) {
      try {
        nerEntitiesByPendingIdx = await backend.ner(
          pendingNerIndices.map((idx) => stripMarkdownBold(proseSurviving[idx].prose.rawSentence)),
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'No se pudo cargar el modelo NER clínico.'
        warnings.push(`NER clínico no disponible (${msg}); usando extracción por reglas y negritas.`)
      }
    }

    pendingNerIndices.forEach((origIdx, nerPos) => {
      const p = proseSurviving[origIdx].prose
      const plain = stripMarkdownBold(p.rawSentence)
      const ents = nerEntitiesByPendingIdx[nerPos] ?? []
      builtContent[origIdx] =
        buildClozeFromEntities(plain, p.prevPlainSentence, p.sectionTitle, ents) ??
        tryBuildClozeCard(p.rawSentence, p.prevPlainSentence, p.sectionTitle)
    })

    proseSurviving.forEach((item, idx) => {
      const content = builtContent[idx]
      if (!content) return
      acceptedCandidates.push({
        front: content.front,
        back: content.back,
        sourceType: 'local_ml',
        nodeId: item.prose.nodeId,
        articleTitle: item.prose.articleTitle,
        sectionTitle: item.prose.sectionTitle,
        score: item.score,
        emb: item.vec,
      })
    })
  }

  // Clustering temático cuando es un mazo de carpeta multi-artículo
  if (articles.length > 1 && acceptedCandidates.length >= 6) {
    assignClustersAndSort(acceptedCandidates)
  }

  return {
    candidates: acceptedCandidates.map((c) => ({
      front: c.front,
      back: c.back,
      sourceType: c.sourceType,
      nodeId: c.nodeId,
      articleTitle: c.articleTitle,
      sectionTitle: c.sectionTitle,
      ...(c.clusterId !== undefined ? { clusterId: c.clusterId } : {}),
      ...(c.clusterLabel !== undefined ? { clusterLabel: c.clusterLabel } : {}),
      score: c.score,
    })),
    skippedDuplicates,
    warnings,
  }
}
