import { describe, it, expect } from 'vitest'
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
})
