import { describe, it, expect } from 'vitest'
import { deflateSync } from 'node:zlib'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import {
  buildArticlePdfDefinition,
  buildPdfBatchZip,
  buildUniquePdfFilenames,
  normalizePdfText,
} from './pdfBatchExport'

// PNG válido 1x1 blanco para probar inserción de assets y diagramas Mermaid en Node
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

function pngCrc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const payload = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(pngCrc32(payload), 0)
  return Buffer.concat([len, payload, crc])
}

function makeSolidPngDataUrl(width: number, height: number): string {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rowBytes = 1 + width * 3
  const raw = Buffer.alloc(rowBytes * height, 240)
  for (let y = 0; y < height; y++) raw[y * rowBytes] = 0
  const idat = deflateSync(raw)
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}

async function extractPdfPositionedLines(
  bytes: Uint8Array,
): Promise<{ numPages: number; lines: Array<{ page: number; x: number; y: number; text: string }> }> {
  const doc = await pdfjsLib.getDocument({ data: bytes, verbosity: 0 }).promise
  const lines: Array<{ page: number; x: number; y: number; text: string }> = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const textContent = await page.getTextContent()
    const lineMap = new Map<string, { page: number; x: number; y: number; parts: string[] }>()
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str) continue
      const x = item.transform[4]
      const y = item.transform[5]
      const colBucket = x < 290 ? 'L' : 'R'
      const key = `${p}-${colBucket}-${Math.round(y / 2)}`
      const existing = lineMap.get(key)
      if (existing) {
        existing.parts.push(item.str)
        existing.x = Math.min(existing.x, x)
      } else {
        lineMap.set(key, { page: p, x, y, parts: [item.str] })
      }
    }
    for (const entry of lineMap.values()) {
      lines.push({
        page: entry.page,
        x: entry.x,
        y: entry.y,
        text: entry.parts.join('').replace(/\s+/g, ' ').trim(),
      })
    }
  }
  await doc.destroy()
  return { numPages: doc.numPages, lines }
}

async function extractPdfText(bytes: Uint8Array): Promise<{ numPages: number; pageTexts: string[] }> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes, verbosity: 0 })
  const doc = await loadingTask.promise
  const pageTexts: string[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    const strings = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .filter(Boolean)
    pageTexts.push(strings.join(' ').replace(/\s+/g, ' ').trim())
  }
  await doc.destroy()
  return { numPages: doc.numPages, pageTexts }
}

describe('pdfBatchExport - Múltiples PDFs separados y pie de página', () => {
  it('sanitiza y genera nombres de archivo .pdf únicos sin colisiones', () => {
    const names = buildUniquePdfFilenames([
      { title: 'VPPB / Maniobras: Epley?' },
      { title: 'vppb - maniobras- epley-' },
      { title: 'VPPB / Maniobras: Epley?' },
      { title: '   ' },
    ])

    expect(names).toEqual([
      'VPPB - Maniobras- Epley-.pdf',
      'vppb - maniobras- epley- (2).pdf',
      'VPPB - Maniobras- Epley- (3).pdf',
      'sin-titulo.pdf',
    ])
  })

  it('normaliza flechas y emojis no soportados preservando glifos médicos y acentos en español', () => {
    const cleaned = normalizePdfText('💡 Paciente con ↑ PA y β-hCG ≥ 1500 → eco TV (37°C ± 0.5)')
    expect(cleaned).not.toContain('💡')
    expect(cleaned).not.toContain('→')
    expect(cleaned).not.toContain('↑')
    expect(cleaned).toContain('β-hCG ≥ 1500 -> eco TV (37°C ± 0.5)')
    expect(cleaned).toContain('(sube) PA')
  })

  it('construye definición con bloques de 2 columnas, tablas anchas a 1 columna y pie Página X de Y', async () => {
    const md = [
      '# Síndrome Vestibular',
      '@SUBTÍTULO: Otorrinolaringología · Apuntes 5to-2',
      '',
      '## Clínica',
      'Primer párrafo clínico con **negrita** y $\\beta\\text{-hCG} \\ge 1500$.',
      '',
      '> [!PERLA]',
      '> Dix-Hallpike → diagnóstico; Epley → tratamiento.',
      '',
      '> [!ANCHO COMPLETO]',
      '',
      '| Criterio | Conducta |',
      '| --- | --- |',
      '| Canal posterior | Maniobra de Epley |',
      '',
      '```mermaid',
      'flowchart TD',
      'A-->B',
      '```',
      '',
      '![Audiometría](asset://audio-1)',
      '*FIGURA:* Curva característica.',
    ].join('\n')

    const def = await buildArticlePdfDefinition(
      {
        id: 'art-1',
        title: 'Síndrome Vestibular',
        markdown: md,
        folderPath: 'Otorrinolaringología',
        tags: ['vertigo', 'orl'],
      },
      { columns: '2', includeHeader: true, includeTags: true },
      {
        resolveImageDataUrl: async (src) => (src === 'asset://audio-1' ? SAMPLE_PNG_DATA_URL : null),
        renderMermaidDataUrl: async () => SAMPLE_PNG_DATA_URL,
      },
    )

    expect(def.pageSize).toBe('A4')
    expect(typeof def.footer).toBe('function')
    const footerMulti = (def.footer as (c: number, t: number) => { text: string })(2, 5)
    expect(footerMulti.text).toBe('Página 2 de 5')
    const footerSingle = (def.footer as (c: number, t: number) => { text: string })(1, 1)
    expect(footerSingle.text).toBe('Página 1')

    const contentArr = Array.isArray(def.content) ? def.content : []
    expect(contentArr.some((node) => typeof node === 'object' && node !== null && 'columns' in node)).toBe(true)
    expect(contentArr.some((node) => typeof node === 'object' && node !== null && 'table' in node)).toBe(true)
  })

  it('empaqueta múltiples artículos como archivos .pdf separados dentro de un .zip con pie de página real', async () => {
    const progressEvents: number[] = []
    const zip = await buildPdfBatchZip(
      [
        {
          id: 'n1',
          title: 'Metrorragias',
          markdown: '# Metrorragias\n\n## Manejo\nEstabilización hemodinámica → líquidos IV.\n\n---\n\n## Segunda hoja\nControl ecográfico posterior.',
          folderPath: 'Ginecología',
        },
        {
          id: 'n2',
          title: 'Metrorragias',
          markdown: '# Metrorragias\n\nSegundo archivo separado con nombre único.',
        },
      ],
      { columns: '2', includeHeader: true, includeTags: false },
      {
        onProgress: (p) => progressEvents.push(p.current),
      },
    )

    expect(progressEvents).toEqual([1, 2])

    const entryNames = Object.keys(zip.files).sort()
    expect(entryNames).toEqual(['Metrorragias (2).pdf', 'Metrorragias.pdf'])

    const pdf1Bytes = await zip.file('Metrorragias.pdf')!.async('uint8array')
    const pdf2Bytes = await zip.file('Metrorragias (2).pdf')!.async('uint8array')

    expect(new TextDecoder().decode(pdf1Bytes.slice(0, 5))).toBe('%PDF-')
    expect(new TextDecoder().decode(pdf2Bytes.slice(0, 5))).toBe('%PDF-')

    const parsed1 = await extractPdfText(pdf1Bytes)
    expect(parsed1.numPages).toBe(2)
    expect(parsed1.pageTexts[0]).toContain('Página 1 de 2')
    expect(parsed1.pageTexts[1]).toContain('Página 2 de 2')
    expect(parsed1.pageTexts[0]).toContain('->')

    const parsed2 = await extractPdfText(pdf2Bytes)
    expect(parsed2.numPages).toBe(1)
    expect(parsed2.pageTexts[0]).toContain('Página 1')
  })

  it('reutiliza caché de diagramas Mermaid e imágenes en un mismo lote y normaliza <br/> en tablas', async () => {
    let mermaidRenderCalls = 0
    let imageResolveCalls = 0

    const sharedMd = [
      '# Protocolo Repetido',
      '',
      '| Fármaco | Dosis |',
      '| --- | --- |',
      '| Adrenalina | 1 mg IV<br/>cada 3-5 min |',
      '',
      '![ECG](asset://ecg-shared)',
      '',
      '```mermaid',
      'flowchart TD',
      '  A-->B',
      '```',
    ].join('\n')

    const zip = await buildPdfBatchZip(
      [
        { id: 'r1', title: 'Nota 1', markdown: sharedMd },
        { id: 'r2', title: 'Nota 2', markdown: sharedMd },
      ],
      { columns: '2', includeHeader: true, includeTags: false },
      {
        resolveImageDataUrl: async () => {
          imageResolveCalls++
          return SAMPLE_PNG_DATA_URL
        },
        renderMermaidDataUrl: async () => {
          mermaidRenderCalls++
          return SAMPLE_PNG_DATA_URL
        },
      },
    )

    expect(imageResolveCalls).toBe(1)
    expect(mermaidRenderCalls).toBe(1)

    const bytes1 = await zip.file('Nota 1.pdf')!.async('uint8array')
    const parsed = await extractPdfText(bytes1)
    expect(parsed.pageTexts[0]).not.toContain('<br/>')
    expect(parsed.pageTexts[0]).toContain('cada 3-5 min')
  })

  it('agrupa encabezado con imagen siguiente para no dejarlo huérfano en otra columna o página', async () => {
    const md = [
      '# Prueba Layout',
      '',
      '```mermaid',
      'flowchart TD',
      '  A-->B',
      '```',
      '',
      '## Electrocardiograma',
      '![ECG](asset://ecg-1)',
      '*FIGURA 1:* Trazado normal.',
    ].join('\n')

    const def = await buildArticlePdfDefinition(
      { id: 'orphan-test', title: 'Prueba Layout', markdown: md },
      { columns: '2', includeHeader: true, includeTags: false },
      {
        resolveImageDataUrl: async () => SAMPLE_PNG_DATA_URL,
        renderMermaidDataUrl: async () => SAMPLE_PNG_DATA_URL,
      },
    )

    const content = Array.isArray(def.content) ? def.content : []
    const lastCol = content[content.length - 1] as { columns?: Array<{ stack?: unknown[] }> }
    expect(lastCol.columns).toBeDefined()
    expect(lastCol.columns?.[0]?.stack?.length).toBe(1)
    const groupedStack = lastCol.columns?.[0]?.stack?.[0] as { unbreakable?: boolean; stack?: unknown[] }
    expect(groupedStack.unbreakable).toBe(true)
    expect(groupedStack.stack?.length).toBeGreaterThanOrEqual(2)
  })

  it('justifica párrafos y listas, protege tablas con keepWithHeaderRows y evita partir palabras clave', async () => {
    const md = [
      '# Texto Justificado',
      '',
      'Párrafo clínico de prueba suficientemente largo para justificar márgenes correctamente.',
      '',
      '- Elemento de lista clínico justificado.',
      '',
      '| Examen | Función |',
      '| --- | --- |',
      '| Papanicolaou | Tamizaje de alteraciones citológicas en mujeres entre 25 y 64 años |',
      '| Colposcopía | Identificación de lesiones cervicales sospechosas en zona de transformación |',
    ].join('\n')

    const def = await buildArticlePdfDefinition(
      { id: 'just-1', title: 'Texto Justificado', markdown: md },
      { columns: '2', includeHeader: true, includeTags: false },
    )

    expect(typeof def.pageBreakBefore).toBe('function')
    const serialized = JSON.stringify(def.content)
    expect(serialized).toContain('"alignment":"justify"')
    expect(serialized).toContain('"keepWithHeaderRows":1')

    const findTable = (node: unknown): { widths?: string[] } | null => {
      if (!node || typeof node !== 'object') return null
      if ('table' in node && (node as { table?: { widths?: string[] } }).table) {
        return (node as { table: { widths?: string[] } }).table
      }
      if (Array.isArray(node)) {
        for (const item of node) {
          const found = findTable(item)
          if (found) return found
        }
      } else {
        for (const v of Object.values(node)) {
          const found = findTable(v)
          if (found) return found
        }
      }
      return null
    }

    const tbl = findTable(def.content)
    const firstColPct = parseFloat((tbl?.widths?.[0] ?? '0').replace('%', ''))
    expect(firstColPct).toBeGreaterThanOrEqual(28)
  })

  it('mantiene flujo vertical continuo izquierda->derecha por hoja sin zigzags intermedios y ancla tablas anchas debajo del texto previo', async () => {
    const preParas = Array.from({ length: 10 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0')
      return `## Sección P${n}\nBloque clínico S${n} con explicación fisiopatológica detallada y manejo obstétrico inicial para ocupar altura real en una columna de dos.`
    }).join('\n\n')

    const md = [
      '# Embarazo Gemelar',
      '@SUBTÍTULO: Ginecología y Obstetricia',
      '',
      preParas,
      '',
      'Cierre previo a tabla completa para asegurar separación de unidad.',
      '',
      '| División posfecundación | Tipo monocigótico | Frecuencia |',
      '| --- | --- | --- |',
      '| Días 1-3 | Bicorial-biamniótico | 20-30% |',
      '| Días 4-8 | Monocorial-biamniótico | 70-80% |',
      '',
      'Texto posterior A después de la tabla completa para verificar orden estricto debajo.',
      '',
      'Texto posterior B que acompaña la segunda columna tras la tabla completa.',
    ].join('\n')

    const def = await buildArticlePdfDefinition(
      { id: 'order-1', title: 'Embarazo Gemelar', markdown: md },
      { columns: '2', includeHeader: true, includeTags: false },
    )

    const content = Array.isArray(def.content) ? def.content : []
    const tableIdx = content.findIndex(
      (node) => typeof node === 'object' && node !== null && 'table' in node,
    )
    expect(tableIdx).toBeGreaterThan(0)

    const colNodesBeforeTable = content
      .slice(0, tableIdx)
      .filter((node) => typeof node === 'object' && node !== null && 'columns' in node)
    expect(colNodesBeforeTable).toHaveLength(1)

    const zip = await buildPdfBatchZip(
      [{ id: 'order-1', title: 'Embarazo Gemelar', markdown: md }],
      { columns: '2', includeHeader: true, includeTags: false },
    )
    const pdfBytes = await zip.file('Embarazo Gemelar.pdf')!.async('uint8array')
    const { lines: linesByPageAndBand } = await extractPdfPositionedLines(pdfBytes)

    const findPos = (marker: string) => {
      const found = linesByPageAndBand.find((l) => l.text.includes(marker))
      if (!found) {
        throw new Error(`Marker not found in rendered PDF: ${marker}`)
      }
      return found
    }

    const p01 = findPos('Sección P01')
    const p02 = findPos('Sección P02')
    const p08 = findPos('Sección P08')
    const p10 = findPos('Sección P10')
    const tbl = findPos('División posfecundación')
    const postA = findPos('Texto posterior A')
    const postB = findPos('Texto posterior B')

    expect(p01.page).toBe(1)
    expect(p01.x).toBeLessThan(290)
    expect(p02.x).toBeLessThan(290)
    expect(p08.x).toBeGreaterThan(290)
    expect(p10.x).toBeGreaterThan(290)
    expect(p08.y).toBeGreaterThan(p10.y)

    const comparePos = (a: { page: number; y: number }, b: { page: number; y: number }) =>
      a.page !== b.page ? a.page - b.page : b.y - a.y
    expect(comparePos(p10, tbl)).toBeLessThan(0)
    expect(comparePos(tbl, postA)).toBeLessThan(0)
    expect(comparePos(tbl, postB)).toBeLessThan(0)
  })

  it('corrige fórmulas $$ multilínea, escapes \\<, flechas ↓ vectoriales en DIAGRAMA y descarta citas > vacías', async () => {
    const md = [
      '# Notas Clínicas',
      '',
      '- Estimación fetal \\<p10 o \\<p3.',
      '',
      '$$',
      '\\text{Discordancia}(%)=',
      '\\frac{\\text{Peso mayor}-\\text{Peso menor}}',
      '{\\text{Peso mayor}}\\times100',
      '$$',
      '',
      '> [!TIP] DIAGRAMA',
      '> Paso inicial',
      '> ↓',
      '> Paso final',
      '',
      '>',
    ].join('\n')

    const def = await buildArticlePdfDefinition(
      { id: 'fix-bugs', title: 'Notas Clínicas', markdown: md },
      { columns: '2', includeHeader: true, includeTags: false },
    )

    const serialized = JSON.stringify(def.content)
    expect(serialized).toContain('Discordancia(%)= (Peso mayor-Peso menor)/(Peso mayor)×100')
    expect(serialized).not.toContain('\\\\frac')
    expect(serialized).not.toContain('\\\\times')
    expect(serialized).toContain('<p10')
    expect(serialized).not.toContain('\\<p10')
    expect(serialized).not.toContain('(baja)')
    expect(serialized).toContain('"canvas"')
    expect(serialized).not.toContain('"fillColor":"#F8FAFC"')

    const zip = await buildPdfBatchZip(
      [{ id: 'fix-bugs', title: 'Notas Clínicas', markdown: md }],
      { columns: '2', includeHeader: true, includeTags: false },
    )
    const pdfBytes = await zip.file('Notas Clínicas.pdf')!.async('uint8array')
    const parsed = await extractPdfText(pdfBytes)
    expect(parsed.pageTexts[0]).toMatch(
      /Discordancia\s*\(%\)\s*=\s*\(Peso mayor\s*-\s*Peso menor\)\s*\/\s*\(Peso mayor\)\s*×\s*100/,
    )
    expect(parsed.pageTexts[0]).toContain('<p10')
    expect(parsed.pageTexts[0]).not.toContain('(baja)')
  })

  it('salta tablas largas completas a la página siguiente cuando al pie queda espacio mínimo para evitar una sola fila huérfana', async () => {
    const filler = Array.from({ length: 20 }, (_, idx) => {
      const n = idx + 1
      return `## Bloque ${n}\nContenido clínico detallado del bloque ${n} para ocupar casi toda la primera página antes de una tabla larga de complicaciones maternas y perinatales.`
    }).join('\n\n')

    const rows = Array.from({ length: 10 }, (_, idx) => `| Complicación ${idx + 1} | Mecanismo clínico detallado ${idx + 1} |`).join('\n')
    const md = [
      '# Complicaciones',
      '',
      filler,
      '',
      '> [!ANCHO COMPLETO]',
      '',
      '| Complicación | Mecanismo |',
      '| --- | --- |',
      rows,
    ].join('\n')

    const zip = await buildPdfBatchZip(
      [{ id: 'tbl-keep', title: 'Complicaciones', markdown: md }],
      { columns: '2', includeHeader: true, includeTags: false },
    )
    const pdfBytes = await zip.file('Complicaciones.pdf')!.async('uint8array')
    const parsed = await extractPdfText(pdfBytes)
    expect(parsed.numPages).toBe(2)
    expect(parsed.pageTexts[0]).not.toContain('Complicación 1 ')
    expect(parsed.pageTexts[1]).toContain('Complicación 1')
    expect(parsed.pageTexts[1]).toContain('Complicación 10')
  })

  it('pagina flujos largos y post-Mermaid sin partir columnas en paralelo ni dejar huecos arriba-izquierda', async () => {
    const pageOverflowBlocks = Array.from({ length: 24 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0')
      return `## Tema M${n}\nDesarrollo clínico T${n} sobre fisiopatología placentaria, vigilancia ecográfica Doppler y criterios obstétricos de interrupción oportuna en gestación múltiple.`
    }).join('\n\n')

    const postMermaid = Array.from({ length: 6 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0')
      return `## Posterior D${n}\nSeguimiento post-diagrama D${n} con evaluación materna y fetal continua para comprobar transición limpia entre página con diagrama y página siguiente.`
    }).join('\n\n')

    const md = [
      '# Vigilancia Avanzada',
      '',
      pageOverflowBlocks,
      '',
      '```mermaid',
      'flowchart TD',
      '  A[Inicio] --> B[Evaluación]',
      '```',
      '',
      postMermaid,
    ].join('\n')

    const zip = await buildPdfBatchZip(
      [{ id: 'multi-flow', title: 'Vigilancia Avanzada', markdown: md }],
      { columns: '2', includeHeader: true, includeTags: false },
      { renderMermaidDataUrl: async () => SAMPLE_PNG_DATA_URL },
    )

    const pdfBytes = await zip.file('Vigilancia Avanzada.pdf')!.async('uint8array')
    const { numPages, lines } = await extractPdfPositionedLines(pdfBytes)
    expect(numPages).toBeGreaterThanOrEqual(3)

    const collectInReadingOrder = (pattern: RegExp): number[] => {
      const result: number[] = []
      for (let p = 1; p <= numPages; p++) {
        const pageLines = lines.filter((l) => l.page === p)
        // Separar bandas verticales en la misma página: un bloque ancho debajo de una banda de 2 columnas
        // aparece por debajo de toda la banda superior (p. ej. encabezado lead-in de Mermaid).
        const hits = pageLines
          .filter((l) => pattern.test(l.text))
          .sort((a, b) => b.y - a.y)
        const hasFullWidthParaBelow = (y: number): boolean =>
          pageLines.some(
            (l) =>
              l.y < y &&
              l.y > y - 45 &&
              l.x < 100 &&
              /Desarrollo clínico T24/.test(l.text),
          )
        const upperLeft: typeof hits = []
        const upperRight: typeof hits = []
        const lowerFull: typeof hits = []
        for (const h of hits) {
          if (h.x >= 290) {
            upperRight.push(h)
          } else if (hasFullWidthParaBelow(h.y) && upperRight.length > 0) {
            lowerFull.push(h)
          } else {
            upperLeft.push(h)
          }
        }
        for (const h of [...upperLeft, ...upperRight, ...lowerFull]) {
          const m = h.text.match(pattern)
          if (m) result.push(Number(m[1]))
        }
      }
      return result
    }

    const extractedNumsByOrder = collectInReadingOrder(/Tema\s*M(\d{2})/)
    expect(extractedNumsByOrder).toEqual(Array.from({ length: 24 }, (_, idx) => idx + 1))

    const postNumsByOrder = collectInReadingOrder(/Posterior\s*D(\d{2})/)
    expect(postNumsByOrder).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('mantiene diapositivas 16:9 dentro de su columna igual que en Vista Lector y respeta [!ANCHO COMPLETO] explícito', async () => {
    const slide16x9 = makeSolidPngDataUrl(960, 540)
    const md = [
      '# Patología Faringoamigdalina',
      '',
      '## Hiperplasia adenoidea',
      'Descripción clínica inicial en columna izquierda.',
      '',
      '![Slide columna](asset://slide-col)',
      '',
      '## Patologías asociadas',
      'Contenido siguiente dentro del flujo en dos columnas.',
      '',
      '> [!ANCHO COMPLETO]',
      '![Slide ancho completo](asset://slide-full)',
      '',
      'Texto posterior al bloque explícito de ancho completo.',
    ].join('\n')

    const def = await buildArticlePdfDefinition(
      { id: 'img-parity', title: 'Patología Faringoamigdalina', markdown: md },
      { columns: '2', includeHeader: true, includeTags: false },
      { resolveImageDataUrl: async () => slide16x9 },
    )

    const content = Array.isArray(def.content) ? def.content : []
    const collectImageNodes = (node: unknown, out: Array<{ fit?: number[]; width?: unknown }> = []) => {
      if (!node || typeof node !== 'object') return out
      if ('image' in node) out.push(node as { fit?: number[] })
      if (Array.isArray(node)) node.forEach((child) => collectImageNodes(child, out))
      else Object.values(node).forEach((val) => collectImageNodes(val, out))
      return out
    }

    const firstBandCols = content.filter(
      (node) => typeof node === 'object' && node !== null && 'columns' in node,
    )
    const colImages = collectImageNodes(firstBandCols[0])
    expect(colImages).toHaveLength(1)
    expect(colImages[0].fit?.[0]).toBeLessThan(260)

    const fullNodesOutsideCols = content.filter(
      (node) => typeof node === 'object' && node !== null && !('columns' in node),
    )
    const fullImages = collectImageNodes(fullNodesOutsideCols)
    expect(fullImages).toHaveLength(1)
    expect(fullImages[0].fit?.[0]).toBeGreaterThan(450)
  })

  it('usa márgenes reducidos consistentes para aprovechar mejor el ancho y alto útil de la hoja', async () => {
    const def = await buildArticlePdfDefinition(
      { id: 'margins-check', title: 'Prueba Márgenes', markdown: '## Sección\nContenido clínico.' },
      { columns: '2', includeHeader: true, includeTags: false },
    )
    expect(def.pageMargins).toEqual([34, 36, 34, 36])
    const footerFn = def.footer as ((cur: number, total: number) => { margin?: number[] }) | undefined
    expect(footerFn?.(1, 2).margin).toEqual([34, 10, 34, 0])
  })

  it('encadena encabezados consecutivos sin páginas huérfanas y ubica Bibliografía compacta bajo la tabla final', async () => {
    const bodySections = Array.from({ length: 24 }, (_, idx) => {
      const n = idx + 1
      return [
        `### Subtema clínico ${n}`,
        `Descripción fisiopatológica detallada número ${n} con evaluación de criterios clínicos, hallazgos al examen físico y consideraciones diagnósticas diferenciales en atención primaria.`,
        '',
        '> [!TIP]',
        `> Recomendación clínica clave ${n}:`,
        `> - Evaluar síntomas respiratorios altos y fiebre persistente ${n}.`,
        `> - Descartar signos de complicación supurativa cervical ${n}.`,
      ].join('\n')
    }).join('\n\n')

    const alarmRows = Array.from(
      { length: 7 },
      (_, idx) => `| Signo de alarma ${idx + 1} | Derivación e intervención clínica oportuna ${idx + 1} |`,
    ).join('\n')

    const bibItems = Array.from(
      { length: 6 },
      (_, idx) =>
        `${idx + 1}. Vielma F, Autor ${idx + 1}. Guía clínica de patología faringoamigdalina en pediatría y adultos. Rev Med Chile. 2025;153:${100 + idx}-${112 + idx}.`,
    ).join('\n')

    const md = [
      '# Patología Faringoamigdalina',
      '@SUBTÍTULO: Otorrinolaringología · Apuntes 5to-2',
      '',
      bodySections,
      '',
      '## Casos clínicos integradores',
      '',
      '### Caso 1. Hiperplasia adenoamigdalina obstructiva',
      '> [!example]',
      '> Niño de cinco años con ronquido y pausas respiratorias nocturnas asociadas a respiración bucal.',
      '',
      '### Caso 2. Faringoamigdalitis viral',
      '> [!example]',
      '> Preescolar de dos años con tos, rinorrea, febrícula y odinofagia leve sin exudado purulento.',
      '',
      '### Caso 3. Sospecha de faringoamigdalitis estreptocócica',
      '> [!example]',
      '> Escolar de diez años con odinofagia intensa de inicio brusco, fiebre alta y adenopatías cervicales sensibles.',
      '',
      '> [!ANCHO COMPLETO]',
      '## Signos de alarma y derivación',
      '| Hallazgo | Conducta |',
      '| --- | --- |',
      alarmRows,
      '',
      '## Bibliografía',
      bibItems,
    ].join('\n')

    const zip = await buildPdfBatchZip(
      [{ id: 'no-orphan-blank', title: 'Patología Faringoamigdalina', markdown: md }],
      { columns: '2', includeHeader: true, includeTags: false },
    )

    const pdfBytes = await zip.file('Patología Faringoamigdalina.pdf')!.async('uint8array')
    const { numPages, lines } = await extractPdfPositionedLines(pdfBytes)

    // Ninguna página intermedia debe quedar vacía ni con un solo encabezado huérfano
    for (let p = 1; p <= numPages; p++) {
      const bodyLinesOnPage = lines.filter((l) => l.page === p && l.y > 40)
      expect(bodyLinesOnPage.length).toBeGreaterThanOrEqual(4)
    }

    // En páginas llenas previas a la final, el flujo aprovecha hasta el tramo inferior (y < 110pt con margen 36pt)
    const p2Lines = lines.filter((l) => l.page === 2 && l.y > 40)
    expect(Math.min(...p2Lines.map((l) => l.y))).toBeLessThan(110)

    // `Casos clínicos integradores` y `Caso 1` deben convivir en la misma página y columna (sin página en blanco previa)
    const headerHit = lines.find((l) => l.text.includes('Casos clínicos integradores'))
    const caso1Hit = lines.find((l) => l.text.includes('Caso 1.'))
    expect(headerHit).toBeDefined()
    expect(caso1Hit).toBeDefined()
    expect(headerHit!.page).toBe(caso1Hit!.page)
    expect(Math.abs(headerHit!.x - caso1Hit!.x)).toBeLessThan(20)
    expect(headerHit!.y).toBeGreaterThan(caso1Hit!.y)

    // Con la calibración de Bibliografía y márgenes reducidos, Bibliografía acompaña el cierre tras Signos de alarma
    const tableHeaders = lines.filter((l) => l.text.includes('Hallazgo'))
    const bibHit = lines.find((l) => l.text.includes('Bibliografía'))
    expect(tableHeaders.length).toBeGreaterThanOrEqual(1)
    expect(bibHit).toBeDefined()
    const lastTableHeader = tableHeaders[tableHeaders.length - 1]
    expect(bibHit!.page).toBe(lastTableHeader.page)
    expect(bibHit!.y).toBeLessThan(lastTableHeader.y)
  })

  it('empaqueta hasta 8 subsecciones con callout en una sola hoja sin desperdiciar 150+ pt al pie', async () => {
    const dense = Array.from({ length: 8 }, (_, i) => {
      const n = i + 1
      return [
        `### Subsección clínica ${n}: Evolución y criterios`,
        `La evaluación sistemática ${n} integra anamnesis dirigida, examen orofaríngeo completo, valoración de permeabilidad de vía aérea, estado de hidratación y detección temprana de asimetría velopalatina o trismus.`,
        '',
        '> [!PERLA]',
        `> Punto clave de seguimiento ${n}:`,
        '> - Reevaluar tolerancia oral, fiebre e intensidad del dolor a las 24-48 horas.',
        '> - En ausencia de mejoría clínica o aparición de rigidez cervical, ampliar estudio por imagen.',
      ].join('\n')
    }).join('\n\n')

    const zip = await buildPdfBatchZip(
      [{ id: 'dense-fit', title: 'Densidad Hoja', markdown: `# Título\n\n${dense}` }],
      { columns: '2', includeHeader: false, includeTags: false },
    )
    const pdfBytes = await zip.file('Densidad Hoja.pdf')!.async('uint8array')
    const { numPages } = await extractPdfPositionedLines(pdfBytes)
    expect(numPages).toBe(1)
  })
})
