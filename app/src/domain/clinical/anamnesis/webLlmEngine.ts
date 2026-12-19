import type { AnamnesisSectionDef, EncounterType } from '../types'
import { segmentClinicalAnamnesis } from './segmenter'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export function parseWebLlmAnamnesisJson(
  rawResponse: string,
  validKeys: ReadonlySet<string>,
): {
  draftBySection: Record<string, string>
  unclassified: string[]
  warnings: string[]
} {
  const warnings: string[] = []
  const draftBySection: Record<string, string> = {}
  const unclassified: string[] = []
  const unknownUnclassified: string[] = []

  const fenced = rawResponse.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : rawResponse.trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) {
    return {
      draftBySection,
      unclassified,
      warnings: ['La IA local no devolvió un JSON válido; se conservó el relato en "Sin clasificar".'],
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1))
  } catch {
    return {
      draftBySection,
      unclassified,
      warnings: ['No se pudo leer la respuesta JSON de la IA local; se conservó el relato en "Sin clasificar".'],
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      draftBySection,
      unclassified,
      warnings: ['Formato inesperado de respuesta de la IA local; se conservó el relato en "Sin clasificar".'],
    }
  }

  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (key === 'unclassified') {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string' && item.trim()) unclassified.push(item.trim())
        }
      } else if (typeof value === 'string' && value.trim()) {
        unclassified.push(value.trim())
      }
      continue
    }

    const strVal =
      typeof value === 'string'
        ? value.trim()
        : Array.isArray(value)
          ? value.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).join('\n')
          : ''
    if (!strVal) continue

    if (validKeys.has(key)) {
      draftBySection[key] = strVal
    } else {
      unknownUnclassified.push(strVal)
      warnings.push(`La IA local devolvió la clave desconocida "${key}"; su texto pasó a "Sin clasificar".`)
    }
  }

  return {
    draftBySection,
    unclassified: [...unclassified, ...unknownUnclassified],
    warnings,
  }
}

function buildWebLlmPrompt(
  rawText: string,
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
): string {
  const keysList = sections
    .map((s) => `- "${s.key}": ${s.label}${s.hint ? ` (${s.hint})` : ''}`)
    .join('\n')

  return [
    `Eres un asistente médico local. Ordena el siguiente relato clínico (tipo: ${encounterType}) en las secciones exactas de la plantilla.`,
    'REGLAS ESTRICTAS:',
    '1. PROHIBIDO inventar síntomas, dosis, fechas, valores o antecedentes que no estén escritos en el relato.',
    '2. Si una frase mezcla temas distintos, puedes separarla en las secciones correspondientes sin alterar los hechos.',
    '3. Devuelve ÚNICAMENTE un objeto JSON válido con las claves exactas indicadas abajo más "unclassified" (array de strings).',
    'Claves permitidas:',
    keysList,
    '- "unclassified": array de frases que no encajan claramente.',
    '',
    'Relato original:',
    rawText,
  ].join('\n')
}

export async function orderAnamnesisWithWebLlm(
  rawText: string,
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
  runPrompt: (prompt: string, maxTokens: number) => Promise<string>,
): Promise<AnamnesisOrderingResult> {
  const validKeys = new Set(sections.map((s) => s.key))
  const maxTokens = Math.min(1200, Math.max(400, sections.length * 140))
  const prompt = buildWebLlmPrompt(rawText, sections, encounterType)
  const rawResponse = await runPrompt(prompt, maxTokens)
  const parsed = parseWebLlmAnamnesisJson(rawResponse, validKeys)

  const hasAnyContent =
    Object.keys(parsed.draftBySection).length > 0 || parsed.unclassified.length > 0

  if (!hasAnyContent) {
    const fallback = segmentClinicalAnamnesis(rawText)
    const segments: AnamnesisSegment[] = fallback.segments.map((text, i) => ({
      id: `seg-${i}`,
      text,
      sectionKey: null,
      confidence: 0,
      source: 'webllm',
    }))
    return {
      engine: 'webllm',
      segments,
      draftBySection: {},
      warnings: [...parsed.warnings, ...fallback.warnings],
    }
  }

  const segments: AnamnesisSegment[] = parsed.unclassified.map((text, i) => ({
    id: `uncls-${i}`,
    text,
    sectionKey: null,
    confidence: 0,
    source: 'webllm',
  }))

  return {
    engine: 'webllm',
    segments,
    draftBySection: parsed.draftBySection,
    warnings: parsed.warnings,
  }
}
