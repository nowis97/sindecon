import { createCatalogIndex, type CatalogIndex } from './catalog'
import { ACUTE_INTERNAL_COMBINATIONS, ACUTE_INTERNAL_DRUGS } from './packs/acuteInternal'
import { CHRONIC_MENTAL_COMBINATIONS, CHRONIC_MENTAL_DRUGS } from './packs/chronicMental'
import { HIV_INFECTIOUS_COMBINATIONS, HIV_INFECTIOUS_DRUGS } from './packs/hivInfectious'
import {
  CORE_CONDITION_RULES,
  CORE_DUPLICATION_EXCEPTIONS,
  CORE_DUPLICATION_GROUPS,
  CORE_PAIR_RULES,
  CORE_START_RULES,
} from './packs/rules'
import type { KnowledgeCatalog } from './types'

export const CORE_PHARMA_CATALOG: KnowledgeCatalog = {
  version: '2.0.0-core',
  drugs: [
    ...HIV_INFECTIOUS_DRUGS,
    ...ACUTE_INTERNAL_DRUGS,
    ...CHRONIC_MENTAL_DRUGS,
  ],
  combinations: [
    ...HIV_INFECTIOUS_COMBINATIONS,
    ...ACUTE_INTERNAL_COMBINATIONS,
    ...CHRONIC_MENTAL_COMBINATIONS,
  ],
  pairRules: CORE_PAIR_RULES,
  conditionRules: CORE_CONDITION_RULES,
  startRules: CORE_START_RULES,
  duplicationGroups: CORE_DUPLICATION_GROUPS,
  duplicationExceptions: CORE_DUPLICATION_EXCEPTIONS,
}

export function createCoreCatalogIndex(): CatalogIndex {
  return createCatalogIndex(CORE_PHARMA_CATALOG)
}
