import { describe, expect, it } from 'vitest'
import { describeUncoveredRules } from './coverage'
import { createCoreCatalogIndex } from './corePack'
import type { PatientContext } from './types'

function buildPatient(overrides: Partial<PatientContext> = {}): PatientContext {
  return {
    medications: [],
    conditions: [],
    clinicalFlags: {},
    ...overrides,
  }
}

describe('describeUncoveredRules', () => {
  it('reports renal rules that could not run when eGFR is missing', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [
          { drugId: 'metformina' },
          { drugId: 'ibuprofeno' },
          { drugId: 'tenofovir-disoproxil' },
        ],
        conditions: ['t2dm', 'pain', 'hiv'],
      }),
      index,
    )

    const egfrRules = uncovered.filter((u) => u.missingFlag === 'eGfr')
    const ids = egfrRules.map((u) => u.ruleId)

    expect(ids).toContain('renal-metformin-egfr-lt30')
    expect(ids).toContain('stopp-nsaid-ckd')
    expect(ids).toContain('hiv-tdf-ckd-warning')
    expect(
      egfrRules.find((u) => u.ruleId === 'renal-metformin-egfr-lt30'),
    ).toMatchObject({
      severity: 'critical',
      affectedDrugIds: ['metformina'],
      missingFlag: 'eGfr',
    })
  })

  it('returns an empty list once the required flag is present', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }, { drugId: 'ibuprofeno' }],
        conditions: ['t2dm', 'pain'],
        clinicalFlags: { eGfr: 72 },
      }),
      index,
    )

    expect(uncovered.filter((u) => u.missingFlag === 'eGfr')).toEqual([])
  })

  it('ignores rules whose target drug is absent and rules whose condition is absent', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }],
        conditions: [],
      }),
      index,
    )

    const ids = uncovered.map((u) => u.ruleId)
    expect(ids).toContain('renal-metformin-egfr-lt30')
    expect(ids).not.toContain('hiv-tdf-ckd-warning')
    expect(ids).not.toContain('pregnancy-efavirenz-check')
  })

  it('reports age-dependent rules when ageYears is missing and pregnancy rule when pregnant is false', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'clorfenamina' }, { drugId: 'efavirenz' }],
        conditions: ['allergy', 'hiv'],
        clinicalFlags: { pregnant: false },
      }),
      index,
    )

    const ageRules = uncovered.filter((u) => u.missingFlag === 'ageYears')
    expect(ageRules.map((u) => u.ruleId)).toContain('beers-first-gen-antihistamines')
    expect(uncovered.some((u) => u.ruleId === 'pregnancy-efavirenz-check')).toBe(false)
  })

  it('deduplicates by ruleId + drugId and emits one entry per missing flag', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }, { drugId: 'metformina' }],
        conditions: ['t2dm'],
      }),
      index,
    )

    const metforminaEntries = uncovered.filter((u) => u.affectedDrugIds.includes('metformina'))
    const uniqueKeys = new Set(metforminaEntries.map((u) => `${u.ruleId}::${u.affectedDrugIds.join(',')}`))
    expect(uniqueKeys.size).toBe(metforminaEntries.length)
    expect(new Set(uncovered.map((u) => u.ruleId)).size).toBe(uncovered.length)
  })
})
