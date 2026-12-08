import { normalizePharmaText, stripTrailingDosageText, type CatalogIndex } from './catalog'
import type { MissingFlag, UncoveredRule } from './coverage'
import { resolveMedications } from './resolver'
import type {
  AlertSeverity,
  DrugEntry,
  EvaluationReport,
  PatientContext,
  PatientMedicationInput,
  ResolutionResult,
} from './types'

export type PharmaTriState = '' | 'yes' | 'no'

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
  pregnant: PharmaTriState | boolean
  breastfeeding: PharmaTriState | boolean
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

function resolveTriStateFlag(value: PharmaTriState | boolean): boolean | undefined {
  if (value === true || value === 'yes') return true
  if (value === false || value === 'no') return false
  return undefined
}

function damerauLevenshtein(a: string, b: string, maxDist: number): number {
  const lenA = a.length
  const lenB = b.length
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1
  if (a === b) return 0

  let prev2 = new Array<number>(lenB + 1).fill(0)
  let prev = Array.from({ length: lenB + 1 }, (_, j) => j)
  let curr = new Array<number>(lenB + 1).fill(0)

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i
    let rowMin = curr[0]
    for (let j = 1; j <= lenB; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, prev2[j - 2] + 1)
      }
      curr[j] = best
      if (best < rowMin) rowMin = best
    }
    if (rowMin > maxDist) return maxDist + 1
    const nextPrev2 = prev2
    prev2 = prev
    prev = curr
    curr = nextPrev2
  }

  return prev[lenB]
}

/**
 * Sugiere coincidencias cercanas en el catálogo para entradas con posibles errores tipográficos,
 * sin resolverlas automáticamente.
 */
export function suggestClosestMedications(
  query: string,
  catalogIndex: CatalogIndex,
  limit = 3,
): PharmaSuggestion[] {
  if (limit <= 0) return []
  const key = stripTrailingDosageText(normalizePharmaText(query))
  if (key.length < 3) return []

  const maxDist = key.length >= 7 ? 2 : 1
  const candidates: Array<{ distance: number; lenDiff: number; suggestion: PharmaSuggestion }> = []

  for (const [indexedName, drugs] of catalogIndex.drugsByNormalizedName.entries()) {
    if (indexedName.length < 3) continue
    const distance = damerauLevenshtein(key, indexedName, maxDist)
    if (distance > maxDist) continue
    const lenDiff = Math.abs(indexedName.length - key.length)
    for (const drug of drugs) {
      candidates.push({
        distance,
        lenDiff,
        suggestion: {
          kind: 'drug',
          drugId: drug.id,
          label: drug.inn,
          subtitle: drug.atcCodes[0],
        },
      })
    }
  }

  for (const [indexedName, combos] of catalogIndex.combosByNormalizedName.entries()) {
    if (indexedName.length < MIN_INDEXED_NAME) continue
    const distance = damerauLevenshtein(key, indexedName, maxDist)
    if (distance > maxDist) continue
    const lenDiff = Math.abs(indexedName.length - key.length)
    for (const combo of combos) {
      candidates.push({
        distance,
        lenDiff,
        suggestion: {
          kind: 'combination',
          comboId: combo.id,
          label: combo.displayName,
          subtitle: combo.atcCode,
        },
      })
    }
  }

  candidates.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.lenDiff - b.lenDiff ||
      a.suggestion.label.localeCompare(b.suggestion.label),
  )

  const seen = new Set<string>()
  const unique: PharmaSuggestion[] = []
  for (const item of candidates) {
    const k = suggestionKey(item.suggestion)
    if (seen.has(k)) continue
    seen.add(k)
    unique.push(item.suggestion)
    if (unique.length >= limit) break
  }

  return unique
}

const SUMMARY_FLAG_LABEL: Record<MissingFlag, string> = {
  ageYears: 'edad',
  eGfr: 'eGFR',
  childPugh: 'Child-Pugh',
  pregnant: 'embarazo',
  breastfeeding: 'lactancia',
  qtcMs: 'QTc',
}

const SUMMARY_SEVERITY_LABEL: Record<AlertSeverity, string> = {
  critical: 'Crítica',
  high: 'Alta',
  moderate: 'Moderada',
  info: 'Informativa',
}

/**
 * Formatea un resumen clínico anónimo en texto plano listo para copiar a ficha o evolución.
 */
export function formatClinicalSummary(parts: {
  resolvedDrugs: readonly DrugEntry[]
  conditionLabels: readonly string[]
  report: EvaluationReport
  uncoveredRules: readonly UncoveredRule[]
  unresolvedQueries: readonly string[]
}): string {
  const lines: string[] = ['Revisión farmacoterapéutica SINDECON (sesión anónima)']
  const uniqueDrugs = Array.from(new Map(parts.resolvedDrugs.map((d) => [d.id, d.inn])).values())
  lines.push(`Esquema (${uniqueDrugs.length} principios activos): ${uniqueDrugs.join(', ') || 'ninguno'}`)

  if (parts.conditionLabels.length > 0) {
    lines.push(`Condiciones activas: ${parts.conditionLabels.join(', ')}`)
  }

  const priorityAlerts = parts.report.alerts.filter(
    (a) => a.severity === 'critical' || a.severity === 'high' || a.severity === 'moderate',
  )
  if (priorityAlerts.length > 0) {
    lines.push(`Alertas (${priorityAlerts.length}):`)
    for (const alert of priorityAlerts) {
      lines.push(
        `- [${SUMMARY_SEVERITY_LABEL[alert.severity]}] ${alert.title}: ${alert.recommendedAction}`,
      )
    }
  } else {
    lines.push('Alertas críticas/altas/moderadas: ninguna detectada en catálogo actual.')
  }

  if (parts.uncoveredRules.length > 0) {
    const missingFlags = Array.from(
      new Set(parts.uncoveredRules.map((u) => SUMMARY_FLAG_LABEL[u.missingFlag])),
    )
    lines.push(
      `Parámetros clínicos pendientes (${parts.uncoveredRules.length} reglas): falta ${missingFlags.join(', ')}.`,
    )
  }

  if (parts.unresolvedQueries.length > 0) {
    lines.push(`No reconocidos (sin evaluar): ${parts.unresolvedQueries.join(', ')}.`)
  }

  return lines.join('\n')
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
      pregnant: resolveTriStateFlag(parts.pregnant),
      breastfeeding: resolveTriStateFlag(parts.breastfeeding),
    },
  }
}
