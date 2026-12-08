import { describe, expect, it } from 'vitest'
import { createCatalogIndex } from './catalog'
import { resolveMedications } from './resolver'
import type { KnowledgeCatalog } from './types'

function buildFixtureIndex() {
  const catalog: KnowledgeCatalog = {
    version: 'resolver-test',
    drugs: [
      {
        id: 'emtricitabina',
        inn: 'Emtricitabina',
        atcCodes: ['J05AF09'],
        synonyms: ['Emtriva'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'tenofovir-disoproxil',
        inn: 'Tenofovir disoproxil',
        atcCodes: ['J05AF07'],
        synonyms: ['TDF', 'Viread'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'tenofovir-alafenamida',
        inn: 'Tenofovir alafenamida',
        atcCodes: ['J05AF13'],
        synonyms: ['TAF'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ibuprofeno',
        inn: 'Ibuprofeno',
        atcCodes: ['M01AE01'],
        synonyms: ['Advil', 'Motrin'],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'pain', label: 'Dolor e inflamación' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
    ],
    combinations: [
      {
        id: 'truvada',
        displayName: 'Emtricitabina / Tenofovir disoproxil',
        synonyms: ['Truvada', 'TDF/FTC'],
        componentDrugIds: ['emtricitabina', 'tenofovir-disoproxil'],
        atcCode: 'J05AR03',
        provenance: { source: 'core' },
      },
    ],
    pairRules: [],
    conditionRules: [],
    startRules: [],
    duplicationGroups: [],
    duplicationExceptions: [],
  }
  return createCatalogIndex(catalog)
}

describe('resolveMedications', () => {
  it('resolves exact names with dosage suffixes and expands combination products', () => {
    const index = buildFixtureIndex()
    const res = resolveMedications(
      ['Ibuprofeno 600 mg', { query: 'Truvada', linkedConditionCode: 'hiv' }],
      index,
    )

    expect(res.unresolved).toEqual([])
    expect(res.ambiguous).toEqual([])
    expect(res.resolved.map((item) => item.medication.drugId)).toEqual([
      'ibuprofeno',
      'emtricitabina',
      'tenofovir-disoproxil',
    ])
    expect(res.resolved[1].matchedBy).toBe('combination')
    expect(res.resolved[1].medication.sourceLabel).toBe('Truvada')
    expect(res.resolved[1].medication.linkedConditionCode).toBe('hiv')
  })

  it('surfaces ambiguous matches instead of guessing and reports unresolved queries', () => {
    const index = buildFixtureIndex()
    const res = resolveMedications(['tenofovir', 'farmaco inventado xyz'], index)

    expect(res.resolved).toEqual([])
    expect(res.ambiguous).toEqual([
      {
        query: 'tenofovir',
        candidateDrugIds: ['tenofovir-disoproxil', 'tenofovir-alafenamida'],
      },
    ])
    expect(res.unresolved).toEqual(['farmaco inventado xyz'])
  })

  it('does not perform false-positive partial matching on short indexed names', () => {
    const index = buildFixtureIndex()
    const res = resolveMedications(['metafolin'], index)

    expect(res.resolved).toEqual([])
    expect(res.ambiguous).toEqual([])
    expect(res.unresolved).toEqual(['metafolin'])
  })
})
