import { describe, expect, it } from 'vitest'
import { createCatalogIndex } from './catalog'
import { evaluatePatientRegimen } from './engine'
import type { KnowledgeCatalog } from './types'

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
})
