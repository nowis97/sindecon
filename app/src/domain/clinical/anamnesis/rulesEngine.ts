import type { AnamnesisSectionDef, EncounterType } from '../types'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export type CanonicalClinicalCategory =
  | 'motivo'
  | 'anamnesis_proxima'
  | 'antecedentes'
  | 'farmacos_alergias'
  | 'embarazo_eg'
  | 'embarazo_formula'
  | 'embarazo_alarma'
  | 'contexto_habitos'
  | 'revision_sistemas'
  | 'adherencia_control'

export const CATEGORY_KEYWORDS: Record<CanonicalClinicalCategory, string[]> = {
  motivo: ['consulta por', 'viene por', 'acude por', 'motivo', 'control por'],
  anamnesis_proxima: [
    'hace ',
    'desde ayer',
    'desde hace',
    'comenzo',
    'empezo',
    'inicia',
    'inicio',
    'dolor',
    'fiebre',
    'disnea',
    'evolucion',
    'eva',
    'empeora',
    'alivia',
    'se acompana',
    'tos',
    'vomito',
    'diarrea',
    'cefalea',
  ],
  antecedentes: [
    'antecedente',
    'hta',
    'hipertens',
    'dm2',
    'diabetes',
    'dislipidem',
    'hipotiroid',
    'operad',
    'cirug',
    'hospitaliz',
    'familia',
    'padre',
    'madre',
    'hermano',
    'epoc',
    'asma',
    'erc',
  ],
  farmacos_alergias: [
    'toma ',
    'usa ',
    'recib',
    'alergi',
    'ram',
    'intoleranc',
    'suplement',
    'acido folico',
    'hierro',
    'calcio',
    'losartan',
    'metformina',
    'paracetamol',
    'enalapril',
    'insulina',
    'omeprazol',
    'ibuprofeno',
    'amoxicilina',
    'mg',
  ],
  embarazo_eg: ['fur', 'fpp', 'edad gestacional', 'semanas', 'eg ', 'ecograf'],
  embarazo_formula: ['formula obstetrica', 'gesta', 'parto', 'cesarea', 'aborto', 'g1p', 'g2p', 'g3p', 'g4p', 'g5p'],
  embarazo_alarma: [
    'metrorragia',
    'perdida de liquido',
    'movimientos fetales',
    'dinamica uterina',
    'contracc',
    'fosfeno',
    'epigastralg',
    'lcf',
  ],
  contexto_habitos: [
    'fuma',
    'tabaco',
    'alcohol',
    'droga',
    'viaje',
    'contacto',
    'trabajo',
    'vive ',
    'actividad fisica',
    'dieta',
    'sueno',
  ],
  revision_sistemas: [
    'niega',
    'sin otros',
    'interrogatorio',
    'revision por sistemas',
    'deposicion',
    'diuresis',
    'nicturia',
  ],
  adherencia_control: [
    'adherenc',
    'olvida dosis',
    'automonitoreo',
    'glicemia capilar',
    'mapa',
    'pa domiciliaria',
    'efectos adversos',
  ],
}

const SECTION_CATEGORY_MATCHERS: Record<CanonicalClinicalCategory, RegExp> = {
  motivo: /^(?!.*tamizaj).*(?:motivo|consulta|control)/,
  anamnesis_proxima: /proxima|evolucion|actual|sintoma/,
  antecedentes: /antecedent|morbido|quirurg|familia|complicac/,
  farmacos_alergias: /farmaco|medicam|alergi|suplement/,
  embarazo_eg: /edad_gestacional|motivo_eg|\beg\b|fur/,
  embarazo_formula: /formula|obstetric.*previa|historia_previa/,
  embarazo_alarma: /sintomas_obstetricos|alarma|obstetric/,
  contexto_habitos: /contexto|exposic|habito|frcv|psicosoc/,
  revision_sistemas: /revision|sistema|rps/,
  adherencia_control: /adherenc|automonitoreo|ram/,
}

const STOPWORDS = new Set([
  'para', 'como', 'con', 'sin', 'por', 'las', 'los', 'del', 'una', 'uno', 'que', 'mas', 'sus',
])

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchKeyword(normText: string, kw: string): boolean {
  const cleanKw = kw.trim()
  if (!cleanKw) return false
  if (/^g[1-5]p$/.test(cleanKw)) {
    return new RegExp(`\\b${escapeRegExp(cleanKw)}\\d*\\b`).test(normText)
  }
  if (cleanKw.length <= 3 || kw.endsWith(' ')) {
    return new RegExp(`\\b${escapeRegExp(cleanKw)}\\b`).test(normText)
  }
  return normText.includes(cleanKw)
}

function detectCategories(normText: string): Array<{ cat: CanonicalClinicalCategory; score: number }> {
  const results: Array<{ cat: CanonicalClinicalCategory; score: number }> = []
  for (const [cat, keywords] of Object.entries(CATEGORY_KEYWORDS) as Array<
    [CanonicalClinicalCategory, string[]]
  >) {
    let score = 0
    for (const kw of keywords) {
      if (matchKeyword(normText, kw)) {
        score += kw.trim().includes(' ') ? 2 : 1.5
      }
    }
    if (score > 0) results.push({ cat, score })
  }
  return results
}

const PREFERRED_CATEGORY_MATCHERS: Partial<Record<CanonicalClinicalCategory, RegExp>> = {
  motivo: /motivo/,
  anamnesis_proxima: /proxima|evolucion/,
  farmacos_alergias: /(?:^|[^a-z0-9])farmacos?(?:[^a-z0-9]|$)|medicam|alergi|suplement/,
  embarazo_alarma: /sintomas_obstetricos|alarma/,
  adherencia_control: /adherenc|automonitoreo/,
}

function mapCategoryToSections(
  cat: CanonicalClinicalCategory,
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
): AnamnesisSectionDef[] {
  if (
    (cat === 'embarazo_formula' || cat === 'embarazo_eg' || cat === 'embarazo_alarma') &&
    encounterType !== 'pregnancy'
  ) {
    return []
  }

  const re = SECTION_CATEGORY_MATCHERS[cat]
  const keyLabelMatches = sections.filter((s) => re.test(normalize(`${s.key} ${s.label}`)))
  const matches =
    keyLabelMatches.length > 0
      ? keyLabelMatches
      : sections.filter((s) => re.test(normalize(`${s.key} ${s.label} ${s.hint ?? ''}`)))
  if (matches.length === 0) return []

  const pref = PREFERRED_CATEGORY_MATCHERS[cat]
  if (pref) {
    const exact = matches.filter((s) => pref.test(normalize(`${s.key} ${s.label}`)))
    if (exact.length > 0) return exact
  }
  return matches
}

export function buildSectionCanonicalHints(section: AnamnesisSectionDef): string[] {
  const entries = Object.entries(SECTION_CATEGORY_MATCHERS) as Array<
    [CanonicalClinicalCategory, RegExp]
  >
  let targetNorm = normalize(`${section.key} ${section.label}`)
  let matched = entries.filter(([, re]) => re.test(targetNorm)).map(([cat]) => cat)
  if (matched.length === 0 && section.hint) {
    targetNorm = normalize(`${section.key} ${section.label} ${section.hint}`)
    matched = entries.filter(([, re]) => re.test(targetNorm)).map(([cat]) => cat)
  }
  if (matched.length === 0) return []

  const specific = matched.filter((cat) => {
    const pref = PREFERRED_CATEGORY_MATCHERS[cat]
    return !pref || pref.test(targetNorm)
  })
  const selected = specific.length > 0 ? specific : matched
  const lists = selected.map((cat) => CATEGORY_KEYWORDS[cat].map((k) => k.trim()))
  const maxLen = Math.max(...lists.map((l) => l.length))
  const hints: string[] = []
  for (let i = 0; i < maxLen; i++) {
    for (const list of lists) {
      if (i < list.length) hints.push(list[i])
    }
  }
  return Array.from(new Set(hints))
}

function labelOverlapScore(normText: string, section: AnamnesisSectionDef): number {
  const words = normalize(`${section.label} ${section.hint ?? ''}`)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w))
  let score = 0
  for (const w of new Set(words)) {
    if (normText.includes(w)) score += 1
  }
  return score
}

export function orderAnamnesisWithRules(
  segments: readonly string[],
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
): AnamnesisOrderingResult {
  const output: AnamnesisSegment[] = []

  for (let i = 0; i < segments.length; i++) {
    const text = segments[i].trim()
    if (!text) continue
    const normText = normalize(text)
    const scores = new Map<string, number>()

    // 1. Señal por categorías canónicas
    const cats = detectCategories(normText)
    for (const { cat, score } of cats) {
      const targets = mapCategoryToSections(cat, sections, encounterType)
      if (targets.length === 0) continue
      const bonus = targets.length === 1 ? 0.5 : 0
      for (const sec of targets) {
        scores.set(sec.key, (scores.get(sec.key) ?? 0) + score + bonus)
      }
    }

    // 2. Prioridad a negaciones explícitas ("niega ...") hacia RPS si existe
    if (/^niega\b|\bsin otros\b/.test(normText)) {
      const rps = sections.find((s) => /revision|sistema|rps/.test(normalize(`${s.key} ${s.label}`)))
      if (rps) scores.set(rps.key, (scores.get(rps.key) ?? 0) + 4)
    }

    // 3. Prioridad a fórmula obstétrica / EG en embarazo
    if (encounterType === 'pregnancy') {
      if (/\bg\d+p\d+|cesarea|parto|aborto/.test(normText)) {
        const fo = sections.find((s) => /formula|previa/.test(normalize(`${s.key} ${s.label}`)))
        if (fo) scores.set(fo.key, (scores.get(fo.key) ?? 0) + 3)
      }
      if (/\bfur\b|\bfpp\b|\beg\b|\d+\s*semanas/.test(normText)) {
        const eg = sections.find((s) => /_eg|edad gestacional|motivo.*eg/.test(normalize(`${s.key} ${s.label}`)))
        if (eg) scores.set(eg.key, (scores.get(eg.key) ?? 0) + 3)
      }
    }

    // 4. Solapamiento directo con palabras del label/hint (soporta secciones personalizadas)
    for (const sec of sections) {
      const overlap = labelOverlapScore(normText, sec)
      if (overlap > 0) {
        scores.set(sec.key, (scores.get(sec.key) ?? 0) + overlap)
      }
    }

    // Determinar ganador único
    const ranked = Array.from(scores.entries()).sort((a, b) => b[1] - a[1])
    if (ranked.length === 0 || ranked[0][1] <= 0) {
      output.push({ id: `seg-${i}`, text, sectionKey: null, confidence: 0, source: 'rules' })
      continue
    }
    const [topKey, topScore] = ranked[0]
    const secondScore = ranked[1]?.[1] ?? 0
    if (ranked.length > 1 && Math.abs(topScore - secondScore) < 0.01) {
      output.push({ id: `seg-${i}`, text, sectionKey: null, confidence: 0, source: 'rules' })
      continue
    }
    const confidence = Math.min(0.95, 0.45 + topScore * 0.1)
    output.push({ id: `seg-${i}`, text, sectionKey: topKey, confidence, source: 'rules' })
  }

  return { engine: 'rules', segments: output, warnings: [] }
}
