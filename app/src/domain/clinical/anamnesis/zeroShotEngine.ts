import type { ZeroShotResult } from '../../ai/clinicalMlTypes'
import type { AnamnesisSectionDef } from '../types'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export const ZERO_SHOT_HYPOTHESIS_TEMPLATE = 'Esta frase clínica corresponde a {}.'
export const ZERO_SHOT_MIN_SCORE = 0.35
export const ZERO_SHOT_MIN_MARGIN = 0.08

export type ZeroShotClassifyFn = (
  texts: string[],
  candidateLabels: string[],
  options?: { hypothesisTemplate?: string; multiLabel?: boolean },
) => Promise<ZeroShotResult[]>

/**
 * Construye etiquetas únicas para clasificación zero-shot y su mapa inverso a `section.key`.
 */
export function buildUniqueZeroShotLabels(sections: readonly AnamnesisSectionDef[]): {
  labels: string[]
  labelToKey: Map<string, string>
} {
  const counts = new Map<string, number>()
  for (const s of sections) {
    const norm = s.label.trim().toLowerCase()
    counts.set(norm, (counts.get(norm) ?? 0) + 1)
  }

  const used = new Set<string>()
  const labels: string[] = []
  const labelToKey = new Map<string, string>()

  sections.forEach((sec, idx) => {
    const base = sec.label.trim()
    const isDuplicate = (counts.get(base.toLowerCase()) ?? 0) > 1
    let candidate = isDuplicate && sec.hint?.trim() ? `${base} (${sec.hint.trim()})` : base
    let suffix = idx + 1
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base} #${suffix++}`
    }
    used.add(candidate.toLowerCase())
    labels.push(candidate)
    labelToKey.set(candidate, sec.key)
  })

  return { labels, labelToKey }
}

/**
 * Clasifica segmentos clínicos contra las secciones de anamnesis usando un clasificador zero-shot NLI.
 */
export async function orderAnamnesisWithZeroShot(
  segments: readonly string[],
  sections: readonly AnamnesisSectionDef[],
  classify: ZeroShotClassifyFn,
): Promise<AnamnesisOrderingResult> {
  if (segments.length === 0 || sections.length === 0) {
    return { engine: 'zero_shot_nli', segments: [], warnings: [] }
  }

  const { labels, labelToKey } = buildUniqueZeroShotLabels(sections)
  const rawResults = await classify([...segments], labels, {
    hypothesisTemplate: ZERO_SHOT_HYPOTHESIS_TEMPLATE,
    multiLabel: false,
  })

  const output: AnamnesisSegment[] = segments.map((text, i) => {
    const res = rawResults[i]
    const topLabel = res?.labels?.[0]
    const topScore = res?.scores?.[0] ?? 0
    const secondScore = res?.scores?.[1] ?? 0
    const key = topLabel ? (labelToKey.get(topLabel) ?? null) : null
    // Con menos de 3 secciones las probabilidades son complementarias y el margen no aplica igual.
    const marginOk = sections.length < 3 || topScore - secondScore >= ZERO_SHOT_MIN_MARGIN

    if (key && topScore >= ZERO_SHOT_MIN_SCORE && marginOk) {
      return {
        id: `seg-${i}`,
        text,
        sectionKey: key,
        confidence: topScore,
        source: 'zero_shot_nli',
      }
    }
    return {
      id: `seg-${i}`,
      text,
      sectionKey: null,
      confidence: Math.max(0, topScore),
      source: 'zero_shot_nli',
    }
  })

  return { engine: 'zero_shot_nli', segments: output, warnings: [] }
}
