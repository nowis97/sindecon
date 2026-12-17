export type {
  AlertCategory,
  AlertSeverity,
  AmbiguousResolution,
  AtcDuplicationException,
  AtcDuplicationGroup,
  CatalogStore,
  ClinicalAlert,
  CombinationProduct,
  ConditionRiskRule,
  ConditionTrigger,
  CypEnzyme,
  CypRole,
  CypRoleType,
  DoseCheckRule,
  DrugEntry,
  DrugIndication,
  DrugPairRule,
  EvaluationReport,
  HttpFetcher,
  HttpResponseLike,
  IngestResult,
  IngestStatus,
  KnowledgeCatalog,
  KnowledgeSource,
  MedicationRoute,
  MultiDrugPatternRule,
  PatientContext,
  PatientMedicationInput,
  Provenance,
  RawMedicationInput,
  ResolutionResult,
  ResolvedMedicationItem,
  RuleTarget,
  StartRule,
} from './types'

export {
  createCatalogIndex,
  matchesRuleTarget,
  mergeCatalogWithIngested,
  normalizePharmaText,
  stripTrailingDosageText,
  type CatalogIndex,
} from './catalog'

export {
  MEDICATION_ROUTE_OPTIONS,
  formatDoseAmountMg,
  formatMedicationAnnotation,
  getRouteShortLabel,
  isNonSystemicRoute,
  parseMedicationDosage,
  parseMedicationLineMetadata,
  type MedicationRouteOption,
  type ParsedDosage,
  type ParsedMedicationLineMetadata,
} from './dosage'

export { resolveMedications } from './resolver'
export { evaluatePatientRegimen } from './engine'
export { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
export { loadExtendedPharmaDrugs } from './extendedLoader'
export {
  createInMemoryCatalogStore,
  createOnlineIngestor,
  parseIspChileCsv,
  type OnlineIngestor,
  type OnlineIngestorOptions,
} from './ingestor'

export {
  classifyDrugCoverage,
  describeUncoveredRules,
  summarizeDeprescribing,
  type DeprescribingSummary,
  type DrugCoverageTier,
  type MissingFlag,
  type UncoveredRule,
} from './coverage'

export {
  evaluateSedativeFallBurden,
  evaluateSerotonergicBurden,
  resolveEffectiveAcbScore,
  resolveSedativeFallWeight,
  resolveWithdrawalProfile,
  type EffectiveAcbResult,
  type WithdrawalProfile,
} from './polypharmacy'

export {
  formatDeprescribingPlan,
  rankDeprescribingCandidates,
  simulateDeprescribingImpact,
  type DeprescribingCandidate,
  type DeprescribingSimulation,
} from './deprescribing'

export {
  PHARMA_CONDITION_OPTIONS,
  type PharmaConditionOption,
} from './conditions'

export {
  suggestMedications,
  suggestClosestMedications,
  splitPastedMedicationText,
  resolvePastedText,
  parseOptionalNumber,
  buildPatientContext,
  formatClinicalSummary,
} from './input'
export type {
  PatientContextParts,
  PharmaSuggestion,
  PharmaSuggestionTier,
  PharmaTriState,
} from './input'
