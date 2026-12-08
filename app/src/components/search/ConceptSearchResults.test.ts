import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConceptSearchResults } from './ConceptSearchResults'

describe('ConceptSearchResults', () => {
  it('renderiza chips de especialidad, botón IA conceptual, snippet resaltado y sección destino', () => {
    const html = renderToStaticMarkup(
      createElement(ConceptSearchResults, {
        query: 'amiodarona',
        results: [
          {
            nodeId: 'art-fa',
            title: 'Fibrilación Auricular',
            rootFolderId: 'f-med',
            specialty: 'Medicina Interna / Cardiología',
            matchKind: 'hybrid',
            score: 0.03,
            primaryHit: {
              chunkId: 'art-fa::0',
              sectionTitle: 'Tratamiento',
              sectionAnchor: 'reader-sec-tratamiento',
              pageNumber: null,
              sourceKind: 'markdown',
              snippet: [
                { text: 'Usar ', highlight: false },
                { text: 'amiodarona', highlight: true },
                { text: ' 150 mg IV.', highlight: false },
              ],
            },
            extraMatchesCount: 2,
            secondaryHits: [],
          },
        ],
        specialtyOptions: [{ id: 'f-med', title: 'Medicina Interna', count: 4 }],
        activeSpecialtyId: 'all',
        onChangeSpecialty: () => {},
        semanticEnabled: false,
        semanticStatus: 'idle',
        onToggleSemantic: () => {},
        onSelectResult: () => {},
      }),
    )

    expect(html).toContain('Todas')
    expect(html).toContain('Medicina Interna')
    expect(html).toContain('IA conceptual')
    expect(html).toContain('Fibrilación Auricular')
    expect(html).toContain('Tratamiento')
    expect(html).toContain('<mark')
    expect(html).toContain('+2 secciones')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('aria-pressed="false"')
    expect(html).not.toMatch(/<button[^>]*>[\s\S]*?<p[\s>]/i)
  })

  it('marca data-active-result solo en el resultado activo y usa span en el snippet', () => {
    const html = renderToStaticMarkup(
      createElement(ConceptSearchResults, {
        query: 'amiodarona',
        activeIndex: 0,
        results: [
          {
            nodeId: 'art-1',
            title: 'FA',
            rootFolderId: null,
            specialty: 'Sin carpeta',
            matchKind: 'lexical',
            score: 1,
            primaryHit: {
              chunkId: 'art-1::0',
              sectionTitle: 'Dosis',
              sectionAnchor: 'reader-sec-dosis',
              pageNumber: null,
              sourceKind: 'markdown',
              snippet: [{ text: 'Amiodarona 150 mg', highlight: false }],
            },
            extraMatchesCount: 0,
            secondaryHits: [],
          },
          {
            nodeId: 'art-2',
            title: 'TV',
            rootFolderId: null,
            specialty: 'Sin carpeta',
            matchKind: 'lexical',
            score: 0.8,
            primaryHit: {
              chunkId: 'art-2::0',
              sectionTitle: 'Dosis',
              sectionAnchor: 'reader-sec-dosis',
              pageNumber: null,
              sourceKind: 'markdown',
              snippet: [{ text: 'Amiodarona 300 mg', highlight: false }],
            },
            extraMatchesCount: 0,
            secondaryHits: [],
          },
        ],
        specialtyOptions: [],
        activeSpecialtyId: 'all',
        onChangeSpecialty: () => {},
        semanticEnabled: false,
        semanticStatus: 'idle',
        onToggleSemantic: () => {},
        onSelectResult: () => {},
      }),
    )

    expect(html.match(/data-active-result="true"/g)).toHaveLength(1)
    expect(html).toContain('<span class="block m-0 line-clamp-2')
  })

  it('renderiza badge Concepto para match semantic, página PDF, marca clínica y error semántico', () => {
    const html = renderToStaticMarkup(
      createElement(ConceptSearchResults, {
        query: 'sepsis',
        results: [
          {
            nodeId: 'art-pdf',
            title: 'Guía Sepsis 2024',
            rootFolderId: 'f-urg',
            specialty: 'Urgencias',
            matchKind: 'semantic',
            score: 0.015,
            primaryHit: {
              chunkId: 'art-pdf::2',
              sectionTitle: 'Página 3',
              sectionAnchor: null,
              pageNumber: 3,
              sourceKind: 'pdf',
              snippet: [{ text: 'Manejo inicial con cristaloides.', highlight: false }],
            },
            extraMatchesCount: 1,
            secondaryHits: [],
          },
        ],
        specialtyOptions: [],
        activeSpecialtyId: 'all',
        onChangeSpecialty: () => {},
        semanticEnabled: true,
        semanticStatus: 'ready',
        semanticError: 'Modelo conceptual no disponible offline; usando búsqueda textual.',
        onToggleSemantic: () => {},
        onSelectResult: () => {},
        clinicalMarks: { 'art-pdf': 'critical' },
        showSpecialtyFilter: false,
      }),
    )

    expect(html).not.toContain('Filtrar por especialidad')
    expect(html).toContain('IA conceptual activa')
    expect(html).toContain('Modelo conceptual no disponible offline')
    expect(html).toContain('Concepto')
    expect(html).toContain('Crítico')
    expect(html).toContain('PDF · Pág. 3')
    expect(html).toContain('+1 sección')
  })

  it('renderiza estado vacío y progreso de descarga/indexación', () => {
    const html = renderToStaticMarkup(
      createElement(ConceptSearchResults, {
        query: 'inusual',
        results: [],
        specialtyOptions: [],
        activeSpecialtyId: 'all',
        onChangeSpecialty: () => {},
        semanticEnabled: true,
        semanticStatus: 'downloading',
        semanticProgress: 42,
        onToggleSemantic: () => {},
        onSelectResult: () => {},
      }),
    )

    expect(html).toContain('Descargando IA (42%)')
    expect(html).toContain('Sin coincidencias en contenido o conceptos para «inusual».')
  })
})
