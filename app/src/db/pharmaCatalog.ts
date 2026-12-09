import { db } from './db'
import {
  CORE_PHARMA_CATALOG,
  createCatalogIndex,
  loadExtendedPharmaDrugs,
  mergeCatalogWithIngested,
  type CatalogIndex,
  type CatalogStore,
  type CombinationProduct,
  type DrugEntry,
  type KnowledgeCatalog,
} from '../domain/pharma'

export interface DexiePharmaCatalogStore extends CatalogStore {
  loadCombinations: () => Promise<CombinationProduct[]>
  saveIngestedBatch: (batch: {
    drugs: readonly DrugEntry[]
    combinations: readonly CombinationProduct[]
  }) => Promise<void>
  clearCache: () => Promise<void>
  countCached: () => Promise<{ drugs: number; combinations: number }>
}

function formatSlugToInn(slug: string): string {
  const spaced = slug.replace(/-/g, ' ').trim()
  if (!spaced) return slug
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/**
 * Construye stubs mínimos para componentes de combinaciones importadas (p. ej. ISP Chile)
 * que aún no existan en el catálogo local, evitando que `expandCombination` los descarte.
 */
export function buildStubDrugsForCombinations(
  combinations: readonly CombinationProduct[],
  knownDrugIds: ReadonlySet<string>,
): DrugEntry[] {
  const stubs = new Map<string, DrugEntry>()

  for (const combo of combinations) {
    for (const drugId of combo.componentDrugIds) {
      if (!drugId || knownDrugIds.has(drugId) || stubs.has(drugId)) continue
      stubs.set(drugId, {
        id: drugId,
        inn: formatSlugToInn(drugId),
        atcCodes: [],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: false },
        provenance: combo.provenance,
      })
    }
  }

  return Array.from(stubs.values())
}

function mergeTwoEntries(existing: DrugEntry | undefined, incoming: DrugEntry): DrugEntry {
  if (!existing) return incoming
  const emptyShell: KnowledgeCatalog = {
    version: 'scratch',
    drugs: [existing],
    combinations: [],
    pairRules: [],
    conditionRules: [],
    startRules: [],
    duplicationGroups: [],
    duplicationExceptions: [],
  }
  return mergeCatalogWithIngested(emptyShell, [incoming]).drugs[0] ?? incoming
}

function mergeCombinationsPreservingCore(
  coreCombinations: readonly CombinationProduct[],
  cachedCombinations: readonly CombinationProduct[],
): CombinationProduct[] {
  const byId = new Map<string, CombinationProduct>()
  for (const combo of coreCombinations) {
    byId.set(combo.id, combo)
  }
  for (const cached of cachedCombinations) {
    if (!byId.has(cached.id)) {
      byId.set(cached.id, cached)
    }
  }
  return Array.from(byId.values())
}

/**
 * Crea el adaptador Dexie (`KbDatabase version(7)`) para almacenar fármacos y combinaciones
 * ingeridas localmente sin contaminar los respaldos personales.
 */
export function createDexiePharmaCatalogStore(): DexiePharmaCatalogStore {
  return {
    load: async () => await db.pharma_drugs.toArray(),
    loadCombinations: async () => await db.pharma_combinations.toArray(),
    saveDrugEntry: async (entry) => {
      await db.transaction('rw', db.pharma_drugs, async () => {
        const existing = await db.pharma_drugs.get(entry.id)
        await db.pharma_drugs.put(mergeTwoEntries(existing, entry))
      })
    },
    saveIngestedBatch: async ({ drugs, combinations }) => {
      await db.transaction('rw', db.pharma_drugs, db.pharma_combinations, async () => {
        const existingDrugs = await db.pharma_drugs.toArray()
        const existingById = new Map<string, DrugEntry>(existingDrugs.map((d) => [d.id, d]))
        const toPutDrugs = new Map<string, DrugEntry>()
        for (const entry of drugs) {
          const mergedEntry = mergeTwoEntries(existingById.get(entry.id), entry)
          existingById.set(entry.id, mergedEntry)
          toPutDrugs.set(entry.id, mergedEntry)
        }

        const knownIds = new Set<string>([
          ...CORE_PHARMA_CATALOG.drugs.map((d) => d.id),
          ...existingById.keys(),
        ])
        const stubs = buildStubDrugsForCombinations(combinations, knownIds)
        for (const stub of stubs) {
          toPutDrugs.set(stub.id, stub)
        }

        if (toPutDrugs.size > 0) {
          await db.pharma_drugs.bulkPut(Array.from(toPutDrugs.values()))
        }
        if (combinations.length > 0) {
          const existingCombos = await db.pharma_combinations.toArray()
          const comboById = new Map<string, CombinationProduct>(
            existingCombos.map((c) => [c.id, c]),
          )
          const toPutCombos: CombinationProduct[] = []
          for (const combo of combinations) {
            const prev = comboById.get(combo.id)
            const next = prev
              ? {
                  ...prev,
                  synonyms: Array.from(new Set([...prev.synonyms, ...combo.synonyms])),
                }
              : combo
            comboById.set(combo.id, next)
            toPutCombos.push(next)
          }
          await db.pharma_combinations.bulkPut(toPutCombos)
        }
      })
    },
    clearCache: async () => {
      await Promise.all([db.pharma_drugs.clear(), db.pharma_combinations.clear()])
    },
    countCached: async () => {
      const [drugs, combinations] = await Promise.all([
        db.pharma_drugs.count(),
        db.pharma_combinations.count(),
      ])
      return { drugs, combinations }
    },
  }
}

/**
 * Carga de forma diferida el pack extendido y la caché local de Dexie, fusionando
 * en orden `Core > ISP > Extended > Dexie` para preservar prioridad clínica del Core Pack.
 */
export async function loadMergedCatalogIndex(
  store: DexiePharmaCatalogStore = createDexiePharmaCatalogStore(),
): Promise<CatalogIndex> {
  const [extendedDrugs, cachedDrugs, cachedCombos] = await Promise.all([
    loadExtendedPharmaDrugs(),
    store.load(),
    store.loadCombinations(),
  ])
  const withExtended = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, extendedDrugs)
  const merged = mergeCatalogWithIngested(withExtended, cachedDrugs)
  return createCatalogIndex({
    ...merged,
    combinations: mergeCombinationsPreservingCore(merged.combinations, cachedCombos),
  })
}
