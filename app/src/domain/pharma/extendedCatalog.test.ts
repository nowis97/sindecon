import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested, normalizePharmaText } from './catalog'
import { CORE_PHARMA_CATALOG } from './corePack'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import { resolveMedications } from './resolver'

describe('EXTENDED_PHARMA_DRUGS', () => {
  it('aporta al menos 2000 fármacos únicos con formato ATC válido sin romper el Core Pack', () => {
    expect(EXTENDED_PHARMA_DRUGS.length).toBeGreaterThanOrEqual(2000)

    const ids = EXTENDED_PHARMA_DRUGS.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)

    const atcRegex = /^[A-Z]\d{2}[A-Z]{2}\d{2}$/
    for (const drug of EXTENDED_PHARMA_DRUGS) {
      expect(drug.inn.trim().length).toBeGreaterThan(0)
      expect(drug.provenance.source).toBe('external_pack')
      expect(drug.coverage.hasCypProfile).toBe(false)
      expect(drug.coverage.hasStructuredIndications).toBe(false)
      expect(drug.atcCodes.length).toBeGreaterThan(0)
      for (const code of drug.atcCodes) {
        expect(code).toMatch(atcRegex)
      }
    }

    const merged = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS)
    const index = createCatalogIndex(merged)

    // Core Pack conserva fuente 'core' y perfil clínico curado
    expect(index.drugsById.get('atorvastatina')?.provenance.source).toBe('core')
    expect(index.drugsById.get('atorvastatina')?.cypRoles.length).toBeGreaterThan(0)

    // Paridad de IDs con Core Pack e ISP (sin crear duplicados paralelos)
    expect(index.drugsById.has('acido-valproico')).toBe(false)
    expect(index.drugsById.has('acetaminophen')).toBe(false)
    expect(index.drugsById.has('aspirin')).toBe(false)

    // Nuevos fármacos internacionales resuelven en español o inglés y traen código ATC
    const resolved = resolveMedications(
      [
        'Empagliflozina',
        'Rivaroxaban',
        'Dabigatran',
        'Semaglutida',
        'Sitagliptina',
        'Litio',
        'Ciclobenzaprina',
        'Ticagrelor',
        'Prasugrel',
        'Adalimumab',
      ],
      index,
    )
    expect(resolved.unresolved).toEqual([])
    expect(resolved.ambiguous).toEqual([])
    for (const item of resolved.resolved) {
      const entry = index.drugsById.get(item.medication.drugId)
      expect(entry?.atcCodes.length).toBeGreaterThan(0)
    }
  })

  it('resuelve variantes en inglés, Sacubitrilo/valsartán (C09DX04) y evita colisiones de sinónimos', () => {
    const merged = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS)
    const index = createCatalogIndex(merged)

    const englishAndArni = resolveMedications(
      [
        'Empagliflozin',
        'Semaglutide',
        'Sitagliptin',
        'Lithium',
        'Cyclobenzaprine',
        'Sacubitrilo',
        'Sacubitril',
        'Entresto',
      ],
      index,
    )
    expect(englishAndArni.unresolved).toEqual([])
    expect(englishAndArni.ambiguous).toEqual([])

    const sacubitrilResolved = englishAndArni.resolved.filter((item) =>
      ['Sacubitrilo', 'Sacubitril', 'Entresto'].includes(item.rawQuery),
    )
    expect(sacubitrilResolved).toHaveLength(3)
    for (const item of sacubitrilResolved) {
      const entry = index.drugsById.get(item.medication.drugId)
      expect(entry?.atcCodes).toContain('C09DX04')
    }

    // Ningún nombre o sinónimo en EXTENDED_PHARMA_DRUGS debe colisionar con otro fármaco en el catálogo fusionado
    const extendedIds = new Set(EXTENDED_PHARMA_DRUGS.map((d) => d.id))
    const collisions: string[] = []
    for (const [key, drugs] of index.drugsByNormalizedName.entries()) {
      if (drugs.length > 1 && drugs.some((d) => extendedIds.has(d.id))) {
        collisions.push(`${key} => [${drugs.map((d) => d.id).join(', ')}]`)
      }
    }
    expect(collisions).toEqual([])

    // Cero colisiones entre los nombres/sinónimos aportados por EXTENDED_PHARMA_DRUGS y combosByNormalizedName
    const comboCollisions: string[] = []
    for (const drug of EXTENDED_PHARMA_DRUGS) {
      for (const name of [drug.id, drug.inn, ...drug.synonyms]) {
        const key = normalizePharmaText(name)
        if (index.combosByNormalizedName.has(key)) {
          comboCollisions.push(`${drug.id}:${key}`)
        }
      }
    }
    expect(comboCollisions).toEqual([])

    // Sin sinónimos cortos (<4) ni duplicados internos en EXTENDED_PHARMA_DRUGS
    for (const drug of EXTENDED_PHARMA_DRUGS) {
      const normalizedSet = new Set<string>()
      for (const syn of drug.synonyms) {
        const norm = normalizePharmaText(syn)
        expect(norm.length).toBeGreaterThanOrEqual(4)
        expect(normalizedSet.has(norm)).toBe(false)
        normalizedSet.add(norm)
      }
    }
  })

  it('filtra ruido botánico/cosmético OTC, separa meglumina de P01CB01 y consolida sales de magnesio', () => {
    const merged = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS)
    const index = createCatalogIndex(merged)

    // Important 1: glicerol no debe arrastrar ingredientes botánicos/cosméticos desde RxClass
    const glicerolSyns = (index.drugsById.get('glicerol')?.synonyms ?? []).map(normalizePharmaText)
    expect(glicerolSyns).not.toContain('honey')
    expect(glicerolSyns).not.toContain('chamomile')
    expect(glicerolSyns).not.toContain('tea tree oil')
    expect(index.drugsByNormalizedName.has('honey')).toBe(false)
    expect(index.drugsByNormalizedName.has('chamomile')).toBe(false)
    expect(index.drugsByNormalizedName.has('tea tree oil')).toBe(false)

    // Important 2: meglumina ISP (Conray) queda separada de antimoniato de meglumina (P01CB01 / Glucantime)
    expect(index.drugsById.get('meglumina')?.atcCodes).toEqual([])
    const glucantime = resolveMedications(['Glucantime'], index)
    expect(glucantime.unresolved).toEqual([])
    expect(glucantime.ambiguous).toEqual([])
    expect(glucantime.resolved).toHaveLength(1)
    const glucantimeId = glucantime.resolved[0].medication.drugId
    expect(glucantimeId).not.toBe('meglumina')
    expect(index.drugsById.get(glucantimeId)?.atcCodes).toContain('P01CB01')

    // Important 3: variantes españolas consolidadas sin duplicados ni pérdida de sinónimo inglés
    expect(index.drugsById.has('magnesio-oxido')).toBe(false)
    expect(index.drugsById.has('magnesio-carbonato')).toBe(false)
    expect(index.drugsById.has('magnesio-sulfato')).toBe(false)
    const mgOxide = resolveMedications(['Oxido de magnesio', 'Magnesium oxide'], index)
    expect(mgOxide.unresolved).toEqual([])
    expect(mgOxide.ambiguous).toEqual([])
    expect(mgOxide.resolved).toHaveLength(2)
    expect(mgOxide.resolved[0].medication.drugId).toBe(mgOxide.resolved[1].medication.drugId)
    expect(index.drugsById.get(mgOxide.resolved[0].medication.drugId)?.atcCodes).toEqual(
      expect.arrayContaining(['A02AA02', 'A06AD02', 'A12CC10']),
    )

    // Important 4: marcas cosméticas/dentales/genéricas OTC y radicales químicos sueltos no indexados ni resueltos
    const noisyQueries = [
      'Sensodyne',
      'Colgate',
      'Degree',
      'Laxative',
      'Benzyl',
      'Ethyl',
      'Colina',
      'Dimetil',
      'Anti-Gas',
      'Anti-Diarrheal',
      'Parodontax',
    ]
    for (const q of noisyQueries) {
      expect(index.drugsByNormalizedName.has(normalizePharmaText(q))).toBe(false)
    }
    const noisyResult = resolveMedications(noisyQueries, index)
    expect(noisyResult.resolved).toEqual([])

    // Round 2: recupera fármacos single-entity RxClass, consolida citrato férrico y enlaza Glycopyrrolate
    const restored = resolveMedications(
      ['Glycopyrrolate', 'Lokelma', 'Fosrenol', 'Trisenox'],
      index,
    )
    expect(restored.unresolved).toEqual([])
    expect(restored.ambiguous).toEqual([])
    expect(restored.resolved).toHaveLength(4)

    const byQuery = new Map(restored.resolved.map((item) => [item.rawQuery, item.medication.drugId]))
    expect(byQuery.get('Glycopyrrolate')).toBe('bromuro-de-glicopirronio')
    expect(index.drugsById.get(byQuery.get('Glycopyrrolate')!)?.atcCodes).toEqual(
      expect.arrayContaining(['A03AB02', 'R03BB06']),
    )
    expect(index.drugsById.get(byQuery.get('Lokelma')!)?.atcCodes).toContain('V03AE10')
    expect(index.drugsById.get(byQuery.get('Fosrenol')!)?.atcCodes).toContain('V03AE03')
    expect(index.drugsById.get(byQuery.get('Trisenox')!)?.atcCodes).toContain('L01XX27')

    expect(index.drugsById.has('ferric-citrate')).toBe(false)
    const ferric = resolveMedications(['Ferric citrate', 'Ferrico citrato'], index)
    expect(ferric.unresolved).toEqual([])
    expect(ferric.resolved).toHaveLength(2)
    expect(ferric.resolved[0].medication.drugId).toBe(ferric.resolved[1].medication.drugId)
    expect(index.drugsById.get(ferric.resolved[0].medication.drugId)?.atcCodes).toEqual(
      expect.arrayContaining(['B03AB06', 'V03AE08']),
    )
  })
})
