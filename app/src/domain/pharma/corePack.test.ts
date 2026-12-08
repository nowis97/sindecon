import { describe, expect, it } from 'vitest'
import { mergeCatalogWithIngested, createCatalogIndex } from './catalog'
import { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
import { evaluatePatientRegimen } from './engine'
import { resolveMedications } from './resolver'
import type { DrugEntry } from './types'

describe('CORE_PHARMA_CATALOG', () => {
  it('contains valid unique drug IDs, combination references, and source citations on every rule', () => {
    const ids = CORE_PHARMA_CATALOG.drugs.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(CORE_PHARMA_CATALOG.drugs.length).toBeGreaterThanOrEqual(20)

    const idSet = new Set(ids)
    for (const combo of CORE_PHARMA_CATALOG.combinations) {
      expect(combo.componentDrugIds.length).toBeGreaterThanOrEqual(2)
      for (const componentId of combo.componentDrugIds) {
        expect(idSet.has(componentId)).toBe(true)
      }
    }

    for (const rule of CORE_PHARMA_CATALOG.pairRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }
    for (const rule of CORE_PHARMA_CATALOG.conditionRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }
    for (const rule of CORE_PHARMA_CATALOG.startRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }

    // Verify duplication groups and exceptions
    const groupIds = CORE_PHARMA_CATALOG.duplicationGroups.map((g) => g.id)
    expect(groupIds).toEqual(['nsaid-systemic', 'acei', 'arb', 'ppi', 'statins'])
    expect(CORE_PHARMA_CATALOG.duplicationExceptions.length).toBeGreaterThanOrEqual(2)
  })

  it('evaluates end-to-end HIV Biktarvy/Prezcobix + comorbidities scenarios cleanly', () => {
    const index = createCoreCatalogIndex()
    const resolved = resolveMedications(
      ['Prezcobix', 'Truvada', 'Simvastatina 20 mg', 'Fluticasona'],
      index,
    )

    expect(resolved.unresolved).toEqual([])
    expect(resolved.ambiguous).toEqual([])

    const report = evaluatePatientRegimen(
      {
        conditions: ['hiv', 'dyslipidemia', 'asthma'],
        clinicalFlags: { ageYears: 52, eGfr: 78 },
        medications: resolved.resolved.map((r) => r.medication),
      },
      index,
    )

    // Darunavir + Cobicistat es potenciación PK intencional, no debe generar falsa alerta DDI entre sí
    expect(report.alerts.some((a) => a.id === 'pk-boost-drv-cobi')).toBe(false)
    // Truvada (TDF/FTC) no debe generar falsa duplicidad ATC en VIH gracias a duplicationExceptions
    expect(report.polypharmacySummary.duplicateAtcGroups).toEqual([])

    // Cobicistat + Simvastatina y + Fluticasona deben alertar como critical/high
    expect(
      report.alerts.some(
        (a) =>
          (a.severity === 'critical' || a.severity === 'high') &&
          a.involvedDrugIds.includes('simvastatina'),
      ),
    ).toBe(true)
    expect(
      report.alerts.some(
        (a) =>
          (a.severity === 'critical' || a.severity === 'high') &&
          a.involvedDrugIds.includes('fluticasona'),
      ),
    ).toBe(true)
  })

  it('evaluates renal and pregnancy condition rules and START omission rules correctly', () => {
    const index = createCoreCatalogIndex()

    // 1. Metformin with eGFR < 30 triggers renal-metformin-egfr-lt30
    const reportRenal = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: { eGfr: 25 },
        medications: [{ drugId: 'metformina' }],
      },
      index,
    )
    expect(reportRenal.alerts.some((a) => a.id === 'renal-metformin-egfr-lt30')).toBe(true)

    // 2. TDF with eGFR <= 59 triggers hiv-tdf-ckd-warning
    const reportTdf = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: { eGfr: 45 },
        medications: [{ drugId: 'tenofovir-disoproxil' }],
      },
      index,
    )
    expect(reportTdf.alerts.some((a) => a.id === 'hiv-tdf-ckd-warning')).toBe(true)

    // 3. Efavirenz in pregnancy triggers pregnancy-efavirenz-check
    const reportPreg = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: { pregnant: true },
        medications: [{ drugId: 'efavirenz' }],
      },
      index,
    )
    expect(reportPreg.alerts.some((a) => a.id === 'pregnancy-efavirenz-check')).toBe(true)

    // 4. HIV without ART triggers start-hiv-art-coverage omission alert
    const reportStart = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: {},
        medications: [],
      },
      index,
    )
    expect(reportStart.indicationAudit.missingStartTherapies.some((m) => m.ruleId === 'start-hiv-art-coverage')).toBe(true)
  })

  it('satisfies START HIV/T2DM rules via ATC prefixes, suppresses T2DM START in CKD stage 5, and resolves slashed combo strengths', () => {
    const ingestedDrugs: DrugEntry[] = [
      {
        id: 'raltegravir',
        inn: 'Raltegravir',
        atcCodes: ['J05AJ01'],
        synonyms: ['Isentress'],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: false },
        provenance: { source: 'rxclass' },
      },
      {
        id: 'empagliflozina',
        inn: 'Empagliflozina',
        atcCodes: ['A10BK03'],
        synonyms: ['Jardiance'],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: false },
        provenance: { source: 'rxclass' },
      },
    ]
    const mergedIndex = createCatalogIndex(mergeCatalogWithIngested(CORE_PHARMA_CATALOG, ingestedDrugs))

    // Online-ingested J05A ARV satisfies start-hiv-art-coverage
    const hivWithIngestedArv = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: {},
        medications: [{ drugId: 'raltegravir' }],
      },
      mergedIndex,
    )
    expect(
      hivWithIngestedArv.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-hiv-art-coverage',
      ),
    ).toBe(false)

    // T2DM without antidiabetic triggers start-t2dm-firstline with info severity
    const t2dmMissing = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: {},
        medications: [],
      },
      mergedIndex,
    )
    const t2dmAlert = t2dmMissing.alerts.find((a) => a.id === 'start-t2dm-firstline')
    expect(t2dmAlert?.severity).toBe('info')

    // ckd_stage5 suppresses start-t2dm-firstline
    const t2dmCkd5 = evaluatePatientRegimen(
      {
        conditions: ['t2dm', 'ckd_stage5'],
        clinicalFlags: { eGfr: 10 },
        medications: [],
      },
      mergedIndex,
    )
    expect(
      t2dmCkd5.indicationAudit.missingStartTherapies.some((m) => m.ruleId === 'start-t2dm-firstline'),
    ).toBe(false)

    // Non-metformin A10 drug satisfies start-t2dm-firstline
    const t2dmWithSglt2 = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: {},
        medications: [{ drugId: 'empagliflozina' }],
      },
      mergedIndex,
    )
    expect(
      t2dmWithSglt2.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-t2dm-firstline',
      ),
    ).toBe(false)

    // Slashed combo strength resolves Truvada 200/300 mg to Emtricitabina + Tenofovir disoproxil
    const truvadaResolved = resolveMedications(['Truvada 200/300 mg'], mergedIndex)
    expect(truvadaResolved.unresolved).toEqual([])
    expect(truvadaResolved.resolved.map((r) => r.medication.drugId)).toEqual([
      'emtricitabina',
      'tenofovir-disoproxil',
    ])
  })
})
