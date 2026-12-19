import type { AnamnesisSectionDef } from '../types'
import type {
  AnamnesisApplyMode,
  AnamnesisOrderingResult,
  AnamnesisSectionProposal,
} from './types'

function defaultModeForProposed(
  proposedText: string,
  existingText: string | undefined,
): AnamnesisApplyMode {
  if (!proposedText.trim()) return 'skip'
  return existingText?.trim() ? 'add' : 'replace'
}

export function buildInitialAnamnesisModes(
  sections: readonly AnamnesisSectionDef[],
  currentData: Record<string, string>,
  result: AnamnesisOrderingResult,
): Record<string, AnamnesisApplyMode> {
  const modes: Record<string, AnamnesisApplyMode> = {}
  for (const sec of sections) {
    const proposed =
      result.engine === 'webllm'
        ? (result.draftBySection?.[sec.key] ?? '')
        : result.segments
            .filter((s) => s.sectionKey === sec.key)
            .map((s) => s.text)
            .join('\n')
    modes[sec.key] = defaultModeForProposed(proposed, currentData[sec.key])
  }
  return modes
}

export function moveAnamnesisFragment(
  state: {
    result: AnamnesisOrderingResult
    webLlmDrafts: Record<string, string>
    modes: Record<string, AnamnesisApplyMode>
  },
  segmentId: string,
  targetKey: string,
  currentData: Record<string, string>,
): {
  result: AnamnesisOrderingResult
  webLlmDrafts: Record<string, string>
  modes: Record<string, AnamnesisApplyMode>
} {
  const target = targetKey.trim()
  const segment = state.result.segments.find((s) => s.id === segmentId)
  if (!segment) return state

  const nextModes = { ...state.modes }
  const activateTargetMode = (key: string) => {
    if (!nextModes[key] || nextModes[key] === 'skip') {
      nextModes[key] = currentData[key]?.trim() ? 'add' : 'replace'
    }
  }

  if (state.result.engine === 'webllm' && target) {
    const prevDraft = (state.webLlmDrafts[target] ?? '').trim()
    const appended = segment.text.trim()
    const nextDraft = prevDraft ? `${prevDraft}\n${appended}` : appended
    activateTargetMode(target)
    return {
      result: {
        ...state.result,
        segments: state.result.segments.filter((s) => s.id !== segmentId),
      },
      webLlmDrafts: {
        ...state.webLlmDrafts,
        [target]: nextDraft,
      },
      modes: nextModes,
    }
  }

  const nextSectionKey = target || null
  const nextSegments = state.result.segments.map((s) =>
    s.id === segmentId ? { ...s, sectionKey: nextSectionKey } : s,
  )
  if (
    segment.sectionKey &&
    segment.sectionKey !== nextSectionKey &&
    nextModes[segment.sectionKey] !== 'skip' &&
    !nextSegments.some((s) => s.sectionKey === segment.sectionKey)
  ) {
    nextModes[segment.sectionKey] = 'skip'
  }
  if (nextSectionKey) {
    activateTargetMode(nextSectionKey)
  }

  return {
    result: {
      ...state.result,
      segments: nextSegments,
    },
    webLlmDrafts: state.webLlmDrafts,
    modes: nextModes,
  }
}

export function buildAnamnesisProposals(
  sections: readonly AnamnesisSectionDef[],
  result: AnamnesisOrderingResult,
  webLlmDrafts: Record<string, string>,
  modes: Record<string, AnamnesisApplyMode>,
): AnamnesisSectionProposal[] {
  return sections.map((sec) => {
    const text =
      result.engine === 'webllm'
        ? (webLlmDrafts[sec.key] ?? '').trim()
        : result.segments
            .filter((s) => s.sectionKey === sec.key)
            .map((s) => s.text)
            .join('\n')
            .trim()
    return {
      sectionKey: sec.key,
      text,
      mode: modes[sec.key] ?? 'skip',
    }
  })
}
