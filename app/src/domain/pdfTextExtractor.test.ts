import { describe, it, expect } from 'vitest'
import { extractPdfAssetIdFromBody, extractPdfPageTexts } from './pdfTextExtractor'

describe('pdfTextExtractor', () => {
  it('detecta assetId desde cuerpo de artículo PDF', () => {
    expect(extractPdfAssetIdFromBody('[pdf](asset://550e8400-e29b-41d4-a716-446655440000)')).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    )
    expect(extractPdfAssetIdFromBody('# Apunte normal\nTexto')).toBeNull()
  })

  it('extrae texto página a página tolerando páginas vacías', async () => {
    const mockLoader = async () => ({
      numPages: 3,
      async getPage(pageNumber: number) {
        if (pageNumber === 1) {
          return {
            async getTextContent() {
              return { items: [{ str: 'Crisis' }, { str: 'hipertensiva' }, { str: 'urgencia' }] }
            },
          }
        }
        if (pageNumber === 2) {
          return {
            async getTextContent() {
              return { items: [{ str: '   ' }] }
            },
          }
        }
        return {
          async getTextContent() {
            return { items: [{ str: 'Labetalol' }, { str: 'IV' }] }
          },
        }
      },
      async destroy() {},
    })

    const pages = await extractPdfPageTexts(new Blob(['%PDF-1.4']), { loadPdf: mockLoader })
    expect(pages).toEqual([
      { pageNumber: 1, text: 'Crisis hipertensiva urgencia' },
      { pageNumber: 3, text: 'Labetalol IV' },
    ])
  })

  it('retorna arreglo vacío si el PDF falla al abrirse o está protegido', async () => {
    const failingLoader = async () => {
      throw new Error('PasswordException')
    }
    const pages = await extractPdfPageTexts(new Blob(['broken']), { loadPdf: failingLoader })
    expect(pages).toEqual([])
  })

  it('respeta maxPages y tolera error en una página individual', async () => {
    const mockLoader = async () => ({
      numPages: 4,
      async getPage(pageNumber: number) {
        if (pageNumber === 2) {
          throw new Error('Corrupt page')
        }
        return {
          async getTextContent() {
            return { items: [{ str: `Contenido p${pageNumber}` }] }
          },
        }
      },
      async destroy() {},
    })

    const pages = await extractPdfPageTexts(new Blob(['%PDF-1.4']), {
      maxPages: 3,
      loadPdf: mockLoader,
    })
    expect(pages).toEqual([
      { pageNumber: 1, text: 'Contenido p1' },
      { pageNumber: 3, text: 'Contenido p3' },
    ])
  })

  it('degrada a [] usando defaultPdfLoader cuando el blob no es un PDF válido', async () => {
    const pages = await extractPdfPageTexts(new Blob(['not a real pdf'], { type: 'application/pdf' }))
    expect(pages).toEqual([])
  })
})
