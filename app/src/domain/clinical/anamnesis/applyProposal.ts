import type { AnamnesisSectionDef } from '../types'
import type { AnamnesisSectionProposal } from './types'

export function applyAnamnesisProposal(
  currentData: Record<string, string>,
  sections: readonly AnamnesisSectionDef[],
  proposals: readonly AnamnesisSectionProposal[],
): Record<string, string> {
  const validKeys = new Set(sections.map((s) => s.key))
  const next: Record<string, string> = { ...currentData }

  for (const proposal of proposals) {
    if (!validKeys.has(proposal.sectionKey)) continue
    if (proposal.mode === 'skip') continue

    const incoming = proposal.text.trim()
    if (proposal.mode === 'replace') {
      next[proposal.sectionKey] = incoming
      continue
    }

    // mode === 'add'
    if (!incoming) continue
    const existing = (next[proposal.sectionKey] ?? '').trim()
    next[proposal.sectionKey] = existing ? `${existing}\n${incoming}` : incoming
  }

  return next
}
