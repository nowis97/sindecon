import type {
  CombinationProduct,
  CypRole,
  DrugEntry,
  DrugIndication,
  KnowledgeCatalog,
  RuleTarget,
} from './types'

export interface CatalogIndex {
  catalog: KnowledgeCatalog
  drugsById: ReadonlyMap<string, DrugEntry>
  drugsByNormalizedName: ReadonlyMap<string, DrugEntry[]>
  combosByNormalizedName: ReadonlyMap<string, CombinationProduct[]>
}

/**
 * Normaliza cadenas farmacológicas eliminando tildes, mayúsculas y espacios repetidos.
 */
export function normalizePharmaText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9/+.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Retira sufijos de dosis simples o combinadas al final del texto normalizado (ej. "600 mg", "20mg", "200/300 mg").
 */
export function stripTrailingDosageText(normalized: string): string {
  return normalized
    .replace(
      /\s+\d+(?:[.,]\d+)?(?:\s*(?:mg|mcg|ug|g|ml|ui|iu)?\s*\/\s*\d+(?:[.,]\d+)?)*\s*(?:mg|mcg|ug|g|ml|ui|iu)$/i,
      '',
    )
    .replace(/\s*\d+(?:[.,]\d+)?(?:mg|mcg|ug|g|ml|ui|iu)$/i, '')
    .trim()
}

function appendToMultiMap<T>(map: Map<string, T[]>, key: string, item: T): void {
  if (!key) return
  const existing = map.get(key)
  if (existing) {
    if (!existing.includes(item)) {
      existing.push(item)
    }
    return
  }
  map.set(key, [item])
}

/**
 * Construye índices en memoria para búsqueda determinística y evaluación clínica rápida.
 */
export function createCatalogIndex(catalog: KnowledgeCatalog): CatalogIndex {
  const drugsById = new Map<string, DrugEntry>()
  const drugsByNormalizedName = new Map<string, DrugEntry[]>()
  const combosByNormalizedName = new Map<string, CombinationProduct[]>()

  for (const drug of catalog.drugs) {
    drugsById.set(drug.id, drug)
    appendToMultiMap(drugsByNormalizedName, normalizePharmaText(drug.id), drug)
    appendToMultiMap(drugsByNormalizedName, normalizePharmaText(drug.inn), drug)
    for (const synonym of drug.synonyms) {
      appendToMultiMap(drugsByNormalizedName, normalizePharmaText(synonym), drug)
    }
  }

  for (const combo of catalog.combinations) {
    appendToMultiMap(combosByNormalizedName, normalizePharmaText(combo.id), combo)
    appendToMultiMap(combosByNormalizedName, normalizePharmaText(combo.displayName), combo)
    for (const synonym of combo.synonyms) {
      appendToMultiMap(combosByNormalizedName, normalizePharmaText(synonym), combo)
    }
  }

  return {
    catalog,
    drugsById,
    drugsByNormalizedName,
    combosByNormalizedName,
  }
}

/**
 * Evalúa si un DrugEntry coincide con un target por drugId exacto o por prefijo WHO ATC.
 */
export function matchesRuleTarget(drug: DrugEntry, target: RuleTarget): boolean {
  if ('drugId' in target) {
    return drug.id === target.drugId
  }
  const prefix = target.atcPrefix.toUpperCase()
  return drug.atcCodes.some((code) => code.toUpperCase().startsWith(prefix))
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (!trimmed) continue
    const key = normalizePharmaText(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function mergeCypRoles(existingRoles: readonly CypRole[], incomingRoles: readonly CypRole[]): CypRole[] {
  const map = new Map<string, CypRole>()
  for (const role of [...existingRoles, ...incomingRoles]) {
    const key = `${role.enzyme}::${role.role}`
    map.set(key, role)
  }
  return Array.from(map.values())
}

function mergeIndications(existingInds: readonly DrugIndication[], incomingInds: readonly DrugIndication[]): DrugIndication[] {
  const map = new Map<string, DrugIndication>()
  for (const ind of [...existingInds, ...incomingInds]) {
    const key = ind.conditionCode.toLowerCase()
    const current = map.get(key)
    if (!current) {
      map.set(key, { ...ind })
    } else {
      map.set(key, {
        ...current,
        label: current.label || ind.label,
        firstLine: Boolean(current.firstLine || ind.firstLine),
      })
    }
  }
  return Array.from(map.values())
}

function pickNonEmptyText(primary?: string, fallback?: string): string | undefined {
  const p = primary?.trim()
  if (p) return p
  const f = fallback?.trim()
  if (f) return f
  return undefined
}

function mergeMonographText(
  primary?: DrugEntry['monographText'],
  fallback?: DrugEntry['monographText'],
): DrugEntry['monographText'] | undefined {
  const indications = pickNonEmptyText(primary?.indications, fallback?.indications)
  const posology = pickNonEmptyText(primary?.posology, fallback?.posology)
  const contraindications = pickNonEmptyText(
    primary?.contraindications,
    fallback?.contraindications,
  )
  const interactions = pickNonEmptyText(primary?.interactions, fallback?.interactions)

  if (!indications && !posology && !contraindications && !interactions) {
    return undefined
  }

  return {
    ...(indications ? { indications } : {}),
    ...(posology ? { posology } : {}),
    ...(contraindications ? { contraindications } : {}),
    ...(interactions ? { interactions } : {}),
  }
}

function mergeIntoExistingDrug(existing: DrugEntry, incoming: DrugEntry): DrugEntry {
  const mergedAtc = dedupeStrings([...existing.atcCodes, ...incoming.atcCodes]).map((c) =>
    c.toUpperCase(),
  )
  const mergedSynonyms = dedupeStrings([...existing.synonyms, ...incoming.synonyms])

  // El Core Pack siempre manda sobre perfiles clínicos curados (CYP, ACB, indicaciones).
  if (existing.provenance.source === 'core') {
    const referenceUrl = existing.provenance.referenceUrl ?? incoming.provenance.referenceUrl
    return {
      ...existing,
      atcCodes: mergedAtc,
      synonyms: mergedSynonyms,
      monographText: mergeMonographText(existing.monographText, incoming.monographText),
      provenance: referenceUrl
        ? { ...existing.provenance, referenceUrl }
        : existing.provenance,
    }
  }

  // Non-core merge bidirectional logic
  const mergedCypRoles = mergeCypRoles(existing.cypRoles, incoming.cypRoles)
  const mergedIndications = mergeIndications(existing.indications, incoming.indications)
  const acbScore = Math.max(existing.acbScore, incoming.acbScore) as DrugEntry['acbScore']
  
  let qtRisk = existing.qtRisk
  if (incoming.qtRisk === 'known') {
    qtRisk = 'known'
  } else if (!qtRisk && incoming.qtRisk === 'possible') {
    qtRisk = 'possible'
  }

  const hasStructuredIndications = existing.coverage.hasStructuredIndications || incoming.coverage.hasStructuredIndications || mergedIndications.length > 0
  const hasCypProfile = existing.coverage.hasCypProfile || incoming.coverage.hasCypProfile || mergedCypRoles.length > 0

  const existingHasRich = existing.coverage.hasStructuredIndications || existing.coverage.hasCypProfile || existing.cypRoles.length > 0 || existing.indications.length > 0
  const incomingHasRich = incoming.coverage.hasStructuredIndications || incoming.coverage.hasCypProfile || incoming.cypRoles.length > 0 || incoming.indications.length > 0

  let provenance = existing.provenance
  if (!existingHasRich && incomingHasRich) {
    provenance = incoming.provenance
  } else if (existingHasRich && !incomingHasRich) {
    provenance = existing.provenance
  } else {
    // If both have or both lack, prefer incoming if it's more recent or structured, else keep existing
    provenance = incoming.provenance.fetchedAt ? incoming.provenance : existing.provenance
  }

  return {
    ...existing,
    atcCodes: mergedAtc,
    synonyms: mergedSynonyms,
    cypRoles: mergedCypRoles,
    indications: mergedIndications,
    acbScore,
    qtRisk,
    monographText: mergeMonographText(incoming.monographText, existing.monographText),
    coverage: {
      hasStructuredIndications,
      hasCypProfile,
    },
    provenance,
  }
}

/**
 * Fusiona entradas descargadas online sobre un catálogo base preservando el Core Pack intacto.
 */
export function mergeCatalogWithIngested(
  baseCatalog: KnowledgeCatalog,
  ingestedEntries: readonly DrugEntry[],
): KnowledgeCatalog {
  const mergedById = new Map<string, DrugEntry>()
  for (const drug of baseCatalog.drugs) {
    mergedById.set(drug.id, drug)
  }

  for (const incoming of ingestedEntries) {
    const existing = mergedById.get(incoming.id)
    if (existing) {
      mergedById.set(incoming.id, mergeIntoExistingDrug(existing, incoming))
    } else {
      mergedById.set(incoming.id, incoming)
    }
  }

  return {
    ...baseCatalog,
    drugs: Array.from(mergedById.values()),
  }
}
