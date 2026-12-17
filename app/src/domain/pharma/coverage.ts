import { matchesRuleTarget, type CatalogIndex } from './catalog'
import { isNonSystemicRoute } from './dosage'
import type {
  AlertSeverity,
  ConditionRiskRule,
  DrugEntry,
  EvaluationReport,
  PatientContext,
  PatientMedicationInput,
} from './types'

export type DrugCoverageTier = 'full' | 'atc_only' | 'name_only'

/**
 * Clasifica el nivel de cobertura clínica de un fármaco del catálogo.
 */
export function classifyDrugCoverage(drug: DrugEntry): DrugCoverageTier {
  if (drug.coverage.hasCypProfile && drug.coverage.hasStructuredIndications) {
    return 'full'
  }
  if (drug.atcCodes.length > 0) {
    return 'atc_only'
  }
  return 'name_only'
}

export type MissingFlag =
  | 'ageYears'
  | 'eGfr'
  | 'childPugh'
  | 'pregnant'
  | 'breastfeeding'
  | 'qtcMs'

export interface UncoveredRule {
  ruleId: string
  title: string
  missingFlag: MissingFlag
  affectedDrugIds: string[]
  severity: AlertSeverity
}

/**
 * Evalúa si un fármaco cumple `rule.target` sin coincidir con `rule.excludeTarget`.
 */
export function matchesConditionRuleTarget(
  drug: DrugEntry,
  rule: Pick<ConditionRiskRule, 'target' | 'excludeTarget'>,
): boolean {
  if (!matchesRuleTarget(drug, rule.target)) return false
  return !rule.excludeTarget || !matchesRuleTarget(drug, rule.excludeTarget)
}

function firstMissingFlag(rule: ConditionRiskRule, patient: PatientContext): MissingFlag | null {
  const { when } = rule
  const flags = patient.clinicalFlags

  if (typeof when.minAgeYears === 'number' && typeof flags.ageYears !== 'number') {
    return 'ageYears'
  }
  if (
    (typeof when.maxEgfr === 'number' || typeof when.minEgfr === 'number') &&
    typeof flags.eGfr !== 'number'
  ) {
    return 'eGfr'
  }
  if (when.childPughIn && !flags.childPugh) {
    return 'childPugh'
  }
  if (when.pregnant === true && typeof flags.pregnant !== 'boolean') {
    return 'pregnant'
  }
  if (when.breastfeeding === true && typeof flags.breastfeeding !== 'boolean') {
    return 'breastfeeding'
  }
  if (typeof when.minQtcMs === 'number' && typeof flags.qtcMs !== 'number') {
    return 'qtcMs'
  }
  return null
}

function isContextuallyApplicable(
  rule: ConditionRiskRule,
  conditionSet: ReadonlySet<string>,
  otherDrugs: readonly DrugEntry[],
): boolean {
  const { when } = rule

  if (when.conditionCodes && !when.conditionCodes.some((c) => conditionSet.has(c))) {
    return false
  }
  if (when.requiresConcomitantTarget) {
    return otherDrugs.some((drug) => matchesRuleTarget(drug, when.requiresConcomitantTarget!))
  }
  return true
}

function isLocalOnlyMedications(items: readonly PatientMedicationInput[]): boolean {
  return items.length > 0 && items.every((item) => isNonSystemicRoute(item.route))
}

/**
 * Lista las reglas por condición que NO pudieron evaluarse porque falta un dato clínico
 * en el perfil del paciente (edad, eGFR, Child-Pugh, embarazo, lactancia o QTc).
 */
export function describeUncoveredRules(
  patient: PatientContext,
  catalogIndex: CatalogIndex,
): UncoveredRule[] {
  const conditionSet = new Set(patient.conditions)
  const inputsByDrugId = new Map<string, PatientMedicationInput[]>()
  for (const med of patient.medications) {
    const list = inputsByDrugId.get(med.drugId)
    if (list) list.push(med)
    else inputsByDrugId.set(med.drugId, [med])
  }

  const activeDrugs: DrugEntry[] = []
  for (const drugId of inputsByDrugId.keys()) {
    const drug = catalogIndex.drugsById.get(drugId)
    if (drug) activeDrugs.push(drug)
  }

  const uncovered: UncoveredRule[] = []
  const seenKeys = new Set<string>()

  for (const rule of catalogIndex.catalog.conditionRules) {
    const matchingDrugs = activeDrugs.filter((drug) => matchesConditionRuleTarget(drug, rule))
    if (matchingDrugs.length === 0) continue

    for (const drug of matchingDrugs) {
      const drugInputs = inputsByDrugId.get(drug.id) ?? []
      if (isLocalOnlyMedications(drugInputs)) continue

      const otherDrugs = activeDrugs.filter((d) => d.id !== drug.id)
      if (!isContextuallyApplicable(rule, conditionSet, otherDrugs)) continue

      const missingFlag = firstMissingFlag(rule, patient)
      if (!missingFlag) continue

      const key = `${rule.id}::${drug.id}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)

      uncovered.push({
        ruleId: rule.id,
        title: rule.title,
        missingFlag,
        affectedDrugIds: [drug.id],
        severity: rule.severity,
      })
    }
  }

  return uncovered.sort(
    (a, b) => a.ruleId.localeCompare(b.ruleId) || a.affectedDrugIds[0].localeCompare(b.affectedDrugIds[0]),
  )
}

export interface DeprescribingSummary {
  isPolypharmacy: boolean
  duplicateCount: number
  beersStoppCount: number
  acbTotalScore: number
  sedativeFallScore: number
  serotonergicCount: number
  hasOpportunities: boolean
}

/**
 * Resume las oportunidades accionables de desprescripción a partir de un EvaluationReport.
 */
export function summarizeDeprescribing(report: EvaluationReport): DeprescribingSummary {
  const duplicateCount =
    report.polypharmacySummary.duplicateAtcGroups.length +
    report.alerts.filter((a) => a.category === 'exact_duplication').length
  const beersStoppCount = report.alerts.filter(
    (a) => a.category === 'polypharmacy_criteria',
  ).length
  const acbTotalScore = report.polypharmacySummary.acbTotalScore
  const sedativeFallScore = report.polypharmacySummary.sedativeFallScore
  const serotonergicCount = report.polypharmacySummary.serotonergicCount
  const hasSerotonergicAlert = report.alerts.some((a) => a.category === 'serotonergic_burden')
  const isPolypharmacy = report.polypharmacySummary.isPolypharmacy

  return {
    isPolypharmacy,
    duplicateCount,
    beersStoppCount,
    acbTotalScore,
    sedativeFallScore,
    serotonergicCount,
    hasOpportunities:
      isPolypharmacy ||
      duplicateCount > 0 ||
      beersStoppCount > 0 ||
      acbTotalScore >= 2 ||
      sedativeFallScore >= 2 ||
      hasSerotonergicAlert,
  }
}
