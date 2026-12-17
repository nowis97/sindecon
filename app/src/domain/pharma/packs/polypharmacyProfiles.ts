export interface AtcAcbRule {
  atcPrefix: string
  excludePrefixes?: readonly string[]
  score: 1 | 2 | 3
}

export interface SedativeFallWeightRule {
  atcPrefix: string
  excludePrefixes?: readonly string[]
  weight: 1 | 2
}

export type SerotonergicClass = 'maoi_high' | 'sri_primary' | 'serotonergic_adjunct'

export interface SerotonergicClassRule {
  atcPrefix: string
  drugClass: SerotonergicClass
  isMajorPartner?: boolean
}

export interface WithdrawalTaperingProfile {
  atcPrefix: string
  excludePrefixes?: readonly string[]
  taperingNote: string
  monitoringNote: string
}

/**
 * Reglas declarativas de puntuación ACB (Anticholinergic Cognitive Burden) por prefijo WHO ATC.
 * Permite extender la estimación ACB a fármacos del catálogo extendido sin duplicar metadatos.
 */
export const ATC_ACB_RULES: readonly AtcAcbRule[] = [
  // ACB 3
  { atcPrefix: 'G04BD', excludePrefixes: ['G04BD12', 'G04BD15'], score: 3 },
  { atcPrefix: 'N05AA', score: 3 },
  { atcPrefix: 'N05BB', score: 3 },
  { atcPrefix: 'N06AA', score: 3 },
  { atcPrefix: 'R06AA', score: 3 },
  { atcPrefix: 'R06AB', score: 3 },
  { atcPrefix: 'R06AX02', score: 3 },
  { atcPrefix: 'A03BA', score: 3 },
  { atcPrefix: 'N04AA', score: 3 },
  { atcPrefix: 'N04AB', score: 3 },
  { atcPrefix: 'N04AC', score: 3 },
  { atcPrefix: 'M03BA', score: 3 },
  { atcPrefix: 'M03BB', score: 3 },
  { atcPrefix: 'M03BC', score: 3 },
  // ACB 2
  { atcPrefix: 'M03BX08', score: 2 },
  { atcPrefix: 'N03AF01', score: 2 },
  { atcPrefix: 'N05AH02', score: 2 },
  { atcPrefix: 'N05AH03', score: 2 },
  { atcPrefix: 'A03AA04', score: 2 },
  { atcPrefix: 'A03AB', score: 2 },
  // ACB 1
  { atcPrefix: 'N05BA', score: 1 },
  { atcPrefix: 'N02A', score: 1 },
  { atcPrefix: 'N05AL01', score: 1 },
  { atcPrefix: 'N05AX08', score: 1 },
  { atcPrefix: 'C03CA01', score: 1 },
  { atcPrefix: 'C01AA05', score: 1 },
  { atcPrefix: 'A07DA03', score: 1 },
  { atcPrefix: 'R06AE07', score: 1 },
  { atcPrefix: 'R06AX13', score: 1 },
  { atcPrefix: 'H02AB', score: 1 },
]

/**
 * Pesos FRIDs (Fall-Risk-Increasing Drugs) y carga sedante por prefijo WHO ATC.
 */
export const SEDATIVE_FALL_WEIGHT_RULES: readonly SedativeFallWeightRule[] = [
  // Peso 2 (alto riesgo FRID)
  { atcPrefix: 'N05BA', weight: 2 },
  { atcPrefix: 'N05CD', weight: 2 },
  { atcPrefix: 'N05CF', weight: 2 },
  { atcPrefix: 'N06AA', weight: 2 },
  { atcPrefix: 'N05A', excludePrefixes: ['N05AN'], weight: 2 },
  { atcPrefix: 'M03B', weight: 2 },
  { atcPrefix: 'R06AA', weight: 2 },
  { atcPrefix: 'R06AB', weight: 2 },
  { atcPrefix: 'N05BB', weight: 2 },
  // Peso 1 (riesgo moderado FRID)
  { atcPrefix: 'N02A', weight: 1 },
  { atcPrefix: 'N06AB', weight: 1 },
  { atcPrefix: 'N06AX', weight: 1 },
  { atcPrefix: 'N02BF', weight: 1 },
  { atcPrefix: 'N03AX12', weight: 1 },
  { atcPrefix: 'N03AX16', weight: 1 },
  { atcPrefix: 'N03AA', weight: 1 },
  { atcPrefix: 'N03AE', weight: 1 },
]

/**
 * Clasificación declarativa de fármacos con actividad serotoninérgica por prefijo WHO ATC.
 */
export const SEROTONERGIC_CLASS_RULES: readonly SerotonergicClassRule[] = [
  // IMAO / inhibidores MAO de alto riesgo
  { atcPrefix: 'N06AF', drugClass: 'maoi_high' },
  { atcPrefix: 'N06AG', drugClass: 'maoi_high' },
  { atcPrefix: 'J01XX08', drugClass: 'maoi_high' },
  { atcPrefix: 'V03AB17', drugClass: 'maoi_high' },
  // Inhibidores primarios de recaptación de serotonina
  { atcPrefix: 'N06AB', drugClass: 'sri_primary' },
  { atcPrefix: 'N06AX16', drugClass: 'sri_primary' },
  { atcPrefix: 'N06AX21', drugClass: 'sri_primary' },
  { atcPrefix: 'N06AX23', drugClass: 'sri_primary' },
  { atcPrefix: 'N06AA04', drugClass: 'sri_primary' },
  { atcPrefix: 'N06AA09', drugClass: 'sri_primary' },
  // Coadyuvantes serotoninérgicos
  { atcPrefix: 'N02AX02', drugClass: 'serotonergic_adjunct', isMajorPartner: true },
  { atcPrefix: 'N02AB03', drugClass: 'serotonergic_adjunct', isMajorPartner: true },
  { atcPrefix: 'N02CC', drugClass: 'serotonergic_adjunct' },
  { atcPrefix: 'N06AX05', drugClass: 'serotonergic_adjunct' },
  { atcPrefix: 'N06AX11', drugClass: 'serotonergic_adjunct' },
  { atcPrefix: 'N05AN01', drugClass: 'serotonergic_adjunct', isMajorPartner: true },
  { atcPrefix: 'A04AA', drugClass: 'serotonergic_adjunct' },
  { atcPrefix: 'N06AX26', drugClass: 'serotonergic_adjunct' },
]

/**
 * Perfiles de descenso gradual (tapering) para clases farmacológicas con riesgo de rebote o abstinencia.
 */
export const WITHDRAWAL_TAPERING_PROFILES: readonly WithdrawalTaperingProfile[] = [
  {
    atcPrefix: 'N05BA',
    taperingNote:
      'Descenso gradual: reducir dosis en 25 % cada 1–2 semanas (ralentizar en el último 25 %).',
    monitoringNote: 'Vigilar ansiedad de rebote, insomnio, temblor o agitación.',
  },
  {
    atcPrefix: 'N05CD',
    taperingNote:
      'Descenso gradual: reducir dosis en 25 % cada 1–2 semanas antes de suspender.',
    monitoringNote: 'Vigilar insomnio de rebote y síntomas de abstinencia.',
  },
  {
    atcPrefix: 'N03AE',
    taperingNote:
      'Descenso gradual: reducir dosis en 25 % cada 1–2 semanas (ralentizar en el último 25 %).',
    monitoringNote: 'Vigilar ansiedad de rebote, insomnio, temblor o riesgo de crisis.',
  },
  {
    atcPrefix: 'N05CF',
    taperingNote:
      'Descenso gradual: reducir 25–50 % por semana durante 2–4 semanas tras uso crónico.',
    monitoringNote: 'Vigilar insomnio de rebote y ansiedad transitoria.',
  },
  {
    atcPrefix: 'N06AB',
    taperingNote:
      'Descenso gradual en 2–4 semanas con reducciones escalonadas (evitar suspensión brusca).',
    monitoringNote: 'Vigilar mareos, parestesias, irritabilidad o recaída anímica.',
  },
  {
    atcPrefix: 'N06AX',
    taperingNote:
      'Descenso gradual lento durante 2–4 semanas o más (especialmente venlafaxina/duloxetina).',
    monitoringNote: 'Vigilar síntomas de discontinuación serotoninérgica y recaída.',
  },
  {
    atcPrefix: 'N06AA',
    taperingNote:
      'Descenso gradual durante 2–4 semanas para evitar rebote colinérgico y trastornos del sueño.',
    monitoringNote: 'Vigilar náuseas, sudoración, insomnio y síntomas anímicos.',
  },
  {
    atcPrefix: 'H02AB',
    taperingNote:
      'Descenso gradual progresivo si el tratamiento supera 2–3 semanas o dosis suprafisiológicas.',
    monitoringNote: 'Vigilar astenia, hipotensión o signos de insuficiencia suprarrenal.',
  },
  {
    atcPrefix: 'A02BC',
    taperingNote:
      'Descenso gradual a mitad de dosis o días alternos durante 2–4 semanas (antiácido/H2 de rescate si precisa).',
    monitoringNote: 'Vigilar pirosis o dispepsia por hipersecreción ácida de rebote.',
  },
  {
    atcPrefix: 'C07A',
    taperingNote:
      'Descenso gradual durante 1–2 semanas antes de retirar completamente.',
    monitoringNote: 'Vigilar taquicardia de rebote, hipertensión o angina.',
  },
  {
    atcPrefix: 'N02A',
    taperingNote:
      'Descenso gradual de 10–25 % cada 1–4 semanas según duración del uso crónico.',
    monitoringNote: 'Vigilar dolor de rebote, sudoración, inquietud o síndrome de abstinencia.',
  },
  {
    atcPrefix: 'N02BF',
    taperingNote:
      'Descenso gradual durante al menos 1–2 semanas tras uso mantenido.',
    monitoringNote: 'Vigilar ansiedad, insomnio, diaforesis, dolor neuropático de rebote o crisis.',
  },
  {
    atcPrefix: 'N03AX12',
    taperingNote:
      'Descenso gradual durante al menos 1–2 semanas tras uso mantenido.',
    monitoringNote: 'Vigilar ansiedad, diaforesis, dolor neuropático de rebote o crisis.',
  },
  {
    atcPrefix: 'N03AX16',
    taperingNote:
      'Descenso gradual durante al menos 1–2 semanas tras uso mantenido.',
    monitoringNote: 'Vigilar ansiedad, insomnio, sudoración o rebote sintomático.',
  },
  {
    atcPrefix: 'N05A',
    excludePrefixes: ['N05AN'],
    taperingNote:
      'Descenso gradual en semanas según respuesta clínica para evitar recaída o discinesia de retirada.',
    monitoringNote: 'Vigilar agitación, insomnio o reaparición de síntomas psicóticos.',
  },
]
