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
  groupEditorialUnits,
  parseMarkdownBlocks,
  prepareTemplateDocument,
  simplifyLatexMath,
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

const PAGE_MARGIN_X_PT = 34 // ~12mm
const PAGE_MARGIN_Y_PT = 36 // ~12.7mm
const PAGE_USABLE_HEIGHT_PT = 841.89 - PAGE_MARGIN_Y_PT * 2
const CONTENT_WIDTH_PT = 595.28 - PAGE_MARGIN_X_PT * 2
const COLUMN_GAP_PT = 16
const TWO_COL_WIDTH_PT = (CONTENT_WIDTH_PT - COLUMN_GAP_PT) / 2
const SAFE_FULL_COL_HEIGHT_PT = PAGE_USABLE_HEIGHT_PT - 28
const MIN_REMAINING_FOR_FLOW_PT = 75
const ROBOTO_LINE_HEIGHT_FACTOR = 1.172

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
  return normalizePdfText(simplifyLatexMath(latex))
}

function parseBasicSegmentsToPdfText(
  segment: string,
  baseStyle: Partial<ContentText> = {},
): ContentText[] {
  const tokens = segment.split(
    /(\$\$[\s\S]+?\$\$|\$(?!\s)(?=[^$\n]*(?:\\[a-zA-Z]+|[=<>±×÷≥≤≠≈^_]))[^$\n]+\$|\[[^\]\n]+\]\([^)\s]+\)|\*\*.*?\*\*|\*[^*\n]+?\*|`[^`\n]+?`)/g,
  )
  const out: ContentText[] = []

  for (const tok of tokens) {
    if (!tok) continue
    if (tok.startsWith('$$') && tok.endsWith('$$') && tok.length >= 5) {
      out.push({ ...baseStyle, text: simplifyInlineMath(tok.slice(2, -2)), italics: true })
      continue
    }
    if (tok.startsWith('$') && tok.endsWith('$') && tok.length >= 3) {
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

function isStandaloneVerticalArrowLine(line: string): 'down' | 'up' | null {
  const t = line.trim()
  if (/^[\u2193\u2B07][\uFE0E\uFE0F]?$/.test(t)) return 'down'
  if (/^[\u2191\u2B06][\uFE0E\uFE0F]?$/.test(t)) return 'up'
  return null
}

function createVerticalArrowCanvasNode(dir: 'down' | 'up', marginTop = 2): Content {
  const stem = { type: 'line' as const, x1: 5, y1: 0, x2: 5, y2: 8, lineWidth: 1, lineColor: '#475569' }
  const head =
    dir === 'down'
      ? [
          { type: 'line' as const, x1: 2.5, y1: 5.5, x2: 5, y2: 8, lineWidth: 1, lineColor: '#475569' },
          { type: 'line' as const, x1: 7.5, y1: 5.5, x2: 5, y2: 8, lineWidth: 1, lineColor: '#475569' },
        ]
      : [
          { type: 'line' as const, x1: 2.5, y1: 2.5, x2: 5, y2: 0, lineWidth: 1, lineColor: '#475569' },
          { type: 'line' as const, x1: 7.5, y1: 2.5, x2: 5, y2: 0, lineWidth: 1, lineColor: '#475569' },
        ]
  return {
    canvas: [stem, ...head],
    margin: [2, marginTop, 0, 2],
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
    const arrowDir = isStandaloneVerticalArrowLine(trimmed)
    if (arrowDir) {
      nodes.push(createVerticalArrowCanvasNode(arrowDir, idx === 0 ? 1 : 2))
      idx++
      continue
    }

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
          alignment: 'justify',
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
      alignment: 'justify',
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
      alignment: 'justify',
      lineHeight: 1.15,
      margin: [0, 1.5, 0, 1.5],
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

function computeTableWidths(
  headers: string[],
  rows: string[][],
  maxWidthPt: number = CONTENT_WIDTH_PT,
): string[] {
  const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 1)
  if (colCount === 1) return ['100%']
  const minWeight = colCount <= 4 ? 12 : 9

  const weights = Array.from({ length: colCount }, (_, colIdx) => {
    const cleanHeader = (headers[colIdx] ?? '').replace(/<br\s*\/?>/gi, ' ')
    const headerLen = cleanHeader.length
    let longestWordLen = cleanHeader
      .split(/\s+/)
      .reduce((m, w) => Math.max(m, w.length), 0)

    const maxCellLen = rows.reduce((max, r) => {
      const cell = (r[colIdx] ?? '').replace(/<br\s*\/?>/gi, '\n')
      const lines = cell.split('\n')
      for (const line of lines) {
        for (const word of line.split(/\s+/)) {
          if (word.length > longestWordLen) longestWordLen = word.length
        }
      }
      const longestLine = lines.reduce((m, line) => Math.max(m, line.length), 0)
      return Math.max(max, longestLine)
    }, 0)

    // Evitar que palabras médicas largas (ej. "Papanicolaou", "Colposcopía") se partan en columnas estrechas
    const cappedWordLen = Math.min(16, longestWordLen)
    const minPtForWord = cappedWordLen * 5.2 + 14
    const minWordWeight = (minPtForWord / Math.max(maxWidthPt, 120)) * (colCount * 22)
    const effective = Math.min(
      44,
      Math.max(headerLen + 2, Math.min(maxCellLen, 38), minWeight, minWordWeight),
    )
    return { effective, minPct: Math.min(44, (minPtForWord / Math.max(maxWidthPt, 120)) * 100) }
  })

  const totalWeight = weights.reduce((a, b) => a + b.effective, 0) || colCount
  const rawPcts = weights.map((w) => (w.effective / totalWeight) * 100)
  const totalMinPct = weights.reduce((a, b) => a + b.minPct, 0)

  if (totalMinPct <= 95) {
    // Garantizar el mínimo por palabra sin romper la suma 100%
    const finalPcts = [...rawPcts]
    let deficit = 0
    for (let i = 0; i < colCount; i++) {
      if (finalPcts[i] < weights[i].minPct) {
        deficit += weights[i].minPct - finalPcts[i]
        finalPcts[i] = weights[i].minPct
      }
    }
    if (deficit > 0) {
      const surplusIndices = finalPcts
        .map((p, idx) => ({ idx, spare: Math.max(0, p - weights[idx].minPct) }))
        .filter((s) => s.spare > 0)
      const totalSpare = surplusIndices.reduce((a, s) => a + s.spare, 0)
      if (totalSpare > 0) {
        for (const s of surplusIndices) {
          finalPcts[s.idx] -= (s.spare / totalSpare) * deficit
        }
      }
    }
    return finalPcts.map((p) => `${p.toFixed(1)}%`)
  }

  return rawPcts.map((p) => `${p.toFixed(1)}%`)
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

function decodeBase64Bytes(b64: string, maxBytes: number = 262144): Uint8Array | null {
  try {
    const sliceLen = Math.min(b64.length, Math.ceil((maxBytes * 4) / 3) + 4)
    const slice = b64.slice(0, sliceLen)
    const pad = slice.length % 4 === 0 ? slice : slice.slice(0, slice.length - (slice.length % 4))
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(pad, 'base64'))
    }
    const bin = atob(pad)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

function measurePngOrJpegDimensions(
  dataUrl: string,
): { width: number; height: number } | null {
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx === -1) return null
  const header = dataUrl.slice(0, commaIdx).toLowerCase()
  const bytes = decodeBase64Bytes(dataUrl.slice(commaIdx + 1))
  if (!bytes || bytes.length < 24) return null

  // PNG: firma + IHDR (bytes 16..23: width BE, height BE)
  if (header.includes('image/png') && bytes[0] === 0x89 && bytes[1] === 0x50) {
    const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0
    const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0
    if (width > 0 && height > 0) return { width, height }
  }

  // JPEG: recorrer marcadores hasta SOF0..SOF15 (excluyendo DHT=0xC4, JPG=0xC8, DAC=0xCC)
  if (header.includes('image/jpeg') && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++
        continue
      }
      const marker = bytes[offset + 1]
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      if (offset + 4 >= bytes.length) break
      const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3]
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc &&
        offset + 8 < bytes.length
      ) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6]
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8]
        if (width > 0 && height > 0) return { width, height }
      }
      if (segLen < 2) break
      offset += 2 + segLen
    }
  }

  return null
}

async function resolveArticleMedia(
  blocks: Block[],
  helpers: PdfBatchAssetHelpers,
): Promise<ResolvedMedia> {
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
  const imageDimensions = new Map<string, { width: number; height: number }>()
  await Promise.all(
    Array.from(imageSrcs).map(async (src) => {
      try {
        const dataUrl = await resolveImage(src)
        if (dataUrl) {
          images.set(src, dataUrl)
          const dims = measurePngOrJpegDimensions(dataUrl)
          if (dims) imageDimensions.set(src, dims)
        }
      } catch {
        // Ignorar imágenes inaccesibles
      }
    }),
  )

  const mermaids = new Map<string, string>()
  const mermaidDimensions = new Map<string, { width: number; height: number }>()
  for (const code of mermaidCodes) {
    try {
      const dataUrl = await renderMermaid(code)
      if (dataUrl) {
        mermaids.set(code, dataUrl)
        const dims = measurePngOrJpegDimensions(dataUrl)
        if (dims) mermaidDimensions.set(code, dims)
      }
    } catch {
      // Ignorar fallos de diagrama
    }
  }

  return { images, imageDimensions, mermaids, mermaidDimensions }
}

function blockToPdfContent(
  block: Block,
  media: {
    images: Map<string, string>
    imageDimensions?: Map<string, { width: number; height: number }>
    mermaids: Map<string, string>
    mermaidDimensions?: Map<string, { width: number; height: number }>
  },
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
        alignment: 'left',
        headlineLevel: block.level,
        margin: [0, block.level === 1 ? 8 : 7, 0, 3],
      }
      if (block.level === 1) {
        return {
          headlineLevel: 1,
          unbreakable: true,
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
          alignment: 'justify',
          margin: [10, 0, 0, 2],
        }
      }
      const trimmedPara = block.text.trim()
      if (/^\$\$[\s\S]{1,}\$\$$/.test(trimmedPara)) {
        return {
          text: renderInlineToPdfRuns(trimmedPara, { fontSize: 10, color: bodyColor }),
          alignment: 'center',
          lineHeight: 1.15,
          margin: [0, 3, 0, 5],
        }
      }
      const arrowParaDir = isStandaloneVerticalArrowLine(trimmedPara)
      if (arrowParaDir) {
        return createVerticalArrowCanvasNode(arrowParaDir, 2)
      }
      return {
        text: renderInlineToPdfRuns(block.text, { fontSize: 10, color: bodyColor }),
        alignment: 'justify',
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
            alignment: 'justify',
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
            alignment: 'justify',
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
    case 'blockquote': {
      const nonEmptyLines = block.text.split('\n').filter((line) => line.trim().length > 0)
      if (nonEmptyLines.length === 0) return null
      return {
        table: {
          widths: ['*'],
          dontBreakRows: true,
          body: [
            [
              {
                stack: nonEmptyLines.map((line) => {
                  const arrowDir = isStandaloneVerticalArrowLine(line)
                  if (arrowDir) return createVerticalArrowCanvasNode(arrowDir, 1)
                  return {
                    text: renderInlineToPdfRuns(line, {
                      fontSize: 9.5,
                      italics: true,
                      color: '#475569',
                    }),
                    alignment: 'justify',
                    margin: [0, 1, 0, 1],
                  }
                }),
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
          keepWithHeaderRows: block.rows.length > 0 ? 1 : undefined,
          dontBreakRows: true,
          widths: computeTableWidths(block.headers, block.rows, maxWidthPt),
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
          fit: [maxWidthPt, maxWidthPt > 300 ? 540 : 280],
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

interface ResolvedMedia {
  images: Map<string, string>
  imageDimensions: Map<string, { width: number; height: number }>
  mermaids: Map<string, string>
  mermaidDimensions: Map<string, { width: number; height: number }>
}

function unitToPdfNodes(
  unit: EditorialUnit,
  media: ResolvedMedia,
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

function estimateWrappedLines(
  text: string,
  boxWidthPt: number,
  charWidthPt: number,
): number {
  const charsPerLine = Math.max(8, Math.floor(Math.max(boxWidthPt, 28) / charWidthPt))
  return text
    .split(/\r?\n|<br\s*\/?>/i)
    .reduce((sum, line) => {
      const clean = line.replace(/[*_`~]/g, '').trim()
      return sum + Math.max(1, Math.ceil(clean.length / charsPerLine))
    }, 0)
}

function estimateFittedBoxHeightPt(
  dims: { width: number; height: number } | undefined,
  maxW: number,
  maxH: number,
  fallbackH: number,
): number {
  if (!dims || dims.width <= 0 || dims.height <= 0) return fallbackH
  const factor = dims.width / dims.height > maxW / maxH ? maxW / dims.width : maxH / dims.height
  return Math.min(maxH, dims.height * factor)
}

function estimateTableRowHeights(
  block: Extract<Block, { type: 'table' }>,
  colWidthPt: number,
): { headerH: number; rowHeights: number[]; totalH: number } {
  const pctStrs = computeTableWidths(block.headers, block.rows, colWidthPt)
  const colWidths = pctStrs.map((s) => (parseFloat(s) / 100) * colWidthPt)
  const colCount = colWidths.length
  const fontSize = colCount >= 5 ? 8.5 : 9
  const charWidth = fontSize * 0.51
  const lineH = fontSize * ROBOTO_LINE_HEIGHT_FACTOR

  const measureRow = (cells: string[]): number => {
    let maxLines = 1
    for (let c = 0; c < colCount; c++) {
      const cellW = Math.max(24, (colWidths[c] ?? colWidthPt / colCount) - 10)
      const lines = estimateWrappedLines(cells[c] ?? '', cellW, charWidth)
      if (lines > maxLines) maxLines = lines
    }
    return maxLines * lineH + 7
  }

  const headerH = measureRow(block.headers)
  const rowHeights = block.rows.map((r) => measureRow(r))
  const totalH = headerH + rowHeights.reduce((a, b) => a + b, 0) + 10.5
  return { headerH, rowHeights, totalH }
}

function estimateCalloutOrQuotePdfPt(
  block: Extract<Block, { type: 'callout' | 'blockquote' }>,
  colWidthPt: number,
): number {
  const lineH = 9.5 * ROBOTO_LINE_HEIGHT_FACTOR
  const charW = 9.5 * 0.485

  if (block.type === 'blockquote') {
    const nonEmpty = block.text.split('\n').filter((l) => l.trim().length > 0)
    if (nonEmpty.length === 0) return 0
    const innerW = Math.max(80, colWidthPt - 17.5)
    const bodyH = nonEmpty.reduce((sum, l) => {
      if (isStandaloneVerticalArrowLine(l)) return sum + 12
      return sum + estimateWrappedLines(l, innerW, charW) * lineH + 2
    }, 0)
    return bodyH + 17
  }

  const innerW = Math.max(80, colWidthPt - 15)
  const isInlineStyle =
    block.inlineFormat ||
    (!block.hasCustomTitle &&
      (block.kind === 'example' ||
        block.kind === 'tip' ||
        block.kind === 'warning' ||
        block.kind === 'definition'))

  let bodyH = 0
  let restLines = block.text ? block.text.split('\n').filter((l) => l.trim().length > 0) : []

  if (isInlineStyle) {
    const first = restLines[0] ?? ''
    if (/^(?:[-*+]|\d+\.)\s+/.test(first.trim())) {
      const titleLabel = block.title.endsWith(':') ? block.title : `${block.title}:`
      bodyH += estimateWrappedLines(titleLabel, innerW, charW) * lineH + 2
    } else {
      const titleLabel = block.title.endsWith(':') ? block.title : `${block.title}:`
      const combined = first ? `${titleLabel} ${first}` : titleLabel
      bodyH += estimateWrappedLines(combined, innerW, charW) * lineH
      restLines = restLines.slice(1)
    }
  } else {
    bodyH += estimateWrappedLines(block.title, innerW, charW * 1.05) * lineH + (restLines.length > 0 ? 2 : 0)
  }

  let idx = 0
  while (idx < restLines.length) {
    const trimmed = restLines[idx].trim()
    if (isStandaloneVerticalArrowLine(trimmed)) {
      bodyH += 12 + (idx === 0 ? 1 : 2)
      idx++
      continue
    }
    const bulletMatch = trimmed.match(/^(?:[-*+]|\d+\.)\s+(.*)$/)
    if (bulletMatch) {
      const isOrdered = /^\d+\./.test(trimmed)
      bodyH += 4 // ul/ol margin [6, 2, 0, 2]
      while (idx < restLines.length) {
        const curr = restLines[idx].trim()
        const m = isOrdered ? curr.match(/^\d+\.\s+(.*)$/) : curr.match(/^[-*+]\s+(.*)$/)
        if (!m) break
        bodyH += estimateWrappedLines(m[1], Math.max(60, innerW - 18), charW) * lineH + 2
        idx++
      }
      continue
    }
    bodyH += estimateWrappedLines(restLines[idx], innerW, charW) * lineH + (idx === 0 ? 0 : 3)
    idx++
  }

  return Math.max(24, bodyH + 16)
}

function estimateBlockPdfPt(
  block: Block,
  media: ResolvedMedia,
  colWidthPt: number,
): number {
  switch (block.type) {
    case 'header': {
      const fontSize =
        block.level === 1 ? 15.5 : block.level === 2 ? 13 : block.level === 3 ? 11 : 10
      const lines = estimateWrappedLines(block.text, colWidthPt, fontSize * 0.49)
      return lines * (fontSize * ROBOTO_LINE_HEIGHT_FACTOR) + (block.level === 1 ? 15.75 : 10)
    }
    case 'paragraph': {
      if (isStandaloneVerticalArrowLine(block.text.trim())) return 12
      if (block.variant === 'subtitle') {
        return (
          estimateWrappedLines(block.text, colWidthPt, 9.5 * 0.48) *
            (9.5 * ROBOTO_LINE_HEIGHT_FACTOR) +
          6
        )
      }
      if (block.variant === 'caption') {
        return (
          estimateWrappedLines(block.text, colWidthPt, 8.5 * 0.48) *
            (8.5 * ROBOTO_LINE_HEIGHT_FACTOR) +
          6
        )
      }
      if (block.variant === 'secondary') {
        return (
          estimateWrappedLines(block.text, colWidthPt, 9 * 0.48) *
            (9 * ROBOTO_LINE_HEIGHT_FACTOR) +
          4
        )
      }
      if (block.variant === 'bibliography') {
        return (
          estimateWrappedLines(block.text, Math.max(60, colWidthPt - 10), 8.5 * 0.48) *
            (8.5 * ROBOTO_LINE_HEIGHT_FACTOR) +
          2
        )
      }
      const trimmedPara = block.text.trim()
      const lineAdvance = 10 * 1.15 * ROBOTO_LINE_HEIGHT_FACTOR
      if (/^\$\$[\s\S]{1,}\$\$$/.test(trimmedPara)) {
        return estimateWrappedLines(trimmedPara, colWidthPt, 4.78) * lineAdvance + 8
      }
      return estimateWrappedLines(block.text, colWidthPt, 4.78) * lineAdvance + 4.5
    }
    case 'list': {
      if (block.isBibliography) {
        const start = block.startNumber ?? 1
        const bibLineH = 8.5 * ROBOTO_LINE_HEIGHT_FACTOR
        const itemsH = block.items.reduce(
          (acc, it, idx) =>
            acc +
            estimateWrappedLines(`${start + idx}. ${it.text}`, colWidthPt, 8.5 * 0.48) * bibLineH +
            2,
          0,
        )
        return itemsH + 4
      }
      const listLineH = 10 * 1.15 * ROBOTO_LINE_HEIGHT_FACTOR
      const sumItems = (items: NestedListItem[], depth: number, marginBottom: number): number =>
        items.reduce(
          (acc, it) =>
            acc +
            estimateWrappedLines(it.text, Math.max(60, colWidthPt - 21 - depth * 12), 4.78) *
              listLineH +
            3 +
            (it.children.length > 0 ? sumItems(it.children, depth + 1, 1) : 0),
          0,
        ) + marginBottom
      return sumItems(block.items, 0, 4)
    }
    case 'callout':
    case 'blockquote':
      return estimateCalloutOrQuotePdfPt(block, colWidthPt)
    case 'table':
      return estimateTableRowHeights(block, colWidthPt).totalH
    case 'image': {
      const maxH = colWidthPt > 300 ? 340 : 250
      const dims = media.imageDimensions.get(block.src)
      return estimateFittedBoxHeightPt(dims, colWidthPt, maxH, 190) + 11
    }
    case 'image-placeholder':
      return 90
    case 'mermaid': {
      const maxH = colWidthPt > 300 ? 540 : 280
      const dims = media.mermaidDimensions.get(block.code.trim())
      return estimateFittedBoxHeightPt(dims, colWidthPt, maxH, colWidthPt > 300 ? 340 : 220) + 12
    }
    case 'columns': {
      const colCount = Math.min(Math.max(block.columns.length, 1), 4)
      const colW = (colWidthPt - COLUMN_GAP_PT * (colCount - 1)) / colCount
      const maxH = block.columns.slice(0, colCount).reduce(
        (max, colBlocks) =>
          Math.max(
            max,
            colBlocks.reduce((sum, b) => sum + estimateBlockPdfPt(b, media, colW), 0),
          ),
        0,
      )
      return maxH + 8
    }
    default:
      return 30
  }
}

function estimateUnitPdfPt(
  unit: EditorialUnit,
  media: ResolvedMedia,
  colWidthPt: number = TWO_COL_WIDTH_PT,
): number {
  return unit.blocks.reduce((sum, b) => sum + estimateBlockPdfPt(b, media, colWidthPt), 0)
}

interface FlowGroup {
  units: EditorialUnit[]
  height: number
  keepTogether: boolean
}

function buildFlowGroups(
  units: EditorialUnit[],
  media: ResolvedMedia,
  colWidthPt: number,
): FlowGroup[] {
  const groups: FlowGroup[] = []
  let i = 0
  while (i < units.length) {
    const curr = units[i]
    // Mantener unida toda cadena de encabezados consecutivos (ej. ## Casos + ### Caso 1) con su bloque inicial
    if (curr.blocks[0]?.type === 'header') {
      const chained: EditorialUnit[] = [curr]
      let j = i + 1
      while (j < units.length && units[j].blocks[0]?.type === 'header') {
        chained.push(units[j])
        j++
      }
      if (j < units.length && units[j].kind !== 'hr') {
        chained.push(units[j])
        j++
      }
      const totalH = chained.reduce((sum, u) => sum + estimateUnitPdfPt(u, media, colWidthPt), 0)
      groups.push({
        units: chained,
        height: totalH,
        keepTogether: chained.length > 1 && totalH <= 380,
      })
      i = j
      continue
    }
    const h = estimateUnitPdfPt(curr, media, colWidthPt)
    groups.push({
      units: [curr],
      height: h,
      keepTogether: false,
    })
    i += 1
  }
  return groups
}

function renderFlowGroupToPdfNodes(
  group: FlowGroup,
  media: ResolvedMedia,
  maxWidthPt: number,
): Content[] {
  const nodes = group.units.flatMap((u) => unitToPdfNodes(u, media, maxWidthPt))
  if (nodes.length > 1 && group.keepTogether) {
    return [{ stack: nodes, unbreakable: true }]
  }
  return nodes
}

interface BalancedSplitResult {
  splitIndex: number
  leftHeight: number
  rightHeight: number
  maxColHeight: number
}

function computeBalancedSplit(
  groups: FlowGroup[],
  maxAllowedPt?: number,
): BalancedSplitResult {
  if (groups.length <= 1) {
    const h = groups[0]?.height ?? 0
    return { splitIndex: groups.length, leftHeight: h, rightHeight: 0, maxColHeight: h }
  }

  const total = groups.reduce((a, g) => a + g.height, 0)
  const target = total / 2

  let bestSplit = Math.ceil(groups.length / 2)
  let minMaxCol = Infinity
  const candidates: Array<{ i: number; leftSum: number; maxCol: number }> = []
  let leftSum = 0

  for (let i = 1; i < groups.length; i++) {
    leftSum += groups[i - 1].height
    const rightSum = total - leftSum
    const maxCol = Math.max(leftSum, rightSum)
    candidates.push({ i, leftSum, maxCol })
    if (maxCol < minMaxCol) {
      minMaxCol = maxCol
      bestSplit = i
    }
  }

  // En empates cercanos (<= 12pt) dentro de la capacidad de página, priorizar columna izquierda >= derecha
  for (const c of candidates) {
    const fitsCap = maxAllowedPt === undefined || c.maxCol <= maxAllowedPt
    if (fitsCap && c.maxCol <= minMaxCol + 12 && c.leftSum >= target) {
      bestSplit = c.i
      break
    }
  }

  const leftHeight = groups.slice(0, bestSplit).reduce((a, g) => a + g.height, 0)
  const rightHeight = groups.slice(bestSplit).reduce((a, g) => a + g.height, 0)
  return {
    splitIndex: bestSplit,
    leftHeight,
    rightHeight,
    maxColHeight: Math.max(leftHeight, rightHeight),
  }
}

function balanceFlowGroupBandToColumns(
  groups: FlowGroup[],
  media: ResolvedMedia,
  split: BalancedSplitResult,
  forceUnbreakable: boolean,
): ContentColumns {
  if (groups.length <= 1) {
    const bandHeight = groups[0]?.height ?? 0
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
      ...(bandHeight > 0 && bandHeight <= 480 && forceUnbreakable ? { unbreakable: true } : {}),
    }
  }

  const leftNodes = groups
    .slice(0, split.splitIndex)
    .flatMap((g) => renderFlowGroupToPdfNodes(g, media, TWO_COL_WIDTH_PT))
  const rightNodes = groups
    .slice(split.splitIndex)
    .flatMap((g) => renderFlowGroupToPdfNodes(g, media, TWO_COL_WIDTH_PT))

  return {
    columns: [
      { width: '*', stack: leftNodes },
      { width: '*', stack: rightNodes },
    ],
    columnGap: COLUMN_GAP_PT,
    margin: [0, 0, 0, 4],
    // Evitar que bandas de 2 columnas que caben dentro de una página se partan en paralelo entre hojas
    ...(forceUnbreakable && split.maxColHeight <= 560 ? { unbreakable: true } : {}),
  }
}

interface FlowLayoutState {
  usedPagePt: number
  pendingPageBreak: boolean
}

function advancePageCursorForTable(
  usedPagePt: number,
  metrics: { headerH: number; rowHeights: number[] },
  extraLeadPt: number,
): number {
  let y = usedPagePt + extraLeadPt + metrics.headerH
  for (const rowH of metrics.rowHeights) {
    if (y + rowH > PAGE_USABLE_HEIGHT_PT - 10) {
      y = metrics.headerH + rowH
    } else {
      y += rowH
    }
  }
  return Math.min(PAGE_USABLE_HEIGHT_PT, y + 10)
}

function flushFlowBand(
  flowUnits: EditorialUnit[],
  media: ResolvedMedia,
  state: FlowLayoutState,
  appendBodyNodes: (nodes: Content[]) => void,
): void {
  if (flowUnits.length === 0) return

  const groups = buildFlowGroups(flowUnits, media, TWO_COL_WIDTH_PT)
  let cursor = 0

  while (cursor < groups.length) {
    let remainingPagePt = Math.max(0, PAGE_USABLE_HEIGHT_PT - state.usedPagePt)
    const minColNeed = Math.min(MIN_REMAINING_FOR_FLOW_PT, groups[cursor].height + 16)

    if (state.usedPagePt > 0 && remainingPagePt < minColNeed) {
      state.pendingPageBreak = true
      state.usedPagePt = 0
      remainingPagePt = PAGE_USABLE_HEIGHT_PT
    }

    const safetyMarginPt = state.usedPagePt === 0 ? 28 : 16
    const colCap = Math.min(
      SAFE_FULL_COL_HEIGHT_PT,
      Math.max(0, remainingPagePt - safetyMarginPt),
    )

    const bandGroups: FlowGroup[] = [groups[cursor]]
    let split = computeBalancedSplit(bandGroups, colCap)

    if (state.usedPagePt > 0 && split.maxColHeight > colCap) {
      state.pendingPageBreak = true
      state.usedPagePt = 0
      continue
    }

    let nextIdx = cursor + 1
    while (nextIdx < groups.length) {
      const candidate = [...bandGroups, groups[nextIdx]]
      const candidateSplit = computeBalancedSplit(candidate, colCap)
      if (candidateSplit.maxColHeight > colCap) break
      bandGroups.push(groups[nextIdx])
      split = candidateSplit
      nextIdx++
    }

    const forceUnbreakable = split.maxColHeight > 0 && split.maxColHeight <= 560
    appendBodyNodes([balanceFlowGroupBandToColumns(bandGroups, media, split, forceUnbreakable)])

    cursor = nextIdx
    if (cursor < groups.length) {
      state.pendingPageBreak = true
      state.usedPagePt = 0
    } else {
      state.usedPagePt = Math.min(PAGE_USABLE_HEIGHT_PT, state.usedPagePt + split.maxColHeight + 4)
    }
  }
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
  const layoutState: FlowLayoutState = {
    usedPagePt: 0,
    pendingPageBreak: false,
  }
  if (options.includeHeader) {
    layoutState.usedPagePt += 34 + (prepared.docSubtitle ? 18 : 0)
  }
  if (options.includeTags && input.tags && input.tags.length > 0) {
    layoutState.usedPagePt += 18
  }
  let hasBodyContent = false

  const appendBodyNodes = (nodes: Content[]) => {
    if (nodes.length === 0) return
    if (layoutState.pendingPageBreak && hasBodyContent) {
      const first = nodes[0]
      if (typeof first === 'object' && first !== null) {
        ;(first as { pageBreak?: 'before' | 'after' }).pageBreak = 'before'
      }
      layoutState.pendingPageBreak = false
    }
    hasBodyContent = true
    content.push(...nodes)
  }

  if (options.columns === '1') {
    let sectionBuffer: EditorialUnit[] = []
    const flushSection = () => {
      if (sectionBuffer.length === 0) return
      const groups = buildFlowGroups(sectionBuffer, media, CONTENT_WIDTH_PT)
      for (const group of groups) {
        appendBodyNodes(renderFlowGroupToPdfNodes(group, media, CONTENT_WIDTH_PT))
      }
      sectionBuffer = []
    }
    for (const unit of units) {
      if (unit.kind === 'hr') {
        flushSection()
        if (hasBodyContent) layoutState.pendingPageBreak = true
        continue
      }
      sectionBuffer.push(unit)
    }
    flushSection()
  } else {
    let flowBuffer: EditorialUnit[] = []
    const flushBuffer = () => {
      if (flowBuffer.length === 0) return
      flushFlowBand(flowBuffer, media, layoutState, appendBodyNodes)
      flowBuffer = []
    }

    for (const unit of units) {
      if (unit.kind === 'hr') {
        flushBuffer()
        if (hasBodyContent) {
          layoutState.pendingPageBreak = true
          layoutState.usedPagePt = 0
        }
        continue
      }
      if (unit.kind === 'fullwidth') {
        // Si justo antes de un bloque ancho venían encabezados sueltos, mantenerlos unidos
        const trailingHeaders: EditorialUnit[] = []
        while (
          flowBuffer.length > 0 &&
          flowBuffer[flowBuffer.length - 1].blocks[0]?.type === 'header'
        ) {
          trailingHeaders.unshift(flowBuffer.pop()!)
        }
        flushBuffer()
        const fullNodes = [
          ...trailingHeaders.flatMap((h) => unitToPdfNodes(h, media, CONTENT_WIDTH_PT)),
          ...unitToPdfNodes(unit, media, CONTENT_WIDTH_PT),
        ]
        const trailingH = trailingHeaders.reduce(
          (sum, h) => sum + estimateUnitPdfPt(h, media, CONTENT_WIDTH_PT),
          0,
        )
        const unitH = estimateUnitPdfPt(unit, media, CONTENT_WIDTH_PT)
        const totalFullH = trailingH + unitH
        const remainingPt = Math.max(0, PAGE_USABLE_HEIGHT_PT - layoutState.usedPagePt)

        const tableBlock = unit.blocks.find(
          (b): b is Extract<Block, { type: 'table' }> => b.type === 'table',
        )
        const hasKeepableVisual = unit.blocks.some(
          (b) => b.type === 'image' || b.type === 'image-placeholder' || b.type === 'mermaid',
        )
        const keepFullTogether =
          hasKeepableVisual || (tableBlock !== undefined && tableBlock.rows.length <= 6)

        if (keepFullTogether) {
          if (layoutState.usedPagePt > 0 && totalFullH > remainingPt - 10) {
            layoutState.pendingPageBreak = true
            layoutState.usedPagePt = 0
          }
          if (fullNodes.length > 1 && totalFullH <= 620) {
            appendBodyNodes([{ stack: fullNodes, unbreakable: true }])
          } else {
            appendBodyNodes(fullNodes)
          }
          layoutState.usedPagePt = Math.min(
            PAGE_USABLE_HEIGHT_PT,
            layoutState.usedPagePt + totalFullH,
          )
        } else if (tableBlock) {
          const metrics = estimateTableRowHeights(tableBlock, CONTENT_WIDTH_PT)
          const extraLeadPt = totalFullH - metrics.totalH
          const minRowsOnPage = Math.min(3, metrics.rowHeights.length)
          const minStartPt =
            extraLeadPt +
            metrics.headerH +
            metrics.rowHeights.slice(0, minRowsOnPage).reduce((a, b) => a + b, 0) +
            10

          if (layoutState.usedPagePt > 0 && remainingPt < minStartPt) {
            layoutState.pendingPageBreak = true
            layoutState.usedPagePt = 0
          }
          appendBodyNodes(fullNodes)
          layoutState.usedPagePt = advancePageCursorForTable(
            layoutState.usedPagePt,
            metrics,
            extraLeadPt,
          )
        } else {
          if (layoutState.usedPagePt > 0 && totalFullH > remainingPt - 10 && totalFullH <= 650) {
            layoutState.pendingPageBreak = true
            layoutState.usedPagePt = 0
          }
          appendBodyNodes(fullNodes)
          layoutState.usedPagePt =
            layoutState.usedPagePt + totalFullH <= PAGE_USABLE_HEIGHT_PT
              ? layoutState.usedPagePt + totalFullH
              : (layoutState.usedPagePt + totalFullH) % PAGE_USABLE_HEIGHT_PT
        }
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
    pageMargins: [PAGE_MARGIN_X_PT, PAGE_MARGIN_Y_PT, PAGE_MARGIN_X_PT, PAGE_MARGIN_Y_PT],
    info: {
      title: normalizePdfText(prepared.docTitle || input.title),
      creator: 'SINDECON',
    },
    defaultStyle: {
      font: 'Roboto',
      fontSize: 10,
      color: `#${APUNTES_COLORS.bodyText}`,
    },
    pageBreakBefore: (currentNode, nodeQueries) => {
      // Evitar encabezados huérfanos al pie de página (p. ej. sobre una tabla que salta a la siguiente página),
      // sin duplicar salto si el siguiente nodo ya inicia explícitamente página nueva.
      if (currentNode.headlineLevel && currentNode.headlineLevel > 0) {
        const nextPageNodes = nodeQueries.getNodesOnNextPage()
        if (nextPageNodes.length === 0) return false
        const nextFirst = nextPageNodes[0] as { pageBreak?: string } | undefined
        if (nextFirst?.pageBreak === 'before') return false
        return nodeQueries.getFollowingNodesOnPage().length === 0
      }
      return false
    },
    footer: (currentPage: number, pageCount: number): Content => ({
      text: pageCount > 1 ? `Página ${currentPage} de ${pageCount}` : `Página ${currentPage}`,
      alignment: 'center',
      fontSize: 8,
      color: `#${APUNTES_COLORS.mutedGray}`,
      margin: [PAGE_MARGIN_X_PT, 10, PAGE_MARGIN_X_PT, 0],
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
