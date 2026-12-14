import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested } from './catalog'
import { describeUncoveredRules } from './coverage'
import { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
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
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import type { KnowledgeCatalog } from './types'

const index = createCoreCatalogIndex()

describe('splitPastedMedicationText', () => {
  it('splits by lines and inner separators while preserving decimal commas and dropping blanks', () => {
    expect(
      splitPastedMedicationText(
        'Truvada 200/300 mg\n\nSimvastatina 20 mg; Apixabán 2,5 mg c/12h, Losartán 50 mg, \n  ',
      ),
    ).toEqual([
      'Truvada 200/300 mg',
      'Simvastatina 20 mg',
      'Apixabán 2,5 mg c/12h',
      'Losartán 50 mg',
    ])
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

  it('populates sourceTier and ranks core ahead of atc ahead of nominal within prefix and substring buckets', () => {
    const mergedIndex = createCatalogIndex(
      mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS),
    )

    const atorMatches = suggestMedications('ator', mergedIndex, 10)
    const atorvastatina = atorMatches.find((s) => s.drugId === 'atorvastatina')
    expect(atorvastatina).toBeDefined()
    expect(atorvastatina?.sourceTier).toBe('core')
    expect(atorMatches[0]?.sourceTier).toBe('core')

    const tierCatalog: KnowledgeCatalog = {
      version: 'tier-test',
      drugs: [
        {
          id: 'nom-prefix',
          inn: 'ZetaNominalPrefix',
          atcCodes: [],
          synonyms: ['zetalon-nom'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'isp_cens' },
        },
        {
          id: 'atc-prefix',
          inn: 'ZetaAtcPrefix',
          atcCodes: ['A01AA01'],
          synonyms: ['zetalon-atc'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'external_pack' },
        },
        {
          id: 'core-prefix',
          inn: 'ZetaCorePrefix',
          atcCodes: ['A01AA02'],
          synonyms: ['zetalon-core'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: true, hasCypProfile: true },
          provenance: { source: 'core' },
        },
        {
          id: 'nom-sub',
          inn: 'AlfaNominalSub',
          atcCodes: [],
          synonyms: ['pre-zetalon-nom'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'isp_cens' },
        },
        {
          id: 'atc-sub',
          inn: 'AlfaAtcSub',
          atcCodes: ['A01AA03'],
          synonyms: ['pre-zetalon-atc'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'external_pack' },
        },
        {
          id: 'core-sub',
          inn: 'AlfaCoreSub',
          atcCodes: ['A01AA04'],
          synonyms: ['pre-zetalon-core'],
          cypRoles: [],
          acbScore: 0,
          indications: [],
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
    const tierIndex = createCatalogIndex(tierCatalog)
    const ranked = suggestMedications('zetalon', tierIndex, 10)
    expect(ranked.map((r) => [r.drugId, r.sourceTier])).toEqual([
      ['core-prefix', 'core'],
      ['atc-prefix', 'atc'],
      ['nom-prefix', 'nominal'],
      ['core-sub', 'core'],
      ['atc-sub', 'atc'],
      ['nom-sub', 'nominal'],
    ])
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

  it('finds typos accurately and fast (< 50 ms) over the merged 3,492-drug catalog', () => {
    const largeIndex = createCatalogIndex(
      mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS),
    )
    expect(largeIndex.drugsByNormalizedName.size).toBeGreaterThan(500)

    const startMs = performance.now()
    const matches = suggestClosestMedications('empagliflozna', largeIndex, 3)
    const elapsedMs = performance.now() - startMs

    expect(matches.some((m) => m.label.toLowerCase().includes('empagliflozin'))).toBe(true)
    expect(elapsedMs).toBeLessThan(50)

    // 3-character query still finds 1-edit short names when bigram/first-char pruning is active
    const shortMatches = suggestClosestMedications('tdg', largeIndex, 5)
    expect(shortMatches.some((m) => m.drugId === 'tenofovir-disoproxil')).toBe(true)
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
    expect(summary).not.toContain('Oportunidades de desprescripción')
  })

  it('includes deprescribing opportunities summary line when duplicates, Beers/STOPP, ACB >= 2, or polypharmacy are present', () => {
    const ibu = index.drugsById.get('ibuprofeno')!
    const diclo = index.drugsById.get('diclofenaco')!
    const clor = index.drugsById.get('clorfenamina')!
    const patient = buildPatientContext({
      medications: [
        { drugId: 'ibuprofeno' },
        { drugId: 'diclofenaco' },
        { drugId: 'clorfenamina' },
      ],
      conditionCodes: ['pain', 'allergy'],
      ageYears: '72',
      eGfr: '75',
      qtcMs: '',
      pregnant: '',
      breastfeeding: '',
      childPugh: '',
    })
    const report = evaluatePatientRegimen(patient, index)
    const uncovered = describeUncoveredRules(patient, index)

    const summary = formatClinicalSummary({
      resolvedDrugs: [ibu, diclo, clor],
      conditionLabels: ['Dolor', 'Alergia'],
      report,
      uncoveredRules: uncovered,
      unresolvedQueries: [],
    })

    expect(summary).toContain('Oportunidades de desprescripción')
    expect(summary).toContain('duplicidad')
    expect(summary).toContain('Beers/STOPP')
    expect(summary).toContain('ACB')
    expect(summary).toContain('FRIDs/Caídas')
  })

  it('includes scheduled/PRN breakdown and serotonergic burden in clinical summary when present', () => {
    const sertralina = index.drugsById.get('sertralina')!
    const tramadol = index.drugsById.get('tramadol')!
    const ondansetron = index.drugsById.get('ondansetron')!
    const medications = [
      { drugId: 'sertralina', doseText: '50 mg', frequency: 'c/24h' },
      { drugId: 'tramadol', doseText: '50 mg', isPrn: true },
      { drugId: 'ondansetron', doseText: '4 mg', isPrn: true },
    ]
    const patient = buildPatientContext({
      medications,
      conditionCodes: ['depression'],
      ageYears: '68',
      eGfr: '75',
      qtcMs: '',
      pregnant: '',
      breastfeeding: '',
      childPugh: '',
    })
    const report = evaluatePatientRegimen(patient, index)

    const summary = formatClinicalSummary({
      resolvedDrugs: [sertralina, tramadol, ondansetron],
      medications,
      conditionLabels: ['Depresión'],
      report,
      uncoveredRules: [],
      unresolvedQueries: [],
    })

    expect(summary).toContain('(1 pautados · 2 SOS)')
    expect(summary).toContain('FRIDs/Caídas 2')
    expect(summary).toContain('Serotonina 3')
  })

  it('includes route, dosage, frequency, PRN, and linked condition labels when medications are passed', () => {
    const para = index.drugsById.get('paracetamol')!
    const medications = [
      {
        drugId: 'paracetamol',
        doseText: '500 mg',
        frequency: 'c/8h',
        route: 'oral',
        isPrn: true,
        linkedConditionCode: 'pain',
      },
    ]
    const patient = buildPatientContext({
      medications,
      conditionCodes: ['pain'],
      ageYears: '40',
      eGfr: '90',
      qtcMs: '',
      pregnant: '',
      breastfeeding: '',
      childPugh: '',
    })
    const report = evaluatePatientRegimen(patient, index)

    const summary = formatClinicalSummary({
      resolvedDrugs: [para],
      medications,
      conditionLabels: ['Dolor agudo / inflamación'],
      conditionLabelByCode: new Map([['pain', 'Dolor agudo / inflamación']]),
      report,
      uncoveredRules: [],
      unresolvedQueries: [],
    })

    expect(summary).toContain('Paracetamol (500 mg · c/8h · Oral · SOS · Indicación: Dolor agudo / inflamación)')
  })
})
