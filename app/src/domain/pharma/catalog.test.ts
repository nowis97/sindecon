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
  it('normalizes diacritics, casing, and whitespace and strips trailing dosage', () => {
    expect(normalizePharmaText('  Ácido   Acetilsalicílico  ')).toBe('acido acetilsalicilico')
    expect(stripTrailingDosageText(normalizePharmaText('Ibuprofeno 600 mg'))).toBe('ibuprofeno')
    expect(stripTrailingDosageText(normalizePharmaText('Atorvastatina 20mg'))).toBe('atorvastatina')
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
})
