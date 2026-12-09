import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested, normalizePharmaText } from './catalog'
import { CORE_PHARMA_CATALOG } from './corePack'
import { describeUncoveredRules } from './coverage'
import { evaluatePatientRegimen } from './engine'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import { resolveMedications } from './resolver'
import type { PatientContext } from './types'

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

  it('evalúa reglas v4 de polifarmacia, DOACs, ARNI/aliskireno, litio (excluido N05AN), metotrexato, Beers y DAPT', () => {
    const merged = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS)
    const index = createCatalogIndex(merged)

    const run = (
      queries: string[],
      conditions: string[],
      clinicalFlags: PatientContext['clinicalFlags'] = {},
    ) => {
      const resolved = resolveMedications(queries, index)
      expect(resolved.unresolved).toEqual([])
      expect(resolved.ambiguous).toEqual([])
      return evaluatePatientRegimen(
        {
          conditions,
          clinicalFlags,
          medications: resolved.resolved.map((item) => item.medication),
        },
        index,
      )
    }

    // 1. Rivaroxabán + Dabigatrán -> alerta crítica ddi-doac-dual-mechanism y duplicidad Anticoagulantes
    const dualDoac = run(['Rivaroxaban', 'Dabigatran'], ['atrial_fibrillation'])
    const dualDoacAlert = dualDoac.alerts.find((a) => a.id === 'ddi-doac-dual-mechanism')
    expect(dualDoacAlert?.severity).toBe('critical')
    expect(dualDoac.polypharmacySummary.duplicateAtcGroups).toContain('Anticoagulantes')

    // Warfarina + Rivaroxabán / Dabigatrán -> VKA + DOAC críticos
    expect(
      run(['Warfarina', 'Rivaroxaban'], ['atrial_fibrillation']).alerts.find(
        (a) => a.id === 'ddi-vka-doac-xa',
      )?.severity,
    ).toBe('critical')
    expect(
      run(['Warfarina', 'Dabigatran'], ['atrial_fibrillation']).alerts.find(
        (a) => a.id === 'ddi-vka-doac-thrombin',
      )?.severity,
    ).toBe('critical')

    // 2. Semaglutida + Sitagliptina -> duplicidad Incretinas (GLP-1 / iDPP-4)
    const incretins = run(['Semaglutida', 'Sitagliptina'], ['t2dm'])
    expect(incretins.polypharmacySummary.duplicateAtcGroups).toContain(
      'Incretinas (GLP-1 / iDPP-4)',
    )

    // 3. Litio + Olanzapina en >= 65 años -> NO dispara antipsychotics ni beers-antipsychotics-elderly sobre Litio
    const lithiumOlanzapine = run(['Litio', 'Olanzapina'], ['psychosis'], { ageYears: 70 })
    expect(lithiumOlanzapine.polypharmacySummary.duplicateAtcGroups).not.toContain('Antipsicóticos')
    const beersAntipsychoticAlerts = lithiumOlanzapine.alerts.filter((a) =>
      a.id.startsWith('beers-antipsychotics-elderly'),
    )
    expect(beersAntipsychoticAlerts).toHaveLength(1)
    expect(beersAntipsychoticAlerts[0]?.involvedDrugIds).toEqual(['olanzapina'])

    // Litio solo en >= 65 años -> cero alertas Beers de antipsicóticos
    const lithiumAloneElderly = run(['Litio'], ['psychosis'], { ageYears: 72 })
    expect(
      lithiumAloneElderly.alerts.some((a) => a.id.startsWith('beers-antipsychotics-elderly')),
    ).toBe(false)

    // Litio sin ageYears -> describeUncoveredRules NO emite beers-antipsychotics-elderly
    const lithiumUncovered = describeUncoveredRules(
      { conditions: ['psychosis'], clinicalFlags: {}, medications: [{ drugId: 'litio' }] },
      index,
    )
    expect(lithiumUncovered.some((u) => u.ruleId === 'beers-antipsychotics-elderly')).toBe(false)

    // Litio + Ibuprofeno / Enalapril / Hidroclorotiazida / Indapamida
    expect(
      run(['Litio', 'Ibuprofeno'], ['pain']).alerts.find((a) => a.id === 'ddi-lithium-nsaid')
        ?.severity,
    ).toBe('high')
    expect(
      run(['Litio', 'Enalapril'], ['htn']).alerts.find((a) => a.id === 'ddi-lithium-raas')
        ?.severity,
    ).toBe('high')
    expect(
      run(['Litio', 'Hidroclorotiazida'], ['htn']).alerts.some((a) =>
        a.id.startsWith('ddi-lithium-thiazide'),
      ),
    ).toBe(true)
    expect(
      run(['Litio', 'Indapamida'], ['htn']).alerts.some((a) =>
        a.id.startsWith('ddi-lithium-thiazide'),
      ),
    ).toBe(true)

    // 4. Sacubitrilo/Valsartán (C09DX04) + Enalapril -> crítica ddi-arni-acei; Aliskireno + Enalapril/Losartán -> ddi-aliskiren-raas
    const arniAcei = run(['Entresto', 'Enalapril'], ['hf'])
    expect(arniAcei.alerts.find((a) => a.id === 'ddi-arni-acei')?.severity).toBe('critical')
    expect(
      run(['Aliskireno', 'Losartán'], ['htn']).alerts.find((a) => a.id === 'ddi-aliskiren-raas')
        ?.severity,
    ).toBe('high')

    // 5. Metotrexato + Cotrimoxazol y Metotrexato + Ibuprofeno
    expect(
      run(['Metotrexato', 'Cotrimoxazol'], ['uti']).alerts.find(
        (a) => a.id === 'ddi-methotrexate-cotrimoxazole',
      )?.severity,
    ).toBe('high')
    expect(
      run(['Metotrexato', 'Ibuprofeno'], ['pain']).alerts.find(
        (a) => a.id === 'ddi-methotrexate-nsaid',
      )?.severity,
    ).toBe('high')

    // 6. Ciclobenzaprina y Oxibutinina en >= 65 años; Dabigatrán con eGFR < 30
    const elderlyBeers = run(['Ciclobenzaprina', 'Oxibutinina'], ['pain'], { ageYears: 72 })
    expect(elderlyBeers.alerts.some((a) => a.id === 'beers-muscle-relaxants-elderly')).toBe(true)
    expect(
      elderlyBeers.alerts.some((a) => a.id === 'beers-urologic-anticholinergics-elderly'),
    ).toBe(true)

    const dabigatranRenal = run(['Dabigatran'], ['atrial_fibrillation'], { eGfr: 25 })
    expect(
      dabigatranRenal.alerts.find((a) => a.id === 'renal-dabigatran-egfr-lt30')?.severity,
    ).toBe('critical')

    // 7. AAS + Ticagrelor (y AAS + Prasugrel) en acs -> NO dispara falsa duplicidad B01AC
    expect(
      run(['AAS', 'Ticagrelor'], ['acs']).polypharmacySummary.duplicateAtcGroups,
    ).toEqual([])
    expect(
      run(['AAS', 'Prasugrel'], ['acs']).polypharmacySummary.duplicateAtcGroups,
    ).toEqual([])

    // Resto de grupos de duplicidad v4: Opioides, DHP CCB, Relajantes musculares, LABA inhalados, LAMA inhalados
    expect(
      run(['Tramadol', 'Morfina'], ['pain']).polypharmacySummary.duplicateAtcGroups,
    ).toContain('Opioides')
    expect(
      run(['Amlodipino', 'Nifedipino'], ['htn']).polypharmacySummary.duplicateAtcGroups,
    ).toContain('Bloqueadores de canales de calcio DHP')
    expect(
      run(['Ciclobenzaprina', 'Tizanidina'], ['pain']).polypharmacySummary.duplicateAtcGroups,
    ).toContain('Relajantes musculares')
    expect(
      run(['Salmeterol', 'Formoterol'], ['asthma']).polypharmacySummary.duplicateAtcGroups,
    ).toContain('LABA inhalados')
    expect(
      run(['Tiotropio', 'Aclidinio'], ['asthma']).polypharmacySummary.duplicateAtcGroups,
    ).toContain('LAMA inhalados')
  })
})
