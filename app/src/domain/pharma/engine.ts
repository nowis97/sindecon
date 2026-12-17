import { matchesRuleTarget, type CatalogIndex } from './catalog'
import { classifyDrugCoverage, matchesConditionRuleTarget } from './coverage'
import { formatDoseAmountMg, isNonSystemicRoute, parseMedicationDosage } from './dosage'
import {
  evaluateSedativeFallBurden,
  evaluateSerotonergicBurden,
  resolveEffectiveAcbScore,
} from './polypharmacy'
import type {
  AlertSeverity,
  AtcDuplicationException,
  ClinicalAlert,
  ConditionTrigger,
  CypEnzyme,
  CypRoleType,
  DoseCheckRule,
  DrugEntry,
  DrugPairRule,
  EvaluationReport,
  MultiDrugPatternRule,
  PatientContext,
  PatientMedicationInput,
  RuleTarget,
} from './types'

const SEVERITY_ORDER: Record<AlertSeverity, number> = {
  critical: 0,
  high: 1,
  moderate: 2,
  info: 3,
}

function mapPairSeverity(severity: DrugPairRule['severity']): AlertSeverity {
  switch (severity) {
    case 'contraindicated':
      return 'critical'
    case 'major':
      return 'high'
    case 'moderate':
      return 'moderate'
    case 'minor':
      return 'info'
  }
}

function canonicalPairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`
}

function isNonSystemicOnly(items: readonly PatientMedicationInput[]): boolean {
  return items.length > 0 && items.every((item) => isNonSystemicRoute(item.route))
}

function drugMatchesAnyPrefix(drug: DrugEntry, prefixes: readonly string[]): boolean {
  return drug.atcCodes.some((code) => {
    const upper = code.trim().toUpperCase()
    return prefixes.some((prefix) => upper.startsWith(prefix))
  })
}

function isAtcExceptionSatisfied(
  exception: AtcDuplicationException,
  drugsInGroup: readonly DrugEntry[],
  patientConditions: ReadonlySet<string>,
): boolean {
  if (
    exception.requiredPatientCondition &&
    !patientConditions.has(exception.requiredPatientCondition)
  ) {
    return false
  }
  if (exception.allowedDrugIds && exception.allowedDrugIds.length > 0) {
    const allowed = new Set(exception.allowedDrugIds)
    if (!drugsInGroup.every((d) => allowed.has(d.id))) {
      return false
    }
  }
  if (exception.allowedSubgroupPairs && exception.allowedSubgroupPairs.length > 0) {
    const matchesPair = exception.allowedSubgroupPairs.some(([rawA, rawB]) => {
      const prefixesA = rawA
        .split(',')
        .map((p) => p.trim().toUpperCase())
        .filter(Boolean)
      const prefixesB = rawB
        .split(',')
        .map((p) => p.trim().toUpperCase())
        .filter(Boolean)
      let countA = 0
      let countB = 0
      for (const drug of drugsInGroup) {
        const inA = drugMatchesAnyPrefix(drug, prefixesA)
        const inB = drugMatchesAnyPrefix(drug, prefixesB)
        if (!inA && !inB) return false
        if (inA) countA += 1
        if (inB) countB += 1
      }
      return countA === 1 && countB === 1
    })
    if (!matchesPair) {
      return false
    }
  }
  return true
}

function matchesSlotTarget(drug: DrugEntry, target: RuleTarget): boolean {
  if ('atcPrefix' in target && target.atcPrefix === '') {
    return true
  }
  return matchesRuleTarget(drug, target)
}

function matchesMultiDrugSlot(
  drug: DrugEntry,
  slot: MultiDrugPatternRule['requiredTargets'][number],
): boolean {
  const targets =
    slot.anyOfTargets && slot.anyOfTargets.length > 0 ? slot.anyOfTargets : [slot.target]
  if (!targets.some((target) => matchesSlotTarget(drug, target))) {
    return false
  }
  if (slot.excludeTarget && matchesRuleTarget(drug, slot.excludeTarget)) {
    return false
  }
  if (typeof slot.minEffectiveAcb === 'number') {
    if (resolveEffectiveAcbScore(drug).score < slot.minEffectiveAcb) {
      return false
    }
  }
  return true
}

function findDistinctSlotAssignment(
  slotCandidates: readonly DrugEntry[][],
  slotIndex: number,
  usedDrugIds: Set<string>,
  assigned: string[],
): string[] | null {
  if (slotIndex === slotCandidates.length) {
    return [...assigned]
  }
  for (const candidate of slotCandidates[slotIndex]) {
    if (usedDrugIds.has(candidate.id)) continue
    usedDrugIds.add(candidate.id)
    assigned.push(candidate.id)
    const result = findDistinctSlotAssignment(slotCandidates, slotIndex + 1, usedDrugIds, assigned)
    if (result) return result
    assigned.pop()
    usedDrugIds.delete(candidate.id)
  }
  return null
}

function evaluateMultiDrugRule(
  rule: MultiDrugPatternRule,
  systemicDrugs: readonly DrugEntry[],
  conditionSet: ReadonlySet<string>,
): ClinicalAlert | null {
  if (rule.requiredTargets.length === 0) {
    return null
  }
  if (
    rule.requireConditionPresent &&
    rule.requireConditionPresent.length > 0 &&
    !rule.requireConditionPresent.some((c) => conditionSet.has(c))
  ) {
    return null
  }
  if (
    rule.excludeIfConditionPresent &&
    rule.excludeIfConditionPresent.some((c) => conditionSet.has(c))
  ) {
    return null
  }

  const slotCandidates: DrugEntry[][] = []
  for (const slot of rule.requiredTargets) {
    const minCount = slot.minCount ?? 1
    const candidates = systemicDrugs.filter((drug) => matchesMultiDrugSlot(drug, slot))
    if (candidates.length < minCount) return null
    for (let i = 0; i < minCount; i += 1) {
      slotCandidates.push(candidates)
    }
  }

  const matchedDrugIds = findDistinctSlotAssignment(slotCandidates, 0, new Set(), [])
  if (!matchedDrugIds) return null

  return {
    id: rule.id,
    category: rule.category,
    severity: rule.severity,
    title: rule.title,
    involvedDrugIds: matchedDrugIds,
    clinicalRisk: rule.clinicalRisk,
    recommendedAction: rule.recommendedAction,
    source: rule.source,
  }
}

function evaluateCypPair(
  drugA: DrugEntry,
  drugB: DrugEntry,
): ClinicalAlert | null {
  let bestAlert: ClinicalAlert | null = null

  const updateBest = (candidate: ClinicalAlert) => {
    if (!bestAlert || SEVERITY_ORDER[candidate.severity] < SEVERITY_ORDER[bestAlert.severity]) {
      bestAlert = candidate
    }
  }

  for (const roleA of drugA.cypRoles) {
    for (const roleB of drugB.cypRoles) {
      if (roleA.enzyme !== roleB.enzyme) continue
      const match = classifyCypInteraction(roleA.enzyme, drugA, roleA.role, drugB, roleB.role)
      if (match) {
        updateBest(match)
      }
      const reverseMatch = classifyCypInteraction(roleB.enzyme, drugB, roleB.role, drugA, roleA.role)
      if (reverseMatch) {
        updateBest(reverseMatch)
      }
    }
  }

  return bestAlert
}

function classifyCypInteraction(
  enzyme: CypEnzyme,
  perpetrator: DrugEntry,
  perpetratorRole: CypRoleType,
  victim: DrugEntry,
  victimRole: CypRoleType,
): ClinicalAlert | null {
  const isVictimSubstrate = victimRole === 'sensitive_substrate' || victimRole === 'substrate'
  if (!isVictimSubstrate) return null

  const pairId = canonicalPairKey(perpetrator.id, victim.id)

  if (perpetratorRole === 'strong_inhibitor' || perpetratorRole === 'moderate_inhibitor') {
    const severity: AlertSeverity =
      perpetratorRole === 'strong_inhibitor' && victimRole === 'sensitive_substrate'
        ? 'high'
        : 'moderate'
    return {
      id: `cyp-inh-${enzyme}-${pairId}`,
      category: 'cyp_pk',
      severity,
      title: `${perpetrator.inn} inhibe metabolismo de ${victim.inn} (${enzyme})`,
      involvedDrugIds: [perpetrator.id, victim.id],
      mechanism: `${perpetrator.inn} (${perpetratorRole}) sobre ${victim.inn} (${victimRole} de ${enzyme})`,
      clinicalRisk: `Riesgo de acumulación plasmática y toxicidad de ${victim.inn}.`,
      recommendedAction: 'Evaluar alternativa sin interacción o ajustar dosis y monitorizar toxicidad.',
      source: 'FDA CYP450 Tables',
    }
  }

  if (perpetratorRole === 'strong_inducer' || perpetratorRole === 'moderate_inducer') {
    const severity: AlertSeverity = perpetratorRole === 'strong_inducer' ? 'high' : 'moderate'
    return {
      id: `cyp-ind-${enzyme}-${pairId}`,
      category: 'cyp_pk',
      severity,
      title: `${perpetrator.inn} reduce exposición de ${victim.inn} (${enzyme})`,
      involvedDrugIds: [perpetrator.id, victim.id],
      mechanism: `${perpetrator.inn} (${perpetratorRole}) sobre ${victim.inn} (${victimRole} de ${enzyme})`,
      clinicalRisk: `Riesgo de pérdida de eficacia terapéutica o fallo del tratamiento con ${victim.inn}.`,
      recommendedAction: 'Revisar esquema alternativo o ajuste posológico según guía clínica.',
      source: 'FDA CYP450 Tables',
    }
  }

  return null
}

function matchesTrigger(
  when: ConditionTrigger,
  patient: PatientContext,
  conditionSet: ReadonlySet<string>,
  otherDrugs: readonly DrugEntry[],
): boolean {
  const { clinicalFlags } = patient

  if (when.conditionCodes && !when.conditionCodes.some((c) => conditionSet.has(c))) {
    return false
  }
  if (
    typeof when.minAgeYears === 'number' &&
    (typeof clinicalFlags.ageYears !== 'number' || clinicalFlags.ageYears < when.minAgeYears)
  ) {
    return false
  }
  if (
    typeof when.minEgfr === 'number' &&
    (typeof clinicalFlags.eGfr !== 'number' || clinicalFlags.eGfr < when.minEgfr)
  ) {
    return false
  }
  if (
    typeof when.maxEgfr === 'number' &&
    (typeof clinicalFlags.eGfr !== 'number' || clinicalFlags.eGfr > when.maxEgfr)
  ) {
    return false
  }
  if (
    when.childPughIn &&
    (!clinicalFlags.childPugh || !when.childPughIn.includes(clinicalFlags.childPugh))
  ) {
    return false
  }
  if (when.pregnant === true && clinicalFlags.pregnant !== true) {
    return false
  }
  if (when.breastfeeding === true && clinicalFlags.breastfeeding !== true) {
    return false
  }
  if (
    typeof when.minQtcMs === 'number' &&
    (typeof clinicalFlags.qtcMs !== 'number' || clinicalFlags.qtcMs < when.minQtcMs)
  ) {
    return false
  }
  if (when.requiresConcomitantTarget) {
    const hasConcomitant = otherDrugs.some((d) =>
      matchesRuleTarget(d, when.requiresConcomitantTarget!),
    )
    if (!hasConcomitant) return false
  }
  return true
}

interface AggregatedDrugDose {
  scheduledDailyMg: number
  prnDailyMg: number
  totalDailyMg: number
  maxSingleDoseMg: number
  hasPrnEntry: boolean
  hasScheduledEntry: boolean
}

function aggregateDrugDoses(entries: readonly PatientMedicationInput[]): AggregatedDrugDose {
  let scheduledDailyMg = 0
  let prnDailyMg = 0
  let maxSingleDoseMg = 0
  let hasPrnEntry = false
  let hasScheduledEntry = false

  for (const entry of entries) {
    if (isNonSystemicRoute(entry.route)) continue
    if (entry.isPrn) hasPrnEntry = true
    else hasScheduledEntry = true

    const parsed = parseMedicationDosage(entry)
    if (parsed.singleDoseMg !== null && parsed.singleDoseMg > maxSingleDoseMg) {
      maxSingleDoseMg = parsed.singleDoseMg
    }
    if (parsed.dailyDoseMg !== null && parsed.dailyDoseMg > 0) {
      if (entry.isPrn) {
        prnDailyMg += parsed.dailyDoseMg
      } else {
        scheduledDailyMg += parsed.dailyDoseMg
      }
    }
  }

  return {
    scheduledDailyMg: Math.round(scheduledDailyMg * 1000) / 1000,
    prnDailyMg: Math.round(prnDailyMg * 1000) / 1000,
    totalDailyMg: Math.round((scheduledDailyMg + prnDailyMg) * 1000) / 1000,
    maxSingleDoseMg,
    hasPrnEntry,
    hasScheduledEntry,
  }
}

function evaluateDoseRuleForDrug(
  rule: DoseCheckRule,
  drug: DrugEntry,
  doseSummary: AggregatedDrugDose,
  patient: PatientContext,
  conditionSet: ReadonlySet<string>,
  otherDrugs: readonly DrugEntry[],
): ClinicalAlert | null {
  if (!matchesRuleTarget(drug, rule.target)) return null
  if (rule.when && !matchesTrigger(rule.when, patient, conditionSet, otherDrugs)) {
    return null
  }

  const exceedsDaily =
    typeof rule.maxDailyDoseMg === 'number' &&
    doseSummary.totalDailyMg > rule.maxDailyDoseMg
  const exceedsSingle =
    typeof rule.maxSingleDoseMg === 'number' &&
    doseSummary.maxSingleDoseMg > rule.maxSingleDoseMg

  if (!exceedsDaily && !exceedsSingle) return null

  const observedParts: string[] = []
  if (exceedsDaily && typeof rule.maxDailyDoseMg === 'number') {
    const breakdown =
      doseSummary.prnDailyMg > 0 && doseSummary.scheduledDailyMg > 0
        ? ` (${formatDoseAmountMg(doseSummary.scheduledDailyMg)} pautado + ${formatDoseAmountMg(doseSummary.prnDailyMg)} SOS)`
        : doseSummary.prnDailyMg > 0
          ? ' (pauta SOS)'
          : ''
    observedParts.push(
      `Dosis diaria estimada: ${formatDoseAmountMg(doseSummary.totalDailyMg)}/día${breakdown} vs límite ${formatDoseAmountMg(rule.maxDailyDoseMg)}/día.`,
    )
  }
  if (exceedsSingle && typeof rule.maxSingleDoseMg === 'number') {
    observedParts.push(
      `Dosis por toma: ${formatDoseAmountMg(doseSummary.maxSingleDoseMg)} vs límite ${formatDoseAmountMg(rule.maxSingleDoseMg)}.`,
    )
  }

  return {
    id: rule.id,
    category: 'dose_ceiling',
    severity: rule.severity,
    title: rule.title,
    involvedDrugIds: [drug.id],
    mechanism: observedParts.join(' '),
    clinicalRisk: rule.clinicalRisk,
    recommendedAction: rule.recommendation,
    source: rule.source,
  }
}

/**
 * Evalúa un esquema farmacoterapéutico completo de forma síncrona, pura y determinística.
 */
export function evaluatePatientRegimen(
  patient: PatientContext,
  catalogIndex: CatalogIndex,
): EvaluationReport {
  const alerts: ClinicalAlert[] = []
  const coverageWarnings: Array<{ drugId: string; message: string }> = []
  const conditionSet = new Set(patient.conditions)

  // 1. Inventario por drugId y duplicidad exacta de principio activo
  const inputsByDrugId = new Map<string, PatientMedicationInput[]>()
  for (const med of patient.medications) {
    const existing = inputsByDrugId.get(med.drugId)
    if (existing) {
      existing.push(med)
    } else {
      inputsByDrugId.set(med.drugId, [med])
    }
  }

  const activeDrugs: DrugEntry[] = []
  const doseSummaryByDrugId = new Map<string, AggregatedDrugDose>()

  for (const [drugId, entries] of inputsByDrugId.entries()) {
    const doseSummary = aggregateDrugDoses(entries)
    doseSummaryByDrugId.set(drugId, doseSummary)

    if (entries.length > 1) {
      const labels = entries
        .map((e) => {
          const base = e.sourceLabel || drugId
          return e.isPrn ? `${base} [SOS]` : base
        })
        .filter((v, idx, arr) => arr.indexOf(v) === idx)

      const prnNote =
        doseSummary.hasPrnEntry && doseSummary.hasScheduledEntry
          ? ' Incluye pauta fija más indicación SOS/PRN superpuesta.'
          : ''
      const cumulativeDoseNote =
        doseSummary.totalDailyMg > 0
          ? ` Exposición acumulada estimada: ${formatDoseAmountMg(doseSummary.totalDailyMg)}/día.`
          : ''

      alerts.push({
        id: `exact-dup-${drugId}`,
        category: 'exact_duplication',
        severity: 'high',
        title: `Principio activo duplicado: ${catalogIndex.drugsById.get(drugId)?.inn ?? drugId}`,
        involvedDrugIds: [drugId],
        clinicalRisk: `El mismo principio activo aparece ${entries.length} veces en el esquema (${labels.join(' + ')}).${prnNote}${cumulativeDoseNote}`,
        recommendedAction: 'Verificar si proviene de marcas combinadas o pauta SOS superpuesta y consolidar posología.',
        source: 'Duplication Check',
      })
    }

    const catalogEntry = catalogIndex.drugsById.get(drugId)
    if (!catalogEntry) {
      coverageWarnings.push({
        drugId,
        message: 'Fármaco no encontrado en el catálogo local; no se evaluaron interacciones ni perfil clínico.',
      })
      continue
    }

    activeDrugs.push(catalogEntry)
    const coverageTier = classifyDrugCoverage(catalogEntry)
    if (coverageTier === 'atc_only') {
      coverageWarnings.push({
        drugId,
        message: `Cobertura parcial por clase WHO ATC (${catalogEntry.atcCodes.join(', ')}): evalúa duplicidad y reglas de clase; sin perfil CYP450 ni indicaciones individuales offline.`,
      })
    } else if (coverageTier === 'name_only') {
      coverageWarnings.push({
        drugId,
        message:
          'Solo catálogo nominal ISP: sin código ATC ni reglas clínicas; usa «Buscar ficha» para enriquecer.',
      })
    }
  }

  // 2. Polifarmacia: conteo, duplicidad ATC y carga anticolinérgica
  const systemicDrugs = activeDrugs.filter((drug) => {
    const items = inputsByDrugId.get(drug.id) ?? []
    return !isNonSystemicOnly(items)
  })
  const systemicDrugIds = new Set(systemicDrugs.map((d) => d.id))

  const duplicateAtcGroups: string[] = []
  const matchedPairInAtc = new Set<string>()

  // 2a. Grupos explícitos por prefijo ATC (p. ej. AINEs M01A nivel 3)
  for (const group of catalogIndex.catalog.duplicationGroups) {
    const members = systemicDrugs.filter((drug) =>
      drug.atcCodes.some((code) =>
        group.atcPrefixes.some((prefix) => code.toUpperCase().startsWith(prefix.toUpperCase())),
      ),
    )
    if (members.length < 2) continue

    const memberIds = members.map((m) => m.id)
    const exempted = catalogIndex.catalog.duplicationExceptions.some(
      (ex) =>
        group.atcPrefixes.some((p) => {
          const pUpper = p.toUpperCase()
          const exUpper = ex.atcPrefix.toUpperCase()
          return pUpper.startsWith(exUpper) || exUpper.startsWith(pUpper)
        }) && isAtcExceptionSatisfied(ex, members, conditionSet),
    )
    if (exempted) continue

    duplicateAtcGroups.push(group.label)
    for (let i = 0; i < memberIds.length; i += 1) {
      for (let j = i + 1; j < memberIds.length; j += 1) {
        matchedPairInAtc.add(canonicalPairKey(memberIds[i], memberIds[j]))
      }
    }
    alerts.push({
      id: `atc-dup-group-${group.id}`,
      category: 'atc_duplication',
      severity: 'moderate',
      title: `Duplicidad terapéutica: ${group.label}`,
      involvedDrugIds: memberIds,
      clinicalRisk: `Uso concomitante de ${members.map((m) => m.inn).join(' + ')} dentro de la misma clase terapéutica.`,
      recommendedAction: 'Revisar indicación diferenciada o desprescribir el fármaco redundante.',
      source: 'WHO ATC',
    })
  }

  // 2b. Respaldo genérico por ATC Nivel 4 (5 caracteres)
  const drugsByLevel4 = new Map<string, DrugEntry[]>()
  for (const drug of systemicDrugs) {
    const prefixes = new Set(
      drug.atcCodes
        .map((c) => c.trim().toUpperCase())
        .filter((c) => c.length >= 5)
        .map((c) => c.slice(0, 5)),
    )
    for (const prefix of prefixes) {
      const list = drugsByLevel4.get(prefix)
      if (list) list.push(drug)
      else drugsByLevel4.set(prefix, [drug])
    }
  }

  for (const [prefix, members] of drugsByLevel4.entries()) {
    if (members.length < 2) continue
    const matchingExceptions = catalogIndex.catalog.duplicationExceptions.filter((ex) =>
      prefix.startsWith(ex.atcPrefix.toUpperCase()),
    )
    const unexemptedMemberIds = new Set<string>()
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        const memberA = members[i]
        const memberB = members[j]
        if (matchedPairInAtc.has(canonicalPairKey(memberA.id, memberB.id))) continue
        const pairExempted = matchingExceptions.some((ex) =>
          isAtcExceptionSatisfied(ex, [memberA, memberB], conditionSet),
        )
        if (pairExempted) continue
        unexemptedMemberIds.add(memberA.id)
        unexemptedMemberIds.add(memberB.id)
      }
    }
    if (unexemptedMemberIds.size < 2) continue

    const unexemptedMembers = members.filter((m) => unexemptedMemberIds.has(m.id))
    const memberIds = unexemptedMembers.map((m) => m.id)

    duplicateAtcGroups.push(prefix)
    alerts.push({
      id: `atc-dup-l4-${prefix}`,
      category: 'atc_duplication',
      severity: 'moderate',
      title: `Posible duplicidad en subgrupo ATC ${prefix}`,
      involvedDrugIds: memberIds,
      clinicalRisk: `Coexistencia de ${unexemptedMembers.map((m) => m.inn).join(' + ')} en el mismo subgrupo ATC nivel 4.`,
      recommendedAction: 'Confirmar si la combinación responde a protocolo o corresponde duplicidad.',
      source: 'WHO ATC',
    })
  }

  let acbTotalScore = 0
  let hasInferredAcb = false
  const acbContributors: string[] = []
  for (const drug of systemicDrugs) {
    const { score, inferredFromAtc } = resolveEffectiveAcbScore(drug)
    if (score > 0) {
      acbTotalScore += score
      acbContributors.push(drug.id)
      if (inferredFromAtc) {
        hasInferredAcb = true
      }
    }
  }
  const isOlderAdult =
    typeof patient.clinicalFlags.ageYears === 'number' && patient.clinicalFlags.ageYears >= 65
  if (acbTotalScore >= 2) {
    const severity: AlertSeverity = acbTotalScore >= 3 || isOlderAdult ? 'high' : 'moderate'
    const inferredNote = hasInferredAcb ? ' (incluye puntuación estimada por clase WHO ATC)' : ''
    alerts.push({
      id: 'acb-cumulative-burden',
      category: 'anticholinergic_burden',
      severity,
      title: `Carga anticolinérgica acumulada elevada (ACB = ${acbTotalScore})`,
      involvedDrugIds: acbContributors,
      clinicalRisk: `Una carga ACB >= 2 (y especialmente >= 3 en adultos mayores) aumenta el riesgo de delirium, caídas y deterioro cognitivo${inferredNote}.`,
      recommendedAction: 'Reemplazar fármacos con puntaje ACB 2–3 por alternativas de menor carga anticolinérgica.',
      source: 'Anticholinergic Cognitive Burden (ACB) Scale',
    })
  }

  const sedativeFallResult = evaluateSedativeFallBurden(
    systemicDrugs,
    patient.clinicalFlags.ageYears,
    conditionSet,
  )
  if (sedativeFallResult.alert) {
    alerts.push(sedativeFallResult.alert)
  }

  // 3. Interacciones (pares explícitos + supresión booster PK + CYP450 + QT + dosis + condiciones)
  const suppressedCypPairs = new Set<string>()
  const explicitAlertPairs = new Set<string>()
  const explicitSerotonergicAlertPairs = new Set<string>()

  for (let i = 0; i < activeDrugs.length; i += 1) {
    for (let j = i + 1; j < activeDrugs.length; j += 1) {
      const drugA = activeDrugs[i]
      const drugB = activeDrugs[j]
      const pairKey = canonicalPairKey(drugA.id, drugB.id)

      for (const rule of catalogIndex.catalog.pairRules) {
        const directMatch =
          matchesRuleTarget(drugA, rule.targetA) && matchesRuleTarget(drugB, rule.targetB)
        const reverseMatch =
          matchesRuleTarget(drugB, rule.targetA) && matchesRuleTarget(drugA, rule.targetB)
        if (!directMatch && !reverseMatch) continue

        if (rule.suppressGenericCyp || rule.kind === 'intentional_pk_boost') {
          suppressedCypPairs.add(pairKey)
        }

        if (rule.kind === 'intentional_pk_boost') {
          continue
        }

        explicitAlertPairs.add(pairKey)
        if (
          /seroton/i.test(rule.id) ||
          /seroton/i.test(rule.mechanism) ||
          /seroton/i.test(rule.clinicalRisk)
        ) {
          explicitSerotonergicAlertPairs.add(pairKey)
        }
        alerts.push({
          id: rule.id,
          category: 'ddi',
          severity: mapPairSeverity(rule.severity),
          title: `${drugA.inn} + ${drugB.inn}`,
          involvedDrugIds: [drugA.id, drugB.id],
          mechanism: rule.mechanism,
          clinicalRisk: rule.clinicalRisk,
          recommendedAction: rule.recommendation,
          source: rule.source,
        })
      }

      if (!suppressedCypPairs.has(pairKey) && !explicitAlertPairs.has(pairKey)) {
        const cypAlert = evaluateCypPair(drugA, drugB)
        if (cypAlert) {
          alerts.push(cypAlert)
        }
      }
    }
  }

  const serotonergicResult = evaluateSerotonergicBurden(
    systemicDrugs,
    explicitSerotonergicAlertPairs,
  )
  if (serotonergicResult.alert) {
    alerts.push(serotonergicResult.alert)
  }

  for (const multiRule of catalogIndex.catalog.multiDrugRules ?? []) {
    const multiAlert = evaluateMultiDrugRule(multiRule, systemicDrugs, conditionSet)
    if (multiAlert) {
      alerts.push(multiAlert)
    }
  }

  // Riesgo QT aditivo
  const qtKnownDrugs = systemicDrugs.filter((d) => d.qtRisk === 'known')
  const hasProlongedQtc =
    typeof patient.clinicalFlags.qtcMs === 'number' && patient.clinicalFlags.qtcMs >= 500
  if (qtKnownDrugs.length >= 2 || (hasProlongedQtc && qtKnownDrugs.length >= 1)) {
    alerts.push({
      id: 'qt-prolongation-risk',
      category: 'ddi',
      severity: 'high',
      title: 'Riesgo aditivo de prolongación del intervalo QTc',
      involvedDrugIds: qtKnownDrugs.map((d) => d.id),
      clinicalRisk: 'Asociación de fármacos con riesgo conocido de torsades de pointes o QTc basal >= 500 ms.',
      recommendedAction: 'Controlar ECG/QTc, electrolitos (K+, Mg2+) y considerar alternativas sin riesgo QT.',
      source: 'Clinical QT Risk Check',
    })
  }

  // Reglas de techo posológico y ajuste de dosis (p. ej. paracetamol >4g o >2g en Child-Pugh B/C, metformina/gabapentina/pregabalina/enoxaparina/DOACs/alopurinol en ERC)
  const suppressedConditionRuleKeys = new Set<string>()
  for (const doseRule of catalogIndex.catalog.doseRules ?? []) {
    for (const drug of systemicDrugs) {
      const doseSummary = doseSummaryByDrugId.get(drug.id)
      if (!doseSummary) continue
      const otherDrugs = systemicDrugs.filter((d) => d.id !== drug.id)
      const doseAlert = evaluateDoseRuleForDrug(
        doseRule,
        drug,
        doseSummary,
        patient,
        conditionSet,
        otherDrugs,
      )
      if (!doseAlert) continue

      alerts.push(doseAlert)
      if (doseRule.suppressConditionRuleId) {
        suppressedConditionRuleKeys.add(`${doseRule.suppressConditionRuleId}::${drug.id}`)
      }
    }
  }

  // Reglas por condición (VIH/TARV, STOPP v3, Beers 2023, renal/hepático, embarazo)
  for (const rule of catalogIndex.catalog.conditionRules) {
    const matchingDrugs = activeDrugs.filter(
      (d) => systemicDrugIds.has(d.id) && matchesConditionRuleTarget(d, rule),
    )
    if (matchingDrugs.length === 0) continue

    for (const drug of matchingDrugs) {
      if (suppressedConditionRuleKeys.has(`${rule.id}::${drug.id}`)) continue
      const otherDrugs = activeDrugs.filter((d) => d.id !== drug.id)
      if (!matchesTrigger(rule.when, patient, conditionSet, otherDrugs)) continue

      const category =
        rule.framework === 'stopp_v3' || rule.framework === 'beers_2023'
          ? 'polypharmacy_criteria'
          : 'condition_risk'

      alerts.push({
        id: matchingDrugs.length > 1 ? `${rule.id}-${drug.id}` : rule.id,
        category,
        severity: rule.severity,
        title: rule.title,
        involvedDrugIds: [drug.id],
        clinicalRisk: rule.clinicalRisk,
        recommendedAction: rule.recommendation,
        source: rule.source,
      })
    }
  }

  // 4. Auditoría de indicaciones y omisiones (START)
  const coveredDrugs: Array<{ drugId: string; matchedConditions: string[] }> = []
  const drugsWithoutDocumentedIndication: Array<{
    drugId: string
    reason: 'no_matching_condition' | 'unmapped_indications'
  }> = []

  if (patient.conditions.length > 0) {
    for (const drug of activeDrugs) {
      if (!drug.coverage.hasStructuredIndications) {
        drugsWithoutDocumentedIndication.push({
          drugId: drug.id,
          reason: 'unmapped_indications',
        })
        continue
      }

      const linkedCondition = inputsByDrugId
        .get(drug.id)
        ?.find((item) => item.linkedConditionCode && conditionSet.has(item.linkedConditionCode))
        ?.linkedConditionCode

      const matched = drug.indications
        .map((ind) => ind.conditionCode)
        .filter((code) => conditionSet.has(code))

      if (linkedCondition && !matched.includes(linkedCondition)) {
        matched.push(linkedCondition)
      }

      if (matched.length > 0) {
        coveredDrugs.push({ drugId: drug.id, matchedConditions: matched })
      } else {
        drugsWithoutDocumentedIndication.push({
          drugId: drug.id,
          reason: 'no_matching_condition',
        })
        alerts.push({
          id: `indication-gap-${drug.id}`,
          category: 'indication_gap',
          severity: 'info',
          title: `${drug.inn} sin indicación documentada en el perfil`,
          involvedDrugIds: [drug.id],
          clinicalRisk:
            'Ninguno de los diagnósticos cargados coincide con las indicaciones registradas de este fármaco.',
          recommendedAction:
            'Verificar si falta registrar un diagnóstico del paciente o evaluar desprescripción si ya no está indicado.',
          source: 'Indication Audit',
        })
      }
    }
  }

  const missingStartTherapies: EvaluationReport['indicationAudit']['missingStartTherapies'] = []
  for (const startRule of catalogIndex.catalog.startRules) {
    if (!conditionSet.has(startRule.conditionCode)) continue
    if (
      startRule.excludeIfConditionPresent &&
      startRule.excludeIfConditionPresent.some((c) => conditionSet.has(c))
    ) {
      continue
    }
    if (
      startRule.excludeIfTargetPresent &&
      activeDrugs.some((d) =>
        startRule.excludeIfTargetPresent!.some((t) => matchesRuleTarget(d, t)),
      )
    ) {
      continue
    }

    const covered = activeDrugs.some((d) =>
      startRule.expectedAnyOf.some((t) => matchesRuleTarget(d, t)),
    )
    if (covered) continue

    missingStartTherapies.push({
      ruleId: startRule.id,
      conditionCode: startRule.conditionCode,
      title: startRule.title,
      rationale: startRule.rationale,
    })
    alerts.push({
      id: startRule.id,
      category: 'omission_start',
      severity: startRule.severity,
      title: startRule.title,
      involvedDrugIds: [],
      clinicalRisk: startRule.rationale,
      recommendedAction: 'Confirmar si corresponde iniciar terapia indicada o si existe contraindicación clínica.',
      source: startRule.source,
    })
  }

  // 5. Deduplicación y orden determinístico
  const uniqueAlerts = new Map<string, ClinicalAlert>()
  for (const alert of alerts) {
    const key = `${alert.id}::${[...alert.involvedDrugIds].sort().join(',')}`
    if (!uniqueAlerts.has(key)) {
      uniqueAlerts.set(key, alert)
    }
  }

  const sortedAlerts = Array.from(uniqueAlerts.values()).sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    if (sevDiff !== 0) return sevDiff
    const catDiff = a.category.localeCompare(b.category)
    if (catDiff !== 0) return catDiff
    return a.id.localeCompare(b.id)
  })

  const activeIngredientCount = inputsByDrugId.size
  let scheduledIngredientCount = 0
  let prnOnlyIngredientCount = 0
  for (const entries of inputsByDrugId.values()) {
    if (entries.some((entry) => !entry.isPrn)) {
      scheduledIngredientCount += 1
    } else {
      prnOnlyIngredientCount += 1
    }
  }

  return {
    alerts: sortedAlerts,
    polypharmacySummary: {
      activeIngredientCount,
      scheduledIngredientCount,
      prnOnlyIngredientCount,
      isPolypharmacy: activeIngredientCount >= 5,
      isHyperPolypharmacy: activeIngredientCount >= 10,
      acbTotalScore,
      sedativeFallScore: sedativeFallResult.score,
      serotonergicCount: serotonergicResult.count,
      duplicateAtcGroups,
    },
    indicationAudit: {
      coveredDrugs,
      drugsWithoutDocumentedIndication,
      missingStartTherapies,
    },
    coverageWarnings,
  }
}
