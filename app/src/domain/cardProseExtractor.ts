/**
 * Extracción estadística (TF-IDF + saliencia clínica), Reverse QG por patrones
 * sintácticos y generación de tarjetas Cloze `{{c1::...}}` en TypeScript puro.
 */

export interface ProseCandidateInput {
  articleTitle: string
  h2Section: string
  sectionTitle: string
  rawSentence: string
  prevPlainSentence?: string
}

export interface ProseExtractedCard {
  front: string
  back: string
  h2Section: string
  sectionTitle: string
  score: number
  vector: Map<string, number>
}

const STOPWORDS_ES = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al',
  'a', 'en', 'con', 'por', 'para', 'sin', 'sobre', 'entre', 'hacia', 'desde',
  'y', 'o', 'u', 'e', 'que', 'se', 'su', 'sus', 'es', 'son', 'fue', 'ser',
  'puede', 'pueden', 'debe', 'deben', 'cuando', 'como', 'mas', 'más', 'pero',
  'no', 'si', 'sí', 'ya', 'este', 'esta', 'estos', 'estas', 'ese', 'esa',
  'lo', 'le', 'les', 'muy', 'también', 'tambien', 'además', 'ademas',
  'otro', 'otra', 'otros', 'otras', 'todo', 'toda', 'todos', 'todas',
  'existen', 'existe', 'encuentran', 'asociado', 'mediante', 'ante', 'cual',
  'cuales', 'donde', 'quien', 'quienes', 'cada', 'solo', 'sólo', 'manera',
  'forma', 'pacientes', 'paciente', 'caso', 'casos', 'generalmente',
])

const TOKEN_SYNONYMS: Record<string, string> = {
  vo: 'oral',
  im: 'intramuscular',
  iv: 'intravenosa',
  ev: 'intravenosa',
  mcg: 'ug',
}

const ANAPHORA_RE =
  /^(Sin embargo|No obstante|Por lo tanto|Por ello|En estos casos|En estos pacientes|Una excepci[oó]n|No debe asumirse|Siempre que|Si excepcionalmente)\b/i

const CLINICAL_CUES: Array<{ weight: number; pattern: RegExp }> = [
  {
    weight: 0.35,
    pattern:
      /\b(evitar(?:se)?|no debe|incorrecto|nunca|contraindic\w*|riesgo de|empeorar|agravar|prolongaci[oó]n del qtc?|depresi[oó]n cardiorrespiratoria)\b/i,
  },
  {
    weight: 0.32,
    pattern:
      /\b(excepto|excepci[oó]n|sin embargo|no detecta|no constituye|no debe asumirse|no debe solicitarse)\b/i,
  },
  {
    weight: 0.3,
    pattern:
      /\b(primera (?:l[ií]nea|intervenci[oó]n)|de elecci[oó]n|tratamiento (?:principal|fundamental)|siempre debe|prioridad inicial|obliga a sospechar|alto [ií]ndice de sospecha)\b/i,
  },
  {
    weight: 0.22,
    pattern:
      /\b(\d+(?:[–-]\d+)?\s*(?:mg|mcg|g|ml|min(?:utos)?)|v[ií]a (?:oral|intramuscular|intravenosa|parenteral)|qtc?|cyp450)\b/i,
  },
]

const ENTITY_FALLBACK_PATTERNS: RegExp[] = [
  /\b\d+(?:[–-]\d+)?\s*(?:mg|mcg|g|ml|min(?:utos)?)\b/i,
  /\b(?:prolongaci[oó]n del qtc?|depresi[oó]n cardiorrespiratoria|encefalopat[ií]a hep[aá]tica|glucuronidaci[oó]n hep[aá]tica|abstinencia de [a-záéíóúüñ ]+)\b/i,
  /\b(?:haloperidol intravenoso|olanzapina intramuscular|benzodiacepinas parenterales|metabolitos de coca[ií]na)\b/i,
]

export function stripMarkdownBold(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1')
}

export function tokenizeClinicalText(text: string): string[] {
  const plain = stripMarkdownBold(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
  const rawTokens = plain.match(/[a-z0-9]+/g) || []
  const tokens: string[] = []
  for (const raw of rawTokens) {
    const mapped = TOKEN_SYNONYMS[raw] || raw
    if (mapped.length < 2) continue
    if (STOPWORDS_ES.has(mapped)) continue
    tokens.push(mapped)
  }
  return tokens
}

export function buildIdfTable(tokenLists: string[][]): Map<string, number> {
  const n = tokenLists.length
  const df = new Map<string, number>()
  for (const list of tokenLists) {
    for (const tok of new Set(list)) {
      df.set(tok, (df.get(tok) || 0) + 1)
    }
  }
  const idf = new Map<string, number>()
  for (const [tok, count] of df) {
    idf.set(tok, Math.log((n + 1) / (count + 1)) + 1)
  }
  return idf
}

export function vectorizeTfIdf(tokens: string[], idf: Map<string, number>): Map<string, number> {
  const tf = new Map<string, number>()
  for (const t of tokens) {
    tf.set(t, (tf.get(t) || 0) + 1)
  }
  const vec = new Map<string, number>()
  let normSq = 0
  for (const [tok, count] of tf) {
    const weight = (1 + Math.log(count)) * (idf.get(tok) || 1)
    vec.set(tok, weight)
    normSq += weight * weight
  }
  const norm = Math.sqrt(normSq) || 1
  for (const [tok, val] of vec) {
    vec.set(tok, val / norm)
  }
  return vec
}

export function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size > b.size) return cosineSimilarity(b, a)
  let dot = 0
  for (const [k, v] of a) {
    const bv = b.get(k)
    if (bv !== undefined) dot += v * bv
  }
  return dot
}

/**
 * Divide un párrafo plano en oraciones respetando abreviaturas comunes.
 */
export function splitParagraphSentences(rawParagraph: string): string[] {
  const normalized = rawParagraph.replace(/\s+/g, ' ').trim()
  if (!normalized) return []
  return normalized
    .split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿*])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 30)
}

function stripLeadingArticle(phrase: string): string {
  return phrase.replace(/^(?:el|la|los|las|un|una)\s+/i, '').trim()
}

function capitalizeFirst(text: string): string {
  if (!text) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}

interface ReverseQgContext {
  articleTitle: string
  sectionTitle: string
  cleanSentence: string
}

const REVERSE_QG_RULES: Array<{
  pattern: RegExp
  build: (m: RegExpMatchArray, ctx: ReverseQgContext) => { front: string; back: string }
}> = [
  {
    pattern: /^(?:la\s+combinaci[oó]n\s+de\s+)(.+?)\s+obliga\s+a\s+sospechar\s+([^.]+)\.?$/i,
    build: (m) => ({
      front: `¿Qué combinación clínica obliga a sospechar **${m[2].trim()}**?`,
      back: `${capitalizeFirst(m[1].trim())}.`,
    }),
  },
  {
    pattern:
      /^(.+?)\s+(?:generalmente\s+)?deben\s+evitarse\s+en\s+([^,]+?)\s+porque\s+(.+?),\s*excepto\s+cuando\s+(.+)\.?$/i,
    build: (m) => ({
      front: `¿Por qué deben evitarse **${stripLeadingArticle(m[1]).toLowerCase()}** en **${m[2].trim()}**, y cuál es la excepción?`,
      back: `Motivo: ${m[3].trim()}.\nExcepción: cuando ${m[4].trim().replace(/\.$/, '')}.`,
    }),
  },
  {
    pattern:
      /^(?:[^.]*,\s*)?debe\s+evitarse\s+(.+?)(?:,\s*debido\s+al?\s+riesgo\s+de\s+|\s+porque\s+)(.+)\.?$/i,
    build: (m, ctx) => {
      const avoidTarget = m[1].trim()
      const risk = m[2].trim().replace(/\.$/, '')
      const comboTarget = avoidTarget.match(
        /^(?:la\s+)?(?:administraci[oó]n\s+simult[aá]nea|combinaci[oó]n|uso\s+conjunto)\s+de\s+(.+?)\s+(?:y|con)\s+.+$/i,
      )
      if (comboTarget) {
        return {
          front: `En ${ctx.articleTitle}, ¿qué combinación con **${comboTarget[1].trim()}** debe evitarse y por qué riesgo?`,
          back: `Evitar ${avoidTarget} — Riesgo: ${risk}.`,
        }
      }
      return {
        front: `En ${ctx.articleTitle}, ¿por qué debe evitarse **${avoidTarget}**?`,
        back: `Riesgo / Motivo: ${risk}.`,
      }
    },
  },
  {
    pattern: /^(?:el|la)\s+(.+?)\s+no\s+constituye\s+(.+?)\s+y\s+puede\s+asociarse\s+a\s+(.+)\.?$/i,
    build: (m, ctx) => ({
      front: `¿Por qué **${m[1].trim()}** no constituye una vía rutinaria en ${ctx.articleTitle}?`,
      back: `Puede asociarse a ${m[3].trim().replace(/\.$/, '')}.`,
    }),
  },
  {
    pattern: /^(?:una?|el|la)\s+(.+?)\s+no\s+detecta\s+(.+)\.?$/i,
    build: (m, ctx) => ({
      front: `¿Sirve **${m[1].trim()}** para detectar ${m[2].trim().replace(/\.$/, '')}?`,
      back: `No. ${ctx.cleanSentence}`,
    }),
  },
  {
    pattern: /^(?:el|la)\s+(.+?)\s+se\s+metaboliza\s+mediante\s+(.+)\.?$/i,
    build: (m) => ({
      front: `¿Cómo se metaboliza y elimina **${m[1].trim()}**?`,
      back: `Mediante ${m[2].trim().replace(/\.$/, '')}.`,
    }),
  },
  {
    pattern:
      /^una\s+excepci[oó]n\s+importante\s+es\s+(?:el\s+tratamiento\s+de\s+)?(.+?),\s*donde\s+(.+)\.?$/i,
    build: (m, ctx) => ({
      front: `Respecto a **${ctx.sectionTitle}**, ¿qué excepción clínica existe en **${m[1].trim()}**?`,
      back: `${capitalizeFirst(m[2].trim().replace(/\.$/, ''))}.`,
    }),
  },
]

/**
 * Aplica patrones Reverse QG de alta precisión gramatical en español clínico.
 */
export function tryReverseQg(
  plainSentence: string,
  articleTitle: string,
  sectionTitle: string,
): { front: string; back: string } | null {
  const cleanSentence = plainSentence.trim()
  const ctx: ReverseQgContext = { articleTitle, sectionTitle, cleanSentence }
  for (const rule of REVERSE_QG_RULES) {
    const m = cleanSentence.match(rule.pattern)
    if (m) return rule.build(m, ctx)
  }
  return null
}

/**
 * Construye una tarjeta Cloze `{{c1::...}}` usando el énfasis en negrita más informativo
 * o una entidad/dosis clínica relevante cuando el texto viene plano.
 */
export function tryBuildClozeCard(
  rawSentence: string,
  prevPlainSentence: string | undefined,
  sectionTitle: string,
): { front: string; back: string } | null {
  const plain = stripMarkdownBold(rawSentence).trim()
  const needsContext = Boolean(
    prevPlainSentence &&
      !ANAPHORA_RE.test(prevPlainSentence) &&
      (ANAPHORA_RE.test(plain) || /\b(estos pacientes|estos casos|este contexto)\b/i.test(plain)),
  )

  const boldMatches = [...rawSentence.matchAll(/\*\*([^*]{4,85})\*\*/g)]
  let clozeSentence: string | null = null
  let hiddenAnswer = ''

  if (boldMatches.length > 0) {
    const target = boldMatches[boldMatches.length - 1]
    const rawSpan = target[1].replace(/[.,:;]+$/, '').trim()
    if (rawSpan.length >= 4) {
      const start = target.index ?? 0
      const end = start + target[0].length
      const prefix = stripMarkdownBold(rawSentence.slice(0, start))
      const suffix = stripMarkdownBold(rawSentence.slice(end))
      const trailingPunct = target[1].slice(rawSpan.length)
      clozeSentence = `${prefix}{{c1::${rawSpan}}}${trailingPunct}${suffix}`
      hiddenAnswer = rawSpan
    }
  }

  if (!clozeSentence) {
    for (const pat of ENTITY_FALLBACK_PATTERNS) {
      const m = plain.match(pat)
      if (m && m.index !== undefined) {
        const span = m[0].trim()
        clozeSentence = `${plain.slice(0, m.index)}{{c1::${span}}}${plain.slice(m.index + m[0].length)}`
        hiddenAnswer = span
        break
      }
    }
  }

  if (!clozeSentence || !hiddenAnswer) return null

  const contextLead = needsContext && prevPlainSentence ? `${prevPlainSentence.trim()} ` : ''
  return {
    front: `${contextLead}${clozeSentence}`.trim(),
    back: `**${hiddenAnswer}**\n\n*${sectionTitle}:* ${contextLead}${plain}`,
  }
}

export function scoreSentenceSalience(rawSentence: string, centrality: number): number {
  const plain = stripMarkdownBold(rawSentence)
  let score = 0.25 * centrality

  if (rawSentence.includes('**')) {
    score += 0.16
  }
  for (const cue of CLINICAL_CUES) {
    if (cue.pattern.test(plain)) {
      score += cue.weight
    }
  }
  const words = plain.split(/\s+/).filter(Boolean).length
  if (words >= 8 && words <= 38) {
    score += 0.12
  } else if (words < 7 || words > 48) {
    score -= 0.2
  }
  return score
}

function weightedContainment(
  candidateTokens: Set<string>,
  referenceTokens: string[],
  idf: Map<string, number>,
): number {
  if (referenceTokens.length === 0) return 0
  let totalWeight = 0
  let matchedWeight = 0
  for (const tok of new Set(referenceTokens)) {
    const w = idf.get(tok) || 1
    totalWeight += w
    if (candidateTokens.has(tok)) matchedWeight += w
  }
  return totalWeight > 0 ? matchedWeight / totalWeight : 0
}

/**
 * Extrae tarjetas de alto rendimiento desde prosa clínica usando TF-IDF + saliencia +
 * Reverse QG + Cloze, deduplicando contra tarjetas estructurales previas (tablas, listas, callouts).
 */
export function extractProseCardsStatistical(
  proseInputs: ProseCandidateInput[],
  existingCardTexts: string[],
  maxCards: number,
): ProseExtractedCard[] {
  if (proseInputs.length === 0 || maxCards <= 0) return []

  const proseTokens = proseInputs.map((p) => tokenizeClinicalText(p.rawSentence))
  const existingTokens = existingCardTexts.map((t) => tokenizeClinicalText(t))
  const idf = buildIdfTable([...proseTokens, ...existingTokens])

  const proseVecs = proseTokens.map((t) => vectorizeTfIdf(t, idf))
  const existingVecs = existingTokens.map((t) => vectorizeTfIdf(t, idf))
  const proseTokenSets = proseTokens.map((t) => new Set(t))

  // Centralidad intra-documento (similitud media de cada oración con las demás)
  const centralities = proseVecs.map((vec, i) => {
    if (proseVecs.length <= 1) return 1
    let sum = 0
    for (let j = 0; j < proseVecs.length; j++) {
      if (i !== j) sum += cosineSimilarity(vec, proseVecs[j])
    }
    return sum / (proseVecs.length - 1)
  })
  const maxCentrality = Math.max(...centralities, 0.0001)

  const scored: Array<{
    input: ProseCandidateInput
    score: number
    vec: Map<string, number>
    tokenSet: Set<string>
  }> = []

  for (let i = 0; i < proseInputs.length; i++) {
    const normCentrality = centralities[i] / maxCentrality
    const score = scoreSentenceSalience(proseInputs[i].rawSentence, normCentrality)
    if (score >= 0.42) {
      scored.push({
        input: proseInputs[i],
        score,
        vec: proseVecs[i],
        tokenSet: proseTokenSets[i],
      })
    }
  }

  scored.sort((a, b) => b.score - a.score)

  const selected: ProseExtractedCard[] = []
  for (const item of scored) {
    if (selected.length >= maxCards) break

    // Evitar repetir tarjetas ya cubiertas por tablas/listas/callouts u otras oraciones
    const duplicatesExisting = existingVecs.some((ev, idx) => {
      if (cosineSimilarity(item.vec, ev) > 0.56) return true
      // Para filas compactas (ej. tablas fármaco+dosis), verificar si la oración solo repite esa fila
      return (
        existingTokens[idx].length >= 3 &&
        existingTokens[idx].length <= 8 &&
        weightedContainment(item.tokenSet, existingTokens[idx], idf) >= 0.78
      )
    })
    if (duplicatesExisting) continue
    const duplicatesSelected = selected.some((sc) => cosineSimilarity(item.vec, sc.vector) > 0.72)
    if (duplicatesSelected) continue

    const plain = stripMarkdownBold(item.input.rawSentence)
    const qg = tryReverseQg(plain, item.input.articleTitle, item.input.sectionTitle)
    const cardContent =
      qg ??
      tryBuildClozeCard(
        item.input.rawSentence,
        item.input.prevPlainSentence,
        item.input.sectionTitle,
      )

    if (!cardContent) continue

    selected.push({
      front: cardContent.front,
      back: cardContent.back,
      h2Section: item.input.h2Section,
      sectionTitle: item.input.sectionTitle,
      score: item.score,
      vector: item.vec,
    })
  }

  return selected
}
