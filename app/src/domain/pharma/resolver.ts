import { normalizePharmaText, stripTrailingDosageText, type CatalogIndex } from './catalog'
import { parseMedicationLineMetadata, type ParsedMedicationLineMetadata } from './dosage'
import type {
  AmbiguousResolution,
  CombinationProduct,
  DrugEntry,
  MedicationRoute,
  PatientMedicationInput,
  RawMedicationInput,
  ResolutionResult,
  ResolvedMedicationItem,
} from './types'

interface NormalizedInputRecord {
  query: string
  sourceLabel?: string
  doseText?: string
  frequency?: string
  route?: MedicationRoute | string
  isPrn?: boolean
  linkedConditionCode?: string
}

function toRecord(input: RawMedicationInput): NormalizedInputRecord {
  if (typeof input === 'string') {
    return { query: input }
  }
  return input
}

function buildMedicationInput(
  drugId: string,
  record: NormalizedInputRecord,
  parsedMeta: ParsedMedicationLineMetadata,
): PatientMedicationInput {
  const doseText = record.doseText !== undefined ? record.doseText : parsedMeta.doseText
  const frequency = record.frequency !== undefined ? record.frequency : parsedMeta.frequency
  const route = record.route !== undefined ? record.route : parsedMeta.route
  const isPrn = record.isPrn !== undefined ? record.isPrn : parsedMeta.isPrn

  return {
    drugId,
    sourceLabel: (record.sourceLabel ?? record.query).trim(),
    ...(doseText ? { doseText } : {}),
    ...(frequency ? { frequency } : {}),
    ...(route ? { route } : {}),
    ...(typeof isPrn === 'boolean' ? { isPrn } : {}),
    ...(record.linkedConditionCode ? { linkedConditionCode: record.linkedConditionCode } : {}),
  }
}

function classifyExactMatchKind(drug: DrugEntry, key: string): 'id' | 'inn' | 'synonym' {
  if (normalizePharmaText(drug.id) === key) return 'id'
  if (normalizePharmaText(drug.inn) === key) return 'inn'
  return 'synonym'
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesIndexedInQuery(key: string, indexedName: string): boolean {
  if (!key.includes(indexedName)) return false
  if (indexedName.length < 6) {
    return new RegExp(`(?:^|[\\s/-])${escapeRegex(indexedName)}(?:$|[\\s/-])`).test(key)
  }
  return true
}

function findPartialDrugCandidates(key: string, catalogIndex: CatalogIndex): DrugEntry[] {
  if (key.length < 4) return []
  const unique = new Map<string, DrugEntry>()

  for (const [indexedName, drugs] of catalogIndex.drugsByNormalizedName.entries()) {
    if (
      indexedName.includes(key) ||
      (indexedName.length >= 4 && matchesIndexedInQuery(key, indexedName))
    ) {
      for (const drug of drugs) {
        unique.set(drug.id, drug)
      }
    }
  }
  return Array.from(unique.values())
}

function expandCombination(
  combo: CombinationProduct,
  record: NormalizedInputRecord,
  parsedMeta: ParsedMedicationLineMetadata,
): ResolvedMedicationItem[] {
  return combo.componentDrugIds.map((drugId) => ({
    medication: buildMedicationInput(drugId, record, parsedMeta),
    matchedBy: 'combination',
    rawQuery: record.query,
  }))
}

function buildLookupKeys(normalized: string, parsedMeta: ParsedMedicationLineMetadata): string[] {
  const candidates = [
    normalized,
    stripTrailingDosageText(normalized),
    parsedMeta.cleanQuery,
    stripTrailingDosageText(parsedMeta.cleanQuery),
  ]
  const unique: string[] = []
  for (const candidate of candidates) {
    if (candidate && !unique.includes(candidate)) {
      unique.push(candidate)
    }
  }
  return unique
}

/**
 * Resuelve nombres crudos, marcas o combinaciones a principios activos DCI normalizados,
 * extrayendo metadatos de dosis/frecuencia/vía/PRN y reportando entradas ambiguas o no reconocidas.
 */
export function resolveMedications(
  rawInputs: readonly RawMedicationInput[],
  catalogIndex: CatalogIndex,
): ResolutionResult {
  const resolved: ResolvedMedicationItem[] = []
  const ambiguous: AmbiguousResolution[] = []
  const unresolved: string[] = []

  for (const rawInput of rawInputs) {
    const record = toRecord(rawInput)
    const rawTrimmed = record.query.trim()
    if (!rawTrimmed) continue

    const normalized = normalizePharmaText(rawTrimmed)
    const parsedMeta = parseMedicationLineMetadata(rawTrimmed)
    const lookupKeys = buildLookupKeys(normalized, parsedMeta)

    let handled = false

    for (const key of lookupKeys) {
      const exactDrugs = catalogIndex.drugsByNormalizedName.get(key)
      if (exactDrugs && exactDrugs.length === 1) {
        const drug = exactDrugs[0]
        resolved.push({
          medication: buildMedicationInput(drug.id, record, parsedMeta),
          matchedBy: classifyExactMatchKind(drug, key),
          rawQuery: record.query,
        })
        handled = true
        break
      }

      if (exactDrugs && exactDrugs.length > 1) {
        ambiguous.push({
          query: rawTrimmed,
          candidateDrugIds: exactDrugs.map((d) => d.id),
        })
        handled = true
        break
      }

      const exactCombos = catalogIndex.combosByNormalizedName.get(key)
      if (exactCombos && exactCombos.length === 1) {
        resolved.push(...expandCombination(exactCombos[0], record, parsedMeta))
        handled = true
        break
      }

      if (exactCombos && exactCombos.length > 1) {
        const candidateIds = Array.from(
          new Set(exactCombos.flatMap((combo) => combo.componentDrugIds)),
        )
        ambiguous.push({
          query: rawTrimmed,
          candidateDrugIds: candidateIds,
        })
        handled = true
        break
      }
    }

    if (handled) continue

    const partialKey = lookupKeys[lookupKeys.length - 1] || normalized
    const partialMatches = findPartialDrugCandidates(partialKey, catalogIndex)
    if (partialMatches.length === 1) {
      resolved.push({
        medication: buildMedicationInput(partialMatches[0].id, record, parsedMeta),
        matchedBy: 'partial',
        rawQuery: record.query,
      })
      continue
    }

    if (partialMatches.length > 1) {
      ambiguous.push({
        query: rawTrimmed,
        candidateDrugIds: partialMatches.map((d) => d.id),
      })
      continue
    }

    unresolved.push(rawTrimmed)
  }

  return { resolved, ambiguous, unresolved }
}
