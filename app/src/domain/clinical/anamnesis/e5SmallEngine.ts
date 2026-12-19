import { cosineSimilarityDense } from '../../ai/vectorMath'
import type { AnamnesisSectionDef, EncounterType } from '../types'
import { buildSectionCanonicalHints, orderAnamnesisWithRules } from './rulesEngine'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export const E5_MIN_SCORE = 0.78
export const E5_MIN_MARGIN = 0.03

export type EmbedFn = (
  texts: string[],
  prefix: 'query: ' | 'passage: ',
) => Promise<number[][]>

export async function orderAnamnesisWithE5Small(
  segments: readonly string[],
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
  embed: EmbedFn,
): Promise<AnamnesisOrderingResult> {
  if (segments.length === 0 || sections.length === 0) {
    return { engine: 'e5_small', segments: [], warnings: [] }
  }

  const prototypes = sections.map((sec) => {
    const hints = buildSectionCanonicalHints(sec).slice(0, 10).join(', ')
    return [sec.label, sec.hint ?? '', hints].filter(Boolean).join('. ')
  })

  const [protoVectors, segVectors] = await Promise.all([
    embed(prototypes, 'passage: '),
    embed([...segments], 'query: '),
  ])

  const rulesFallback = orderAnamnesisWithRules(segments, sections, encounterType)
  const rulePickById = new Map(rulesFallback.segments.map((s) => [s.id, s.sectionKey]))
  const output: AnamnesisSegment[] = []

  for (let i = 0; i < segments.length; i++) {
    const text = segments[i]
    const vec = segVectors[i] ?? []
    const ranked = sections
      .map((sec, idx) => ({
        key: sec.key,
        score: cosineSimilarityDense(vec, protoVectors[idx] ?? []),
      }))
      .sort((a, b) => b.score - a.score)

    const best = ranked[0]
    const second = ranked[1]
    if (!best || best.score < E5_MIN_SCORE) {
      output.push({
        id: `seg-${i}`,
        text,
        sectionKey: null,
        confidence: best ? Math.max(0, best.score) : 0,
        source: 'e5_small',
      })
      continue
    }

    const margin = second ? best.score - second.score : 1
    if (margin >= E5_MIN_MARGIN) {
      output.push({
        id: `seg-${i}`,
        text,
        sectionKey: best.key,
        confidence: best.score,
        source: 'e5_small',
      })
      continue
    }

    // Desempate transparente con rulesEngine únicamente entre candidatas empatadas
    const rulePick = rulePickById.get(`seg-${i}`) ?? null
    const tiedKeys = new Set(
      ranked.filter((r) => best.score - r.score < E5_MIN_MARGIN).map((r) => r.key),
    )
    output.push({
      id: `seg-${i}`,
      text,
      sectionKey: rulePick && tiedKeys.has(rulePick) ? rulePick : null,
      confidence: best.score,
      source: 'e5_small',
    })
  }

  return { engine: 'e5_small', segments: output, warnings: [] }
}
