import { describe, expect, it } from 'vitest'
import { createCoreCatalogIndex } from './corePack'
import {
  formatDeprescribingPlan,
  rankDeprescribingCandidates,
  simulateDeprescribingImpact,
} from './deprescribing'
import { evaluatePatientRegimen } from './engine'
import type { PatientContext } from './types'

describe('deprescribing simulator & candidate ranking', () => {
  const index = createCoreCatalogIndex()

  it('simula retiro de AINE en Triple Whammy y mide deltas exactos de alertas críticas', () => {
    const patient: PatientContext = {
      medications: [
        { drugId: 'enalapril' },
        { drugId: 'furosemida' },
        { drugId: 'ibuprofeno' },
        { drugId: 'diazepam' },
      ],
      conditions: ['htn'],
      clinicalFlags: { ageYears: 76, eGfr: 55 },
    }
    const base = evaluatePatientRegimen(patient, index)
    const sim = simulateDeprescribingImpact(patient, index, ['ibuprofeno'], base)

    expect(sim.deltas.criticalHighAlerts).toBeLessThan(0)
    expect(sim.deltas.activeIngredients).toBe(-1)
    expect(sim.resolvedAlerts.some((a) => a.id === 'cascade-triple-whammy')).toBe(true)
    expect(sim.newlyTriggeredStartRules).toHaveLength(0)

    const plan = formatDeprescribingPlan({
      excludedDrugIds: ['ibuprofeno', 'diazepam'],
      simulation: simulateDeprescribingImpact(patient, index, ['ibuprofeno', 'diazepam'], base),
      catalogIndex: index,
    })
    expect(plan).toContain('Ibuprofeno')
    expect(plan).toContain('Diazepam')
    expect(plan).toMatch(/Retiro directo/i)
    expect(plan).toMatch(/Descenso gradual/i)
    expect(plan).not.toMatch(/RUT|DNI|nombre paciente/i)
  })

  it('simula retiro total dejando 0 fármacos y reporta nuevas omisiones START en plan clínico', () => {
    const patient: PatientContext = {
      medications: [{ drugId: 'acido-acetilsalicilico' }, { drugId: 'levotiroxina' }],
      conditions: ['acs', 'hypothyroidism'],
      clinicalFlags: { ageYears: 70, eGfr: 80 },
    }
    const base = evaluatePatientRegimen(patient, index)
    const sim = simulateDeprescribingImpact(
      patient,
      index,
      ['acido-acetilsalicilico', 'levotiroxina'],
      base,
    )

    expect(sim.simulatedReport.polypharmacySummary.activeIngredientCount).toBe(0)
    expect(sim.deltas.activeIngredients).toBe(-2)
    expect(sim.newlyTriggeredStartRules.map((r) => r.ruleId)).toEqual(
      expect.arrayContaining(['start-acs-antiplatelet', 'start-hypothyroid-levothyroxine']),
    )

    const plan = formatDeprescribingPlan({
      excludedDrugIds: ['acido-acetilsalicilico', 'levotiroxina'],
      simulation: sim,
      catalogIndex: index,
    })
    expect(plan).toMatch(/START/i)
  })

  it('rankDeprescribingCandidates entrega Top 3 protegiendo terapias con omisión START', () => {
    const patient: PatientContext = {
      medications: [
        { drugId: 'warfarina' },
        { drugId: 'ibuprofeno' },
        { drugId: 'diazepam' },
        { drugId: 'amitriptilina' },
        { drugId: 'clorfenamina' },
      ],
      conditions: ['atrial_fibrillation'],
      clinicalFlags: { ageYears: 78, eGfr: 50 },
    }
    const base = evaluatePatientRegimen(patient, index)
    const top = rankDeprescribingCandidates(patient, index, base)

    expect(top.length).toBeGreaterThan(0)
    expect(top.length).toBeLessThanOrEqual(3)
    const topIds = top.map((c) => c.drugId)
    expect(topIds).not.toContain('warfarina') // protege START en fibrilación auricular
    expect(
      top.some((c) => c.drugId === 'ibuprofeno' || c.drugId === 'amitriptilina' || c.drugId === 'clorfenamina'),
    ).toBe(true)
    const bzdOrTca = top.find((c) => c.drugId === 'diazepam' || c.drugId === 'amitriptilina')
    if (bzdOrTca) {
      expect(bzdOrTca.withdrawal.mode).toBe('taper')
      expect(bzdOrTca.withdrawal.taperingNote).toBeTruthy()
    }
  })

  it('rankDeprescribingCandidates protege la única terapia que cubre condición activa aunque no tenga START', () => {
    const patientThreeDrugs: PatientContext = {
      medications: [
        { drugId: 'enalapril' },
        { drugId: 'hidroclorotiazida' },
        { drugId: 'ibuprofeno' },
      ],
      conditions: ['hf'],
      clinicalFlags: { ageYears: 76, eGfr: 50 },
    }
    const baseThree = evaluatePatientRegimen(patientThreeDrugs, index)
    const rankedThree = rankDeprescribingCandidates(patientThreeDrugs, index, baseThree)

    expect(rankedThree[0]?.drugId).toBe('ibuprofeno')
    const enalaprilCandidate = rankedThree.find((c) => c.drugId === 'enalapril')
    expect(enalaprilCandidate?.guardsStartOmission).toBe(true)
    expect(enalaprilCandidate?.score).toBeLessThan(rankedThree[0]!.score - 50)

    const patientFourDrugs: PatientContext = {
      ...patientThreeDrugs,
      medications: [...patientThreeDrugs.medications, { drugId: 'diazepam' }],
    }
    const baseFour = evaluatePatientRegimen(patientFourDrugs, index)
    const topThree = rankDeprescribingCandidates(patientFourDrugs, index, baseFour)

    expect(topThree).toHaveLength(3)
    expect(topThree.map((c) => c.drugId)).not.toContain('enalapril')
  })

  it('rankDeprescribingCandidates prioriza reducción de carga serotoninérgica y FRIDs con razones legibles', () => {
    const patient: PatientContext = {
      medications: [
        { drugId: 'sertralina' },
        { drugId: 'tramadol' },
        { drugId: 'ondansetron' },
        { drugId: 'diazepam' },
      ],
      conditions: ['depression'],
      clinicalFlags: { ageYears: 74, eGfr: 70 },
    }
    const base = evaluatePatientRegimen(patient, index)
    const top = rankDeprescribingCandidates(patient, index, base)

    expect(top.length).toBe(3)
    expect(top.some((c) => c.deltas.serotonergicCount < 0)).toBe(true)
    expect(top.some((c) => c.deltas.sedativeFallScore < 0)).toBe(true)
    for (const candidate of top) {
      expect(candidate.score).toBeGreaterThan(0)
      expect(candidate.reasons.length).toBeGreaterThan(0)
    }
  })

  it('evita repetir el título de una cascada de severidad alta en candidate.reasons', () => {
    const patient: PatientContext = {
      medications: [{ drugId: 'metoclopramida' }, { drugId: 'levodopa' }],
      conditions: ['parkinson'],
      clinicalFlags: {},
    }
    const base = evaluatePatientRegimen(patient, index)
    const cascadeAlert = base.alerts.find(
      (a) => a.id === 'cascade-dopamine-antagonist-antiparkinsonian',
    )
    expect(cascadeAlert?.severity).toBe('high')

    const top = rankDeprescribingCandidates(patient, index, base)
    const metoclopramida = top.find((c) => c.drugId === 'metoclopramida')
    expect(metoclopramida).toBeDefined()
    const cascadeTitleMatches = metoclopramida!.reasons.filter((r) =>
      r.includes(cascadeAlert!.title),
    )
    expect(cascadeTitleMatches).toHaveLength(1)
  })
})
