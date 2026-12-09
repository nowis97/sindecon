import type { DrugEntry } from './types'

let cachedExtendedPromise: Promise<readonly DrugEntry[]> | null = null

/**
 * Carga de forma diferida (lazy chunk) el catálogo extendido de principios activos
 * y cachea la promesa en memoria para evitar reimportaciones repetidas.
 */
export function loadExtendedPharmaDrugs(): Promise<readonly DrugEntry[]> {
  if (!cachedExtendedPromise) {
    cachedExtendedPromise = import('./packs/extendedCatalog')
      .then((mod) => mod.EXTENDED_PHARMA_DRUGS)
      .catch((error: unknown) => {
        cachedExtendedPromise = null
        throw error
      })
  }
  return cachedExtendedPromise
}
