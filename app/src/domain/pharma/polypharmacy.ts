import {
  ATC_ACB_RULES,
  SEDATIVE_FALL_WEIGHT_RULES,
  SEROTONERGIC_CLASS_RULES,
  WITHDRAWAL_TAPERING_PROFILES,
  type SerotonergicClass,
  type SerotonergicClassRule,
} from './packs/polypharmacyProfiles'
import type { ClinicalAlert, DrugEntry } from './types'

export interface EffectiveAcbResult {
  score: 0 | 1 | 2 | 3
  inferredFromAtc: boolean
}

export interface WithdrawalProfile {
  mode: 'taper' | 'direct'
  taperingNote?: string
  monitoringNote?: string
}

interface PrefixRuleLike {
  atcPrefix: string
  excludePrefixes?: readonly string[]
}

const SEROTONERGIC_CLASS_RANK: Record<SerotonergicClass, number> = {
  serotonergic_adjunct: 1,
  sri_primary: 2,
  maoi_high: 3,
}

function canonicalPairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`
}

function matchMostSpecificRuleForCode<T extends PrefixRuleLike>(
  atcCode: string,
  rules: readonly T[],
): T | null {
  const normalizedCode = atcCode.trim().toUpperCase()
  if (!normalizedCode) return null

  let best: T | null = null
  for (const rule of rules) {
    const prefix = rule.atcPrefix.toUpperCase()
    if (!normalizedCode.startsWith(prefix)) continue
    if (rule.excludePrefixes?.some((ex) => normalizedCode.startsWith(ex.toUpperCase()))) {
      continue
    }
    if (!best || prefix.length > best.atcPrefix.length) {
      best = rule
    }
  }
  return best
}

function uniqueDrugsById(drugs: readonly DrugEntry[]): DrugEntry[] {
  const seen = new Set<string>()
  const unique: DrugEntry[] = []
  for (const drug of drugs) {
    if (seen.has(drug.id)) continue
    seen.add(drug.id)
    unique.push(drug)
  }
  return unique
}

/**
 * Resuelve el puntaje ACB efectivo combinando el valor curado del DrugEntry
 * con la inferencia determinista por prefijo WHO ATC.
 */
export function resolveEffectiveAcbScore(drug: DrugEntry): EffectiveAcbResult {
  let atcScore: 0 | 1 | 2 | 3 = 0
  for (const code of drug.atcCodes) {
    const match = matchMostSpecificRuleForCode(code, ATC_ACB_RULES)
    if (match && match.score > atcScore) {
      atcScore = match.score
    }
  }

  if (atcScore > drug.acbScore) {
    return { score: atcScore, inferredFromAtc: true }
  }
  return { score: drug.acbScore, inferredFromAtc: false }
}

/**
 * Determina el peso FRID (carga sedante / riesgo de caídas) máximo de un fármaco sistémico.
 */
export function resolveSedativeFallWeight(drug: DrugEntry): 0 | 1 | 2 {
  let maxWeight: 0 | 1 | 2 = 0
  for (const code of drug.atcCodes) {
    const match = matchMostSpecificRuleForCode(code, SEDATIVE_FALL_WEIGHT_RULES)
    if (match && match.weight > maxWeight) {
      maxWeight = match.weight
    }
  }
  return maxWeight
}

/**
 * Evalúa la carga sedante y riesgo de caídas acumulada (FRIDs) sobre fármacos sistémicos.
 */
export function evaluateSedativeFallBurden(
  systemicDrugs: readonly DrugEntry[],
  ageYears?: number,
  conditionSet?: ReadonlySet<string>,
): { score: number; alert: ClinicalAlert | null } {
  const uniqueDrugs = uniqueDrugsById(systemicDrugs)
  let score = 0
  const contributorIds: string[] = []

  for (const drug of uniqueDrugs) {
    const weight = resolveSedativeFallWeight(drug)
    if (weight > 0) {
      score += weight
      contributorIds.push(drug.id)
    }
  }

  if (score < 2) {
    return { score, alert: null }
  }

  const isVulnerablePatient =
    (typeof ageYears === 'number' && ageYears >= 65) ||
    Boolean(conditionSet?.has('falls') || conditionSet?.has('dementia'))
  const severity = score >= 3 || isVulnerablePatient ? 'high' : 'moderate'

  return {
    score,
    alert: {
      id: 'fall-risk-cumulative-burden',
      category: 'fall_risk_burden',
      severity,
      title: `Carga sedante y riesgo de caídas elevado (FRIDs = ${score})`,
      involvedDrugIds: contributorIds,
      clinicalRisk:
        'La acumulación de fármacos sedantes o depresores del SNC (FRIDs) aumenta significativamente el riesgo de caídas, fracturas, somnolencia y deterioro funcional.',
      recommendedAction:
        'Priorizar descenso gradual o suspensión de benzodiacepinas, hipnóticos Z, antihistamínicos sedantes o relajantes musculares centrales.',
      source: 'STOPPFall / AGS Beers 2023',
    },
  }
}

function resolveSerotonergicProfile(drug: DrugEntry): SerotonergicClassRule | null {
  let best: SerotonergicClassRule | null = null
  for (const code of drug.atcCodes) {
    const match = matchMostSpecificRuleForCode(code, SEROTONERGIC_CLASS_RULES)
    if (!match) continue
    if (
      !best ||
      SEROTONERGIC_CLASS_RANK[match.drugClass] > SEROTONERGIC_CLASS_RANK[best.drugClass] ||
      (match.drugClass === best.drugClass && Boolean(match.isMajorPartner) && !best.isMajorPartner)
    ) {
      best = match
    }
  }
  return best
}

/**
 * Evalúa la carga serotoninérgica acumulada sobre fármacos sistémicos.
 * Evita duplicar ruido cuando exactamente 2 fármacos ya cuentan con una DDI par serotoninérgica explícita.
 */
export function evaluateSerotonergicBurden(
  systemicDrugs: readonly DrugEntry[],
  alreadyFlaggedPairKeys?: ReadonlySet<string>,
): { count: number; alert: ClinicalAlert | null } {
  const uniqueDrugs = uniqueDrugsById(systemicDrugs)
  const classified: Array<{ drug: DrugEntry; rule: SerotonergicClassRule }> = []

  for (const drug of uniqueDrugs) {
    const rule = resolveSerotonergicProfile(drug)
    if (rule) {
      classified.push({ drug, rule })
    }
  }

  const count = classified.length
  if (count < 2) {
    return { count, alert: null }
  }

  if (count === 2 && alreadyFlaggedPairKeys) {
    const pairKey = canonicalPairKey(classified[0].drug.id, classified[1].drug.id)
    if (alreadyFlaggedPairKeys.has(pairKey)) {
      return { count, alert: null }
    }
  }

  const hasMaoiHigh = classified.some((item) => item.rule.drugClass === 'maoi_high')
  const sriPrimaryCount = classified.filter((item) => item.rule.drugClass === 'sri_primary').length
  const majorPartnerCount = classified.filter(
    (item) => item.rule.drugClass === 'serotonergic_adjunct' && Boolean(item.rule.isMajorPartner),
  ).length

  const shouldAlert =
    hasMaoiHigh ||
    count >= 3 ||
    sriPrimaryCount >= 2 ||
    (sriPrimaryCount >= 1 && majorPartnerCount >= 1)

  if (!shouldAlert) {
    return { count, alert: null }
  }

  const severity = hasMaoiHigh || count >= 3 ? 'critical' : 'high'

  return {
    count,
    alert: {
      id: 'serotonergic-cumulative-burden',
      category: 'serotonergic_burden',
      severity,
      title: `Carga serotoninérgica acumulada (${count} agentes)`,
      involvedDrugIds: classified.map((item) => item.drug.id),
      clinicalRisk:
        'La combinación de múltiples fármacos serotoninérgicos (especialmente con IMAO/linezolid o >= 3 agentes) eleva el riesgo de toxicidad serotoninérgica (agitación, mioclonías, diaforesis, hipertermia).',
      recommendedAction:
        'Evitar la coadministración de IMAO con agentes serotoninérgicos, simplificar coadyuvantes prescindibles y monitorizar signos de síndrome serotoninérgico.',
      source: 'WHO ATC / Hunter Serotonin Toxicity Criteria',
    },
  }
}

/**
 * Resuelve la modalidad recomendada de retiro (descenso gradual vs retiro directo) por clase WHO ATC.
 */
export function resolveWithdrawalProfile(drug: DrugEntry): WithdrawalProfile {
  let best: (typeof WITHDRAWAL_TAPERING_PROFILES)[number] | null = null
  for (const code of drug.atcCodes) {
    const match = matchMostSpecificRuleForCode(code, WITHDRAWAL_TAPERING_PROFILES)
    if (!match) continue
    if (!best || match.atcPrefix.length > best.atcPrefix.length) {
      best = match
    }
  }

  if (!best) {
    return { mode: 'direct' }
  }

  return {
    mode: 'taper',
    taperingNote: best.taperingNote,
    monitoringNote: best.monitoringNote,
  }
}
