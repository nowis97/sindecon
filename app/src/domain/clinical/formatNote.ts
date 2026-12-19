import { ENCOUNTER_TYPE_LABELS, type ClinicalEncounterRow } from './types'

export function formatEncounterNote(encounter: ClinicalEncounterRow): string {
  const typeLabel = ENCOUNTER_TYPE_LABELS[encounter.encounter_type]
  const alias = encounter.alias.trim()
  const titleBase = `${encounter.template_title_snapshot} (${typeLabel})`
  const header = alias ? `# ${alias} — ${titleBase}` : `# ${titleBase}`
  const blocks: string[] = [header]

  const anamnesisLines: string[] = []
  for (const sec of encounter.sections_snapshot.anamnesis_sections) {
    const val = (encounter.anamnesis_sections_data[sec.key] ?? '').trim()
    if (val) {
      anamnesisLines.push(`**${sec.label}:** ${val}`)
    }
  }
  if (anamnesisLines.length > 0) {
    blocks.push(`## Anamnesis\n${anamnesisLines.join('\n')}`)
  }

  const vitalParts: string[] = []
  for (const vs of encounter.sections_snapshot.vital_signs) {
    if (!vs.enabled) continue
    const val = (encounter.vital_signs_data[vs.key] ?? '').trim()
    if (!val) continue
    vitalParts.push(vs.unit ? `${vs.label}: ${val} ${vs.unit}` : `${vs.label}: ${val}`)
  }
  if (vitalParts.length > 0) {
    blocks.push(`## Signos vitales\n${vitalParts.join(' · ')}`)
  }

  const segmentLines: string[] = []
  for (const seg of encounter.sections_snapshot.physical_exam_segments) {
    if (!seg.enabled) continue
    const val = (encounter.physical_exam_data[seg.key] ?? '').trim()
    if (val) {
      segmentLines.push(`**${seg.label}:** ${val}`)
    }
  }
  if (segmentLines.length > 0) {
    blocks.push(`## Examen físico segmentario\n${segmentLines.join('\n')}`)
  }

  const dxLines: string[] = []
  for (const dx of encounter.diagnoses) {
    const label = dx.label.trim()
    if (!label) continue
    if (dx.system === 'icd11' && dx.code?.trim()) {
      dxLines.push(`- ${label} [CIE-11: ${dx.code.trim()}]`)
    } else {
      dxLines.push(`- ${label}`)
    }
  }
  if (dxLines.length > 0) {
    blocks.push(`## Hipótesis diagnósticas\n${dxLines.join('\n')}`)
  }

  const examLines: string[] = []
  for (const ex of encounter.pertinent_exams) {
    if (!ex.selected) continue
    const name = ex.name.trim()
    if (!name) continue
    const notes = ex.notes?.trim()
    examLines.push(notes ? `- ${name} (${notes})` : `- ${name}`)
  }
  if (examLines.length > 0) {
    blocks.push(`## Exámenes pertinentes\n${examLines.join('\n')}`)
  }

  const plan = encounter.plan_notes.trim()
  if (plan) {
    blocks.push(`## Plan / Indicaciones\n${plan}`)
  }

  return blocks.join('\n\n')
}
