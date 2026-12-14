import { createCatalogIndex, mergeCatalogWithIngested, normalizePharmaText, type CatalogIndex } from './catalog'
import { ACUTE_INTERNAL_COMBINATIONS, ACUTE_INTERNAL_DRUGS } from './packs/acuteInternal'
import { CHRONIC_MENTAL_COMBINATIONS, CHRONIC_MENTAL_DRUGS } from './packs/chronicMental'
import { HIV_INFECTIOUS_COMBINATIONS, HIV_INFECTIOUS_DRUGS } from './packs/hivInfectious'
import { ISP_CHILE_COMBINATIONS, ISP_CHILE_DRUGS } from './packs/ispCatalog'
import { PSYCHIATRY_GERIATRICS_DRUGS } from './packs/psychiatryGeriatrics'
import {
  CORE_CONDITION_RULES,
  CORE_DOSE_RULES,
  CORE_DUPLICATION_EXCEPTIONS,
  CORE_DUPLICATION_GROUPS,
  CORE_MULTI_DRUG_RULES,
  CORE_PAIR_RULES,
  CORE_START_RULES,
} from './packs/rules'
import type { CombinationProduct, KnowledgeCatalog } from './types'

function mergeCombinationsWithIsp(
  coreCombinations: readonly CombinationProduct[],
  ispCombinations: readonly CombinationProduct[],
): CombinationProduct[] {
  const byId = new Map<string, CombinationProduct>(
    coreCombinations.map((combo) => [combo.id, combo]),
  )

  for (const incoming of ispCombinations) {
    const existing = byId.get(incoming.id)
    if (!existing) {
      byId.set(incoming.id, incoming)
      continue
    }

    const seen = new Set(existing.synonyms.map(normalizePharmaText))
    const mergedSynonyms = [...existing.synonyms]
    for (const syn of incoming.synonyms) {
      const key = normalizePharmaText(syn)
      if (!key || seen.has(key)) continue
      seen.add(key)
      mergedSynonyms.push(syn)
    }

    byId.set(incoming.id, {
      ...existing,
      synonyms: mergedSynonyms,
    })
  }

  return Array.from(byId.values())
}

const BASE_CORE_CATALOG: KnowledgeCatalog = {
  version: '3.0.0-core',
  drugs: [
    ...HIV_INFECTIOUS_DRUGS,
    ...ACUTE_INTERNAL_DRUGS,
    ...CHRONIC_MENTAL_DRUGS,
    ...PSYCHIATRY_GERIATRICS_DRUGS,
  ],
  combinations: [
    ...HIV_INFECTIOUS_COMBINATIONS,
    ...ACUTE_INTERNAL_COMBINATIONS,
    ...CHRONIC_MENTAL_COMBINATIONS,
  ],
  pairRules: CORE_PAIR_RULES,
  conditionRules: CORE_CONDITION_RULES,
  doseRules: CORE_DOSE_RULES,
  startRules: CORE_START_RULES,
  multiDrugRules: CORE_MULTI_DRUG_RULES,
  duplicationGroups: CORE_DUPLICATION_GROUPS,
  duplicationExceptions: CORE_DUPLICATION_EXCEPTIONS,
}

const MERGED_CORE_WITH_ISP = mergeCatalogWithIngested(BASE_CORE_CATALOG, ISP_CHILE_DRUGS)

export const CORE_PHARMA_CATALOG: KnowledgeCatalog = {
  ...MERGED_CORE_WITH_ISP,
  combinations: mergeCombinationsWithIsp(
    MERGED_CORE_WITH_ISP.combinations,
    ISP_CHILE_COMBINATIONS,
  ),
}

export function createCoreCatalogIndex(): CatalogIndex {
  return createCatalogIndex(CORE_PHARMA_CATALOG)
}
