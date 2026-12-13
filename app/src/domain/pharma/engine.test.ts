import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested } from './catalog'
import { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
import { describeUncoveredRules } from './coverage'
import { evaluatePatientRegimen } from './engine'
import { classifyDrugCoverage } from './index'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import type { DrugEntry, KnowledgeCatalog } from './types'

function buildClinicalTestCatalog(): KnowledgeCatalog {
  return {
    version: 'engine-test',
    drugs: [
      {
        id: 'darunavir',
        inn: 'Darunavir',
        atcCodes: ['J05AE10'],
        synonyms: [],
        cypRoles: [
          { enzyme: 'CYP3A4', role: 'strong_inhibitor' },
          { enzyme: 'CYP3A4', role: 'sensitive_substrate' },
        ],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'VIH-1' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ritonavir',
        inn: 'Ritonavir',
        atcCodes: ['J05AE03'],
        synonyms: [],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }],
        acbScore: 0,
        indications: [{ conditionCode: 'hiv', label: 'Potenciador PK VIH' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'simvastatina',
        inn: 'Simvastatina',
        atcCodes: ['C10AA01'],
        synonyms: [],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
        acbScore: 0,
        indications: [{ conditionCode: 'dyslipidemia', label: 'Dislipidemia' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ibuprofeno',
        inn: 'Ibuprofeno',
        atcCodes: ['M01AE01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'pain', label: 'Dolor' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'diclofenaco',
        inn: 'Diclofenaco',
        atcCodes: ['M01AB05'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'pain', label: 'Dolor' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'amitriptilina',
        inn: 'Amitriptilina',
        atcCodes: ['N06AA09'],
        synonyms: [],
        cypRoles: [],
        acbScore: 3,
        qtRisk: 'possible',
        indications: [{ conditionCode: 'depression', label: 'Depresión / dolor neuropático' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'clorfenamina',
        inn: 'Clorfenamina',
        atcCodes: ['R06AB04'],
        synonyms: [],
        cypRoles: [],
        acbScore: 3,
        indications: [{ conditionCode: 'allergy', label: 'Rinitis alérgica' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'metformina',
        inn: 'Metformina',
        atcCodes: ['A10BA02'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 't2dm', label: 'Diabetes mellitus tipo 2', firstLine: true }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'losartan',
        inn: 'Losartán',
        atcCodes: ['C09CA01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [{ conditionCode: 'htn', label: 'Hipertensión arterial' }],
        coverage: { hasStructuredIndications: true, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ingested-only',
        inn: 'Fármaco Online Parcial',
        atcCodes: ['A02BC01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: false },
        provenance: { source: 'cima' },
      },
    ],
    combinations: [],
    pairRules: [
      {
        id: 'pk-boost-drv-rtv',
        targetA: { drugId: 'darunavir' },
        targetB: { drugId: 'ritonavir' },
        severity: 'minor',
        kind: 'intentional_pk_boost',
        suppressGenericCyp: true,
        mechanism: 'Potenciación farmacocinética intencional sobre CYP3A4',
        clinicalRisk: 'Uso combinado terapéutico esperado en TARV.',
        recommendation: 'Mantener esquema según protocolo VIH.',
        source: 'ClinicalInfo HIV / FDA',
      },
      {
        id: 'ddi-rtv-simvastatin',
        targetA: { drugId: 'ritonavir' },
        targetB: { drugId: 'simvastatina' },
        severity: 'contraindicated',
        kind: 'ddi',
        suppressGenericCyp: true,
        mechanism: 'Inhibición potente CYP3A4 sobre simvastatina',
        clinicalRisk: 'Riesgo elevado de miopatía y rabdomiólisis.',
        recommendation: 'Contraindicado; cambiar a pravastatina o rosuvastatina con ajuste.',
        source: 'FDA / ClinicalInfo HIV',
      },
    ],
    conditionRules: [
      {
        id: 'beers-first-gen-antihistamine',
        framework: 'beers_2023',
        target: { drugId: 'clorfenamina' },
        when: { minAgeYears: 65 },
        severity: 'high',
        title: 'Antihistamínico 1.ª gen en adulto mayor (Beers)',
        clinicalRisk: 'Alta carga anticolinérgica, delirium y caídas.',
        recommendation: 'Preferir antihistamínico no sedante de 2.ª generación.',
        source: 'AGS Beers 2023',
      },
      {
        id: 'renal-metformin-contraindicated',
        framework: 'renal_hepatic',
        target: { drugId: 'metformina' },
        when: { maxEgfr: 29 },
        severity: 'critical',
        title: 'Metformina con eGFR < 30 mL/min',
        clinicalRisk: 'Riesgo de acidosis láctica.',
        recommendation: 'Suspender metformina si eGFR < 30 mL/min.',
        source: 'FDA / Guías ERC',
      },
    ],
    startRules: [
      {
        id: 'start-t2dm-metformin',
        conditionCode: 't2dm',
        expectedAnyOf: [{ drugId: 'metformina' }],
        excludeIfConditionPresent: ['ckd_stage5'],
        severity: 'info',
        title: 'Evaluar terapia base para DM2 (START)',
        rationale: 'DM2 registrada sin hipoglicemiante de primera línea cuando no existe contraindicación.',
        source: 'STOPP/START v3',
      },
    ],
    duplicationGroups: [
      { id: 'nsaid', label: 'AINEs sistémicos', atcPrefixes: ['M01A'] },
    ],
    duplicationExceptions: [
      {
        id: 'hiv-pi-boost',
        atcPrefix: 'J05AE',
        requiredPatientCondition: 'hiv',
        allowedDrugIds: ['darunavir', 'ritonavir'],
        reason: 'Inhibidor de proteasa potenciado con ritonavir en VIH',
      },
    ],
  }
}

describe('evaluatePatientRegimen', () => {
  it('suppresses false booster DDI/ATC alerts in HIV while flagging critical statin interaction', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['hiv', 'dyslipidemia'],
        clinicalFlags: { ageYears: 45 },
        medications: [
          { drugId: 'darunavir' },
          { drugId: 'ritonavir' },
          { drugId: 'simvastatina' },
        ],
      },
      index,
    )

    expect(report.polypharmacySummary.duplicateAtcGroups).toEqual([])
    expect(report.alerts.some((a) => a.id === 'pk-boost-drv-rtv')).toBe(false)
    expect(
      report.alerts.some(
        (a) =>
          a.category === 'cyp_pk' &&
          a.involvedDrugIds.includes('darunavir') &&
          a.involvedDrugIds.includes('ritonavir'),
      ),
    ).toBe(false)

    const statinAlert = report.alerts.find((a) => a.id === 'ddi-rtv-simvastatin')
    expect(statinAlert?.severity).toBe('critical')
    expect(report.alerts[0]?.severity).toBe('critical')
  })

  it('detects polypharmacy, M01A NSAID duplication across subclasses, high ACB, and Beers criteria while excluding topical route', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['pain', 'depression', 'allergy', 'htn'],
        clinicalFlags: { ageYears: 74, eGfr: 65 },
        medications: [
          { drugId: 'ibuprofeno' },
          { drugId: 'diclofenaco' },
          { drugId: 'amitriptilina' },
          { drugId: 'clorfenamina' },
          { drugId: 'losartan' },
          { drugId: 'metformina' },
        ],
      },
      index,
    )

    expect(report.polypharmacySummary.activeIngredientCount).toBe(6)
    expect(report.polypharmacySummary.isPolypharmacy).toBe(true)
    expect(report.polypharmacySummary.isHyperPolypharmacy).toBe(false)
    expect(report.polypharmacySummary.acbTotalScore).toBe(6)
    expect(report.polypharmacySummary.duplicateAtcGroups).toContain('AINEs sistémicos')
    expect(report.alerts.some((a) => a.category === 'anticholinergic_burden' && a.severity === 'high')).toBe(true)
    expect(report.alerts.some((a) => a.id === 'beers-first-gen-antihistamine')).toBe(true)

    const topicalOnly = evaluatePatientRegimen(
      {
        conditions: ['pain'],
        clinicalFlags: { ageYears: 40 },
        medications: [
          { drugId: 'ibuprofeno', route: 'oral' },
          { drugId: 'diclofenaco', route: 'topical' },
        ],
      },
      index,
    )
    expect(topicalOnly.polypharmacySummary.duplicateAtcGroups).toEqual([])
  })

  it('detects exact ingredient duplication, unmapped/missing indications, START omissions, and coverage warnings', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: { ageYears: 60, eGfr: 75 },
        medications: [
          { drugId: 'ibuprofeno', sourceLabel: 'Ibuprofeno 400' },
          { drugId: 'ibuprofeno', sourceLabel: 'Combo Ibuprofeno' },
          { drugId: 'ingested-only' },
          { drugId: 'unknown-drug-xyz' },
        ],
      },
      index,
    )

    expect(report.alerts.some((a) => a.category === 'exact_duplication' && a.severity === 'high')).toBe(true)
    expect(report.indicationAudit.drugsWithoutDocumentedIndication).toEqual([
      { drugId: 'ibuprofeno', reason: 'no_matching_condition' },
      { drugId: 'ingested-only', reason: 'unmapped_indications' },
    ])
    expect(report.indicationAudit.missingStartTherapies.map((s) => s.ruleId)).toEqual([
      'start-t2dm-metformin',
    ])
    expect(report.coverageWarnings.some((w) => w.drugId === 'unknown-drug-xyz')).toBe(true)
    expect(report.coverageWarnings.some((w) => w.drugId === 'ingested-only')).toBe(true)
  })

  it('fires renal condition rule when eGFR threshold matches', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const report = evaluatePatientRegimen(
      {
        conditions: ['t2dm', 'ckd'],
        clinicalFlags: { eGfr: 24 },
        medications: [{ drugId: 'metformina' }],
      },
      index,
    )

    const renalAlert = report.alerts.find((a) => a.id === 'renal-metformin-contraindicated')
    expect(renalAlert?.severity).toBe('critical')
  })

  it('generates generic CYP inhibition and induction alerts when no explicit pairRule suppresses them', () => {
    const base = buildClinicalTestCatalog()
    base.drugs.push(
      {
        id: 'claritromicina',
        inn: 'Claritromicina',
        atcCodes: ['J01FA09'],
        synonyms: [],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'strong_inhibitor' }],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'carbamazepina',
        inn: 'Carbamazepina',
        atcCodes: ['N03AF01'],
        synonyms: [],
        cypRoles: [{ enzyme: 'CYP3A4', role: 'strong_inducer' }],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: true },
        provenance: { source: 'core' },
      },
    )
    const index = createCatalogIndex(base)

    const inhReport = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'claritromicina' }, { drugId: 'simvastatina' }],
      },
      index,
    )
    const inhAlert = inhReport.alerts.find((a) => a.id === 'cyp-inh-CYP3A4-claritromicina::simvastatina')
    expect(inhAlert?.category).toBe('cyp_pk')
    expect(inhAlert?.severity).toBe('high')

    const indReport = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'carbamazepina' }, { drugId: 'simvastatina' }],
      },
      index,
    )
    const indAlert = indReport.alerts.find((a) => a.id === 'cyp-ind-CYP3A4-carbamazepina::simvastatina')
    expect(indAlert?.category).toBe('cyp_pk')
    expect(indAlert?.severity).toBe('high')
  })

  it('detects ATC level-4 fallback duplication outside explicit duplicationGroups', () => {
    const base = buildClinicalTestCatalog()
    base.drugs.push(
      {
        id: 'sertralina',
        inn: 'Sertralina',
        atcCodes: ['N06AB06'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'fluoxetina',
        inn: 'Fluoxetina',
        atcCodes: ['N06AB03'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: true },
        provenance: { source: 'core' },
      },
    )
    const index = createCatalogIndex(base)

    const report = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'sertralina' }, { drugId: 'fluoxetina' }],
      },
      index,
    )

    const l4Alert = report.alerts.find((a) => a.id === 'atc-dup-l4-N06AB')
    expect(l4Alert?.category).toBe('atc_duplication')
    expect(l4Alert?.severity).toBe('moderate')
    expect(report.polypharmacySummary.duplicateAtcGroups).toContain('N06AB')
  })

  it('flags additive QT prolongation risk for >=2 known QT drugs or >=1 known QT drug with QTc >= 500 ms', () => {
    const base = buildClinicalTestCatalog()
    base.drugs.push(
      {
        id: 'amiodarona',
        inn: 'Amiodarona',
        atcCodes: ['C01BD01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        qtRisk: 'known',
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: true },
        provenance: { source: 'core' },
      },
      {
        id: 'ondansetron',
        inn: 'Ondansetrón',
        atcCodes: ['A04AA01'],
        synonyms: [],
        cypRoles: [],
        acbScore: 0,
        qtRisk: 'known',
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: true },
        provenance: { source: 'core' },
      },
    )
    const index = createCatalogIndex(base)

    const twoQtReport = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'amiodarona' }, { drugId: 'ondansetron' }],
      },
      index,
    )
    const twoQtAlert = twoQtReport.alerts.find((a) => a.id === 'qt-prolongation-risk')
    expect(twoQtAlert?.category).toBe('ddi')
    expect(twoQtAlert?.severity).toBe('high')
    expect(twoQtAlert?.involvedDrugIds).toEqual(['amiodarona', 'ondansetron'])

    const prolongedQtcReport = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: { qtcMs: 505 },
        medications: [{ drugId: 'amiodarona' }],
      },
      index,
    )
    const qtcAlert = prolongedQtcReport.alerts.find((a) => a.id === 'qt-prolongation-risk')
    expect(qtcAlert?.severity).toBe('high')
    expect(qtcAlert?.involvedDrugIds).toEqual(['amiodarona'])

    const normalSingleQtReport = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: { qtcMs: 430 },
        medications: [{ drugId: 'amiodarona' }],
      },
      index,
    )
    expect(normalSingleQtReport.alerts.some((a) => a.id === 'qt-prolongation-risk')).toBe(false)
  })

  it('respects StartRule excludeIfConditionPresent and excludeIfTargetPresent', () => {
    const base = buildClinicalTestCatalog()
    base.drugs.push({
      id: 'insulina-glargina',
      inn: 'Insulina glargina',
      atcCodes: ['A10AE04'],
      synonyms: [],
      cypRoles: [],
      acbScore: 0,
      indications: [{ conditionCode: 't2dm', label: 'DM2' }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    })
    base.startRules.push({
      id: 'start-t2dm-oral-unless-insulin',
      conditionCode: 't2dm',
      expectedAnyOf: [{ drugId: 'metformina' }],
      excludeIfTargetPresent: [{ atcPrefix: 'A10A' }],
      severity: 'info',
      title: 'Evaluar hipoglicemiante oral si no usa insulina',
      rationale: 'Prueba de exclusión por fármaco objetivo.',
      source: 'Test Guideline',
    })
    const index = createCatalogIndex(base)

    const excludedByCondition = evaluatePatientRegimen(
      {
        conditions: ['t2dm', 'ckd_stage5'],
        clinicalFlags: {},
        medications: [],
      },
      index,
    )
    expect(
      excludedByCondition.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-t2dm-metformin',
      ),
    ).toBe(false)
    expect(
      excludedByCondition.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-t2dm-oral-unless-insulin',
      ),
    ).toBe(true)

    const excludedByTarget = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: {},
        medications: [{ drugId: 'insulina-glargina' }],
      },
      index,
    )
    expect(
      excludedByTarget.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-t2dm-oral-unless-insulin',
      ),
    ).toBe(false)
  })

  it('clasifica DrugEntry en full, atc_only y name_only y consolida coverageWarnings', () => {
    const index = createCatalogIndex(buildClinicalTestCatalog())
    const fullDrug = index.drugsById.get('metformina')!
    const atcOnlyDrug = index.drugsById.get('ingested-only')!
    const nameOnlyDrug: DrugEntry = {
      id: 'nominal-only',
      inn: 'Producto Nominal',
      atcCodes: [],
      synonyms: [],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'isp_cens' },
    }

    expect(classifyDrugCoverage(fullDrug)).toBe('full')
    expect(classifyDrugCoverage(atcOnlyDrug)).toBe('atc_only')
    expect(classifyDrugCoverage(nameOnlyDrug)).toBe('name_only')

    const customIndex = createCatalogIndex({
      ...index.catalog,
      drugs: [...index.catalog.drugs, nameOnlyDrug],
    })
    const report = evaluatePatientRegimen(
      {
        conditions: [],
        clinicalFlags: {},
        medications: [{ drugId: 'metformina' }, { drugId: 'ingested-only' }, { drugId: 'nominal-only' }],
      },
      customIndex,
    )

    expect(report.coverageWarnings).toHaveLength(2)
    expect(report.coverageWarnings.find((w) => w.drugId === 'ingested-only')?.message).toContain(
      'Cobertura parcial por clase WHO ATC',
    )
    expect(report.coverageWarnings.find((w) => w.drugId === 'nominal-only')?.message).toContain(
      'Solo catálogo nominal ISP',
    )
  })

  it('evaluates daily and single-dose ceilings, Child-Pugh B/C hepatic limits, and scheduled + PRN summation', () => {
    const coreIndex = createCoreCatalogIndex()

    // 1. Paracetamol > 4.000 mg/día con pauta fija + SOS superpuesta
    const paracetamolCombo = evaluatePatientRegimen(
      {
        conditions: ['pain'],
        clinicalFlags: { eGfr: 85 },
        medications: [
          { drugId: 'paracetamol', doseText: '1 g', frequency: 'c/8h', sourceLabel: 'Paracetamol 1g' },
          {
            drugId: 'paracetamol',
            doseText: '1 g',
            frequency: 'c/12h',
            isPrn: true,
            sourceLabel: 'Tapsin SOS',
          },
        ],
      },
      coreIndex,
    )

    const maxDailyAlert = paracetamolCombo.alerts.find((a) => a.id === 'dose-paracetamol-max-daily')
    expect(maxDailyAlert?.category).toBe('dose_ceiling')
    expect(maxDailyAlert?.severity).toBe('critical')
    expect(maxDailyAlert?.mechanism).toContain('pautado')
    expect(maxDailyAlert?.mechanism).toContain('SOS')

    const dupAlert = paracetamolCombo.alerts.find((a) => a.id === 'exact-dup-paracetamol')
    expect(dupAlert?.clinicalRisk).toContain('SOS/PRN')
    expect(dupAlert?.clinicalRisk).toContain('5.000 mg/día')

    // 2. Paracetamol > 2.000 mg/día en hepatopatía Child-Pugh B/C suprime alerta genérica y dispara regla específica de dosis
    const hepaticExceeds = evaluatePatientRegimen(
      {
        conditions: ['pain'],
        clinicalFlags: { childPugh: 'B', eGfr: 80 },
        medications: [{ drugId: 'paracetamol', doseText: '1 g', frequency: 'c/8h' }],
      },
      coreIndex,
    )
    expect(hepaticExceeds.alerts.some((a) => a.id === 'dose-paracetamol-hepatic-childpugh')).toBe(true)
    expect(hepaticExceeds.alerts.some((a) => a.id === 'hepatic-paracetamol-childpugh')).toBe(false)

    // 3. Paracetamol <= 2.000 mg/día en Child-Pugh B/C mantiene recordatorio moderado sin alerta de exceso de techo
    const hepaticSafe = evaluatePatientRegimen(
      {
        conditions: ['pain'],
        clinicalFlags: { childPugh: 'B', eGfr: 80 },
        medications: [{ drugId: 'paracetamol', doseText: '500 mg', frequency: 'c/8h' }],
      },
      coreIndex,
    )
    expect(hepaticSafe.alerts.some((a) => a.id === 'dose-paracetamol-hepatic-childpugh')).toBe(false)
    expect(hepaticSafe.alerts.some((a) => a.id === 'hepatic-paracetamol-childpugh')).toBe(true)
  })

  it('evaluates renal dose-adjustment ceilings by eGFR and ignores non-systemic routes', () => {
    const mergedIndex = createCatalogIndex(
      mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS),
    )

    // Metformina > 1.000 mg/día con eGFR 30-44 mL/min
    const metforminHighEgfr38 = evaluatePatientRegimen(
      {
        conditions: ['t2dm', 'ckd'],
        clinicalFlags: { eGfr: 38 },
        medications: [{ drugId: 'metformina', doseText: '850 mg', frequency: 'c/12h' }],
      },
      mergedIndex,
    )
    expect(metforminHighEgfr38.alerts.some((a) => a.id === 'dose-metformin-egfr-30-44')).toBe(true)

    const metforminAdjustedEgfr38 = evaluatePatientRegimen(
      {
        conditions: ['t2dm', 'ckd'],
        clinicalFlags: { eGfr: 38 },
        medications: [{ drugId: 'metformina', doseText: '500 mg', frequency: 'c/12h' }],
      },
      mergedIndex,
    )
    expect(metforminAdjustedEgfr38.alerts.some((a) => a.id === 'dose-metformin-egfr-30-44')).toBe(false)

    // Pregabalina, Apixabán, Rivaroxabán, Alopurinol y Domperidona
    const renalRegimen = evaluatePatientRegimen(
      {
        conditions: ['neuropathic_pain', 'atrial_fibrillation'],
        clinicalFlags: { eGfr: 25 },
        medications: [
          { drugId: 'pregabalina', doseText: '150 mg', frequency: 'c/8h' },
          { drugId: 'apixaban', doseText: '5 mg', frequency: 'c/12h' },
          { drugId: 'rivaroxaban', doseText: '20 mg', frequency: 'al día' },
          { drugId: 'alopurinol', doseText: '300 mg', frequency: 'al día' },
          { drugId: 'domperidona', doseText: '20 mg', frequency: 'c/8h' },
        ],
      },
      mergedIndex,
    )
    const alertIds = renalRegimen.alerts.map((a) => a.id)
    expect(alertIds).toEqual(
      expect.arrayContaining([
        'dose-pregabalin-egfr-lt60',
        'dose-apixaban-egfr-lt30',
        'dose-rivaroxaban-egfr-lt50',
        'dose-allopurinol-egfr-lt60',
        'dose-domperidone-max-daily',
      ]),
    )
    expect(alertIds).not.toContain('renal-apixaban-egfr-lt30')

    // Vía tópica no dispara STOPP renal sistémico ni queda marcada como regla descubierta por falta de eGFR
    const topicalRegimen = evaluatePatientRegimen(
      {
        conditions: ['pain'],
        clinicalFlags: {},
        medications: [{ drugId: 'diclofenaco', route: 'topical' }],
      },
      mergedIndex,
    )
    expect(topicalRegimen.alerts.some((a) => a.id === 'stopp-nsaid-ckd')).toBe(false)
    expect(
      describeUncoveredRules(
        {
          conditions: ['pain'],
          clinicalFlags: {},
          medications: [{ drugId: 'diclofenaco', route: 'topical' }],
        },
        mergedIndex,
      ).some((u) => u.ruleId === 'stopp-nsaid-ckd'),
    ).toBe(false)
  })
})
