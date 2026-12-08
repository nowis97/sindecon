import { normalizePharmaText, type CatalogIndex } from './catalog'
import { resolveMedications } from './resolver'
import type { PatientContext, PatientMedicationInput, ResolutionResult } from './types'

export interface PharmaSuggestion {
  kind: 'drug' | 'combination'
  drugId?: string
  comboId?: string
  label: string
  subtitle?: string
}

export interface PatientContextParts {
  medications: PatientMedicationInput[]
  conditionCodes: string[]
  ageYears: string
  eGfr: string
  qtcMs: string
  pregnant: boolean
  breastfeeding: boolean
  childPugh: '' | 'A' | 'B' | 'C'
}

const MIN_SUGGESTION_QUERY = 2
const MIN_INDEXED_NAME = 4

function suggestionKey(item: PharmaSuggestion): string {
  return item.kind === 'drug' ? `drug:${item.drugId}` : `combo:${item.comboId}`
}

/**
 * Sugerencias de autocompletado sobre el catálogo local (fármacos y combinaciones),
 * priorizando coincidencias por prefijo y respetando un límite máximo.
 */
export function suggestMedications(
  query: string,
  catalogIndex: CatalogIndex,
  limit = 8,
): PharmaSuggestion[] {
  if (limit <= 0) return []
  const key = normalizePharmaText(query)
  if (key.length < MIN_SUGGESTION_QUERY) return []

  const prefix: PharmaSuggestion[] = []
  const substring: PharmaSuggestion[] = []
  const seenPrefix = new Set<string>()
  const seenSubstring = new Set<string>()

  const recordMatch = (isPrefix: boolean, suggestion: PharmaSuggestion) => {
    const dedupeKey = suggestionKey(suggestion)
    if (isPrefix) {
      if (seenPrefix.has(dedupeKey)) return
      seenPrefix.add(dedupeKey)
      prefix.push(suggestion)
      return
    }
    if (seenPrefix.has(dedupeKey) || seenSubstring.has(dedupeKey)) return
    seenSubstring.add(dedupeKey)
    substring.push(suggestion)
  }

  for (const [indexedName, drugs] of catalogIndex.drugsByNormalizedName.entries()) {
    if (!indexedName.includes(key)) continue
    const isPrefix = indexedName.startsWith(key)
    for (const drug of drugs) {
      recordMatch(isPrefix, {
        kind: 'drug',
        drugId: drug.id,
        label: drug.inn,
        subtitle: drug.atcCodes[0],
      })
    }
  }

  for (const [indexedName, combos] of catalogIndex.combosByNormalizedName.entries()) {
    if (indexedName.length < MIN_INDEXED_NAME) continue
    if (!indexedName.includes(key)) continue
    const isPrefix = indexedName.startsWith(key)
    for (const combo of combos) {
      recordMatch(isPrefix, {
        kind: 'combination',
        comboId: combo.id,
        label: combo.displayName,
        subtitle: combo.atcCode,
      })
    }
  }

  const remaining = substring.filter((item) => !seenPrefix.has(suggestionKey(item)))

  return [...prefix, ...remaining].slice(0, limit)
}

/**
 * Divide un bloque de texto pegado en entradas individuales de fármaco,
 * separando por líneas y por `,` / `;`, descartando fragmentos vacíos.
 */
export function splitPastedMedicationText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => line.split(/[;,]/))
    .map((fragment) => fragment.trim())
    .filter((fragment) => fragment.length > 0)
}

/**
 * Resuelve un bloque de texto pegado (receta, nota o evolución) en principios activos.
 */
export function resolvePastedText(text: string, catalogIndex: CatalogIndex): ResolutionResult {
  return resolveMedications(splitPastedMedicationText(text), catalogIndex)
}

/**
 * Convierte un input numérico de formulario en `number | undefined`.
 * Un campo vacío o inválido NUNCA debe convertirse en `0` (evita falsos positivos renales).
 */
export function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  if (!/^-?\d+(?:[.,]\d+)?$/.test(trimmed)) return undefined
  const value = Number(trimmed.replace(',', '.'))
  if (!Number.isFinite(value)) return undefined
  return value === 0 ? 0 : value
}

function parseNonNegativeNumber(raw: string): number | undefined {
  const value = parseOptionalNumber(raw)
  return value !== undefined && value >= 0 ? value : undefined
}

/**
 * Construye el perfil anónimo del paciente a partir del estado del formulario.
 */
export function buildPatientContext(parts: PatientContextParts): PatientContext {
  const conditions = Array.from(
    new Set(parts.conditionCodes.map((code) => code.trim()).filter((code) => code.length > 0)),
  )

  return {
    medications: parts.medications,
    conditions,
    clinicalFlags: {
      ageYears: parseNonNegativeNumber(parts.ageYears),
      eGfr: parseNonNegativeNumber(parts.eGfr),
      childPugh: parts.childPugh === '' ? undefined : parts.childPugh,
      qtcMs: parseNonNegativeNumber(parts.qtcMs),
      pregnant: parts.pregnant,
      breastfeeding: parts.breastfeeding,
    },
  }
}
