import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested } from './catalog'
import { CORE_PHARMA_CATALOG } from './corePack'
import { summarizeDeprescribing } from './coverage'
import { evaluatePatientRegimen } from './engine'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import {
  evaluateSedativeFallBurden,
  evaluateSerotonergicBurden,
  resolveEffectiveAcbScore,
  resolveSedativeFallWeight,
  resolveWithdrawalProfile,
} from './polypharmacy'
import type { DrugEntry } from './types'

function makeExtendedStub(id: string, inn: string, atcCodes: string[]): DrugEntry {
  return {
    id,
    inn,
    atcCodes,
    synonyms: [],
    cypRoles: [],
    acbScore: 0,
    indications: [],
    coverage: { hasStructuredIndications: false, hasCypProfile: false },
    provenance: { source: 'external_pack' },
  }
}

describe('polypharmacy profiles & cumulative burdens', () => {
  it('infiere puntaje ACB efectivo por clase WHO ATC para fármacos del catálogo extendido', () => {
    const extIndex = createCatalogIndex({
      version: 'test-ext',
      drugs: [...EXTENDED_PHARMA_DRUGS],
      combinations: [],
      pairRules: [],
      conditionRules: [],
      startRules: [],
      duplicationGroups: [],
      duplicationExceptions: [],
    })

    const hydroxyzine =
      extIndex.drugsById.get('hidroxizina') ??
      makeExtendedStub('hidroxizina', 'Hidroxizina', ['N05BB01'])
    expect(resolveEffectiveAcbScore(hydroxyzine)).toEqual({ score: 3, inferredFromAtc: true })

    const mirabegron =
      extIndex.drugsById.get('mirabegron') ??
      makeExtendedStub('mirabegron', 'Mirabegrón', ['G04BD12'])
    expect(resolveEffectiveAcbScore(mirabegron)).toEqual({ score: 0, inferredFromAtc: false })

    const vibegron =
      extIndex.drugsById.get('vibegron') ??
      makeExtendedStub('vibegron', 'Vibegrón', ['G04BD15'])
    expect(resolveEffectiveAcbScore(vibegron)).toEqual({ score: 0, inferredFromAtc: false })

    const orfenadrina =
      extIndex.drugsById.get('orfenadrina-citrato') ??
      makeExtendedStub('orfenadrina-citrato', 'Orfenadrina (citrato)', ['M03BC01'])
    expect(resolveEffectiveAcbScore(orfenadrina)).toEqual({ score: 3, inferredFromAtc: true })

    const coreHigher = {
      ...makeExtendedStub('clozapina', 'Clozapina', ['N05AH02']),
      acbScore: 3 as const,
    }
    expect(resolveEffectiveAcbScore(coreHigher)).toEqual({ score: 3, inferredFromAtc: false })
  })

  it('calcula carga sedante / riesgo de caídas FRIDs según edad, condiciones y umbral', () => {
    const zolpidem = makeExtendedStub('zolpidem', 'Zolpidem', ['N05CF02'])
    const tramadol = makeExtendedStub('tramadol', 'Tramadol', ['N02AX02'])
    const litio = makeExtendedStub('litio', 'Litio', ['N05AN01'])
    const multiAtcBzd = makeExtendedStub('clonazepam-multi', 'Clonazepam', ['N05BA01', 'N03AE01'])

    expect(resolveSedativeFallWeight(litio)).toBe(0)
    expect(resolveSedativeFallWeight(multiAtcBzd)).toBe(2)

    const younger = evaluateSedativeFallBurden([zolpidem, tramadol], 45, new Set())
    expect(younger.score).toBe(3)
    expect(younger.alert?.category).toBe('fall_risk_burden')
    expect(younger.alert?.severity).toBe('high')

    const moderateYounger = evaluateSedativeFallBurden([zolpidem], 45, new Set())
    expect(moderateYounger.score).toBe(2)
    expect(moderateYounger.alert?.severity).toBe('moderate')

    const bzdWithDementia = evaluateSedativeFallBurden([zolpidem], 55, new Set(['dementia']))
    expect(bzdWithDementia.alert?.severity).toBe('high')

    const bzdOnly = evaluateSedativeFallBurden([zolpidem], 74, new Set())
    expect(bzdOnly.score).toBe(2)
    expect(bzdOnly.alert?.severity).toBe('high')

    const low = evaluateSedativeFallBurden([tramadol], 74, new Set())
    expect(low.score).toBe(1)
    expect(low.alert).toBeNull()
  })

  it('evalúa carga serotoninérgica acumulada, distingue IMAO / 3+ agentes y respeta pares ya emitidos', () => {
    const sertralina = makeExtendedStub('sertralina', 'Sertralina', ['N06AB06'])
    const tramadol = makeExtendedStub('tramadol', 'Tramadol', ['N02AX02'])
    const trazodona = makeExtendedStub('trazodona', 'Trazodona', ['N06AX05'])
    const linezolid = makeExtendedStub('linezolid', 'Linezolid', ['J01XX08'])
    const ondansetron = makeExtendedStub('ondansetron', 'Ondansetrón', ['A04AA01'])

    const dual = evaluateSerotonergicBurden([sertralina, tramadol])
    expect(dual.count).toBe(2)
    expect(dual.alert?.category).toBe('serotonergic_burden')
    expect(dual.alert?.severity).toBe('high')

    const suppressedPair = evaluateSerotonergicBurden(
      [sertralina, tramadol],
      new Set(['sertralina::tramadol']),
    )
    expect(suppressedPair.count).toBe(2)
    expect(suppressedPair.alert).toBeNull()

    const triple = evaluateSerotonergicBurden(
      [sertralina, tramadol, trazodona],
      new Set(['sertralina::tramadol']),
    )
    expect(triple.count).toBe(3)
    expect(triple.alert?.severity).toBe('critical')

    const maoi = evaluateSerotonergicBurden([sertralina, linezolid])
    expect(maoi.alert?.severity).toBe('critical')

    const lowAdjuncts = evaluateSerotonergicBurden([tramadol, ondansetron])
    expect(lowAdjuncts.count).toBe(2)
    expect(lowAdjuncts.alert).toBeNull()
  })

  it('entrega perfil de descenso gradual (tapering) para BZD/IBP/ISRS y retiro directo para estatinas', () => {
    const diazepam = makeExtendedStub('diazepam', 'Diazepam', ['N05BA01'])
    const omeprazol = makeExtendedStub('omeprazol', 'Omeprazol', ['A02BC01'])
    const sertralina = makeExtendedStub('sertralina', 'Sertralina', ['N06AB06'])
    const atorvastatina = makeExtendedStub('atorvastatina', 'Atorvastatina', ['C10AA05'])
    const litio = makeExtendedStub('litio', 'Litio', ['N05AN01'])

    const bzd = resolveWithdrawalProfile(diazepam)
    expect(bzd.mode).toBe('taper')
    expect(bzd.taperingNote).toMatch(/25 %|gradual/i)

    expect(resolveWithdrawalProfile(omeprazol).mode).toBe('taper')
    expect(resolveWithdrawalProfile(sertralina).mode).toBe('taper')
    expect(resolveWithdrawalProfile(atorvastatina).mode).toBe('direct')
    expect(resolveWithdrawalProfile(litio).mode).toBe('direct')
  })

  it('evalúa peso FRID y tapering para gabapentinoides Core WHO ATC 2023 (N02BF01/N02BF02) y clonazepam Core (N03AE01)', () => {
    const coreIndex = createCatalogIndex(CORE_PHARMA_CATALOG)
    const gabapentina = coreIndex.drugsById.get('gabapentina')!
    const pregabalina = coreIndex.drugsById.get('pregabalina')!
    const clonazepam = coreIndex.drugsById.get('clonazepam')!

    expect(gabapentina.atcCodes).toEqual(['N02BF01'])
    expect(pregabalina.atcCodes).toEqual(['N02BF02'])
    expect(clonazepam.atcCodes).toEqual(['N03AE01'])

    expect(resolveSedativeFallWeight(gabapentina)).toBe(1)
    expect(resolveSedativeFallWeight(pregabalina)).toBe(1)

    const gabapentinoidsBurden = evaluateSedativeFallBurden(
      [gabapentina, pregabalina],
      72,
      new Set(),
    )
    expect(gabapentinoidsBurden.score).toBe(2)
    expect(gabapentinoidsBurden.alert?.category).toBe('fall_risk_burden')
    expect(gabapentinoidsBurden.alert?.severity).toBe('high')

    expect(resolveWithdrawalProfile(gabapentina).mode).toBe('taper')
    expect(resolveWithdrawalProfile(pregabalina).mode).toBe('taper')
    expect(resolveWithdrawalProfile(clonazepam).mode).toBe('taper')

    const legacyGaba = makeExtendedStub('legacy-gaba', 'Gabapentina legacy', ['N03AX12'])
    const legacyPregab = makeExtendedStub('legacy-pregab', 'Pregabalina legacy', ['N03AX16'])
    expect(resolveSedativeFallWeight(legacyGaba)).toBe(1)
    expect(resolveSedativeFallWeight(legacyPregab)).toBe(1)
    expect(resolveWithdrawalProfile(legacyGaba).mode).toBe('taper')
    expect(resolveWithdrawalProfile(legacyPregab).mode).toBe('taper')
  })
})

describe('evaluatePatientRegimen v5 integration', () => {
  const fullCatalogIndex = createCatalogIndex(
    mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS),
  )

  it('separa SABA vs LABA en R03AC sin falsa duplicidad SABA+LABA y detecta duplicidad intra-subclase', () => {
    const sabaPlusLaba = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [{ drugId: 'salbutamol' }, { drugId: 'salmeterol' }],
      },
      fullCatalogIndex,
    )
    expect(sabaPlusLaba.alerts.some((a) => a.category === 'atc_duplication')).toBe(false)
    expect(sabaPlusLaba.polypharmacySummary.duplicateAtcGroups).toEqual([])

    const dualLaba = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [{ drugId: 'salmeterol' }, { drugId: 'formoterol' }],
      },
      fullCatalogIndex,
    )
    expect(dualLaba.alerts.some((a) => a.id === 'atc-dup-group-laba-inhaled')).toBe(true)
    expect(dualLaba.polypharmacySummary.duplicateAtcGroups).toContain('LABA inhalados')

    const dualSaba = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [{ drugId: 'salbutamol' }, { drugId: 'terbutalina' }],
      },
      fullCatalogIndex,
    )
    expect(dualSaba.alerts.some((a) => a.id === 'atc-dup-group-saba-inhaled')).toBe(true)
    expect(dualSaba.polypharmacySummary.duplicateAtcGroups).toContain('SABA inhalados')

    const oneSabaTwoLabas = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [
          { drugId: 'salbutamol' },
          { drugId: 'salmeterol' },
          { drugId: 'formoterol' },
        ],
      },
      fullCatalogIndex,
    )
    const oneSabaTwoLabasDupAlerts = oneSabaTwoLabas.alerts.filter(
      (a) => a.category === 'atc_duplication',
    )
    expect(oneSabaTwoLabasDupAlerts.map((a) => a.id)).toEqual(['atc-dup-group-laba-inhaled'])
    expect(oneSabaTwoLabas.polypharmacySummary.duplicateAtcGroups).toEqual(['LABA inhalados'])

    const twoSabasOneLaba = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [
          { drugId: 'salbutamol' },
          { drugId: 'terbutalina' },
          { drugId: 'salmeterol' },
        ],
      },
      fullCatalogIndex,
    )
    expect(
      twoSabasOneLaba.alerts.filter((a) => a.category === 'atc_duplication').map((a) => a.id),
    ).toEqual(['atc-dup-group-saba-inhaled'])
    expect(twoSabasOneLaba.polypharmacySummary.duplicateAtcGroups).toEqual(['SABA inhalados'])

    const catalogWithUncategorizedR03ac = createCatalogIndex({
      ...CORE_PHARMA_CATALOG,
      drugs: [
        ...CORE_PHARMA_CATALOG.drugs,
        makeExtendedStub('r03ac-otro', 'Agonista R03AC no clasificado', ['R03AC99']),
      ],
    })
    const sabaPlusFormoterol = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [{ drugId: 'salbutamol' }, { drugId: 'formoterol' }],
      },
      fullCatalogIndex,
    )
    expect(sabaPlusFormoterol.alerts.some((a) => a.category === 'atc_duplication')).toBe(false)
    expect(sabaPlusFormoterol.polypharmacySummary.duplicateAtcGroups).toEqual([])

    const catalogWithoutR03acGroups = createCatalogIndex({
      ...fullCatalogIndex.catalog,
      duplicationGroups: fullCatalogIndex.catalog.duplicationGroups.filter(
        (g) => g.id !== 'saba-inhaled' && g.id !== 'laba-inhaled',
      ),
    })
    const fallbackL4Only = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [
          { drugId: 'salbutamol' },
          { drugId: 'salmeterol' },
          { drugId: 'formoterol' },
        ],
      },
      catalogWithoutR03acGroups,
    )
    const fallbackL4Alert = fallbackL4Only.alerts.find((a) => a.id === 'atc-dup-l4-R03AC')
    expect(fallbackL4Alert).toBeDefined()
    expect(fallbackL4Alert?.involvedDrugIds.sort()).toEqual(['formoterol', 'salmeterol'])

    const uncategorizedPlusSaba = evaluatePatientRegimen(
      {
        conditions: ['asthma'],
        clinicalFlags: {},
        medications: [{ drugId: 'r03ac-otro' }, { drugId: 'salbutamol' }],
      },
      catalogWithUncategorizedR03ac,
    )
    expect(
      uncategorizedPlusSaba.alerts.some((a) => a.id === 'atc-dup-l4-R03AC'),
    ).toBe(true)
    expect(uncategorizedPlusSaba.polypharmacySummary.duplicateAtcGroups).toContain('R03AC')
  })

  it('no dispara alertas para multiDrugRules con requiredTargets vacío', () => {
    const emptyTargetCatalog = createCatalogIndex({
      ...CORE_PHARMA_CATALOG,
      multiDrugRules: [
        {
          id: 'empty-targets-rule',
          requiredTargets: [],
          category: 'polypharmacy_criteria',
          severity: 'high',
          title: 'Regla mal formada sin objetivos',
          clinicalRisk: 'No debe dispararse.',
          recommendedAction: 'Ignorar.',
          source: 'test',
        },
      ],
    })
    const report = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'enalapril' }],
      },
      emptyTargetCatalog,
    )
    expect(report.alerts.some((a) => a.id === 'empty-targets-rule')).toBe(false)
  })

  it('detecta Triple Whammy y las cascadas multi-fármaco declarativas', () => {
    const tripleWhammy = evaluatePatientRegimen(
      {
        conditions: ['htn', 'pain'],
        clinicalFlags: {},
        medications: [
          { drugId: 'enalapril' },
          { drugId: 'furosemida' },
          { drugId: 'ibuprofeno' },
        ],
      },
      fullCatalogIndex,
    )
    const twAlert = tripleWhammy.alerts.find((a) => a.id === 'cascade-triple-whammy')
    expect(twAlert).toBeDefined()
    expect(twAlert?.severity).toBe('critical')
    expect(twAlert?.category).toBe('ddi')
    expect(twAlert?.involvedDrugIds.sort()).toEqual(['enalapril', 'furosemida', 'ibuprofeno'])

    const metoclopramidaLevodopa = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'metoclopramida' }, { drugId: 'levodopa' }],
      },
      fullCatalogIndex,
    )
    expect(
      metoclopramidaLevodopa.alerts.some(
        (a) =>
          a.id === 'cascade-dopamine-antagonist-antiparkinsonian' &&
          a.severity === 'high' &&
          a.category === 'polypharmacy_criteria',
      ),
    ).toBe(true)

    const haloperidolLevodopa = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'haloperidol' }, { drugId: 'levodopa' }],
      },
      fullCatalogIndex,
    )
    expect(
      haloperidolLevodopa.alerts.some(
        (a) => a.id === 'cascade-dopamine-antagonist-antiparkinsonian',
      ),
    ).toBe(true)

    const litioLevodopa = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'litio' }, { drugId: 'levodopa' }],
      },
      fullCatalogIndex,
    )
    expect(
      litioLevodopa.alerts.some((a) => a.id === 'cascade-dopamine-antagonist-antiparkinsonian'),
    ).toBe(false)

    const ccbLoopNoHf = evaluatePatientRegimen(
      {
        conditions: ['htn'],
        clinicalFlags: {},
        medications: [{ drugId: 'amlodipino' }, { drugId: 'furosemida' }],
      },
      fullCatalogIndex,
    )
    expect(
      ccbLoopNoHf.alerts.some(
        (a) =>
          a.id === 'cascade-dhp-ccb-loop-diuretic' &&
          a.severity === 'moderate' &&
          a.category === 'polypharmacy_criteria',
      ),
    ).toBe(true)

    const ccbLoopWithHeartFailure = evaluatePatientRegimen(
      {
        conditions: ['htn', 'heart_failure'],
        clinicalFlags: {},
        medications: [{ drugId: 'amlodipino' }, { drugId: 'furosemida' }],
      },
      fullCatalogIndex,
    )
    expect(
      ccbLoopWithHeartFailure.alerts.some((a) => a.id === 'cascade-dhp-ccb-loop-diuretic'),
    ).toBe(false)

    const acbCholinesterase = evaluatePatientRegimen(
      {
        conditions: ['dementia'],
        clinicalFlags: { ageYears: 76 },
        medications: [{ drugId: 'oxibutinina' }, { drugId: 'donepezilo' }],
      },
      fullCatalogIndex,
    )
    expect(
      acbCholinesterase.alerts.some(
        (a) =>
          a.id === 'cascade-anticholinergic-cholinesterase' &&
          a.severity === 'high' &&
          a.category === 'polypharmacy_criteria',
      ),
    ).toBe(true)

    const diureticAntigout = evaluatePatientRegimen(
      {
        conditions: ['htn'],
        clinicalFlags: {},
        medications: [{ drugId: 'hidroclorotiazida' }, { drugId: 'alopurinol' }],
      },
      fullCatalogIndex,
    )
    expect(
      diureticAntigout.alerts.some(
        (a) =>
          a.id === 'cascade-diuretic-antigout' &&
          a.severity === 'info' &&
          a.category === 'polypharmacy_criteria',
      ),
    ).toBe(true)
  })

  it('desglosa principios activos pautados vs solo SOS/PRN manteniendo activeIngredientCount', () => {
    const report = evaluatePatientRegimen(
      {
        conditions: ['htn', 'pain'],
        clinicalFlags: {},
        medications: [
          { drugId: 'enalapril', isPrn: false },
          { drugId: 'atorvastatina' },
          { drugId: 'paracetamol', isPrn: true },
          { drugId: 'ibuprofeno', isPrn: true },
          { drugId: 'salbutamol', isPrn: true },
        ],
      },
      fullCatalogIndex,
    )

    expect(report.polypharmacySummary.activeIngredientCount).toBe(5)
    expect(report.polypharmacySummary.scheduledIngredientCount).toBe(2)
    expect(report.polypharmacySummary.prnOnlyIngredientCount).toBe(3)
    expect(report.polypharmacySummary.isPolypharmacy).toBe(true)
  })

  it('integra ACB inferido, FRIDs y carga serotoninérgica en evaluatePatientRegimen y summarizeDeprescribing', () => {
    const inferredAcb = evaluatePatientRegimen(
      {
        conditions: ['dementia'],
        clinicalFlags: { ageYears: 72 },
        medications: [{ drugId: 'oxibutinina' }],
      },
      fullCatalogIndex,
    )
    expect(inferredAcb.polypharmacySummary.acbTotalScore).toBe(3)
    const acbAlert = inferredAcb.alerts.find((a) => a.id === 'acb-cumulative-burden')
    expect(acbAlert?.clinicalRisk).toContain('incluye puntuación estimada por clase WHO ATC')

    const fridReport = evaluatePatientRegimen(
      {
        conditions: ['anxiety', 'pain'],
        clinicalFlags: { ageYears: 72 },
        medications: [{ drugId: 'diazepam' }, { drugId: 'tramadol' }],
      },
      fullCatalogIndex,
    )
    expect(fridReport.polypharmacySummary.sedativeFallScore).toBe(3)
    expect(
      fridReport.alerts.some(
        (a) => a.id === 'fall-risk-cumulative-burden' && a.severity === 'high',
      ),
    ).toBe(true)
    expect(summarizeDeprescribing(fridReport)).toMatchObject({
      sedativeFallScore: 3,
      hasOpportunities: true,
    })

    const tramadolSsri = evaluatePatientRegimen(
      {
        conditions: ['pain', 'depression'],
        clinicalFlags: {},
        medications: [{ drugId: 'sertralina' }, { drugId: 'tramadol' }],
      },
      fullCatalogIndex,
    )
    expect(tramadolSsri.polypharmacySummary.serotonergicCount).toBe(2)
    expect(tramadolSsri.alerts.some((a) => a.id === 'ddi-tramadol-ssri')).toBe(true)
    expect(tramadolSsri.alerts.some((a) => a.id === 'serotonergic-cumulative-burden')).toBe(false)

    const ssriLinezolid = evaluatePatientRegimen(
      {
        conditions: ['depression'],
        clinicalFlags: {},
        medications: [{ drugId: 'sertralina' }, { drugId: 'linezolida' }],
      },
      fullCatalogIndex,
    )
    expect(ssriLinezolid.polypharmacySummary.serotonergicCount).toBe(2)
    expect(
      ssriLinezolid.alerts.some(
        (a) => a.id === 'serotonergic-cumulative-burden' && a.severity === 'critical',
      ),
    ).toBe(true)
    expect(summarizeDeprescribing(ssriLinezolid)).toMatchObject({
      serotonergicCount: 2,
      hasOpportunities: true,
    })

    const tripleSerotonin = evaluatePatientRegimen(
      {
        conditions: ['pain', 'depression'],
        clinicalFlags: {},
        medications: [
          { drugId: 'sertralina' },
          { drugId: 'tramadol' },
          { drugId: 'trazodona' },
        ],
      },
      fullCatalogIndex,
    )
    expect(tripleSerotonin.polypharmacySummary.serotonergicCount).toBe(3)
    expect(
      tripleSerotonin.alerts.some(
        (a) => a.id === 'serotonergic-cumulative-burden' && a.severity === 'critical',
      ),
    ).toBe(true)
  })
})
