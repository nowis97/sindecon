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

  it('requires word boundaries on short (< 6 chars) indexed names during partial matching', () => {
    const base = buildFixtureIndex()
    const index = createCatalogIndex({
      ...base.catalog,
      drugs: [
        ...base.catalog.drugs,
        {
          id: 'amoxicilina',
          inn: 'Amoxicilina',
          atcCodes: ['J01CA04'],
          synonyms: ['Amoxal'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'core' },
        },
        {
          id: 'mupirocina',
          inn: 'Mupirocina',
          atcCodes: ['D06AX09'],
          synonyms: ['Cura', 'Cilin', 'Oralx'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'isp_cens' },
        },
      ],
    })

    // 'cilin' (5 chars) appears inside 'amoxicilina', must NOT make 'Amoxicilina oral' ambiguous
    const amoxiOral = resolveMedications(['Amoxicilina oral'], index)
    expect(amoxiOral.ambiguous).toEqual([])
    expect(amoxiOral.unresolved).toEqual([])
    expect(amoxiOral.resolved.map((r) => r.medication.drugId)).toEqual(['amoxicilina'])

    // 'cura' (4 chars) appears inside 'curacion', must NOT trigger a partial match
    const curacion = resolveMedications(['curacion topica'], index)
    expect(curacion.resolved).toEqual([])
    expect(curacion.ambiguous).toEqual([])
    expect(curacion.unresolved).toEqual(['curacion topica'])

    // 'cura' at a real word boundary DOES resolve
    const curaCrema = resolveMedications(['Cura crema'], index)
    expect(curaCrema.ambiguous).toEqual([])
    expect(curaCrema.resolved.map((r) => r.medication.drugId)).toEqual(['mupirocina'])
  })
})
