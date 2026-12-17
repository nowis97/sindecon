export type CypEnzyme = 'CYP3A4' | 'CYP2D6' | 'CYP2C19' | 'CYP2C9' | 'CYP1A2' | 'PGP'

export type CypRoleType =
  | 'strong_inhibitor'
  | 'moderate_inhibitor'
  | 'weak_inhibitor'
  | 'strong_inducer'
  | 'moderate_inducer'
  | 'sensitive_substrate'
  | 'substrate'

export interface CypRole {
  enzyme: CypEnzyme
  role: CypRoleType
}

export interface DrugIndication {
  conditionCode: string
  label: string
  firstLine?: boolean
}

export type KnowledgeSource = 'core' | 'cima' | 'openfda' | 'rxclass' | 'isp_cens' | 'external_pack'

export interface Provenance {
  source: KnowledgeSource
  fetchedAt?: string
  referenceUrl?: string
}

export interface DrugEntry {
  id: string
  inn: string
  atcCodes: string[]
  synonyms: string[]
  cypRoles: CypRole[]
  acbScore: 0 | 1 | 2 | 3
  qtRisk?: 'known' | 'possible'
  indications: DrugIndication[]
  monographText?: {
    indications?: string
    posology?: string
    contraindications?: string
    interactions?: string
  }
  coverage: {
    hasStructuredIndications: boolean
    hasCypProfile: boolean
  }
  provenance: Provenance
}

export interface CombinationProduct {
  id: string
  displayName: string
  synonyms: string[]
  componentDrugIds: string[]
  atcCode?: string
  provenance: Provenance
}

export type AlertSeverity = 'critical' | 'high' | 'moderate' | 'info'

export type RuleTarget = { drugId: string } | { atcPrefix: string }

export interface DrugPairRule {
  id: string
  targetA: RuleTarget
  targetB: RuleTarget
  severity: 'contraindicated' | 'major' | 'moderate' | 'minor'
  kind: 'ddi' | 'intentional_pk_boost'
  suppressGenericCyp?: boolean
  mechanism: string
  clinicalRisk: string
  recommendation: string
  source: string
}

export interface ConditionTrigger {
  conditionCodes?: string[]
  minAgeYears?: number
  minEgfr?: number
  maxEgfr?: number
  childPughIn?: Array<'A' | 'B' | 'C'>
  pregnant?: boolean
  breastfeeding?: boolean
  minQtcMs?: number
  requiresConcomitantTarget?: RuleTarget
}

export interface ConditionRiskRule {
  id: string
  framework: 'hiv_arv' | 'stopp_v3' | 'beers_2023' | 'renal_hepatic' | 'pregnancy_qt'
  target: RuleTarget
  excludeTarget?: RuleTarget
  when: ConditionTrigger
  severity: AlertSeverity
  title: string
  clinicalRisk: string
  recommendation: string
  source: string
}

export interface DoseCheckRule {
  id: string
  target: RuleTarget
  when?: ConditionTrigger
  maxSingleDoseMg?: number
  maxDailyDoseMg?: number
  suppressConditionRuleId?: string
  severity: AlertSeverity
  title: string
  clinicalRisk: string
  recommendation: string
  source: string
}

export interface StartRule {
  id: string
  conditionCode: string
  expectedAnyOf: RuleTarget[]
  excludeIfConditionPresent?: string[]
  excludeIfTargetPresent?: RuleTarget[]
  severity: 'moderate' | 'info'
  title: string
  rationale: string
  source: string
}

export interface AtcDuplicationGroup {
  id: string
  label: string
  atcPrefixes: string[]
}

export interface AtcDuplicationException {
  id: string
  atcPrefix: string
  requiredPatientCondition?: string
  allowedDrugIds?: string[]
  allowedSubgroupPairs?: Array<[string, string]>
  reason: string
}

export interface MultiDrugPatternRule {
  id: string
  requiredTargets: Array<{
    target: RuleTarget
    anyOfTargets?: RuleTarget[]
    excludeTarget?: RuleTarget
    minEffectiveAcb?: 1 | 2 | 3
    minCount?: number
  }>
  excludeIfConditionPresent?: string[]
  requireConditionPresent?: string[]
  category: 'condition_risk' | 'polypharmacy_criteria' | 'ddi'
  severity: AlertSeverity
  title: string
  clinicalRisk: string
  recommendedAction: string
  source: string
}

export interface KnowledgeCatalog {
  version: string
  drugs: DrugEntry[]
  combinations: CombinationProduct[]
  pairRules: DrugPairRule[]
  conditionRules: ConditionRiskRule[]
  doseRules?: DoseCheckRule[]
  startRules: StartRule[]
  multiDrugRules?: MultiDrugPatternRule[]
  duplicationGroups: AtcDuplicationGroup[]
  duplicationExceptions: AtcDuplicationException[]
}

export type MedicationRoute =
  | 'oral'
  | 'iv'
  | 'im'
  | 'sc'
  | 'sublingual'
  | 'transdermal'
  | 'inhaled'
  | 'nasal'
  | 'topical'
  | 'ophthalmic'
  | 'otic'
  | 'rectal'

export interface PatientMedicationInput {
  drugId: string
  sourceLabel?: string
  doseText?: string
  frequency?: string
  route?: MedicationRoute | string
  isPrn?: boolean
  linkedConditionCode?: string
}

export interface PatientContext {
  medications: PatientMedicationInput[]
  conditions: string[]
  clinicalFlags: {
    ageYears?: number
    eGfr?: number
    childPugh?: 'A' | 'B' | 'C'
    qtcMs?: number
    pregnant?: boolean
    breastfeeding?: boolean
  }
}

export type AlertCategory =
  | 'exact_duplication'
  | 'atc_duplication'
  | 'ddi'
  | 'cyp_pk'
  | 'condition_risk'
  | 'dose_ceiling'
  | 'anticholinergic_burden'
  | 'fall_risk_burden'
  | 'serotonergic_burden'
  | 'polypharmacy_criteria'
  | 'indication_gap'
  | 'omission_start'

export interface ClinicalAlert {
  id: string
  category: AlertCategory
  severity: AlertSeverity
  title: string
  involvedDrugIds: string[]
  mechanism?: string
  clinicalRisk: string
  recommendedAction: string
  source: string
}

export interface EvaluationReport {
  alerts: ClinicalAlert[]
  polypharmacySummary: {
    activeIngredientCount: number
    scheduledIngredientCount: number
    prnOnlyIngredientCount: number
    isPolypharmacy: boolean
    isHyperPolypharmacy: boolean
    acbTotalScore: number
    sedativeFallScore: number
    serotonergicCount: number
    duplicateAtcGroups: string[]
  }
  indicationAudit: {
    coveredDrugs: Array<{ drugId: string; matchedConditions: string[] }>
    drugsWithoutDocumentedIndication: Array<{
      drugId: string
      reason: 'no_matching_condition' | 'unmapped_indications'
    }>
    missingStartTherapies: Array<{
      ruleId: string
      conditionCode: string
      title: string
      rationale: string
    }>
  }
  coverageWarnings: Array<{ drugId: string; message: string }>
}

export type RawMedicationInput =
  | string
  | {
      query: string
      sourceLabel?: string
      doseText?: string
      frequency?: string
      route?: MedicationRoute | string
      isPrn?: boolean
      linkedConditionCode?: string
    }

export interface ResolvedMedicationItem {
  medication: PatientMedicationInput
  matchedBy: 'id' | 'inn' | 'synonym' | 'combination' | 'partial'
  rawQuery: string
}

export interface AmbiguousResolution {
  query: string
  candidateDrugIds: string[]
}

export interface ResolutionResult {
  resolved: ResolvedMedicationItem[]
  ambiguous: AmbiguousResolution[]
  unresolved: string[]
}

export interface HttpResponseLike {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

export type HttpFetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<HttpResponseLike>

export interface CatalogStore {
  load: () => Promise<DrugEntry[]>
  saveDrugEntry: (entry: DrugEntry) => Promise<void>
}

export type IngestStatus = 'ok' | 'partial' | 'not_found' | 'offline_or_error'

export interface IngestResult {
  status: IngestStatus
  drugEntry?: DrugEntry
  warnings: string[]
}
