import type { CatalogIndex } from './catalog'
import { summarizeDeprescribing } from './coverage'
import { evaluatePatientRegimen } from './engine'
import { resolveWithdrawalProfile, type WithdrawalProfile } from './polypharmacy'
import type {
  AlertSeverity,
  ClinicalAlert,
  EvaluationReport,
  PatientContext,
} from './types'

export interface DeprescribingSimulation {
  excludedDrugIds: string[]
  baseReport: EvaluationReport
  simulatedReport: EvaluationReport
  resolvedAlerts: ClinicalAlert[]
  newlyTriggeredStartRules: EvaluationReport['indicationAudit']['missingStartTherapies']
  newlyTriggeredAlerts: ClinicalAlert[]
  deltas: {
    totalAlerts: number
    criticalHighAlerts: number
    acbScore: number
    sedativeFallScore: number
    serotonergicCount: number
    duplicateCount: number
    activeIngredients: number
  }
}

export interface DeprescribingCandidate {
  drugId: string
  inn: string
  score: number
  reasons: string[]
  deltas: DeprescribingSimulation['deltas']
  guardsStartOmission: boolean
  withdrawal: WithdrawalProfile
}

const ALERT_SEVERITY_WEIGHT: Record<AlertSeverity, number> = {
  critical: 40,
  high: 25,
  moderate: 12,
  info: 4,
}

function alertComparisonKey(alert: ClinicalAlert): string {
  return `${alert.id}::${[...alert.involvedDrugIds].sort().join(',')}`
}

function countCriticalHighAlerts(alerts: readonly ClinicalAlert[]): number {
  let count = 0
  for (const alert of alerts) {
    if (alert.severity === 'critical' || alert.severity === 'high') {
      count += 1
    }
  }
  return count
}

function sumNonStartAlertSeverityScore(alerts: readonly ClinicalAlert[]): number {
  let total = 0
  for (const alert of alerts) {
    if (alert.category === 'omission_start') continue
    total += ALERT_SEVERITY_WEIGHT[alert.severity]
  }
  return total
}

/**
 * Simula en memoria el impacto clínico de suspender uno o más principios activos del esquema,
 * re-ejecutando el motor determinístico sin mutar la prescripción activa.
 */
export function simulateDeprescribingImpact(
  patient: PatientContext,
  catalogIndex: CatalogIndex,
  excludedDrugIds: readonly string[],
  baseReport?: EvaluationReport,
): DeprescribingSimulation {
  const uniqueExcludedIds = Array.from(
    new Set(excludedDrugIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  )
  const excludedSet = new Set(uniqueExcludedIds)
  const effectiveBaseReport = baseReport ?? evaluatePatientRegimen(patient, catalogIndex)

  const simulatedPatient: PatientContext = {
    ...patient,
    medications: patient.medications.filter((med) => !excludedSet.has(med.drugId)),
  }
  const simulatedReport = evaluatePatientRegimen(simulatedPatient, catalogIndex)

  const baseAlertKeys = new Set(effectiveBaseReport.alerts.map(alertComparisonKey))
  const simAlertKeys = new Set(simulatedReport.alerts.map(alertComparisonKey))

  const resolvedAlerts = effectiveBaseReport.alerts.filter(
    (alert) => !simAlertKeys.has(alertComparisonKey(alert)),
  )
  const newlyTriggeredAlerts = simulatedReport.alerts.filter(
    (alert) => !baseAlertKeys.has(alertComparisonKey(alert)),
  )

  const baseStartIds = new Set(
    effectiveBaseReport.indicationAudit.missingStartTherapies.map((rule) => rule.ruleId),
  )
  const newlyTriggeredStartRules = simulatedReport.indicationAudit.missingStartTherapies.filter(
    (rule) => !baseStartIds.has(rule.ruleId),
  )

  const baseSummary = summarizeDeprescribing(effectiveBaseReport)
  const simSummary = summarizeDeprescribing(simulatedReport)

  return {
    excludedDrugIds: uniqueExcludedIds,
    baseReport: effectiveBaseReport,
    simulatedReport,
    resolvedAlerts,
    newlyTriggeredStartRules,
    newlyTriggeredAlerts,
    deltas: {
      totalAlerts: simulatedReport.alerts.length - effectiveBaseReport.alerts.length,
      criticalHighAlerts:
        countCriticalHighAlerts(simulatedReport.alerts) -
        countCriticalHighAlerts(effectiveBaseReport.alerts),
      acbScore:
        simulatedReport.polypharmacySummary.acbTotalScore -
        effectiveBaseReport.polypharmacySummary.acbTotalScore,
      sedativeFallScore:
        simulatedReport.polypharmacySummary.sedativeFallScore -
        effectiveBaseReport.polypharmacySummary.sedativeFallScore,
      serotonergicCount:
        simulatedReport.polypharmacySummary.serotonergicCount -
        effectiveBaseReport.polypharmacySummary.serotonergicCount,
      duplicateCount: simSummary.duplicateCount - baseSummary.duplicateCount,
      activeIngredients:
        simulatedReport.polypharmacySummary.activeIngredientCount -
        effectiveBaseReport.polypharmacySummary.activeIngredientCount,
    },
  }
}

/**
 * Prioriza los 3 mejores candidatos de desprescripción simulando retiros 1 a 1
 * y protegiendo terapias esenciales cubiertas por reglas START o indicación única activa.
 */
export function rankDeprescribingCandidates(
  patient: PatientContext,
  catalogIndex: CatalogIndex,
  baseReport: EvaluationReport,
): DeprescribingCandidate[] {
  const uniqueDrugIds: string[] = []
  const seenDrugIds = new Set<string>()
  for (const med of patient.medications) {
    if (seenDrugIds.has(med.drugId)) continue
    seenDrugIds.add(med.drugId)
    uniqueDrugIds.push(med.drugId)
  }

  if (uniqueDrugIds.length === 0) return []

  const baseCoveredCountByCondition = new Map<string, number>()
  const baseCoveredConditionsByDrug = new Map<string, string[]>()
  for (const entry of baseReport.indicationAudit.coveredDrugs) {
    baseCoveredConditionsByDrug.set(entry.drugId, entry.matchedConditions)
    for (const cond of entry.matchedConditions) {
      baseCoveredCountByCondition.set(cond, (baseCoveredCountByCondition.get(cond) ?? 0) + 1)
    }
  }

  const withoutIndicationSet = new Set(
    baseReport.indicationAudit.drugsWithoutDocumentedIndication.map((item) => item.drugId),
  )
  const baseNonStartAlertScore = sumNonStartAlertSeverityScore(baseReport.alerts)

  const candidates: DeprescribingCandidate[] = []

  for (const drugId of uniqueDrugIds) {
    const sim = simulateDeprescribingImpact(patient, catalogIndex, [drugId], baseReport)
    const simNonStartAlertScore = sumNonStartAlertSeverityScore(sim.simulatedReport.alerts)
    const alertDeltaScore = baseNonStartAlertScore - simNonStartAlertScore

    const simAlertIds = new Set(sim.simulatedReport.alerts.map((alert) => alert.id))
    const trulyResolved = sim.resolvedAlerts.filter((alert) => !simAlertIds.has(alert.id))
    const resolvedCascades = trulyResolved.filter((alert) => alert.id.startsWith('cascade-'))

    const duplicateReduced = Math.max(0, -sim.deltas.duplicateCount)
    const acbReduced = Math.max(0, -sim.deltas.acbScore)
    const fallReduced = Math.max(0, -sim.deltas.sedativeFallScore)
    const seroReduced = Math.max(0, -sim.deltas.serotonergicCount)
    const hasNoIndication = withoutIndicationSet.has(drugId)

    const triggersNewStart = sim.newlyTriggeredStartRules.length > 0
    const simCoveredConditions = new Set(
      sim.simulatedReport.indicationAudit.coveredDrugs.flatMap((entry) => entry.matchedConditions),
    )
    const drugCoveredConditions = baseCoveredConditionsByDrug.get(drugId) ?? []
    const removesSoleCoverage = drugCoveredConditions.some(
      (cond) =>
        (baseCoveredCountByCondition.get(cond) ?? 0) >= 1 && !simCoveredConditions.has(cond),
    )
    const guardsStartOmission = triggersNewStart || removesSoleCoverage

    const score =
      alertDeltaScore +
      duplicateReduced * 18 +
      resolvedCascades.length * 22 +
      acbReduced * 6 +
      fallReduced * 5 +
      seroReduced * 8 +
      (hasNoIndication ? 10 : 0) -
      (guardsStartOmission ? 60 : 0)

    if (score <= 0) continue

    const reasons: string[] = []
    const criticalResolved = trulyResolved.filter((a) => a.severity === 'critical')
    const highResolved = trulyResolved.filter((a) => a.severity === 'high')

    if (criticalResolved.length > 0) {
      reasons.push(`Elimina alerta crítica: ${criticalResolved[0].title}`)
    } else if (highResolved.length > 0) {
      reasons.push(`Elimina alerta alta: ${highResolved[0].title}`)
    } else if (sim.deltas.criticalHighAlerts < 0) {
      reasons.push(`Reduce ${-sim.deltas.criticalHighAlerts} alerta(s) crítica/alta`)
    }

    if (
      resolvedCascades.length > 0 &&
      !criticalResolved.some((a) => a.id === resolvedCascades[0].id) &&
      !highResolved.some((a) => a.id === resolvedCascades[0].id)
    ) {
      reasons.push(`Elimina cascada de riesgo: ${resolvedCascades[0].title}`)
    }
    if (duplicateReduced > 0) {
      reasons.push(
        `Resuelve ${duplicateReduced} ${duplicateReduced === 1 ? 'duplicidad terapéutica' : 'duplicidades terapéuticas'}`,
      )
    }
    if (acbReduced > 0) {
      reasons.push(`Reduce ACB en ${acbReduced} pt${acbReduced === 1 ? '' : 's'}`)
    }
    if (fallReduced > 0) {
      reasons.push(`Reduce riesgo de caídas/FRIDs en ${fallReduced} pt${fallReduced === 1 ? '' : 's'}`)
    }
    if (seroReduced > 0) {
      reasons.push(
        `Reduce carga serotoninérgica en ${seroReduced} agente${seroReduced === 1 ? '' : 's'}`,
      )
    }
    if (hasNoIndication) {
      reasons.push('Sin indicación documentada en el perfil')
    }
    if (guardsStartOmission) {
      reasons.push('Esencial para condición documentada (activaría omisión START)')
    }
    if (reasons.length === 0 && sim.deltas.totalAlerts < 0) {
      reasons.push(`Reduce ${-sim.deltas.totalAlerts} alerta(s) clínica(s)`)
    } else if (reasons.length === 0 && alertDeltaScore > 0) {
      reasons.push('Reduce la severidad neta de alertas clínicas')
    }

    const drug = catalogIndex.drugsById.get(drugId)
    const inn = drug?.inn ?? drugId
    const withdrawal = drug ? resolveWithdrawalProfile(drug) : { mode: 'direct' as const }

    candidates.push({
      drugId,
      inn,
      score,
      reasons,
      deltas: sim.deltas,
      guardsStartOmission,
      withdrawal,
    })
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.deltas.criticalHighAlerts - b.deltas.criticalHighAlerts ||
      a.deltas.totalAlerts - b.deltas.totalAlerts ||
      a.inn.localeCompare(b.inn),
  )

  return candidates.slice(0, 3)
}

/**
 * Formatea un plan de desprescripción anónimo en español con pautas de descenso gradual
 * e impacto neto Antes -> Después, libre de PII.
 */
export function formatDeprescribingPlan(parts: {
  excludedDrugIds: readonly string[]
  simulation: DeprescribingSimulation
  catalogIndex: CatalogIndex
}): string {
  const lines: string[] = ['Plan de desprescripción sugerido (sesión anónima)']
  const uniqueIds = Array.from(
    new Set(parts.excludedDrugIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  )

  if (uniqueIds.length === 0) {
    lines.push('Sin fármacos seleccionados para simulación de retiro.')
  } else {
    lines.push(`Fármacos propuestos a suspender/reducir (${uniqueIds.length}):`)
    for (const drugId of uniqueIds) {
      const drug = parts.catalogIndex.drugsById.get(drugId)
      const inn = drug?.inn ?? drugId
      const profile: WithdrawalProfile = drug
        ? resolveWithdrawalProfile(drug)
        : { mode: 'direct' }

      if (profile.mode === 'taper') {
        const notes = [profile.taperingNote, profile.monitoringNote].filter(Boolean).join(' ')
        lines.push(`- ${inn}: Descenso gradual. ${notes}`.trim())
      } else {
        lines.push(`- ${inn}: Retiro directo (vigilar respuesta clínica).`)
      }
    }
  }

  if (parts.simulation.newlyTriggeredStartRules.length > 0) {
    const startTitles = parts.simulation.newlyTriggeredStartRules.map((rule) => rule.title).join('; ')
    lines.push(
      `Advertencia START: este retiro activaría ${parts.simulation.newlyTriggeredStartRules.length} omisión(es) terapéutica(s): ${startTitles}.`,
    )
  }

  const base = parts.simulation.baseReport
  const sim = parts.simulation.simulatedReport
  const baseCritHigh = countCriticalHighAlerts(base.alerts)
  const simCritHigh = countCriticalHighAlerts(sim.alerts)

  lines.push('Impacto neto estimado (Antes → Después):')
  lines.push(
    `- Alertas: ${base.alerts.length} → ${sim.alerts.length} (Críticas/Altas: ${baseCritHigh} → ${simCritHigh})`,
  )
  lines.push(
    `- Principios activos: ${base.polypharmacySummary.activeIngredientCount} → ${sim.polypharmacySummary.activeIngredientCount}`,
  )
  lines.push(
    `- ACB: ${base.polypharmacySummary.acbTotalScore} → ${sim.polypharmacySummary.acbTotalScore} · Caídas/FRIDs: ${base.polypharmacySummary.sedativeFallScore} → ${sim.polypharmacySummary.sedativeFallScore} · Serotonina: ${base.polypharmacySummary.serotonergicCount} → ${sim.polypharmacySummary.serotonergicCount}`,
  )

  return lines.join('\n')
}
