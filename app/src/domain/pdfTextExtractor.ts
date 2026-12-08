export interface PdfPageText {
  pageNumber: number
  text: string
}

export interface PdfLikePage {
  getTextContent(): Promise<{ items: Array<{ str?: string }> }>
}

export interface PdfLikeDocument {
  numPages: number
  getPage(pageNumber: number): Promise<PdfLikePage>
  destroy?(): Promise<void>
}

export type PdfDocumentLoader = (data: Uint8Array) => Promise<PdfLikeDocument>

const PDF_ASSET_BODY_RE = /^\s*\[pdf\]\(asset:\/\/([a-f0-9-]+)\)\s*$/i

export function extractPdfAssetIdFromBody(bodyMd: string): string | null {
  const match = bodyMd.match(PDF_ASSET_BODY_RE)
  return match ? match[1] : null
}

async function defaultPdfLoader(data: Uint8Array): Promise<PdfLikeDocument> {
  if (typeof DOMMatrix === 'undefined') {
    const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = pdfjsLib.getDocument({ data, verbosity: 0 })
    return (await task.promise) as unknown as PdfLikeDocument
  }

  const pdfjsLib = await import('pdfjs-dist')
  if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
    const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default
  }
  const task = pdfjsLib.getDocument({ data, verbosity: 0 })
  return (await task.promise) as unknown as PdfLikeDocument
}

function yieldControl(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Extrae texto seleccionable página por página de un Blob PDF sin bloquear la UI
 * y degradando a `[]` ante PDFs escaneados, corruptos o protegidos.
 */
export async function extractPdfPageTexts(
  blob: Blob,
  options?: { maxPages?: number; loadPdf?: PdfDocumentLoader },
): Promise<PdfPageText[]> {
  const maxPages = options?.maxPages ?? 200
  const loadPdf = options?.loadPdf ?? defaultPdfLoader
  let doc: PdfLikeDocument | null = null

  try {
    const buffer = await blob.arrayBuffer()
    doc = await loadPdf(new Uint8Array(buffer))
    const pageLimit = Math.min(doc.numPages, maxPages)
    const pages: PdfPageText[] = []

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber++) {
      try {
        const page = await doc.getPage(pageNumber)
        const content = await page.getTextContent()
        const raw = (content.items ?? [])
          .map((item) => (typeof item.str === 'string' ? item.str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
        if (raw.length > 0) {
          pages.push({ pageNumber, text: raw })
        }
      } catch {
        // Ignorar página individual dañada para no abortar el documento completo
      }
      if (pageNumber % 10 === 0) {
        await yieldControl()
      }
    }

    return pages
  } catch {
    return []
  } finally {
    try {
      await doc?.destroy?.()
    } catch {
      // noop
    }
  }
}
