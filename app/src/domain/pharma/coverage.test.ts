import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested } from './catalog'
import { describeUncoveredRules, summarizeDeprescribing } from './coverage'
import { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
import type { DrugEntry, EvaluationReport, PatientContext } from './types'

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

  it('reports age-dependent rules when ageYears is missing and omits pregnancy rule when pregnant is explicitly false', () => {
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

  it('reports pregnancy rule when pregnant is missing (undefined) and condition/drug are present', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'efavirenz' }],
        conditions: ['hiv'],
      }),
      index,
    )

    const pregRule = uncovered.find((u) => u.ruleId === 'pregnancy-efavirenz-check')
    expect(pregRule).toBeDefined()
    expect(pregRule?.missingFlag).toBe('pregnant')
  })

  it('reports breastfeeding, childPugh, and qtcMs flags when respective custom rules are triggered and flags are missing', () => {
    const index = createCatalogIndex({
      ...CORE_PHARMA_CATALOG,
      conditionRules: [
        ...CORE_PHARMA_CATALOG.conditionRules,
        {
          id: 'test-bf-rule',
          framework: 'renal_hepatic',
          target: { drugId: 'metformina' },
          when: { breastfeeding: true },
          severity: 'moderate',
          title: 'Breastfeeding test rule',
          clinicalRisk: 'Risk during breastfeeding',
          recommendation: 'Avoid',
          source: 'test',
        },
        {
          id: 'test-cp-rule',
          framework: 'renal_hepatic',
          target: { drugId: 'metformina' },
          when: { childPughIn: ['C'] },
          severity: 'critical',
          title: 'Child Pugh test rule',
          clinicalRisk: 'Risk with hepatic impairment',
          recommendation: 'Avoid',
          source: 'test',
        },
        {
          id: 'test-qtc-rule',
          framework: 'pregnancy_qt',
          target: { drugId: 'metformina' },
          when: { minQtcMs: 500 },
          severity: 'critical',
          title: 'QTc test rule',
          clinicalRisk: 'QT prolongation',
          recommendation: 'Monitor ECG',
          source: 'test',
        },
        {
          id: 'test-concomitant-rule',
          framework: 'hiv_arv',
          target: { atcPrefix: 'M01A' },
          when: { requiresConcomitantTarget: { atcPrefix: 'M01A' }, breastfeeding: true },
          severity: 'moderate',
          title: 'Concomitant test rule',
          clinicalRisk: 'Interaction',
          recommendation: 'Caution',
          source: 'test',
        },
      ],
    })

    const uncoveredBf = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }],
      }),
      index,
    )
    expect(uncoveredBf.find((u) => u.ruleId === 'test-bf-rule')?.missingFlag).toBe('breastfeeding')

    const uncoveredCp = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }],
      }),
      index,
    )
    expect(uncoveredCp.find((u) => u.ruleId === 'test-cp-rule')?.missingFlag).toBe('childPugh')

    const uncoveredQtc = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }],
      }),
      index,
    )
    expect(uncoveredQtc.find((u) => u.ruleId === 'test-qtc-rule')?.missingFlag).toBe('qtcMs')

    // Concomitant test: omitted when target absent, self-excluded when only 1 M01A drug is present, reported when 2 different M01A drugs are present
    const uncoveredConcomitantMissing = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'metformina' }],
      }),
      index,
    )
    expect(uncoveredConcomitantMissing.some((u) => u.ruleId === 'test-concomitant-rule')).toBe(false)

    const uncoveredConcomitantSame = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'ibuprofeno' }],
      }),
      index,
    )
    expect(uncoveredConcomitantSame.some((u) => u.ruleId === 'test-concomitant-rule')).toBe(false)

    const uncoveredConcomitantPresent = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'ibuprofeno' }, { drugId: 'diclofenaco' }],
      }),
      index,
    )
    expect(uncoveredConcomitantPresent.some((u) => u.ruleId === 'test-concomitant-rule')).toBe(true)
  })

  it('safely ignores unknown drug IDs in medications and deduplicates correctly', () => {
    const index = createCoreCatalogIndex()
    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'unknown-drug-xyz' }, { drugId: 'metformina' }, { drugId: 'metformina' }],
        conditions: ['t2dm'],
      }),
      index,
    )

    const metforminaEntries = uncovered.filter((u) => u.affectedDrugIds.includes('metformina'))
    const uniqueKeys = new Set(metforminaEntries.map((u) => `${u.ruleId}::${u.affectedDrugIds.join(',')}`))
    expect(uniqueKeys.size).toBe(metforminaEntries.length)
    expect(uncovered.some((u) => u.affectedDrugIds.includes('unknown-drug-xyz'))).toBe(false)
  })

  it('respects excludeTarget so lithium (N05AN01) without ageYears never triggers uncovered beers-antipsychotics-elderly', () => {
    const lithiumEntry: DrugEntry = {
      id: 'litio',
      inn: 'Litio',
      atcCodes: ['N05AN01'],
      synonyms: [],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'external_pack' },
    }
    const index = createCatalogIndex(mergeCatalogWithIngested(CORE_PHARMA_CATALOG, [lithiumEntry]))

    const uncovered = describeUncoveredRules(
      buildPatient({
        medications: [{ drugId: 'litio' }, { drugId: 'olanzapina' }],
        conditions: ['psychosis'],
      }),
      index,
    )

    const antipsychoticUncovered = uncovered.filter(
      (u) => u.ruleId === 'beers-antipsychotics-elderly',
    )
    expect(antipsychoticUncovered).toHaveLength(1)
    expect(antipsychoticUncovered[0]?.affectedDrugIds).toEqual(['olanzapina'])
  })
})

describe('summarizeDeprescribing', () => {
  function baseReport(overrides: Partial<EvaluationReport> = {}): EvaluationReport {
    return {
      alerts: [],
      polypharmacySummary: {
        activeIngredientCount: 2,
        scheduledIngredientCount: 2,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 0,
        sedativeFallScore: 0,
        serotonergicCount: 0,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [],
      },
      coverageWarnings: [],
      ...overrides,
    }
  }

  it('returns hasOpportunities=false for clean regimens under 5 drugs without duplicates, Beers/STOPP, ACB >= 2, FRIDs >= 2, or serotonergic alert', () => {
    expect(summarizeDeprescribing(baseReport())).toEqual({
      isPolypharmacy: false,
      duplicateCount: 0,
      beersStoppCount: 0,
      acbTotalScore: 0,
      sedativeFallScore: 0,
      serotonergicCount: 0,
      hasOpportunities: false,
    })

    // serotonergicCount === 2 sin alerta serotonergic_burden no activa oportunidades por sí solo
    expect(
      summarizeDeprescribing(
        baseReport({
          polypharmacySummary: {
            ...baseReport().polypharmacySummary,
            serotonergicCount: 2,
          },
        }),
      ).hasOpportunities,
    ).toBe(false)
  })

  it('counts ATC and exact duplications, polypharmacy_criteria alerts, ACB burden, FRIDs, and serotonergic burden', () => {
    const summary = summarizeDeprescribing(
      baseReport({
        alerts: [
          {
            id: 'exact-dup-metformina',
            category: 'exact_duplication',
            severity: 'high',
            title: 'Duplicado',
            involvedDrugIds: ['metformina'],
            clinicalRisk: 'Riesgo',
            recommendedAction: 'Consolidar',
            source: 'Duplication Check',
          },
          {
            id: 'beers-first-gen-antihistamines',
            category: 'polypharmacy_criteria',
            severity: 'high',
            title: 'Beers',
            involvedDrugIds: ['clorfenamina'],
            clinicalRisk: 'Riesgo',
            recommendedAction: 'Suspender',
            source: 'AGS Beers 2023',
          },
        ],
        polypharmacySummary: {
          activeIngredientCount: 5,
          scheduledIngredientCount: 5,
          prnOnlyIngredientCount: 0,
          isPolypharmacy: true,
          isHyperPolypharmacy: false,
          acbTotalScore: 3,
          sedativeFallScore: 0,
          serotonergicCount: 0,
          duplicateAtcGroups: ['AINEs (M01A)'],
        },
      }),
    )

    expect(summary).toEqual({
      isPolypharmacy: true,
      duplicateCount: 2,
      beersStoppCount: 1,
      acbTotalScore: 3,
      sedativeFallScore: 0,
      serotonergicCount: 0,
      hasOpportunities: true,
    })

    expect(
      summarizeDeprescribing(
        baseReport({
          polypharmacySummary: {
            ...baseReport().polypharmacySummary,
            sedativeFallScore: 2,
          },
        }),
      ),
    ).toEqual({
      isPolypharmacy: false,
      duplicateCount: 0,
      beersStoppCount: 0,
      acbTotalScore: 0,
      sedativeFallScore: 2,
      serotonergicCount: 0,
      hasOpportunities: true,
    })

    expect(
      summarizeDeprescribing(
        baseReport({
          alerts: [
            {
              id: 'serotonergic-cumulative-burden',
              category: 'serotonergic_burden',
              severity: 'critical',
              title: 'Carga serotoninérgica acumulada (3 agentes)',
              involvedDrugIds: ['sertralina', 'tramadol', 'trazodona'],
              clinicalRisk: 'Toxicidad serotoninérgica',
              recommendedAction: 'Simplificar',
              source: 'WHO ATC',
            },
          ],
          polypharmacySummary: {
            ...baseReport().polypharmacySummary,
            serotonergicCount: 3,
          },
        }),
      ),
    ).toEqual({
      isPolypharmacy: false,
      duplicateCount: 0,
      beersStoppCount: 0,
      acbTotalScore: 0,
      sedativeFallScore: 0,
      serotonergicCount: 3,
      hasOpportunities: true,
    })
  })
})
