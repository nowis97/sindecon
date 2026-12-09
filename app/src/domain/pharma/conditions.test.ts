import { describe, expect, it } from 'vitest'
import { PHARMA_CONDITION_OPTIONS } from './conditions'
import { CORE_PHARMA_CATALOG } from './corePack'

describe('PHARMA_CONDITION_OPTIONS', () => {
  it('has unique codes and non-empty labels', () => {
    const codes = PHARMA_CONDITION_OPTIONS.map((o) => o.code)
    expect(new Set(codes).size).toBe(codes.length)
    for (const option of PHARMA_CONDITION_OPTIONS) {
      expect(option.label.trim().length).toBeGreaterThan(0)
    }
  })

  it('only exposes condition codes that the Core Pack catalog actually understands', () => {
    const knownCodes = new Set<string>()
    for (const drug of CORE_PHARMA_CATALOG.drugs) {
      for (const indication of drug.indications) {
        knownCodes.add(indication.conditionCode)
      }
    }
    for (const rule of CORE_PHARMA_CATALOG.startRules) {
      knownCodes.add(rule.conditionCode)
      for (const excluded of rule.excludeIfConditionPresent ?? []) {
        knownCodes.add(excluded)
      }
    }

    const unknown = PHARMA_CONDITION_OPTIONS.filter((o) => !knownCodes.has(o.code)).map((o) => o.code)
    expect(unknown).toEqual([])
  })

  it('exposes chronic kidney disease as two separate chips so ckd_stage5 exclusion can be selected', () => {
    const codes = PHARMA_CONDITION_OPTIONS.map((o) => o.code)
    expect(codes).toContain('ckd')
    expect(codes).toContain('ckd_stage5')
    expect(codes).toContain('hiv')
    expect(codes).toContain('t2dm')
  })

  it('exposes the Core Pack v2 clinical conditions', () => {
    const codes = PHARMA_CONDITION_OPTIONS.map((o) => o.code)
    for (const code of ['atrial_fibrillation', 'hypothyroidism', 'psychosis', 'uti']) {
      expect(codes).toContain(code)
    }
  })

  it('exposes the Core Pack v3 anxiety and dementia clinical conditions', () => {
    const codes = PHARMA_CONDITION_OPTIONS.map((o) => o.code)
    expect(codes).toContain('anxiety')
    expect(codes).toContain('dementia')
  })
})
