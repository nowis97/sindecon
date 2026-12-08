import { describe, expect, it } from 'vitest'
import { describeUncoveredRules } from './coverage'
import { createCoreCatalogIndex } from './corePack'
import { evaluatePatientRegimen } from './engine'
import {
  buildPatientContext,
  formatClinicalSummary,
  parseOptionalNumber,
  resolvePastedText,
  splitPastedMedicationText,
  suggestClosestMedications,
  suggestMedications,
} from './input'

const index = createCoreCatalogIndex()

describe('splitPastedMedicationText', () => {
  it('splits by lines and inner separators and drops blanks', () => {
    expect(
      splitPastedMedicationText('Truvada 200/300 mg\n\nSimvastatina 20 mg; Losartán 50 mg, \n  '),
    ).toEqual(['Truvada 200/300 mg', 'Simvastatina 20 mg', 'Losartán 50 mg'])
  })

  it('returns empty array for empty or whitespace-only text', () => {
    expect(splitPastedMedicationText('')).toEqual([])
    expect(splitPastedMedicationText('  \r\n ; , \n ')).toEqual([])
  })
})

describe('resolvePastedText', () => {
  it('resolves combos with slash strengths, brand synonyms, and plain names', () => {
    const result = resolvePastedText('Truvada 200/300 mg\nNorvir\nSimvastatina 20 mg', index)

    expect(result.unresolved).toEqual([])
    expect(result.ambiguous).toEqual([])
    expect(result.resolved.map((r) => r.medication.drugId)).toEqual(
      expect.arrayContaining(['emtricitabina', 'tenofovir-disoproxil', 'ritonavir', 'simvastatina']),
    )
  })

  it('reports unresolved and ambiguous entries instead of guessing', () => {
    const result = resolvePastedText('tenofovir\nfarmaco inventado xyz', index)

    expect(result.resolved).toEqual([])
    expect(result.ambiguous[0]?.query).toBe('tenofovir')
    expect(result.unresolved).toEqual(['farmaco inventado xyz'])
  })
})

describe('suggestMedications', () => {
  it('suggests drugs and combinations by prefix, then substring, capped by limit', () => {
    const simva = suggestMedications('simva', index, 8)
    expect(simva[0]).toMatchObject({ kind: 'drug', drugId: 'simvastatina' })

    const truvada = suggestMedications('truvada', index, 8)
    expect(truvada[0]).toMatchObject({ kind: 'combination', comboId: 'truvada' })

    const many = suggestMedications('a', index, 5)
    expect(many.length).toBeLessThanOrEqual(5)

    const manyTwo = suggestMedications('at', index, 2)
    expect(manyTwo).toHaveLength(2)

    expect(suggestMedications('at', index, 0)).toEqual([])
    expect(suggestMedications('at', index, -3)).toEqual([])
  })

  it('deduplicates drugs and combinations matched across multiple synonyms', () => {
    const results = suggestMedications('ritonavir', index, 20)
    const drugKeys = results.filter((r) => r.kind === 'drug').map((r) => r.drugId)
    const comboKeys = results.filter((r) => r.kind === 'combination').map((r) => r.comboId)
    expect(new Set(drugKeys).size).toBe(drugKeys.length)
    expect(new Set(comboKeys).size).toBe(comboKeys.length)
  })

  it('returns nothing for queries shorter than two characters', () => {
    expect(suggestMedications('', index)).toEqual([])
    expect(suggestMedications('s', index)).toEqual([])
    expect(suggestMedications('  a  ', index)).toEqual([])
  })
})

describe('parseOptionalNumber', () => {
  it('returns undefined for blank or invalid input and never coerces blanks to zero', () => {
    expect(parseOptionalNumber('')).toBeUndefined()
    expect(parseOptionalNumber('   ')).toBeUndefined()
    expect(parseOptionalNumber('abc')).toBeUndefined()
    expect(parseOptionalNumber('NaN')).toBeUndefined()
    expect(parseOptionalNumber('Infinity')).toBeUndefined()
    expect(parseOptionalNumber('12mg')).toBeUndefined()
    expect(parseOptionalNumber('0')).toBe(0)
    expect(parseOptionalNumber(' 72.5 ')).toBe(72.5)
    expect(parseOptionalNumber('72,5')).toBe(72.5)
    expect(parseOptionalNumber('-5')).toBe(-5)
  })
})

describe('buildPatientContext', () => {
  it('maps blank flags to undefined and keeps booleans explicit', () => {
    const ctx = buildPatientContext({
      medications: [{ drugId: 'metformina' }],
      conditionCodes: ['t2dm'],
      ageYears: '',
      eGfr: ' ',
      qtcMs: '480',
      pregnant: false,
      breastfeeding: false,
      childPugh: '',
    })

    expect(ctx).toEqual({
      medications: [{ drugId: 'metformina' }],
      conditions: ['t2dm'],
      clinicalFlags: {
        ageYears: undefined,
        eGfr: undefined,
        childPugh: undefined,
        qtcMs: 480,
        pregnant: false,
        breastfeeding: false,
      },
    })
  })

  it('drops duplicate or blank condition codes and trims them', () => {
    const ctx = buildPatientContext({
      medications: [],
      conditionCodes: [' hiv ', 'hiv', '', '  ', 't2dm'],
      ageYears: '70',
      eGfr: '45',
      qtcMs: '',
      pregnant: true,
      breastfeeding: false,
      childPugh: 'B',
    })

    expect(ctx.conditions).toEqual(['hiv', 't2dm'])
    expect(ctx.clinicalFlags).toMatchObject({
      ageYears: 70,
      eGfr: 45,
      childPugh: 'B',
      pregnant: true,
    })
  })

  it('ignores negative clinical numeric inputs while keeping zero intact', () => {
    const ctx = buildPatientContext({
      medications: [],
      conditionCodes: [],
      ageYears: '-5',
      eGfr: '-12',
      qtcMs: '-450',
      pregnant: false,
      breastfeeding: false,
      childPugh: '',
    })

    expect(ctx.clinicalFlags).toMatchObject({
      ageYears: undefined,
      eGfr: undefined,
      qtcMs: undefined,
    })

    const zeroCtx = buildPatientContext({
      medications: [],
      conditionCodes: [],
      ageYears: '0',
      eGfr: '0',
      qtcMs: '0',
      pregnant: false,
      breastfeeding: false,
      childPugh: '',
    })

    expect(zeroCtx.clinicalFlags).toMatchObject({
      ageYears: 0,
      eGfr: 0,
      qtcMs: 0,
    })
  })

  it('coerces PharmaTriState empty, yes, and no values into undefined, true, and false for coverage', () => {
    const unknownCtx = buildPatientContext({
      medications: [{ drugId: 'efavirenz' }],
      conditionCodes: ['hiv'],
      ageYears: '',
      eGfr: '',
      qtcMs: '',
      pregnant: '',
      breastfeeding: '',
      childPugh: '',
    })
    expect(unknownCtx.clinicalFlags.pregnant).toBeUndefined()
    expect(unknownCtx.clinicalFlags.breastfeeding).toBeUndefined()
    expect(describeUncoveredRules(unknownCtx, index).some((u) => u.missingFlag === 'pregnant')).toBe(
      true,
    )

    const explicitCtx = buildPatientContext({
      medications: [{ drugId: 'efavirenz' }],
      conditionCodes: ['hiv'],
      ageYears: '',
      eGfr: '',
      qtcMs: '',
      pregnant: 'no',
      breastfeeding: 'yes',
      childPugh: '',
    })
    expect(explicitCtx.clinicalFlags.pregnant).toBe(false)
    expect(explicitCtx.clinicalFlags.breastfeeding).toBe(true)
    expect(describeUncoveredRules(explicitCtx, index).some((u) => u.missingFlag === 'pregnant')).toBe(
      false,
    )
  })
})

describe('suggestClosestMedications', () => {
  it('suggests close catalog matches for typos without auto-resolving and ignores short or unrelated text', () => {
    const metforminMatches = suggestClosestMedications('metfomina', index, 3)
    expect(metforminMatches.some((s) => s.drugId === 'metformina')).toBe(true)

    const simvaMatches = suggestClosestMedications('simvasttina', index, 3)
    expect(simvaMatches[0]?.drugId).toBe('simvastatina')

    const amoxiMatches = suggestClosestMedications('amoxcilina clavulanico', index, 3)
    expect(amoxiMatches.some((s) => s.drugId === 'amoxicilina-clavulanico')).toBe(true)

    expect(suggestClosestMedications('me', index, 3)).toEqual([])
    expect(suggestClosestMedications('zzzzxxxxx123', index, 3)).toEqual([])
    expect(suggestClosestMedications('metfomina', index, 0)).toEqual([])
  })
})

describe('formatClinicalSummary', () => {
  it('formats an anonymous plain-text clinical summary with drugs, alerts, coverage gaps, and unresolved items', () => {
    const rt = index.drugsById.get('ritonavir')!
    const simva = index.drugsById.get('simvastatina')!
    const patient = buildPatientContext({
      medications: [{ drugId: 'ritonavir' }, { drugId: 'simvastatina' }],
      conditionCodes: ['hiv'],
      ageYears: '',
      eGfr: '',
      qtcMs: '',
      pregnant: '',
      breastfeeding: '',
      childPugh: '',
    })
    const report = evaluatePatientRegimen(patient, index)
    const uncovered = describeUncoveredRules(patient, index)

    const summary = formatClinicalSummary({
      resolvedDrugs: [rt, simva],
      conditionLabels: ['VIH / TARV'],
      report,
      uncoveredRules: uncovered,
      unresolvedQueries: ['farmacoX'],
    })

    expect(summary).toContain('Ritonavir')
    expect(summary).toContain('Simvastatina')
    expect(summary).toContain('VIH / TARV')
    expect(summary).toContain('Crítica')
    expect(summary).toContain('farmacoX')
  })
})
