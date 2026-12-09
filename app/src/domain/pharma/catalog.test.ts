import { describe, expect, it } from 'vitest'
import {
  createCatalogIndex,
  matchesRuleTarget,
  mergeCatalogWithIngested,
  normalizePharmaText,
  stripTrailingDosageText,
} from './catalog'
import type { DrugEntry, KnowledgeCatalog } from './types'

function makeBaseCatalog(): KnowledgeCatalog {
  return {
    version: 'test-1',
    drugs: [
      {
        id: 'ritonavir',
        inn: 'Ritonavir',
        atcCodes: ['J05AE03'],
        synonyms: ['Norvir'],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'Potenciador PK en VIH', firstLine: true }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
    ],
    combinations: [],
    pairRules: [],
    conditionRules: [],
    startRules: [],
    duplicationGroups: [],
    duplicationExceptions: [],
  }
}

describe('pharma catalog', () => {
  it('normalizes diacritics, casing, and whitespace and strips trailing dosage including slashed strengths', () => {
    expect(normalizePharmaText('  Ácido   Acetilsalicílico  ')).toBe('acido acetilsalicilico')
    expect(stripTrailingDosageText(normalizePharmaText('Ibuprofeno 600 mg'))).toBe('ibuprofeno')
    expect(stripTrailingDosageText(normalizePharmaText('Atorvastatina 20mg'))).toBe('atorvastatina')
    expect(stripTrailingDosageText(normalizePharmaText('Truvada 200/300 mg'))).toBe('truvada')
    expect(stripTrailingDosageText(normalizePharmaText('Prezcobix 800/150mg'))).toBe('prezcobix')
    expect(stripTrailingDosageText(normalizePharmaText('Cozaar Plus 50/12.5 mg'))).toBe('cozaar plus')
    expect(stripTrailingDosageText(normalizePharmaText('Amoxicilina / Acido clavulanico 875/125 mg'))).toBe(
      'amoxicilina / acido clavulanico',
    )
  })

  it('indexes drugs by normalized id, inn, and synonyms and matches rule targets', () => {
    const catalog = makeBaseCatalog()
    const index = createCatalogIndex(catalog)
    const drug = index.drugsById.get('ritonavir')

    expect(drug).toBeDefined()
    expect(index.drugsByNormalizedName.get('norvir')?.map((d) => d.id)).toEqual(['ritonavir'])
    expect(matchesRuleTarget(drug!, { drugId: 'ritonavir' })).toBe(true)
    expect(matchesRuleTarget(drug!, { atcPrefix: 'J05AE' })).toBe(true)
    expect(matchesRuleTarget(drug!, { atcPrefix: 'M01A' })).toBe(false)
  })

  it('never overwrites curated Core Pack cypRoles, acbScore, or indications during merge', () => {
    const base = makeBaseCatalog()
    const ingestedOverlapping: DrugEntry = {
      id: 'ritonavir',
      inn: 'Ritonavir',
      atcCodes: ['J05AE03', 'J05AR26'],
      synonyms: ['Norvir', 'Ritonavir 100mg'],
      cypRoles: [],
      acbScore: 3,
      indications: [],
      monographText: { indications: 'Texto de ficha técnica CIMA' },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'cima', fetchedAt: '2026-12-08T00:00:00Z' },
    }
    const ingestedNew: DrugEntry = {
      id: 'metformina',
      inn: 'Metformina',
      atcCodes: ['A10BA02'],
      synonyms: ['Glucophage'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: { indications: 'Diabetes mellitus tipo 2' },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'cima', fetchedAt: '2026-12-08T00:00:00Z' },
    }

    const merged = mergeCatalogWithIngested(base, [ingestedOverlapping, ingestedNew])
    const ritonavir = merged.drugs.find((d) => d.id === 'ritonavir')!
    const metformina = merged.drugs.find((d) => d.id === 'metformina')!

    expect(ritonavir.cypRoles).toEqual([{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }])
    expect(ritonavir.acbScore).toBe(0)
    expect(ritonavir.indications).toHaveLength(1)
    expect(ritonavir.provenance.source).toBe('core')
    expect(ritonavir.atcCodes).toEqual(['J05AE03', 'J05AR26'])
    expect(ritonavir.synonyms).toContain('Ritonavir 100mg')
    expect(ritonavir.monographText?.indications).toBe('Texto de ficha técnica CIMA')
    expect(metformina.coverage.hasCypProfile).toBe(false)
  })

  it('correctly performs bidirectional non-core merging (partial -> enriched and enriched -> partial)', () => {
    const base: KnowledgeCatalog = {
      version: 'test-2',
      drugs: [
        {
          id: 'warfarin',
          inn: 'Warfarin',
          atcCodes: ['B01AA03'],
          synonyms: ['Coumadin'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'cima', fetchedAt: '2026-12-08T00:00:00Z' },
        },
      ],
      combinations: [],
      pairRules: [],
      conditionRules: [],
      startRules: [],
      duplicationGroups: [],
      duplicationExceptions: [],
    }

    // First ingestion: enriched from rxclass/external_pack
    const enrichedEntry: DrugEntry = {
      id: 'warfarin',
      inn: 'Warfarin',
      atcCodes: ['B01AA03'],
      synonyms: ['Coumadin'],
      cypRoles: [{ enzyme: 'CYP2C9', role: 'substrate' }],
      acbScore: 1,
      indications: [{ conditionCode: 'thrombosis', label: 'Trombosis' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'rxclass', fetchedAt: '2026-12-08T01:00:00Z' },
    }

    const mergedOnce = mergeCatalogWithIngested(base, [enrichedEntry])
    const warfarin1 = mergedOnce.drugs.find((d) => d.id === 'warfarin')!
    expect(warfarin1.cypRoles).toHaveLength(1)
    expect(warfarin1.acbScore).toBe(1)
    expect(warfarin1.provenance.source).toBe('rxclass')

    // Second ingestion: partial monograph-only update from cima (should NOT overwrite enriched clinical fields or downgrade provenance)
    const partialEntry: DrugEntry = {
      id: 'warfarin',
      inn: 'Warfarin',
      atcCodes: ['B01AA03'],
      synonyms: ['Coumadin', 'Warfarina 5mg'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: { posology: 'Dosis ajustada por INR' },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'cima', fetchedAt: '2026-12-08T02:00:00Z' },
    }

    const mergedTwice = mergeCatalogWithIngested(mergedOnce, [partialEntry])
    const warfarin2 = mergedTwice.drugs.find((d) => d.id === 'warfarin')!

    expect(warfarin2.cypRoles).toEqual([{ enzyme: 'CYP2C9', role: 'substrate' }])
    expect(warfarin2.acbScore).toBe(1)
    expect(warfarin2.indications).toHaveLength(1)
    expect(warfarin2.synonyms).toContain('Warfarina 5mg')
    expect(warfarin2.monographText?.posology).toBe('Dosis ajustada por INR')
    expect(warfarin2.provenance.source).toBe('rxclass')
  })

  it('preserva referenceUrl entrante al enriquecer un fármaco core sin referenceUrl previo', () => {
    const coreEntry: DrugEntry = {
      id: 'atorvastatina',
      inn: 'Atorvastatina',
      atcCodes: ['C10AA05'],
      synonyms: ['Lipitor'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'dyslipidemia', label: 'Dislipidemia', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    }
    const cimaEntry: DrugEntry = {
      ...coreEntry,
      synonyms: ['Zarator'],
      monographText: { indications: 'Hipercolesterolemia' },
      provenance: {
        source: 'cima',
        fetchedAt: '2026-12-08T12:00:00.000Z',
        referenceUrl: 'https://cima.aemps.es/cima/publico/detalle.html?nregistro=12345',
      },
    }

    const merged = mergeCatalogWithIngested(
      {
        version: 'test',
        drugs: [coreEntry],
        combinations: [],
        pairRules: [],
        conditionRules: [],
        startRules: [],
        duplicationGroups: [],
        duplicationExceptions: [],
      },
      [cimaEntry],
    )

    const updated = merged.drugs[0]
    expect(updated.provenance.source).toBe('core')
    expect(updated.provenance.referenceUrl).toBe(
      'https://cima.aemps.es/cima/publico/detalle.html?nregistro=12345',
    )
    expect(updated.monographText?.indications).toBe('Hipercolesterolemia')
  })

  it('deja monographText como undefined cuando ninguna entrada tiene texto y respeta referenceUrl existente', () => {
    const coreWithoutMonograph: DrugEntry = {
      id: 'atorvastatina',
      inn: 'Atorvastatina',
      atcCodes: ['C10AA05'],
      synonyms: ['Lipitor'],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'dyslipidemia', label: 'Dislipidemia', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: {
        source: 'core',
        referenceUrl: 'https://existing.example.org/atorvastatina',
      },
    }
    const ispWithoutMonograph: DrugEntry = {
      id: 'atorvastatina',
      inn: 'Atorvastatina',
      atcCodes: ['C10AA05'],
      synonyms: ['Atorvastatina 20 mg'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: { indications: '   ', posology: '' },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: {
        source: 'isp_cens',
        referenceUrl: 'https://incoming.example.org/atorvastatina',
      },
    }

    const merged = mergeCatalogWithIngested(
      {
        version: 'test',
        drugs: [coreWithoutMonograph],
        combinations: [],
        pairRules: [],
        conditionRules: [],
        startRules: [],
        duplicationGroups: [],
        duplicationExceptions: [],
      },
      [ispWithoutMonograph],
    )

    expect(merged.drugs[0].monographText).toBeUndefined()
    expect(merged.drugs[0].provenance.referenceUrl).toBe(
      'https://existing.example.org/atorvastatina',
    )

    const nonCoreBase: DrugEntry = {
      ...ispWithoutMonograph,
      id: 'bicalutamida',
      inn: 'Bicalutamida',
      monographText: undefined,
    }
    const nonCoreIncoming: DrugEntry = {
      ...nonCoreBase,
      synonyms: ['Casodex'],
      monographText: { indications: '  ' },
    }
    const nonCoreMerged = mergeCatalogWithIngested(
      {
        version: 'test',
        drugs: [nonCoreBase],
        combinations: [],
        pairRules: [],
        conditionRules: [],
        startRules: [],
        duplicationGroups: [],
        duplicationExceptions: [],
      },
      [nonCoreIncoming],
    )
    expect(nonCoreMerged.drugs[0].monographText).toBeUndefined()
  })
})
