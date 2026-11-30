import JSZip from 'jszip'
import type {
  Content,
  ContentColumns,
  ContentStack,
  ContentText,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from 'pdfmake/interfaces'
import {
  estimateBlockHeight,
  groupEditorialUnits,
  parseMarkdownBlocks,
  prepareTemplateDocument,
  type Block,
  type CalloutKind,
  type NestedListItem,
} from '../components/reader/ArticleReader'
import { getAssetBlob } from '../db/assets'
import { sanitizeFileName } from './exportmd'
import { APUNTES_COLORS } from './gdocs/docxClinicalStyles'
import {
  renderMermaidToPngBuffer,
  sanitizeMermaidSvgForRaster,
} from './gdocs/mermaidPngRenderer'
import { WIKI_LINK_REGEX } from './wikiLinks'

export interface PdfBatchArticleInput {
  id: string
  title: string
  markdown: string
  folderPath?: string
  tags?: string[]
}

export interface PdfBatchExportOptions {
  columns: '1' | '2'
  includeHeader: boolean
  includeTags: boolean
}

export interface PdfBatchProgress {
  current: number
  total: number
  title: string
}

export interface PdfBatchAssetHelpers {
  resolveImageDataUrl?: (src: string) => Promise<string | null>
  renderMermaidDataUrl?: (code: string) => Promise<string | null>
  onProgress?: (progress: PdfBatchProgress) => void
}

type EditorialUnit = ReturnType<typeof groupEditorialUnits>[number]

const PAGE_MARGIN_PT = 51 // ~18mm
const CONTENT_WIDTH_PT = 595.28 - PAGE_MARGIN_PT * 2
const COLUMN_GAP_PT = 20
const TWO_COL_WIDTH_PT = (CONTENT_WIDTH_PT - COLUMN_GAP_PT) / 2
const FLOW_PAGE_HEIGHT_BUDGET = 1480

/** Normaliza glifos que Roboto (vfs_fonts de pdfmake) no incluye para evitar recuadros vacíos. */
export function normalizePdfText(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/[\u2192\u2794\u279C]/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2194/g, '<->')
    .replace(/\u21D2/g, '=>')
    .replace(/[\u2191\u2B06]/g, '(sube)')
    .replace(/[\u2193\u2B07]/g, '(baja)')
    .replace(/[\u2713\u2714]/g, '[OK]')
    .replace(/[\u2717\u2718]/g, '[X]')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/[\u2600-\u27BF]/g, '')
    .replace(/[ \t]+/g, ' ')
}

function simplifyInlineMath(latex: string): string {
  return normalizePdfText(
    latex
      .replace(/\\(?:text|mathrm|mathbf|operatorname)\{([^}]*)\}/g, '$1')
      .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)')
      .replace(/\\times\b/g, '×')
      .replace(/\\div\b/g, '÷')
      .replace(/\\pm\b/g, '±')
      .replace(/\\cdot\b/g, '·')
      .replace(/\\geq?\b/g, '≥')
      .replace(/\\leq?\b/g, '≤')
      .replace(/\\neq?\b/g, '≠')
      .replace(/\\approx\b/g, '≈')
      .replace(/\\beta\b/g, 'β')
      .replace(/\\alpha\b/g, 'α')
      .replace(/\\gamma\b/g, 'γ')
      .replace(/\\mu\b/g, 'μ')
      .replace(/\\Delta\b/g, 'Δ')
      .replace(/\\(?:rightarrow|to)\b/g, '->')
      .replace(/\\leftarrow\b/g, '<-')
      .replace(/[{}]/g, '')
      .trim(),
  )
}

function parseBasicSegmentsToPdfText(
  segment: string,
  baseStyle: Partial<ContentText> = {},
): ContentText[] {
  const tokens = segment.split(
    /(\$\$[^$]+\$\$|\$[^$\n]+\$|\[[^\]\n]+\]\([^)\s]+\)|\*\*.*?\*\*|\*[^*]+?\*|`[^`]+?`)/g,
  )
  const out: ContentText[] = []

  for (const tok of tokens) {
    if (!tok) continue
    if (tok.startsWith('$$') && tok.endsWith('$$') && tok.length >= 4) {
      out.push({ ...baseStyle, text: simplifyInlineMath(tok.slice(2, -2)), italics: true })
      continue
    }
    if (tok.startsWith('$') && tok.endsWith('$') && tok.length >= 2) {
      out.push({ ...baseStyle, text: simplifyInlineMath(tok.slice(1, -1)), italics: true })
      continue
    }
    const mdLink = tok.match(/^\[([^\]\n]+)\]\(([^)\s]+)\)$/)
    if (mdLink) {
      out.push({
        ...baseStyle,
        text: normalizePdfText(mdLink[1]),
        link: mdLink[2],
        color: `#${APUNTES_COLORS.headingBlue}`,
        decoration: 'underline',
      })
      continue
    }
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length >= 4) {
      out.push({ ...baseStyle, text: normalizePdfText(tok.slice(2, -2)), bold: true })
      continue
    }
    if (tok.startsWith('*') && tok.endsWith('*') && tok.length >= 2) {
      out.push({ ...baseStyle, text: normalizePdfText(tok.slice(1, -1)), italics: true })
      continue
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
      out.push({
        ...baseStyle,
        text: normalizePdfText(tok.slice(1, -1)),
        background: '#F1F5F9',
        fontSize: Math.max(8, (baseStyle.fontSize ?? 10) - 1),
      })
      continue
    }
    out.push({ ...baseStyle, text: normalizePdfText(tok) })
  }

  return out
}

function renderInlineToPdfRuns(
  rawText: string,
  baseStyle: Partial<ContentText> = {},
): ContentText[] {
  const cleanText = rawText.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) =>
    alt ? `[Imagen: ${alt}]` : '[Imagen]',
  )
  const runs: ContentText[] = []
  let lastIndex = 0
  const matches = [...cleanText.matchAll(new RegExp(WIKI_LINK_REGEX, 'g'))]

  for (const match of matches) {
    const matchIndex = match.index ?? 0
    if (matchIndex > lastIndex) {
      runs.push(...parseBasicSegmentsToPdfText(cleanText.slice(lastIndex, matchIndex), baseStyle))
    }
    const label = match[2] || match[1]
    runs.push({
      ...baseStyle,
      text: normalizePdfText(label),
      color: `#${APUNTES_COLORS.headingBlue}`,
      bold: true,
    })
    lastIndex = matchIndex + match[0].length
  }

  if (lastIndex < cleanText.length) {
    runs.push(...parseBasicSegmentsToPdfText(cleanText.slice(lastIndex), baseStyle))
  }

  return runs.length > 0 ? runs : [{ ...baseStyle, text: '' }]
}

/** Genera nombres .pdf únicos y seguros a partir de los títulos de artículos. */
export function buildUniquePdfFilenames(
  items: Array<{ title: string }>,
): string[] {
  const used = new Set<string>()
  return items.map((item) => {
    const base = sanitizeFileName(item.title)
    let candidate = `${base}.pdf`
    let suffix = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base} (${suffix++}).pdf`
    }
    used.add(candidate.toLowerCase())
    return candidate
  })
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64')
  }
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

async function blobToPdfImageDataUrl(blob: Blob): Promise<string | null> {
  const mime = (blob.type || '').toLowerCase()
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg') {
    const normalizedMime = mime === 'image/jpg' ? 'image/jpeg' : mime
    const base64 = arrayBufferToBase64(await blob.arrayBuffer())
    return `data:${normalizedMime};base64,${base64}`
  }

  if (typeof document === 'undefined') return null

  let sourceUrl: string
  let shouldRevoke = false
  if (mime === 'image/svg+xml') {
    const rawSvg = await blob.text()
    const cleanSvg = sanitizeMermaidSvgForRaster(rawSvg)
    sourceUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanSvg)}`
  } else {
    sourceUrl = URL.createObjectURL(blob)
    shouldRevoke = true
  }

  return new Promise<string | null>((resolve) => {
    const img = new Image()
    img.onload = () => {
      try {
        const w = Math.max(img.naturalWidth || 600, 1)
        const h = Math.max(img.naturalHeight || 400, 1)
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          if (shouldRevoke) URL.revokeObjectURL(sourceUrl)
          resolve(null)
          return
        }
        ctx.fillStyle = '#FFFFFF'
        ctx.fillRect(0, 0, w, h)
        ctx.drawImage(img, 0, 0, w, h)
        const pngDataUrl = canvas.toDataURL('image/png')
        if (shouldRevoke) URL.revokeObjectURL(sourceUrl)
        resolve(pngDataUrl)
      } catch {
        if (shouldRevoke) URL.revokeObjectURL(sourceUrl)
        resolve(null)
      }
    }
    img.onerror = () => {
      if (shouldRevoke) URL.revokeObjectURL(sourceUrl)
      resolve(null)
    }
    img.src = sourceUrl
  })
}

async function defaultResolveImageDataUrl(src: string): Promise<string | null> {
  if (!src) return null
  if (src.startsWith('data:image/png;') || src.startsWith('data:image/jpeg;')) {
    return src
  }
  if (src.startsWith('data:image/jpg;')) {
    return `data:image/jpeg;${src.slice('data:image/jpg;'.length)}`
  }
  if (src.startsWith('data:image/') || src.startsWith('blob:')) {
    try {
      const res = await fetch(src)
      if (!res.ok) return null
      return await blobToPdfImageDataUrl(await res.blob())
    } catch {
      return null
    }
  }
  if (src.startsWith('asset://')) {
    const id = src.slice('asset://'.length)
    const blob = await getAssetBlob(id)
    if (!blob) return null
    return blobToPdfImageDataUrl(blob)
  }
  if (src.startsWith('https://') || src.startsWith('http://')) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), 2500) : null
      try {
        const res = await fetch(src, controller ? { signal: controller.signal } : undefined)
        if (!res.ok) return null
        return await blobToPdfImageDataUrl(await res.blob())
      } finally {
        if (timer) clearTimeout(timer)
      }
    } catch {
      return null
    }
  }
  return null
}

async function defaultRenderMermaidDataUrl(code: string): Promise<string | null> {
  const res = await renderMermaidToPngBuffer(code, 3)
  if (!res) return null
  return `data:image/png;base64,${arrayBufferToBase64(res.buffer)}`
}

function getCalloutPalette(kind: CalloutKind): {
  bg: string
  border: string
  italics?: boolean
  fontSize?: number
} {
  switch (kind) {
    case 'warning':
      return { bg: `#${APUNTES_COLORS.warningBg}`, border: `#${APUNTES_COLORS.warningBorder}` }
    case 'tip':
      return { bg: `#${APUNTES_COLORS.pearlBg}`, border: `#${APUNTES_COLORS.pearlBorder}` }
    case 'dosage':
      return { bg: '#EFF6FF', border: '#2563EB' }
    case 'example':
      return {
        bg: `#${APUNTES_COLORS.exampleBg}`,
        border: `#${APUNTES_COLORS.exampleBorder}`,
        italics: true,
        fontSize: 9.5,
      }
    case 'important':
    case 'definition':
    case 'note':
    default:
      return { bg: `#${APUNTES_COLORS.definitionBg}`, border: `#${APUNTES_COLORS.definitionBorder}` }
  }
}

function buildCalloutBodyNodes(
  text: string,
  baseStyle: Partial<ContentText>,
): Content[] {
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  const nodes: Content[] = []
  let idx = 0

  while (idx < lines.length) {
    const trimmed = lines[idx].trim()
    const bulletMatch = trimmed.match(/^[-*+]\s+(.*)$/)
    const orderedMatch = trimmed.match(/^\d+\.\s+(.*)$/)

    if (bulletMatch || orderedMatch) {
      const isOrdered = Boolean(orderedMatch)
      const listItems: Content[] = []
      while (idx < lines.length) {
        const curr = lines[idx].trim()
        const m = isOrdered ? curr.match(/^\d+\.\s+(.*)$/) : curr.match(/^[-*+]\s+(.*)$/)
        if (!m) break
        listItems.push({
          text: renderInlineToPdfRuns(m[1], baseStyle),
          margin: [0, 1, 0, 1],
        })
        idx++
      }
      nodes.push(
        isOrdered
          ? { ol: listItems, margin: [6, 2, 0, 2] }
          : { ul: listItems, margin: [6, 2, 0, 2] },
      )
      continue
    }

    nodes.push({
      text: renderInlineToPdfRuns(lines[idx], baseStyle),
      margin: [0, idx === 0 ? 0 : 3, 0, 0],
    })
    idx++
  }

  return nodes
}

function buildListNode(
  items: NestedListItem[],
  ordered: boolean,
  marginBottom: number = 4,
): Content {
  const mapped: Content[] = items.map((item) => {
    const itemNode: Content = {
      text: renderInlineToPdfRuns(item.text, { fontSize: 10, color: `#${APUNTES_COLORS.bodyText}` }),
      margin: [0, 1, 0, 1],
    }
    if (item.children.length > 0) {
      return {
        stack: [itemNode, buildListNode(item.children, item.children[0].ordered, 1)],
      }
    }
    return itemNode
  })

  return ordered
    ? { ol: mapped, margin: [6, 0, 0, marginBottom] }
    : { ul: mapped, margin: [6, 0, 0, marginBottom] }
}

function computeTableWidths(headers: string[], rows: string[][]): string[] {
  const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 1)
  if (colCount === 1) return ['100%']
  const minWeight = colCount <= 4 ? 12 : 9
  const weights = Array.from({ length: colCount }, (_, colIdx) => {
    const headerLen = (headers[colIdx] ?? '').replace(/<br\s*\/?>/gi, ' ').length
    const maxCellLen = rows.reduce((max, r) => {
      const cell = (r[colIdx] ?? '').replace(/<br\s*\/?>/gi, '\n')
      const longestLine = cell.split('\n').reduce((m, line) => Math.max(m, line.length), 0)
      return Math.max(max, longestLine)
    }, 0)
    const effective = Math.min(44, Math.max(headerLen + 2, Math.min(maxCellLen, 38), minWeight))
    return effective
  })
  const total = weights.reduce((a, b) => a + b, 0) || colCount
  return weights.map((w) => `${((w / total) * 100).toFixed(1)}%`)
}

const APUNTES_TABLE_LAYOUT: CustomTableLayout = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0.5,
  hLineColor: () => `#${APUNTES_COLORS.tableBorderGray}`,
  vLineColor: () => `#${APUNTES_COLORS.tableBorderGray}`,
  paddingLeft: () => 5,
  paddingRight: () => 5,
  paddingTop: () => 3.5,
  paddingBottom: () => 3.5,
}

async function resolveArticleMedia(
  blocks: Block[],
  helpers: PdfBatchAssetHelpers,
): Promise<{
  images: Map<string, string>
  mermaids: Map<string, string>
}> {
  const resolveImage = helpers.resolveImageDataUrl ?? defaultResolveImageDataUrl
  const renderMermaid = helpers.renderMermaidDataUrl ?? defaultRenderMermaidDataUrl

  const imageSrcs = new Set<string>()
  const mermaidCodes = new Set<string>()

  const collect = (list: Block[]) => {
    for (const b of list) {
      if (b.type === 'image' && b.src) imageSrcs.add(b.src)
      else if (b.type === 'mermaid' && b.code.trim()) mermaidCodes.add(b.code.trim())
      else if (b.type === 'columns') b.columns.forEach(collect)
    }
  }
  collect(blocks)

  const images = new Map<string, string>()
  await Promise.all(
    Array.from(imageSrcs).map(async (src) => {
      try {
        const dataUrl = await resolveImage(src)
        if (dataUrl) images.set(src, dataUrl)
      } catch {
        // Ignorar imágenes inaccesibles
      }
    }),
  )

  const mermaids = new Map<string, string>()
  for (const code of mermaidCodes) {
    try {
      const dataUrl = await renderMermaid(code)
      if (dataUrl) mermaids.set(code, dataUrl)
    } catch {
      // Ignorar fallos de diagrama
    }
  }

  return { images, mermaids }
}

function blockToPdfContent(
  block: Block,
  media: { images: Map<string, string>; mermaids: Map<string, string> },
  maxWidthPt: number,
  caption?: Extract<Block, { type: 'paragraph' }>,
): Content | null {
  const bodyColor = `#${APUNTES_COLORS.bodyText}`
  const headingColor = `#${APUNTES_COLORS.headingBlue}`
  const mutedColor = `#${APUNTES_COLORS.mutedGray}`

  switch (block.type) {
    case 'header': {
      const fontSize =
        block.level === 1 ? 15.5 : block.level === 2 ? 13 : block.level === 3 ? 11 : 10
      const color = block.level >= 4 ? bodyColor : headingColor
      const node: Content = {
        text: renderInlineToPdfRuns(block.text, { fontSize, bold: true, color }),
        margin: [0, block.level === 1 ? 8 : 7, 0, 3],
      }
      if (block.level === 1) {
        return {
          stack: [
            node,
            {
              canvas: [
                {
                  type: 'line',
                  x1: 0,
                  y1: 0,
                  x2: maxWidthPt,
                  y2: 0,
                  lineWidth: 0.75,
                  lineColor: `#${APUNTES_COLORS.titleBorderBlue}`,
                },
              ],
              margin: [0, 0, 0, 4],
            },
          ],
        }
      }
      return node
    }
    case 'hr':
      return {
        canvas: [
          {
            type: 'line',
            x1: 0,
            y1: 0,
            x2: maxWidthPt,
            y2: 0,
            lineWidth: 0.75,
            lineColor: '#E2E8F0',
          },
        ],
        margin: [0, 6, 0, 6],
      }
    case 'paragraph': {
      if (block.variant === 'subtitle') {
        return {
          text: renderInlineToPdfRuns(block.text, {
            fontSize: 9.5,
            color: mutedColor,
          }),
          margin: [0, 0, 0, 6],
        }
      }
      if (block.variant === 'caption') {
        return {
          text: renderInlineToPdfRuns(block.text, {
            fontSize: 8.5,
            italics: true,
            color: mutedColor,
          }),
          alignment: 'center',
          margin: [0, 1, 0, 5],
        }
      }
      if (block.variant === 'secondary') {
        return {
          text: renderInlineToPdfRuns(block.text, { fontSize: 9, color: mutedColor }),
          margin: [0, 0, 0, 4],
        }
      }
      if (block.variant === 'bibliography') {
        return {
          text: renderInlineToPdfRuns(block.text, { fontSize: 8.5, color: bodyColor }),
          margin: [10, 0, 0, 2],
        }
      }
      return {
        text: renderInlineToPdfRuns(block.text, { fontSize: 10, color: bodyColor }),
        lineHeight: 1.15,
        margin: [0, 0, 0, 4.5],
      }
    }
    case 'list': {
      if (block.isBibliography) {
        const start = block.startNumber ?? 1
        return {
          stack: block.items.map((item, idx) => ({
            text: [
              { text: `${start + idx}. `, fontSize: 8.5, bold: true, color: bodyColor },
              ...renderInlineToPdfRuns(item.text, { fontSize: 8.5, color: bodyColor }),
            ],
            margin: [0, 0, 0, 2],
          })),
          margin: [0, 0, 0, 4],
        }
      }
      return buildListNode(block.items, block.ordered)
    }
    case 'callout': {
      const palette = getCalloutPalette(block.kind)
      const baseStyle: Partial<ContentText> = {
        fontSize: palette.fontSize ?? 9.5,
        color: bodyColor,
        ...(palette.italics ? { italics: true } : {}),
      }
      const isInlineStyle =
        block.inlineFormat ||
        (!block.hasCustomTitle &&
          (block.kind === 'example' ||
            block.kind === 'tip' ||
            block.kind === 'warning' ||
            block.kind === 'definition'))

      const stackNodes: Content[] = []
      if (isInlineStyle) {
        const paragraphs = block.text ? block.text.split('\n') : []
        const firstLine = paragraphs[0] ?? ''
        const titleLabel = block.title.endsWith(':') ? block.title : `${block.title}:`
        const rest = paragraphs.slice(1)
        if (/^(?:[-*+]|\d+\.)\s+/.test(firstLine.trim())) {
          stackNodes.push({
            text: [{ ...baseStyle, text: normalizePdfText(titleLabel), bold: true }],
            margin: [0, 0, 0, 2],
          })
          stackNodes.push(...buildCalloutBodyNodes(block.text, baseStyle))
        } else {
          stackNodes.push({
            text: [
              { ...baseStyle, text: `${normalizePdfText(titleLabel)} `, bold: true },
              ...renderInlineToPdfRuns(firstLine, baseStyle),
            ],
          })
          if (rest.length > 0) {
            stackNodes.push(...buildCalloutBodyNodes(rest.join('\n'), baseStyle))
          }
        }
      } else {
        stackNodes.push({
          text: renderInlineToPdfRuns(block.title, {
            ...baseStyle,
            bold: true,
          }),
          margin: [0, 0, 0, block.text ? 2 : 0],
        })
        if (block.text) {
          stackNodes.push(...buildCalloutBodyNodes(block.text, baseStyle))
        }
      }

      return {
        table: {
          widths: ['*'],
          dontBreakRows: true,
          body: [
            [
              {
                stack: stackNodes,
                fillColor: palette.bg,
              },
            ],
          ],
        },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: (colIdx: number) => (colIdx === 0 ? 2 : 0),
          vLineColor: () => palette.border,
          paddingLeft: () => 7,
          paddingRight: () => 6,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [0, 3, 0, 5],
      }
    }
    case 'blockquote':
      return {
        table: {
          widths: ['*'],
          dontBreakRows: true,
          body: [
            [
              {
                stack: block.text.split('\n').map((line) => ({
                  text: renderInlineToPdfRuns(line, {
                    fontSize: 9.5,
                    italics: true,
                    color: '#475569',
                  }),
                  margin: [0, 1, 0, 1],
                })),
                fillColor: '#F8FAFC',
              },
            ],
          ],
        },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: (colIdx: number) => (colIdx === 0 ? 2.5 : 0),
          vLineColor: () => '#94A3B8',
          paddingLeft: () => 8,
          paddingRight: () => 7,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [0, 4, 0, 5],
      }
    case 'code':
      return {
        table: {
          widths: ['*'],
          dontBreakRows: true,
          body: [
            [
              {
                text: normalizePdfText(block.code),
                fontSize: 8,
                color: '#1E293B',
                fillColor: '#F8FAFC',
              },
            ],
          ],
        },
        layout: APUNTES_TABLE_LAYOUT,
        margin: [0, 3, 0, 5],
      }
    case 'table': {
      const colCount = Math.max(block.headers.length, ...block.rows.map((r) => r.length), 1)
      const padCells = (cells: string[], isHeader: boolean, rowIdx: number): TableCell[] =>
        Array.from({ length: colCount }, (_, idx) => ({
          text: renderInlineToPdfRuns(cells[idx] ?? '', {
            fontSize: colCount >= 5 ? 8.5 : 9,
            bold: isHeader,
            color: bodyColor,
          }),
          alignment: block.alignments?.[idx] ?? 'left',
          fillColor: isHeader
            ? `#${APUNTES_COLORS.tableHeaderBg}`
            : rowIdx % 2 === 1
              ? `#${APUNTES_COLORS.tableZebraBg}`
              : '#FFFFFF',
        }))

      const body: TableCell[][] = [
        padCells(block.headers, true, 0),
        ...block.rows.map((r, rIdx) => padCells(r, false, rIdx)),
      ]

      return {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: computeTableWidths(block.headers, block.rows),
          body,
        },
        layout: APUNTES_TABLE_LAYOUT,
        margin: [0, 4, 0, 5],
      }
    }
    case 'image': {
      const dataUrl = media.images.get(block.src)
      const nodes: Content[] = []
      if (dataUrl) {
        nodes.push({
          image: dataUrl,
          fit: [maxWidthPt, maxWidthPt > 300 ? 340 : 250],
          alignment: 'center',
          margin: [0, 4, 0, caption ? 2 : 5],
        })
      } else {
        nodes.push({
          text: normalizePdfText(`[Imagen: ${block.alt || 'Figura médica'}]`),
          fontSize: 8.5,
          italics: true,
          color: mutedColor,
          alignment: 'center',
          margin: [0, 4, 0, 4],
        })
      }
      if (caption) {
        nodes.push({
          text: renderInlineToPdfRuns(caption.text, {
            fontSize: 8.5,
            italics: true,
            color: mutedColor,
          }),
          alignment: 'center',
          margin: [0, 1, 0, 5],
        })
      }
      return nodes.length === 1 ? nodes[0] : { stack: nodes, unbreakable: true }
    }
    case 'image-placeholder': {
      const stack: Content[] = [
        {
          text: normalizePdfText(block.hasCustomTitle ? block.title : 'Figura pendiente'),
          bold: true,
          fontSize: 8.5,
          color: '#475569',
          margin: [0, 0, 0, block.text ? 2 : 0],
        },
      ]
      if (block.text) {
        stack.push(...buildCalloutBodyNodes(block.text, { fontSize: 8.5, color: '#334155' }))
      }
      const box: Content = {
        table: {
          widths: ['*'],
          dontBreakRows: true,
          body: [[{ stack, fillColor: '#F8FAFC' }]],
        },
        layout: {
          hLineWidth: () => 0.75,
          vLineWidth: () => 0.75,
          hLineColor: () => '#94A3B8',
          vLineColor: () => '#94A3B8',
          paddingLeft: () => 7,
          paddingRight: () => 7,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [0, 4, 0, caption ? 2 : 5],
      }
      if (!caption) return box
      return {
        stack: [
          box,
          {
            text: renderInlineToPdfRuns(caption.text, {
              fontSize: 8.5,
              italics: true,
              color: mutedColor,
            }),
            alignment: 'center',
            margin: [0, 1, 0, 5],
          },
        ],
        unbreakable: true,
      }
    }
    case 'mermaid': {
      const dataUrl = media.mermaids.get(block.code.trim())
      if (dataUrl) {
        return {
          image: dataUrl,
          fit: [maxWidthPt, 440],
          alignment: 'center',
          margin: [0, 4, 0, 6],
        }
      }
      return {
        table: {
          widths: ['*'],
          dontBreakRows: true,
          body: [
            [
              {
                text: normalizePdfText(block.code),
                fontSize: 8,
                color: '#334155',
                fillColor: '#F8FAFC',
              },
            ],
          ],
        },
        layout: APUNTES_TABLE_LAYOUT,
        margin: [0, 3, 0, 5],
      }
    }
    case 'columns': {
      const colCount = Math.min(Math.max(block.columns.length, 1), 4)
      const colW = (maxWidthPt - COLUMN_GAP_PT * (colCount - 1)) / colCount
      const cols: ContentStack[] = block.columns.slice(0, colCount).map((colBlocks) => ({
        width: '*',
        stack: colBlocks
          .map((b) => blockToPdfContent(b, media, colW))
          .filter((n): n is Content => n !== null),
      }))
      return {
        columns: cols,
        columnGap: COLUMN_GAP_PT,
        margin: [0, 3, 0, 5],
      } as ContentColumns
    }
    default:
      return null
  }
}

function unitToPdfNodes(
  unit: EditorialUnit,
  media: { images: Map<string, string>; mermaids: Map<string, string> },
  maxWidthPt: number,
): Content[] {
  if (unit.kind === 'hr') {
    const node = blockToPdfContent(unit.blocks[0], media, maxWidthPt)
    return node ? [node] : []
  }
  if (unit.kind === 'image-figure') {
    const node = blockToPdfContent(unit.image, media, maxWidthPt, unit.caption)
    return node ? [node] : []
  }
  if (unit.kind === 'image-placeholder-figure') {
    const node = blockToPdfContent(unit.placeholder, media, maxWidthPt, unit.caption)
    return node ? [node] : []
  }
  if (unit.kind === 'fullwidth') {
    const out: Content[] = []
    for (let i = 0; i < unit.blocks.length; i++) {
      const curr = unit.blocks[i]
      const next = unit.blocks[i + 1]
      if (
        (curr.type === 'image' || curr.type === 'image-placeholder') &&
        next?.type === 'paragraph' &&
        next.variant === 'caption'
      ) {
        const node = blockToPdfContent(curr, media, maxWidthPt, next)
        if (node) out.push(node)
        i++
      } else {
        const node = blockToPdfContent(curr, media, maxWidthPt)
        if (node) out.push(node)
      }
    }
    return out
  }
  const node = blockToPdfContent(unit.blocks[0], media, maxWidthPt)
  return node ? [node] : []
}

function estimateUnitPx(unit: EditorialUnit): number {
  return unit.blocks.reduce((sum, b) => sum + estimateBlockHeight(b), 0)
}

interface FlowGroup {
  units: EditorialUnit[]
  height: number
  keepTogether: boolean
}

function buildFlowGroups(units: EditorialUnit[]): FlowGroup[] {
  const groups: FlowGroup[] = []
  let i = 0
  while (i < units.length) {
    const curr = units[i]
    const next = units[i + 1]
    // Mantener siempre unido un encabezado con su imagen, tabla o bloque inmediato
    if (
      curr.blocks[0]?.type === 'header' &&
      next &&
      next.blocks[0]?.type !== 'header' &&
      next.kind !== 'hr'
    ) {
      const nextHeight = estimateUnitPx(next)
      groups.push({
        units: [curr, next],
        height: estimateUnitPx(curr) + nextHeight,
        keepTogether: nextHeight <= 420,
      })
      i += 2
      continue
    }
    groups.push({
      units: [curr],
      height: estimateUnitPx(curr),
      keepTogether: false,
    })
    i += 1
  }
  return groups
}

function renderFlowGroupToPdfNodes(
  group: FlowGroup,
  media: { images: Map<string, string>; mermaids: Map<string, string> },
  maxWidthPt: number,
): Content[] {
  const nodes = group.units.flatMap((u) => unitToPdfNodes(u, media, maxWidthPt))
  if (nodes.length > 1 && group.keepTogether) {
    return [{ stack: nodes, unbreakable: true }]
  }
  return nodes
}

function balanceFlowChunkToColumns(
  chunk: EditorialUnit[],
  media: { images: Map<string, string>; mermaids: Map<string, string> },
): ContentColumns {
  const groups = buildFlowGroups(chunk)

  if (groups.length <= 1) {
    return {
      columns: [
        {
          width: '*',
          stack: groups.flatMap((g) => renderFlowGroupToPdfNodes(g, media, TWO_COL_WIDTH_PT)),
        },
        { width: '*', text: '' },
      ],
      columnGap: COLUMN_GAP_PT,
      margin: [0, 0, 0, 4],
    }
  }

  const total = groups.reduce((a, g) => a + g.height, 0)
  const target = total / 2

  let bestSplit = Math.ceil(groups.length / 2)
  let bestDiff = Infinity
  let acc = 0

  for (let i = 1; i < groups.length; i++) {
    acc += groups[i - 1].height
    const diff = Math.abs(target - acc)
    if (diff < bestDiff) {
      bestDiff = diff
      bestSplit = i
    }
  }

  const leftNodes = groups
    .slice(0, bestSplit)
    .flatMap((g) => renderFlowGroupToPdfNodes(g, media, TWO_COL_WIDTH_PT))
  const rightNodes = groups
    .slice(bestSplit)
    .flatMap((g) => renderFlowGroupToPdfNodes(g, media, TWO_COL_WIDTH_PT))

  return {
    columns: [
      { width: '*', stack: leftNodes },
      { width: '*', stack: rightNodes },
    ],
    columnGap: COLUMN_GAP_PT,
    margin: [0, 0, 0, 4],
  }
}

function flushFlowBand(
  flowUnits: EditorialUnit[],
  media: { images: Map<string, string>; mermaids: Map<string, string> },
): Content[] {
  if (flowUnits.length === 0) return []

  const chunks: EditorialUnit[][] = [[]]
  let currentHeight = 0

  for (let idx = 0; idx < flowUnits.length; idx++) {
    const unit = flowUnits[idx]
    const h = estimateUnitPx(unit)
    const currentChunk = chunks[chunks.length - 1]
    const prevWasHeader =
      currentChunk.length > 0 && currentChunk[currentChunk.length - 1].blocks[0]?.type === 'header'

    if (
      currentChunk.length > 0 &&
      !prevWasHeader &&
      currentHeight + h > FLOW_PAGE_HEIGHT_BUDGET
    ) {
      chunks.push([unit])
      currentHeight = h
    } else {
      currentChunk.push(unit)
      currentHeight += h
    }
  }

  return chunks.map((chunk) => balanceFlowChunkToColumns(chunk, media))
}

/** Construye la definición de pdfmake fiel a Apuntes 5to-2 con pie "Página X de Y". */
export async function buildArticlePdfDefinition(
  input: PdfBatchArticleInput,
  options: PdfBatchExportOptions,
  helpers: PdfBatchAssetHelpers = {},
): Promise<TDocumentDefinitions> {
  const parsedBlocks = parseMarkdownBlocks(input.markdown || '')
  const prepared = prepareTemplateDocument(parsedBlocks, input.title, input.folderPath)
  const media = await resolveArticleMedia(prepared.bodyBlocks, helpers)

  const content: Content[] = []

  if (options.includeHeader) {
    const docTitle = normalizePdfText(prepared.docTitle || input.title)
    content.push({
      text: docTitle,
      fontSize: 18,
      bold: true,
      color: `#${APUNTES_COLORS.headingBlue}`,
      margin: [0, 0, 0, 3],
    })
    content.push({
      canvas: [
        {
          type: 'line',
          x1: 0,
          y1: 0,
          x2: CONTENT_WIDTH_PT,
          y2: 0,
          lineWidth: 1,
          lineColor: `#${APUNTES_COLORS.titleBorderBlue}`,
        },
      ],
      margin: [0, 0, 0, prepared.docSubtitle ? 4 : 8],
    })
    if (prepared.docSubtitle) {
      content.push({
        text: renderInlineToPdfRuns(prepared.docSubtitle, {
          fontSize: 9.5,
          color: `#${APUNTES_COLORS.mutedGray}`,
        }),
        margin: [0, 0, 0, 8],
      })
    }
  }

  if (options.includeTags && input.tags && input.tags.length > 0) {
    content.push({
      text: input.tags.map((t) => `#${normalizePdfText(t)}`).join('   '),
      fontSize: 8,
      bold: true,
      color: `#${APUNTES_COLORS.mutedGray}`,
      margin: [0, 0, 0, 7],
    })
  }

  const units = groupEditorialUnits(prepared.bodyBlocks)
  let pendingPageBreak = false
  let hasBodyContent = false

  const appendBodyNodes = (nodes: Content[]) => {
    if (nodes.length === 0) return
    if (pendingPageBreak && hasBodyContent) {
      const first = nodes[0]
      if (typeof first === 'object' && first !== null) {
        ;(first as { pageBreak?: 'before' | 'after' }).pageBreak = 'before'
      }
      pendingPageBreak = false
    }
    hasBodyContent = true
    content.push(...nodes)
  }

  if (options.columns === '1') {
    let sectionBuffer: EditorialUnit[] = []
    const flushSection = () => {
      if (sectionBuffer.length === 0) return
      const groups = buildFlowGroups(sectionBuffer)
      for (const group of groups) {
        appendBodyNodes(renderFlowGroupToPdfNodes(group, media, CONTENT_WIDTH_PT))
      }
      sectionBuffer = []
    }
    for (const unit of units) {
      if (unit.kind === 'hr') {
        flushSection()
        if (hasBodyContent) pendingPageBreak = true
        continue
      }
      sectionBuffer.push(unit)
    }
    flushSection()
  } else {
    let flowBuffer: EditorialUnit[] = []
    const flushBuffer = () => {
      if (flowBuffer.length === 0) return
      appendBodyNodes(flushFlowBand(flowBuffer, media))
      flowBuffer = []
    }

    for (const unit of units) {
      if (unit.kind === 'hr') {
        flushBuffer()
        if (hasBodyContent) pendingPageBreak = true
        continue
      }
      if (unit.kind === 'fullwidth') {
        flushBuffer()
        appendBodyNodes(unitToPdfNodes(unit, media, CONTENT_WIDTH_PT))
      } else {
        flowBuffer.push(unit)
      }
    }
    flushBuffer()
  }

  if (content.length === 0) {
    content.push({
      text: 'Artículo vacío.',
      fontSize: 10,
      italics: true,
      color: `#${APUNTES_COLORS.mutedGray}`,
    })
  }

  return {
    pageSize: 'A4',
    pageMargins: [PAGE_MARGIN_PT, PAGE_MARGIN_PT, PAGE_MARGIN_PT, PAGE_MARGIN_PT],
    info: {
      title: normalizePdfText(prepared.docTitle || input.title),
      creator: 'SINDECON',
    },
    defaultStyle: {
      font: 'Roboto',
      fontSize: 10,
      color: `#${APUNTES_COLORS.bodyText}`,
    },
    footer: (currentPage: number, pageCount: number): Content => ({
      text: pageCount > 1 ? `Página ${currentPage} de ${pageCount}` : `Página ${currentPage}`,
      alignment: 'center',
      fontSize: 8,
      color: `#${APUNTES_COLORS.mutedGray}`,
      margin: [PAGE_MARGIN_PT, 12, PAGE_MARGIN_PT, 0],
    }),
    content,
  }
}

interface PdfMakeRuntime {
  createPdf: (def: TDocumentDefinitions) => {
    getBuffer: () => Promise<Uint8Array | ArrayBuffer>
  }
  addVirtualFileSystem?: (vfs: Record<string, string>) => void
  setFonts?: (fonts: Record<string, unknown>) => void
  setUrlAccessPolicy?: (cb: (url: string) => boolean) => void
  setLocalAccessPolicy?: (cb: (path: string) => boolean) => void
}

let cachedPdfMake: PdfMakeRuntime | null = null

function unwrapPdfMake(mod: unknown): PdfMakeRuntime {
  const record = mod as { createPdf?: unknown; default?: unknown }
  // En Node ESM el objeto Namespace de módulo es de solo lectura: priorizar .default mutable
  if (record?.default && typeof record.default === 'object') {
    return unwrapPdfMake(record.default)
  }
  if (typeof record?.createPdf === 'function') {
    return record as unknown as PdfMakeRuntime
  }
  return mod as PdfMakeRuntime
}

function unwrapVfs(mod: unknown): Record<string, string> {
  const record = mod as { default?: unknown; [key: string]: unknown }
  if (record?.default && typeof record.default === 'object') {
    return unwrapVfs(record.default)
  }
  return mod as Record<string, string>
}

async function getPdfMakeRuntime(): Promise<PdfMakeRuntime> {
  if (cachedPdfMake) return cachedPdfMake

  if (typeof window === 'undefined') {
    const nodeModuleId = 'pdfmake'
    const pdfMakeMod = await import(/* @vite-ignore */ nodeModuleId)
    const vfsMod = await import('pdfmake/build/vfs_fonts')
    const runtime = unwrapPdfMake(pdfMakeMod)
    const vfs = unwrapVfs(vfsMod)
    runtime.setUrlAccessPolicy?.((url) => url.startsWith('data:'))
    runtime.setLocalAccessPolicy?.(() => false)
    runtime.setFonts?.({
      Roboto: {
        normal: Buffer.from(vfs['Roboto-Regular.ttf'], 'base64'),
        bold: Buffer.from(vfs['Roboto-Medium.ttf'], 'base64'),
        italics: Buffer.from(vfs['Roboto-Italic.ttf'], 'base64'),
        bolditalics: Buffer.from(vfs['Roboto-MediumItalic.ttf'], 'base64'),
      },
    })
    cachedPdfMake = runtime
    return runtime
  }

  const pdfMakeMod = await import('pdfmake/build/pdfmake')
  const vfsMod = await import('pdfmake/build/vfs_fonts')
  const runtime = unwrapPdfMake(pdfMakeMod)
  const vfs = unwrapVfs(vfsMod)
  runtime.addVirtualFileSystem?.(vfs)
  cachedPdfMake = runtime
  return runtime
}

/** Genera un ZIP con cada artículo exportado en su propio archivo PDF separado. */
export async function buildPdfBatchZip(
  items: PdfBatchArticleInput[],
  options: PdfBatchExportOptions,
  helpers: PdfBatchAssetHelpers = {},
): Promise<JSZip> {
  const zip = new JSZip()
  const filenames = buildUniquePdfFilenames(items)
  const pdfMake = await getPdfMakeRuntime()

  // Caché compartida en el lote para evitar re-renderizar imágenes o diagramas repetidos
  const imageCache = new Map<string, Promise<string | null>>()
  const mermaidCache = new Map<string, Promise<string | null>>()
  const resolveBase = helpers.resolveImageDataUrl ?? defaultResolveImageDataUrl
  const renderMermaidBase = helpers.renderMermaidDataUrl ?? defaultRenderMermaidDataUrl

  const batchHelpers: PdfBatchAssetHelpers = {
    ...helpers,
    resolveImageDataUrl: (src) => {
      const cached = imageCache.get(src)
      if (cached) return cached
      const p = resolveBase(src)
      imageCache.set(src, p)
      return p
    },
    renderMermaidDataUrl: (code) => {
      const key = code.trim()
      const cached = mermaidCache.get(key)
      if (cached) return cached
      const p = renderMermaidBase(code)
      mermaidCache.set(key, p)
      return p
    },
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    helpers.onProgress?.({ current: i + 1, total: items.length, title: item.title })
    const docDef = await buildArticlePdfDefinition(item, options, batchHelpers)
    const created = pdfMake.createPdf(docDef)
    const rawBuffer = await created.getBuffer()
    const bytes = rawBuffer instanceof Uint8Array ? rawBuffer : new Uint8Array(rawBuffer)
    zip.file(filenames[i], bytes)
  }

  return zip
}

/** Genera y descarga el archivo .zip con N PDFs individuales. */
export async function downloadPdfBatchZip(
  items: PdfBatchArticleInput[],
  zipTitle: string,
  options: PdfBatchExportOptions,
  helpers: PdfBatchAssetHelpers = {},
): Promise<void> {
  const zip = await buildPdfBatchZip(items, options, helpers)
  const blob = await zip.generateAsync({ type: 'blob' })
  const safeZipName = sanitizeFileName(zipTitle || 'Apuntes-SINDECON')
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${safeZipName}.zip`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
