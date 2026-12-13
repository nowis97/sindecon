import { normalizePharmaText } from './catalog'
import type { MedicationRoute, PatientMedicationInput } from './types'

export interface MedicationRouteOption {
  value: MedicationRoute
  label: string
  shortLabel: string
  isSystemic: boolean
}

export const MEDICATION_ROUTE_OPTIONS: readonly MedicationRouteOption[] = [
  { value: 'oral', label: 'Oral', shortLabel: 'Oral', isSystemic: true },
  { value: 'topical', label: 'Tópica / dérmica', shortLabel: 'Tópica', isSystemic: false },
  { value: 'inhaled', label: 'Inhalada', shortLabel: 'Inhalada', isSystemic: true },
  { value: 'nasal', label: 'Nasal', shortLabel: 'Nasal', isSystemic: true },
  { value: 'ophthalmic', label: 'Oftálmica', shortLabel: 'Oftálmica', isSystemic: false },
  { value: 'otic', label: 'Ótica', shortLabel: 'Ótica', isSystemic: false },
  { value: 'iv', label: 'Intravenosa (IV)', shortLabel: 'IV', isSystemic: true },
  { value: 'im', label: 'Intramuscular (IM)', shortLabel: 'IM', isSystemic: true },
  { value: 'sc', label: 'Subcutánea (SC)', shortLabel: 'SC', isSystemic: true },
  { value: 'sublingual', label: 'Sublingual', shortLabel: 'SL', isSystemic: true },
  { value: 'transdermal', label: 'Transdérmica', shortLabel: 'TD', isSystemic: true },
  { value: 'rectal', label: 'Rectal', shortLabel: 'Rectal', isSystemic: true },
]

const NON_SYSTEMIC_ROUTES = new Set<string>(['topical', 'ophthalmic', 'otic'])

const ROUTE_LABEL_BY_VALUE = new Map<string, MedicationRouteOption>(
  MEDICATION_ROUTE_OPTIONS.map((opt) => [opt.value, opt]),
)

export function isNonSystemicRoute(route?: string): boolean {
  if (!route) return false
  return NON_SYSTEMIC_ROUTES.has(route.trim().toLowerCase())
}

export function getRouteShortLabel(route?: string): string | undefined {
  if (!route) return undefined
  return ROUTE_LABEL_BY_VALUE.get(route.trim().toLowerCase())?.shortLabel ?? route
}

export interface ParsedMedicationLineMetadata {
  cleanQuery: string
  doseText?: string
  frequency?: string
  route?: MedicationRoute
  isPrn?: boolean
}

const ROUTE_PATTERNS: ReadonlyArray<{ route: MedicationRoute; regex: RegExp }> = [
  { route: 'ophthalmic', regex: /\b(?:oftalmic[oa]s?|colirio|gotas\s+oftalmic[oa]s?)\b/i },
  { route: 'otic', regex: /\b(?:otic[oa]s?|gotas\s+otic[oa]s?)\b/i },
  { route: 'nasal', regex: /\b(?:nasal(?:es)?|spray\s+nasal)\b/i },
  { route: 'inhaled', regex: /\b(?:inhalad[oa]s?|inhalador|inh)\b/i },
  {
    route: 'topical',
    regex: /\b(?:topic[oa]s?|topical|crema|gel|unguento|pomada|locion)\b/i,
  },
  { route: 'sublingual', regex: /\b(?:sublingual|sl)\b/i },
  { route: 'transdermal', regex: /\b(?:transdermic[oa]s?|parche)\b/i },
  { route: 'rectal', regex: /\b(?:rectal(?:es)?|supositorio)\b/i },
  { route: 'iv', regex: /\b(?:intravenos[oa]s?|endovenos[oa]s?|iv|ev)\b/i },
  { route: 'im', regex: /\b(?:intramuscular(?:es)?|im)\b/i },
  { route: 'sc', regex: /\b(?:subcutane[oa]s?|sc)\b/i },
  { route: 'oral', regex: /\b(?:oral(?:es)?|vo|comprimidos?|capsulas?|tabletas?|jarabe)\b/i },
]

const PRN_REGEX = /\b(?:sos|prn|segun\s+necesidad|en\s+caso\s+de\s+(?:dolor|fiebre|sos))\b/i

const FREQUENCY_TOKEN_REGEX =
  /\b(?:c\s*\/\s*\d+\s*(?:h|hrs?|horas?)?|cada\s+\d+\s*(?:h|hrs?|horas?)|q\d+h|qid|tid|bid|qd|\d+\s*(?:veces\s+al\s+dia|\/\s*dia)|al\s+dia|diari[oa]|nocturn[oa])\b/i

const DOSE_TOKEN_REGEX =
  /\b\d+(?:[.,]\d+)?(?:\s*(?:mg|mcg|ug|g|ml|ui|iu)?\s*\/\s*\d+(?:[.,]\d+)?)*\s*(?:mg|mcg|ug|g|ml|ui|iu)(?:\s*\/\s*dia)?\b/i

function normalizeWithDecimals(raw: string): string {
  return normalizePharmaText(raw.replace(/(\d),(\d)/g, '$1.$2'))
}

/**
 * Extrae metadatos clínicos opcionales (dosis, frecuencia, vía y PRN/SOS) desde una línea cruda
 * y devuelve el nombre farmacológico limpio para búsqueda en catálogo.
 */
export function parseMedicationLineMetadata(rawQuery: string): ParsedMedicationLineMetadata {
  const trimmed = rawQuery.trim()
  if (!trimmed) {
    return { cleanQuery: '' }
  }

  const normalized = normalizeWithDecimals(trimmed)
  let working = normalized

  let isPrn: boolean | undefined
  if (PRN_REGEX.test(working)) {
    isPrn = true
    working = working.replace(new RegExp(PRN_REGEX.source, 'gi'), ' ')
  }

  let route: MedicationRoute | undefined
  for (const entry of ROUTE_PATTERNS) {
    if (entry.regex.test(working)) {
      route = entry.route
      working = working.replace(new RegExp(entry.regex.source, 'gi'), ' ')
      break
    }
  }

  let frequency: string | undefined
  const freqMatch = working.match(FREQUENCY_TOKEN_REGEX)
  if (freqMatch) {
    frequency = freqMatch[0].replace(/\s+/g, '')
    if (/^cada/i.test(freqMatch[0]) || /veces|al dia|diari|nocturn/i.test(freqMatch[0])) {
      frequency = freqMatch[0].trim()
    }
    working = working.replace(new RegExp(FREQUENCY_TOKEN_REGEX.source, 'gi'), ' ')
  }

  let doseText: string | undefined
  const doseMatch = working.match(DOSE_TOKEN_REGEX)
  if (doseMatch) {
    doseText = doseMatch[0].replace(/\s+/g, ' ').trim()
    working = working.replace(new RegExp(DOSE_TOKEN_REGEX.source, 'gi'), ' ')
  }

  const cleanQuery = working.replace(/\s+/g, ' ').trim()

  return {
    cleanQuery: cleanQuery || normalized,
    ...(doseText ? { doseText } : {}),
    ...(frequency ? { frequency } : {}),
    ...(route ? { route } : {}),
    ...(isPrn ? { isPrn } : {}),
  }
}

export interface ParsedDosage {
  singleDoseMg: number | null
  dosesPerDay: number | null
  dailyDoseMg: number | null
}

function parseMassToMg(amountRaw: string, unitRaw: string): number | null {
  const amount = Number(amountRaw.replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = unitRaw.toLowerCase()
  if (unit === 'mg') return amount
  if (unit === 'g') return amount * 1000
  if (unit === 'mcg' || unit === 'ug') return amount / 1000
  return null
}

function parseFrequencyToDosesPerDay(rawText: string): number | null {
  const norm = normalizeWithDecimals(rawText)
  if (!norm) return null

  const everyHoursMatch = norm.match(/(?:c\s*\/\s*|cada\s+|q)(\d+(?:[.,]\d+)?)\s*(?:h|hrs?|horas?)?\b/)
  if (everyHoursMatch) {
    const hours = Number(everyHoursMatch[1].replace(',', '.'))
    if (Number.isFinite(hours) && hours > 0 && hours <= 168) {
      return 24 / hours
    }
  }

  const timesPerDayMatch = norm.match(/(\d+(?:[.,]\d+)?)\s*(?:veces\s+al\s+dia|\/\s*dia|x\s*dia)\b/)
  if (timesPerDayMatch) {
    const times = Number(timesPerDayMatch[1].replace(',', '.'))
    if (Number.isFinite(times) && times > 0 && times <= 24) {
      return times
    }
  }

  if (/\bqid\b/.test(norm)) return 4
  if (/\btid\b/.test(norm)) return 3
  if (/\bbid\b/.test(norm)) return 2
  if (/\b(?:qd|al dia|diari[oa]|nocturn[oa]|en ayunas)\b/.test(norm)) return 1
  if (/\bdia por medio\b/.test(norm)) return 0.5

  return null
}

/**
 * Calcula dosis unitaria (mg), frecuencia diaria y dosis total diaria (mg/día)
 * de forma determinística a partir de `doseText` y `frequency`.
 * Nunca adivina mg individuales en combinaciones con `/` (ej. `200/300 mg`).
 */
export function parseMedicationDosage(
  input: Pick<PatientMedicationInput, 'doseText' | 'frequency'>,
): ParsedDosage {
  const doseRaw = input.doseText?.trim() ?? ''
  const freqRaw = input.frequency?.trim() ?? ''
  const combined = `${doseRaw} ${freqRaw}`.trim()

  if (!combined) {
    return { singleDoseMg: null, dosesPerDay: null, dailyDoseMg: null }
  }

  // No inferir dosis de un solo componente si la cadena representa una combinación con '/'
  if (/\d\s*\/\s*\d/.test(doseRaw)) {
    return { singleDoseMg: null, dosesPerDay: null, dailyDoseMg: null }
  }

  const normalizedDose = normalizeWithDecimals(doseRaw || combined)

  // Dosis explícita ya expresada por día (ej. "4000 mg/día" o "3 g/día")
  const explicitDailyMatch = normalizedDose.match(
    /\b(\d+(?:[.,]\d+)?)\s*(mg|g|mcg|ug)\s*(?:\/\s*dia|al\s+dia)\b/,
  )
  if (explicitDailyMatch) {
    const dailyMg = parseMassToMg(explicitDailyMatch[1], explicitDailyMatch[2])
    return {
      singleDoseMg: null,
      dosesPerDay: 1,
      dailyDoseMg: dailyMg,
    }
  }

  const singleMatch = normalizedDose.match(/\b(\d+(?:[.,]\d+)?)\s*(mg|g|mcg|ug)\b/)
  const singleDoseMg = singleMatch ? parseMassToMg(singleMatch[1], singleMatch[2]) : null
  const dosesPerDay = parseFrequencyToDosesPerDay(combined)
  const dailyDoseMg =
    singleDoseMg !== null && dosesPerDay !== null
      ? Math.round(singleDoseMg * dosesPerDay * 1000) / 1000
      : null

  return {
    singleDoseMg,
    dosesPerDay,
    dailyDoseMg,
  }
}

export function formatDoseAmountMg(mg: number): string {
  const rounded = Math.round(mg * 100) / 100
  return `${rounded.toLocaleString('es-CL')} mg`
}

export function formatMedicationAnnotation(
  input: Pick<PatientMedicationInput, 'doseText' | 'frequency' | 'route' | 'isPrn'>,
): string {
  const parts: string[] = []
  if (input.doseText?.trim()) parts.push(input.doseText.trim())
  if (input.frequency?.trim()) parts.push(input.frequency.trim())
  if (input.route?.trim()) {
    const routeLabel = getRouteShortLabel(input.route)
    if (routeLabel) parts.push(routeLabel)
  }
  if (input.isPrn) parts.push('SOS')
  return parts.join(' · ')
}
