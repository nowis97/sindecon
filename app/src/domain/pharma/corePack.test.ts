import { describe, expect, it } from 'vitest'
import { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
import { evaluatePatientRegimen } from './engine'
import { resolveMedications } from './resolver'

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
})
