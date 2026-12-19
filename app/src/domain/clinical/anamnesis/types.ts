export type AnamnesisEngineId = 'rules' | 'e5_small' | 'zero_shot_nli' | 'webllm'

export type AnamnesisApplyMode = 'add' | 'replace' | 'skip'

export interface AnamnesisSegment {
  id: string
  text: string
  sectionKey: string | null
  confidence: number
  source: AnamnesisEngineId
}

export interface AnamnesisOrderingResult {
  engine: AnamnesisEngineId
  segments: AnamnesisSegment[]
  warnings: string[]
  draftBySection?: Record<string, string>
}

export interface AnamnesisSectionProposal {
  sectionKey: string
  text: string
  mode: AnamnesisApplyMode
}
