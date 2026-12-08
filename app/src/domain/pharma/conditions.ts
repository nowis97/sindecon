export interface PharmaConditionOption {
  code: string
  label: string
}

/**
 * Chips de condiciones frecuentes para la UI. Todos los códigos existen en el
 * Core Pack (indications, startRules o excludeIfConditionPresent).
 */
export const PHARMA_CONDITION_OPTIONS: readonly PharmaConditionOption[] = [
  { code: 'hiv', label: 'VIH / TARV' },
  { code: 't2dm', label: 'Diabetes mellitus tipo 2' },
  { code: 'ckd', label: 'Enfermedad renal crónica' },
  { code: 'ckd_stage5', label: 'ERC estadio 5' },
  { code: 'dyslipidemia', label: 'Dislipidemia' },
  { code: 'htn', label: 'Hipertensión arterial' },
  { code: 'hf', label: 'Insuficiencia cardíaca' },
  { code: 'angina', label: 'Angina estable' },
  { code: 'acs', label: 'Síndrome coronario agudo' },
  { code: 'atrial_fibrillation', label: 'Fibrilación auricular / anticoagulación' },
  { code: 'cvd_prevention', label: 'Prevención cardiovascular' },
  { code: 'hypothyroidism', label: 'Hipotiroidismo' },
  { code: 'tb_active', label: 'Tuberculosis activa' },
  { code: 'hbv', label: 'Hepatitis B crónica' },
  { code: 'epilepsy', label: 'Epilepsia' },
  { code: 'depression', label: 'Depresión' },
  { code: 'anxiety', label: 'Ansiedad / insomnio' },
  { code: 'psychosis', label: 'Psicosis / agitación' },
  { code: 'dementia', label: 'Demencia' },
  { code: 'neuropathic_pain', label: 'Dolor neuropático' },
  { code: 'pain', label: 'Dolor agudo / inflamación' },
  { code: 'allergy', label: 'Alergia / rinitis' },
  { code: 'asthma', label: 'Asma bronquial' },
  { code: 'gerd', label: 'Reflujo gastroesofágico' },
  { code: 'peptic_ulcer', label: 'Úlcera péptica' },
  { code: 'mycosis', label: 'Micosis / candidiasis' },
  { code: 'uti', label: 'Infección urinaria' },
  { code: 'respiratory_infection', label: 'Infección respiratoria' },
  { code: 'sedation', label: 'Sedación / estatus convulsivo' },
]
