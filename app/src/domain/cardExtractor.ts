import { normalizeCalloutMarkdownEscapes, resolveBracketCallout } from './callouts'
import {
  extractProseCardsStatistical,
  splitParagraphSentences,
  stripMarkdownBold,
  type ProseCandidateInput,
} from './cardProseExtractor'

export interface ExtractedCard {
  front: string
  back: string
  sourceType: 'structural' | 'manual' | 'cloud_ai' | 'local_ai' | 'local_ml'
}

export interface StructuredExtractionItem {
  card: ExtractedCard
  h2Section: string
  leafSection: string
}

export interface StructuredExtractionResult {
  structuralCards: ExtractedCard[]
  structuralItems: StructuredExtractionItem[]
  cardTextsForDedup: string[]
  tableDedupTexts: string[]
  proseInputs: ProseCandidateInput[]
  coveredH2Sections: Set<string>
  cleanMarkdown: string
}

const IGNORED_SECTIONS = new Set([
  'resumen',
  'notas',
  'referencias',
  'bibliografía',
  'bibliografia',
])

const PLACEHOLDER_LINE_RE = /^(?:escrib[ae]\s+aqu[ií]\.?|tbd|ref:\s*\d+\..*)$/i

interface CleanLine {
  text: string
  h2Section: string
  leafSection: string
}

function normalizeSectionKey(section: string): string {
  return section.trim().toLowerCase()
}

function isIgnoredSection(heading: string): boolean {
  return IGNORED_SECTIONS.has(normalizeSectionKey(heading))
}

function stripTrailingPunct(text: string): string {
  return text.replace(/[.,:;]+$/, '').trim()
}

/**
 * Limpia el Markdown quitando bloques fenced (`mermaid`, código), secciones bibliográficas
 * y líneas placeholder de plantilla, preservando la jerarquía de encabezados por línea.
 */
function parseCleanLines(markdown: string, articleTitle: string): CleanLine[] {
  const rawLines = markdown.split(/\r?\n/)
  const out: CleanLine[] = []
  const stack = [articleTitle, '', '', '']
  let inCode = false

  for (const raw of rawLines) {
    const trimmed = raw.trim()
    if (trimmed.startsWith('```')) {
      inCode = !inCode
      continue
    }
    if (inCode) continue

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1].length - 1
      stack[level] = headingMatch[2].trim()
      for (let k = level + 1; k < 4; k++) stack[k] = ''
      out.push({
        text: raw,
        h2Section: stack[1] || articleTitle,
        leafSection: stack[3] || stack[2] || stack[1] || articleTitle,
      })
      continue
    }

    if (stack[1] && isIgnoredSection(stack[1])) continue
    if (PLACEHOLDER_LINE_RE.test(trimmed)) continue

    out.push({
      text: raw,
      h2Section: stack[1] || articleTitle,
      leafSection: stack[3] || stack[2] || stack[1] || articleTitle,
    })
  }

  return out
}

function stripLeadingSectionNumber(section: string): string {
  return section.replace(/^\d+\.\s+/, '').trim()
}

function lowerFirst(text: string): string {
  if (!text) return text
  // Conservar acrónimos totalmente en mayúsculas como ECG o TAC
  if (/^[A-ZÁÉÍÓÚÑ]{2,}\b/.test(text)) return text
  return text.charAt(0).toLowerCase() + text.slice(1)
}

function resolveLeadInSubject(
  prevSentence: string | undefined,
  leafSection: string,
  articleTitle: string,
): string {
  if (prevSentence) {
    // Evitar tomar negritas ubicadas dentro de subordinadas de condición/riesgo
    const mainClause = prevSentence.split(/\b(?:cuando|porque|debido|ya que|excepto)\b/i)[0] || ''
    const boldMatch = mainClause.match(/\*\*([^*]{3,65})\*\*/)
    if (boldMatch) {
      const shortTerm = boldMatch[1].split(/\s+o\s+/i)[0].trim()
      return stripTrailingPunct(shortTerm)
    }
  }
  return stripLeadingSectionNumber(leafSection) || articleTitle
}

interface LeadInContext {
  articleTitle: string
  cleanSection: string
  subject: string
}

const LEAD_IN_RULES: Array<{
  pattern: RegExp
  build: (m: RegExpMatchArray, ctx: LeadInContext) => string
}> = [
  {
    pattern: /^(.+?)\s+puede\s+estar\s+(indicad[oa])\s+cuando\s+existen?$/i,
    build: (m, ctx) =>
      `En ${ctx.articleTitle}, ¿cuándo está ${m[2].toLowerCase()} **${lowerFirst(m[1].trim())}**?`,
  },
  {
    pattern: /^(.+?)\s+puede\s+utilizarse\s+cuando$/i,
    build: (m, ctx) =>
      `En ${ctx.articleTitle} (${ctx.cleanSection}), ¿cuándo puede utilizarse **${lowerFirst(m[1].trim())}**?`,
  },
  {
    pattern: /^debe\s+sospecharse\s+cuando\s+existen?$/i,
    build: (_m, ctx) =>
      `En ${ctx.articleTitle}, ¿cuándo debe sospecharse **${lowerFirst(ctx.subject)}**?`,
  },
  {
    pattern: /^(.+?)\s+debe\s+incluir(?:\s+especialmente)?$/i,
    build: (m, ctx) =>
      `En ${ctx.articleTitle}, ¿qué debe incluir **${lowerFirst(m[1].trim())}**?`,
  },
  {
    pattern: /^(.+?)\s+deben\s+ajustarse\s+seg[uú]n$/i,
    build: (m, ctx) =>
      `En ${ctx.articleTitle}, ¿según qué criterios deben ajustarse **${lowerFirst(m[1].trim())}**?`,
  },
  {
    pattern: /^nunca\s+deben\s+utilizarse\s+como$/i,
    build: (_m, ctx) =>
      `En ${ctx.articleTitle} (${ctx.cleanSection}), ¿para qué **nunca** debe utilizarse **${lowerFirst(ctx.subject)}**?`,
  },
  {
    pattern: /^(.+?)\s+puede\s+(clasificarse|manifestarse|presentarse)\s+(?:en|con|cuando)$/i,
    build: (m, ctx) =>
      `En ${ctx.articleTitle} (${ctx.cleanSection}), ¿cómo puede ${m[2].toLowerCase()} **${lowerFirst(m[1].trim())}**?`,
  },
  {
    pattern: /^(?:se\s+recomienda|debe\s+vigilarse)$/i,
    build: (m, ctx) => `En **${ctx.cleanSection}** (${ctx.articleTitle}), ¿qué ${m[0].toLowerCase()}?`,
  },
  {
    pattern: /^pueden\s+utilizarse$/i,
    build: (_m, ctx) =>
      `En **${ctx.cleanSection}** (${ctx.articleTitle}), ¿qué opciones pueden utilizarse?`,
  },
]

function formatLeadInQuestion(
  lead: string,
  prevSentence: string | undefined,
  articleTitle: string,
  leafSection: string,
): string {
  const cleanLead = stripTrailingPunct(stripMarkdownBold(lead))
  const ctx: LeadInContext = {
    articleTitle,
    cleanSection: stripLeadingSectionNumber(leafSection),
    subject: resolveLeadInSubject(prevSentence, leafSection, articleTitle),
  }
  for (const rule of LEAD_IN_RULES) {
    const m = cleanLead.match(rule.pattern)
    if (m) return rule.build(m, ctx)
  }
  return `${articleTitle} (${ctx.cleanSection}) — ${cleanLead}:`
}

function normalizeCardCandidate(
  front: string,
  back: string,
): { front: string; back: string; key: string } | null {
  const cleanFront = front.replace(/\s+/g, ' ').trim()
  const cleanBack = back.trim()
  if (cleanFront.length < 5 || cleanBack.length < 3) return null
  return {
    front: cleanFront,
    back: cleanBack,
    key: `${cleanFront.toLowerCase()}:::${cleanBack.toLowerCase()}`,
  }
}

/**
 * Ejecuta las etapas deterministas (Q/A, callouts, listas en negrita, tablas, listas con `:`)
 * y recolecta las oraciones candidatas de prosa sin ejecutar el extractor estadístico ni el fallback `##`.
 */
export function extractStructuredAtomsAndProse(
  articleTitle: string,
  markdown: string,
): StructuredExtractionResult {
  if (!markdown || !markdown.trim()) {
    return {
      structuralCards: [],
      structuralItems: [],
      cardTextsForDedup: [],
      tableDedupTexts: [],
      proseInputs: [],
      coveredH2Sections: new Set(),
      cleanMarkdown: '',
    }
  }

  const title = articleTitle.trim() || 'Artículo'
  const structuralItems: StructuredExtractionItem[] = []
  const seenKeys = new Set<string>()
  const coveredH2Sections = new Set<string>()
  const cardTextsForDedup: string[] = []
  const tableDedupTexts: string[] = []

  function addCard(
    front: string,
    back: string,
    h2Section?: string,
    leafSection?: string,
    dedupTextOverride?: string,
  ): boolean {
    const candidate = normalizeCardCandidate(front, back)
    if (!candidate || seenKeys.has(candidate.key)) return false
    seenKeys.add(candidate.key)

    const card: ExtractedCard = {
      front: candidate.front,
      back: candidate.back,
      sourceType: 'structural',
    }
    structuralItems.push({
      card,
      h2Section: h2Section || title,
      leafSection: leafSection || h2Section || title,
    })
    cardTextsForDedup.push(dedupTextOverride || `${candidate.front} ${candidate.back}`)
    if (h2Section) {
      coveredH2Sections.add(normalizeSectionKey(h2Section))
    }
    return true
  }

  const cleanLines = parseCleanLines(markdown, title)
  const cleanMarkdown = cleanLines.map((l) => l.text).join('\n')

  // 1. Pares explícitos Q:/A: o P:/R:
  const qaRegex =
    /(?:^|\n)(?:Q|P|\*\*P\*\*|\*\*Pregunta\*\*):\s*([^\n]+)\n+(?:A|R|\*\*R\*\*|\*\*Respuesta\*\*):\s*([^\n]+(?:\n(?!(?:Q|P|\*\*P\*\*|#))[^\n]+)*)/gi
  let match: RegExpExecArray | null
  while ((match = qaRegex.exec(cleanMarkdown)) !== null) {
    if (match[1] && match[2]) {
      addCard(match[1], match[2])
    }
  }

  // 2. Callouts médicos (> [!PERLA], > [!WARNING], etc.)
  for (let i = 0; i < cleanLines.length; i++) {
    const trimmedLine = cleanLines[i].text.trim()
    const normalizedStart = normalizeCalloutMarkdownEscapes(trimmedLine)
    if (!/^>\s*\[![^\]]+\]/.test(normalizedStart)) continue

    const firstLine = trimmedLine.replace(/^>\s?/, '').trim()
    const bodyLines: string[] = []
    let j = i + 1
    while (j < cleanLines.length && cleanLines[j].text.trim().startsWith('>')) {
      const peek = normalizeCalloutMarkdownEscapes(cleanLines[j].text.trim())
      if (/^>\s*\[![^\]]+\]/.test(peek)) break
      bodyLines.push(cleanLines[j].text.trim().replace(/^>\s?/, ''))
      j++
    }
    const h2 = cleanLines[i].h2Section
    const leaf = cleanLines[i].leafSection
    i = j - 1

    const resolved = resolveBracketCallout(firstLine, bodyLines)
    if (!resolved || resolved.directive || !resolved.text) continue

    if (resolved.kind === 'tip') {
      const front =
        resolved.rawTag === 'PEARL' && resolved.hasCustomTitle
          ? `${title} — 💡 Perla Clínica: ${resolved.title}`
          : resolved.hasCustomTitle
            ? `${title} — 💡 ${resolved.title}`
            : `${title} — 💡 Perla Clínica`
      addCard(front, resolved.text, h2, leaf)
      continue
    }

    const categoryPrefix =
      resolved.kind === 'warning'
        ? '⚠️ Advertencia'
        : resolved.kind === 'dosage'
          ? '💊 Dosificación'
          : resolved.kind === 'important'
            ? '📋 Importante'
            : '📌 Clave'
    const front = resolved.hasCustomTitle
      ? `${title} — ${categoryPrefix}: ${resolved.title}`
      : `${title} — ${categoryPrefix}`
    addCard(front, resolved.text, h2, leaf)
  }

  // 3. Listas con conceptos en negrita (estrictamente en una línea, con separador real)
  const boldColonInlineRe = /^[ \t]*[-*+][ \t]+\*\*([^*\n]+)\*\*[ \t]*:[ \t]*([^\n]+)$/
  const boldColonInsideRe = /^[ \t]*[-*+][ \t]+\*\*([^*\n]+):\*\*[ \t]*([^\n]+)$/
  const boldDashOrCommaRe = /^[ \t]*[-*+][ \t]+\*\*([^*\n]+)\*\*[ \t]*(?:[-–—]+|,)[ \t]*([^\n]+)$/

  for (const lineObj of cleanLines) {
    const raw = lineObj.text
    const m =
      raw.match(boldColonInsideRe) ||
      raw.match(boldColonInlineRe) ||
      raw.match(boldDashOrCommaRe)
    if (!m) continue

    const term = m[1].replace(/:$/, '').trim()
    const definition = m[2].replace(/^[,;:\s]+/, '').trim()
    if (term.length >= 3 && definition.length >= 5) {
      addCard(
        `${title} — ¿Qué es / Qué indica **${term}**?`,
        definition,
        lineObj.h2Section,
        lineObj.leafSection,
      )
    }
  }

  // 4. Filas de tablas Markdown (dedup por front + back; ignora filas vacías)
  for (let i = 0; i < cleanLines.length; i++) {
    const line = cleanLines[i].text.trim()
    if (!line.startsWith('|') || !line.endsWith('|') || i + 2 >= cleanLines.length) continue

    const separatorLine = cleanLines[i + 1].text.trim()
    if (!separatorLine.startsWith('|') || !separatorLine.includes('---')) continue

    const headers = line
      .split('|')
      .slice(1, -1)
      .map((h) => h.trim())
    if (headers.length < 2) continue

    let rowIndex = i + 2
    while (rowIndex < cleanLines.length && cleanLines[rowIndex].text.trim().startsWith('|')) {
      const cols = cleanLines[rowIndex].text
        .trim()
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim())
      const nonEmpty = cols.some((c) => c.length > 0 && !/^-+$/.test(c))
      if (nonEmpty && cols.length >= 2 && stripMarkdownBold(cols[0]).length >= 2) {
        const term = cols[0]
        const details = cols
          .slice(1)
          .map((val, idx) => {
            const h = headers[idx + 1] || ''
            return h ? `**${h}:** ${val}` : val
          })
          .join('\n')
        const front = `${title} — ${term} (${headers.slice(1).join(', ')})`
        const rowDedupText = cols.join(' ')
        if (
          addCard(
            front,
            details,
            cleanLines[rowIndex].h2Section,
            cleanLines[rowIndex].leafSection,
            rowDedupText,
          )
        ) {
          tableDedupTexts.push(rowDedupText)
        }
      }
      rowIndex++
    }
    i = rowIndex - 1
  }

  // 5. Listas con oración introductoria (`:` + viñetas/numeradas) y recolección de prosa
  const proseInputs: ProseCandidateInput[] = []
  let lastRawSentenceInSection = ''
  let lastLeafSection = ''

  for (let i = 0; i < cleanLines.length; i++) {
    const line = cleanLines[i].text.trim()
    const { h2Section, leafSection } = cleanLines[i]
    if (!line || line.startsWith('#') || line.startsWith('>') || line.startsWith('|')) {
      if (line.startsWith('#')) {
        lastRawSentenceInSection = ''
        lastLeafSection = leafSection
      }
      continue
    }

    if (leafSection !== lastLeafSection) {
      lastRawSentenceInSection = ''
      lastLeafSection = leafSection
    }

    // Listas con oración introductoria terminada en ':'
    if (line.endsWith(':') && !/^(?:[-*+]|\d+\.)/.test(line)) {
      let j = i + 1
      while (j < cleanLines.length && !cleanLines[j].text.trim()) j++

      const listItems: string[] = []
      let hasBoldDefinitionItems = false
      while (j < cleanLines.length) {
        const itemRaw = cleanLines[j].text.trim()
        const bm = itemRaw.match(/^(?:[-*+]|\d+\.)\s+(.+)$/)
        if (!bm) break
        if (
          boldColonInsideRe.test(cleanLines[j].text) ||
          boldColonInlineRe.test(cleanLines[j].text)
        ) {
          hasBoldDefinitionItems = true
        }
        listItems.push(stripMarkdownBold(bm[1].trim()))
        j++
      }

      if (listItems.length >= 2 && !hasBoldDefinitionItems && line.length >= 12) {
        const front = formatLeadInQuestion(
          line.slice(0, -1),
          lastRawSentenceInSection,
          title,
          leafSection,
        )
        const back = listItems.map((it) => `- ${it}`).join('\n')
        addCard(front, back, h2Section, leafSection)
        i = j - 1
        continue
      }
    }

    if (/^(?:[-*+]|\d+\.)\s+/.test(line)) continue

    // Prosa clínica: partir en oraciones y guardar contexto previo intra-sección
    const sentences = splitParagraphSentences(line)
    for (const rawSentence of sentences) {
      proseInputs.push({
        articleTitle: title,
        h2Section,
        sectionTitle: leafSection,
        rawSentence,
        prevPlainSentence: lastRawSentenceInSection
          ? stripMarkdownBold(lastRawSentenceInSection)
          : undefined,
      })
      lastRawSentenceInSection = rawSentence
    }
  }

  return {
    structuralCards: structuralItems.map((item) => item.card),
    structuralItems,
    cardTextsForDedup,
    tableDedupTexts,
    proseInputs,
    coveredH2Sections,
    cleanMarkdown,
  }
}

/**
 * Extrae flashcards a partir de la estructura común de un artículo médico en Markdown,
 * combinando reglas deterministas, listas con oración introductoria, Reverse QG y Cloze estadístico.
 */
export function extractCardsFromMarkdown(articleTitle: string, markdown: string): ExtractedCard[] {
  if (!markdown || !markdown.trim()) return []

  const title = articleTitle.trim() || 'Artículo'
  const structured = extractStructuredAtomsAndProse(title, markdown)
  const cards: ExtractedCard[] = [...structured.structuralCards]
  const seenKeys = new Set<string>(
    cards.map((c) => `${c.front.toLowerCase()}:::${c.back.toLowerCase()}`),
  )
  const coveredH2Sections = new Set<string>(structured.coveredH2Sections)

  function addCard(front: string, back: string, h2Section?: string): void {
    const candidate = normalizeCardCandidate(front, back)
    if (!candidate || seenKeys.has(candidate.key)) return
    seenKeys.add(candidate.key)

    cards.push({
      front: candidate.front,
      back: candidate.back,
      sourceType: 'structural',
    })
    if (h2Section) {
      coveredH2Sections.add(normalizeSectionKey(h2Section))
    }
  }

  // 6. Prosa de alto rendimiento (TF-IDF + saliencia clínica + Reverse QG + Cloze)
  const estimate = estimateFlashcardsFromWords(structured.cleanMarkdown)
  const proseBudget = Math.max(8, estimate.estimatedCards)
  const proseCards = extractProseCardsStatistical(
    structured.proseInputs,
    structured.cardTextsForDedup,
    proseBudget,
  )

  for (const pc of proseCards) {
    addCard(pc.front, pc.back, pc.h2Section)
  }

  // 7. Fallback controlado para secciones `##` que no generaron tarjetas atómicas
  const sections = structured.cleanMarkdown.split(/\n(?=##\s+)/)
  for (const sec of sections) {
    const secLines = sec.trim().split('\n')
    const headLine = secLines[0]
    if (!headLine.startsWith('## ')) continue

    const heading = headLine.replace(/^##\s+/, '').trim()
    if (heading.length < 3 || isIgnoredSection(heading)) continue
    if (coveredH2Sections.has(normalizeSectionKey(heading))) continue

    const contentLines = secLines.slice(1).filter((l) => l.trim() && !l.startsWith('#'))
    const content = contentLines.slice(0, 6).join('\n').trim()
    if (content.length >= 20) {
      addCard(`${title} — ¿Qué destaca en: **${heading}**?`, content, heading)
    }
  }

  return cards
}

export interface FlashcardYieldEstimate {
  wordCount: number
  estimatedCards: number
  readTimeMinutes: number
  densityDescription: string
}

/**
 * Calcula la cantidad recomendada de flashcards en base al volumen de palabras
 * del artículo médico (regla de oro: 1 flashcard clínica cada ~50-70 palabras).
 */
export function estimateFlashcardsFromWords(markdown: string): FlashcardYieldEstimate {
  if (!markdown || !markdown.trim()) {
    return {
      wordCount: 0,
      estimatedCards: 0,
      readTimeMinutes: 0,
      densityDescription: 'Artículo vacío',
    }
  }

  // Contar palabras limpiando marcas de formato markdown
  const cleanText = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*`_~[\]()|>-]/g, ' ')
    .trim()

  const words = cleanText.split(/\s+/).filter((w) => w.length > 0)
  const wordCount = words.length

  if (wordCount < 30) {
    return {
      wordCount,
      estimatedCards: 0,
      readTimeMinutes: 1,
      densityDescription: 'Texto muy breve (< 30 palabras)',
    }
  }

  // 1 card de alto rendimiento clínico cada ~60 palabras (mínimo 3, máx 25)
  const rawCards = Math.round(wordCount / 60)
  const estimatedCards = Math.min(25, Math.max(3, rawCards))
  const readTimeMinutes = Math.max(1, Math.ceil(wordCount / 200))

  let densityDescription = 'Ficha clínica estándar'
  if (wordCount < 200) {
    densityDescription = 'Nota rápida / Resumen conciso'
  } else if (wordCount > 800) {
    densityDescription = 'Guía clínica extensa / Protocolo completo'
  }

  return {
    wordCount,
    estimatedCards,
    readTimeMinutes,
    densityDescription,
  }
}
