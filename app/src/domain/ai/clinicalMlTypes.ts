export interface ClinicalNerEntity {
  word: string
  entity_group: string
  score: number
  start: number
  end: number
}

export interface RawNerEntity {
  word: string
  entity_group?: string
  entity?: string
  score: number
  start?: number
  end?: number
}

export interface ZeroShotResult {
  sequence: string
  labels: string[]
  scores: number[]
}

export interface ClinicalMlProgress {
  stage: 'downloading' | 'loading' | 'inferring' | 'complete' | 'error'
  model: 'embeddings' | 'ner' | 'zero_shot'
  text: string
  progress: number
}

export interface ClinicalMlBackend {
  embed(texts: string[], prefix: 'query: ' | 'passage: '): Promise<number[][]>
  ner(sentences: string[]): Promise<ClinicalNerEntity[][]>
  classifyZeroShot?(
    texts: string[],
    candidateLabels: string[],
    options?: { hypothesisTemplate?: string; multiLabel?: boolean },
  ): Promise<ZeroShotResult[]>
}

export type WorkerRequestMessage =
  | {
      id: number
      type: 'EMBED_BATCH'
      texts: string[]
      prefix: 'query: ' | 'passage: '
      modelId: string
    }
  | {
      id: number
      type: 'NER_BATCH'
      sentences: string[]
      modelId: string
    }
  | {
      id: number
      type: 'ZERO_SHOT_BATCH'
      texts: string[]
      candidateLabels: string[]
      hypothesisTemplate?: string
      multiLabel?: boolean
      modelId: string
    }
  | {
      id: number
      type: 'DISPOSE'
    }

export type WorkerResponseMessage =
  | { id: number; ok: true; type: 'EMBED_BATCH'; vectors: number[][] }
  | { id: number; ok: true; type: 'NER_BATCH'; entities: ClinicalNerEntity[][] }
  | { id: number; ok: true; type: 'ZERO_SHOT_BATCH'; results: ZeroShotResult[] }
  | { id: number; ok: true; type: 'DISPOSE' }
  | { id: number; ok: false; error: string }
  | { id: -1; type: 'PROGRESS'; progress: ClinicalMlProgress }

/**
 * Resuelve offsets de carácter (`start`, `end`) para salidas de `TokenClassificationPipeline`
 * cuando `@huggingface/transformers` omite los índices de inicio y fin.
 */
export function alignNerEntitiesToSentence(
  sentence: string,
  rawEntities: RawNerEntity[],
): ClinicalNerEntity[] {
  if (!sentence || rawEntities.length === 0) return []

  const lowerSentence = sentence.toLowerCase()
  const aligned: ClinicalNerEntity[] = []
  let cursor = 0

  for (const raw of rawEntities) {
    const entityGroup = raw.entity_group ?? raw.entity ?? 'ENTITY'
    const hasValidOffsets =
      typeof raw.start === 'number' &&
      typeof raw.end === 'number' &&
      Number.isInteger(raw.start) &&
      Number.isInteger(raw.end) &&
      raw.start >= 0 &&
      raw.start < raw.end &&
      raw.end <= sentence.length

    if (hasValidOffsets) {
      const start = raw.start as number
      const end = raw.end as number
      cursor = Math.max(cursor, end)
      aligned.push({
        word: raw.word,
        entity_group: entityGroup,
        score: raw.score,
        start,
        end,
      })
      continue
    }

    const needle = raw.word.trim()
    if (!needle) continue

    const lowerNeedle = needle.toLowerCase()
    let idx = sentence.indexOf(needle, cursor)
    if (idx === -1) {
      idx = lowerSentence.indexOf(lowerNeedle, cursor)
    }
    if (idx === -1) {
      idx = sentence.indexOf(needle)
    }
    if (idx === -1) {
      idx = lowerSentence.indexOf(lowerNeedle)
    }

    if (idx === -1) continue

    const start = idx
    const end = Math.min(sentence.length, idx + needle.length)
    if (end > cursor) {
      cursor = end
    }
    aligned.push({
      word: sentence.slice(start, end),
      entity_group: entityGroup,
      score: raw.score,
      start,
      end,
    })
  }

  return aligned
}
