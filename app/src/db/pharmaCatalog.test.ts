import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './db'
import {
  buildStubDrugsForCombinations,
  createDexiePharmaCatalogStore,
  loadMergedCatalogIndex,
} from './pharmaCatalog'
import { parseIspChileCsv, resolveMedications, type CombinationProduct, type DrugEntry } from '../domain/pharma'

describe('pharmaCatalog (Dexie v7)', () => {
  beforeEach(async () => {
    await Promise.all([db.pharma_drugs.clear(), db.pharma_combinations.clear()])
  })

  it('persists and reloads ingested DrugEntry entries via CatalogStore', async () => {
    const store = createDexiePharmaCatalogStore()
    const pregabalina: DrugEntry = {
      id: 'pregabalina',
      inn: 'Pregabalina',
      atcCodes: ['N02BF02'],
      synonyms: ['Lyrica'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: {
        indications: 'Dolor neuropático y epilepsia',
        contraindications: 'Hipersensibilidad al principio activo',
      },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: {
        source: 'cima',
        fetchedAt: '2026-12-08T12:00:00.000Z',
        referenceUrl: 'https://cima.aemps.es/cima/publico/detalle.html?nregistro=12345',
      },
    }

    await store.saveDrugEntry(pregabalina)
    const loaded = await store.load()
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({
      id: 'pregabalina',
      inn: 'Pregabalina',
      synonyms: ['Lyrica'],
    })

    const mergedIndex = await loadMergedCatalogIndex()
    const resolved = resolveMedications(['Lyrica'], mergedIndex)
    expect(resolved.unresolved).toEqual([])
    expect(resolved.resolved[0]?.medication.drugId).toBe('pregabalina')
  })

  it('creates stub drugs for ISP combination components missing from Core Pack so combos resolve', async () => {
    const store = createDexiePharmaCatalogStore()
    const parsed = parseIspChileCsv(
      'Producto;Principio Activo\nTestComboZ;Ivabradina + Clortalidona\nEntrestoSolo;Sacubitrilo',
    )
    expect(parsed.combinations).toHaveLength(1)
    expect(parsed.drugs).toHaveLength(1)

    await store.saveIngestedBatch({ drugs: parsed.drugs, combinations: parsed.combinations })

    const counts = await store.countCached()
    expect(counts.combinations).toBe(1)
    expect(counts.drugs).toBeGreaterThanOrEqual(3) // sacubitrilo + stubs ivabradina & clortalidona

    const mergedIndex = await loadMergedCatalogIndex()
    const comboRes = resolveMedications(['TestComboZ'], mergedIndex)
    expect(comboRes.unresolved).toEqual([])
    expect(comboRes.resolved.map((r) => r.medication.drugId).sort()).toEqual([
      'clortalidona',
      'ivabradina',
    ])
  })

  it('preserves Core Pack curated CYP roles, ACB, and indications over cached overrides', async () => {
    const store = createDexiePharmaCatalogStore()
    await store.saveDrugEntry({
      id: 'ritonavir',
      inn: 'Ritonavir',
      atcCodes: ['J05AE03'],
      synonyms: ['MarcaCustom'],
      cypRoles: [],
      acbScore: 3,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'cima', fetchedAt: '2026-12-08T12:00:00.000Z' },
    })

    const mergedIndex = await loadMergedCatalogIndex()
    const ritonavir = mergedIndex.drugsById.get('ritonavir')!
    expect(ritonavir.cypRoles.length).toBeGreaterThan(0)
    expect(ritonavir.acbScore).toBe(0)
    expect(ritonavir.coverage.hasCypProfile).toBe(true)
    expect(ritonavir.synonyms).toContain('MarcaCustom')
  })

  it('counts and clears cached drugs and combinations cleanly', async () => {
    const store = createDexiePharmaCatalogStore()
    const combo: CombinationProduct = {
      id: 'combo-test',
      displayName: 'Alpha / Beta',
      synonyms: ['AlphaBeta'],
      componentDrugIds: ['alpha', 'beta'],
      provenance: { source: 'isp_cens' },
    }
    const stubs = buildStubDrugsForCombinations([combo], new Set(['metformina']))
    expect(stubs.map((s) => s.id).sort()).toEqual(['alpha', 'beta'])

    await store.saveIngestedBatch({ drugs: [], combinations: [combo] })
    expect(await store.countCached()).toEqual({ drugs: 2, combinations: 1 })

    await store.clearCache()
    expect(await store.countCached()).toEqual({ drugs: 0, combinations: 0 })
  })

  it('resolves extended pack drugs without polluting Dexie cache', async () => {
    const store = createDexiePharmaCatalogStore()
    expect(await store.countCached()).toEqual({ drugs: 0, combinations: 0 })

    const mergedIndex = await loadMergedCatalogIndex(store)
    const res = resolveMedications(['Empagliflozina', 'Rivaroxabán'], mergedIndex)

    expect(res.unresolved).toEqual([])
    expect(res.resolved.map((r) => r.medication.drugId)).toEqual([
      'empagliflozina',
      'rivaroxaban',
    ])
    expect(mergedIndex.drugsById.get('empagliflozina')?.provenance.source).toBe('external_pack')
    expect(mergedIndex.drugsById.get('rivaroxaban')?.provenance.source).toBe('external_pack')
    expect(await store.countCached()).toEqual({ drugs: 0, combinations: 0 })
  })

  it('preserves precedence Core > ISP > Extended > Dexie and survives clearCache()', async () => {
    const store = createDexiePharmaCatalogStore()

    // Enrich an extended-only drug in Dexie v7
    await store.saveDrugEntry({
      id: 'empagliflozina',
      inn: 'Empagliflozina',
      atcCodes: ['A10BK03'],
      synonyms: ['JardianceCustom'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: {
        indications: 'Diabetes mellitus tipo 2 e insuficiencia cardíaca',
      },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: {
        source: 'cima',
        fetchedAt: '2026-12-08T12:00:00.000Z',
        referenceUrl: 'https://cima.aemps.es/cima/publico/detalle.html?nregistro=99999',
      },
    })

    // Attempt to override a Core drug via Dexie
    await store.saveDrugEntry({
      id: 'atorvastatina',
      inn: 'Atorvastatina',
      atcCodes: ['C10AA05'],
      synonyms: ['AtorvaCustom'],
      cypRoles: [],
      acbScore: 3,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: {
        source: 'openfda',
        fetchedAt: '2026-12-08T12:00:00.000Z',
      },
    })

    const mergedIndex = await loadMergedCatalogIndex(store)

    // Core > ISP > Extended > Dexie: Core preserves clinical profile and provenance over everything
    const atorvastatina = mergedIndex.drugsById.get('atorvastatina')!
    expect(atorvastatina.provenance.source).toBe('core')
    expect(atorvastatina.acbScore).toBe(0)
    expect(atorvastatina.cypRoles.length).toBeGreaterThan(0)
    expect(atorvastatina.synonyms).toContain('Cardyl') // from Extended
    expect(atorvastatina.synonyms).toContain('AtorvaCustom') // from Dexie

    // ISP > Extended: aciclovir keeps ISP provenance while gaining Extended synonyms
    const aciclovir = mergedIndex.drugsById.get('aciclovir')!
    expect(aciclovir.provenance.source).toBe('isp_cens')
    expect(aciclovir.synonyms).toContain('Eurovir') // from ISP
    expect(aciclovir.synonyms).toContain('Zovirax') // from Extended

    // Extended enriched by Dexie v7
    const empagliflozina = mergedIndex.drugsById.get('empagliflozina')!
    expect(empagliflozina.provenance.source).toBe('cima')
    expect(empagliflozina.synonyms).toContain('Jardiance') // from Extended
    expect(empagliflozina.synonyms).toContain('JardianceCustom') // from Dexie
    expect(empagliflozina.monographText?.indications).toContain('Diabetes mellitus tipo 2')

    // Clearing Dexie cache keeps extended pack drugs intact
    await store.clearCache()
    expect(await store.countCached()).toEqual({ drugs: 0, combinations: 0 })

    const reloadedIndex = await loadMergedCatalogIndex(store)
    const reloadedRes = resolveMedications(['Empagliflozina', 'Rivaroxabán'], reloadedIndex)
    expect(reloadedRes.unresolved).toEqual([])
    expect(reloadedIndex.drugsById.get('empagliflozina')?.provenance.source).toBe('external_pack')
    expect(reloadedIndex.drugsById.get('empagliflozina')?.monographText).toBeUndefined()
  })
})
