import type { ClinicalCalloutType } from './docxClinicalStyles'
import {
  matchNaturalPearlParagraph,
  normalizeCalloutMarkdownEscapes,
  resolveBracketCallout,
} from '../callouts'

export type ClinicalBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string; fullWidth?: boolean }
  | {
      kind: 'paragraph'
      text: string
      variant?: 'normal' | 'secondary' | 'caption' | 'bibliography' | 'subtitle'
      fullWidth?: boolean
    }
  | { kind: 'mermaid'; code: string; fullWidth?: boolean }
  | {
      kind: 'callout'
      calloutType: ClinicalCalloutType
      title: string
      text: string
      fullWidth?: boolean
    }
  | { kind: 'table'; headers: string[]; rows: string[][]; fullWidth?: boolean }
  | {
      kind: 'list'
      ordered: boolean
      items: string[]
      itemLevels?: number[]
      isBibliography?: boolean
      startNumber?: number
      fullWidth?: boolean
    }
  | { kind: 'code'; language: string; code: string; fullWidth?: boolean }

function matchNaturalGdocsCallout(trimmed: string): ClinicalBlock | null {
  const pearl = matchNaturalPearlParagraph(trimmed)
  if (pearl) {
    return {
      kind: 'callout',
      calloutType: 'pearl',
      title: pearl.title,
      text: pearl.text,
    }
  }

  const patterns: Array<{ regex: RegExp; calloutType: ClinicalCalloutType }> = [
    {
      regex: /^(?:\*\*|\*)?(Ejemplo\s+cl[ií]nico)(?:\*\*|\*)?\s*:\s*(?:\*\*|\*)?\s*(.+)$/i,
      calloutType: 'example',
    },
    {
      regex: /^(?:\*\*|\*)?(Advertencia)(?:\*\*|\*)?\s*:\s*(?:\*\*|\*)?\s*(.+)$/i,
      calloutType: 'warning',
    },
    {
      regex: /^(?:\*\*|\*)?(Definici[oó]n)(?:\*\*|\*)?\s*:\s*(?:\*\*|\*)?\s*(.+)$/i,
      calloutType: 'definition',
    },
  ]

  for (const { regex, calloutType } of patterns) {
    const m = trimmed.match(regex)
    if (m) {
      return {
        kind: 'callout',
        calloutType,
        title: `${m[1].trim()}:`,
        text: m[2].trim(),
      }
    }
  }
  return null
}

export function parseMarkdownToClinicalBlocks(markdown: string): ClinicalBlock[] {
  const blocks: ClinicalBlock[] = []
  let pendingFullWidth = false
  const pushBlock = (block: ClinicalBlock) => {
    if (pendingFullWidth) {
      blocks.push({ ...block, fullWidth: true })
      pendingFullWidth = false
    } else {
      blocks.push(block)
    }
  }
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // 1. Líneas vacías
    if (!line.trim()) {
      i++
      continue
    }

    // 2. Bloques de código (incluyendo mermaid)
    if (line.trim().startsWith('```')) {
      const langMatch = line.trim().match(/^```([a-zA-Z0-9_-]*)/)
      const lang = langMatch ? langMatch[1].toLowerCase() : ''
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // saltar el ``` de cierre

      const code = codeLines.join('\n')
      if (lang === 'mermaid') {
        pushBlock({ kind: 'mermaid', code })
      } else {
        pushBlock({ kind: 'code', language: lang, code })
      }
      continue
    }

    // 2b. Bloques explícitos a ancho completo (:::ancho-completo / :::fullwidth)
    if (/^[-*+\s]*\\*:::\s*(?:ancho[-_\s]*completo|full[-_\s]*width|1\s*col(?:umna)?)$/i.test(line.trim())) {
      i++
      const innerLines: string[] = []
      while (i < lines.length) {
        const currTrimmed = lines[i].trim()
        if (
          currTrimmed === ':::' ||
          currTrimmed === '\\:\\:\\:' ||
          /^\\*:::\s*(?:ancho[-_\s]*completo|full[-_\s]*width|1\s*col(?:umna)?)?$/i.test(currTrimmed)
        ) {
          i++
          break
        }
        innerLines.push(lines[i])
        i++
      }
      const innerBlocks = parseMarkdownToClinicalBlocks(innerLines.join('\n'))
      for (const ib of innerBlocks) {
        pushBlock({ ...ib, fullWidth: true })
      }
      continue
    }

    // 3. Encabezados (# Título, ## Título 1, ### Título 2, #### Título 3)
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4
      pushBlock({ kind: 'heading', level, text: headingMatch[2].trim() })
      i++
      continue
    }

    // 3b. Marcador explícito @SUBTÍTULO:
    const subtitleMatch = line.trim().match(/^@SUBT[IÍ]TULO\s*:\s*(.*)$/i)
    if (subtitleMatch) {
      pushBlock({ kind: 'paragraph', text: subtitleMatch[1].trim(), variant: 'subtitle' })
      i++
      continue
    }

    // 4. Callouts médicos (> [!EJEMPLO], > [!PERLA], ..., > [!ANCHO COMPLETO], > [!IMAGEN])
    const normalizedCalloutStart = normalizeCalloutMarkdownEscapes(line.trim())
    const isQuotedCallout = /^>\s*\[![^\]]+\]/.test(normalizedCalloutStart)
    const isDirectDirective = !isQuotedCallout && /^\[![^\]]+\]/.test(normalizedCalloutStart)
    if (line.trim().startsWith('>') || isDirectDirective) {
      const firstLine = line.replace(/^>\s?/, '').trim()
      const textLines: string[] = []
      if (isDirectDirective) {
        const quick = resolveBracketCallout(firstLine, [])
        if (quick?.directive) {
          i++
          if (quick.directive === 'full-width') {
            if (quick.text) {
              for (const ib of parseMarkdownToClinicalBlocks(quick.text)) {
                pushBlock({ ...ib, fullWidth: true })
              }
            } else {
              pendingFullWidth = true
            }
            continue
          }
          while (i < lines.length) {
            const nextTrim = lines[i].trim()
            const normNext = normalizeCalloutMarkdownEscapes(nextTrim)
            if (
              !nextTrim ||
              /^#{1,6}\s+/.test(nextTrim) ||
              /^\[![^\]]+\]/.test(normNext) ||
              nextTrim.startsWith(':::') ||
              nextTrim.startsWith('```') ||
              nextTrim.startsWith('>') ||
              nextTrim.startsWith('|')
            ) {
              break
            }
            textLines.push(nextTrim)
            i++
          }
          const resolvedImg = resolveBracketCallout(firstLine, textLines, { joinBodyWith: ' ' })
          if (resolvedImg) {
            pushBlock({
              kind: 'callout',
              calloutType: 'note',
              title: resolvedImg.hasCustomTitle ? resolvedImg.title : resolvedImg.gdocsDefaultTitle,
              text: resolvedImg.text,
            })
          }
          continue
        }
      } else {
        i++
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          const peekTrimmed = normalizeCalloutMarkdownEscapes(lines[i].trim())
          if (/^>\s*\[![^\]]+\]/.test(peekTrimmed)) {
            break
          }
          textLines.push(lines[i].replace(/^>\s?/, '').trim())
          i++
        }

        const resolved = resolveBracketCallout(firstLine, textLines, { joinBodyWith: ' ' })
        if (resolved) {
          if (resolved.directive === 'full-width') {
            if (resolved.text) {
              const innerBlocks = parseMarkdownToClinicalBlocks(
                [firstLine.replace(/^\[![^\]]+\]\s*[:\-–—]?\s*/, ''), ...textLines]
                  .filter(Boolean)
                  .join('\n'),
              )
              for (const ib of innerBlocks) {
                pushBlock({ ...ib, fullWidth: true })
              }
            } else {
              pendingFullWidth = true
            }
            continue
          }

          if (resolved.isSecondaryNote) {
            const noteText = [resolved.hasCustomTitle ? resolved.title : '', resolved.text]
              .filter(Boolean)
              .join(' ')
              .trim()
            if (noteText) {
              pushBlock({ kind: 'paragraph', text: noteText, variant: 'secondary' })
            }
            continue
          }

          const outTitle = resolved.hasCustomTitle
            ? resolved.title
            : resolved.gdocsDefaultTitle
          pushBlock({
            kind: 'callout',
            calloutType: resolved.gdocsType,
            title: outTitle,
            text: resolved.text,
          })
          continue
        }
      }
    }

    // 5. Tablas Markdown (| a | b |)
    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      const tableLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
        tableLines.push(lines[i].trim())
        i++
      }

      if (tableLines.length >= 2) {
        const splitRow = (r: string) =>
          r
            .slice(1, -1)
            .split('|')
            .map((c) => c.trim())

        const headers = splitRow(tableLines[0])
        const maybeSep = splitRow(tableLines[1])
        const hasSep = maybeSep.length > 0 && maybeSep.every((c) => /^:?-+:?$/.test(c))

        if (hasSep) {
          const rows = tableLines.slice(2).map(splitRow)
          pushBlock({ kind: 'table', headers, rows })
        } else {
          const rows = tableLines.slice(1).map(splitRow)
          if (headers.length >= 2 && rows.every((r) => r.length === headers.length)) {
            pushBlock({ kind: 'table', headers, rows })
          } else {
            for (const tl of tableLines) {
              pushBlock({ kind: 'paragraph', text: tl })
            }
          }
        }
      } else {
        for (const tl of tableLines) {
          pushBlock({ kind: 'paragraph', text: tl })
        }
      }
      continue
    }

    // 6. Listas (viñetas nivel 1/2 o numeradas)
    const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/)
    if (listMatch) {
      const isOrdered = /^\d+\./.test(listMatch[2])
      const listItems: string[] = []
      const itemLevels: number[] = []

      while (i < lines.length) {
        const currentLine = lines[i]
        const currMatch = currentLine.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/)
        if (!currMatch) break
        const currOrdered = /^\d+\./.test(currMatch[2])
        if (currOrdered !== isOrdered) break

        const level = Math.min(Math.floor(currMatch[1].length / 2), 2)
        listItems.push(currMatch[3].trim())
        itemLevels.push(level)
        i++
      }

      const hasNested = itemLevels.some((l) => l > 0)
      pushBlock(
        hasNested
          ? { kind: 'list', ordered: isOrdered, items: listItems, itemLevels }
          : { kind: 'list', ordered: isOrdered, items: listItems },
      )
      continue
    }

    // 7. Párrafos con estilo de callout natural (Ejemplo clínico:, Perla clínica:, Advertencia:, Definición:)
    const trimmedLine = line.trim()
    const naturalCallout = matchNaturalGdocsCallout(trimmedLine)
    if (naturalCallout) {
      pushBlock(naturalCallout)
      i++
      continue
    }

    // 7b. Pies de imagen (*FIGURA:* ...) y referencias (REF: ...)
    if (
      /^\*{1,2}FIGURA(?:\s+\d+)?\s*:\*{1,2}/i.test(trimmedLine) ||
      /^\*{1,2}FIGURA(?:\s+\d+)?\*{1,2}\s*:/i.test(trimmedLine)
    ) {
      pushBlock({ kind: 'paragraph', text: trimmedLine, variant: 'caption' })
      i++
      continue
    }

    const refMatch = trimmedLine.match(/^(?:\*\*|\*)?REF(?:\*\*|\*)?\s*:\s*(?:\*\*|\*)?\s*(.+)$/i)
    if (refMatch) {
      pushBlock({ kind: 'paragraph', text: refMatch[1].trim(), variant: 'bibliography' })
      i++
      continue
    }

    // 8. Párrafo normal
    pushBlock({ kind: 'paragraph', text: trimmedLine })
    i++
  }

  return blocks
}
