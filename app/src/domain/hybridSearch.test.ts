import { describe, it, expect } from 'vitest'
import { buildChunkIndex, type IndexedChunk } from './search'
import {
  buildHighlightedSnippet,
  fuseAndGroupHybridResults,
  rankSemanticChunks,
  type SemanticCandidateChunk,
} from './hybridSearch'

describe('hybridSearch (RRF, agrupación por artículo y snippets)', () => {
  const chunks: SemanticCandidateChunk[] = [
    {
      id: 'ic::0',
      nodeId: 'ic',
      title: 'Insuficiencia Cardíaca',
      sectionTitle: 'Clínica',
      sectionAnchor: 'reader-sec-clinica',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'med',
      specialty: 'Medicina Interna',
      tags: 'disnea',
      text: 'Paciente con ortopnea y disnea paroxística nocturna en edema agudo de pulmón.',
      embedding: [1, 0, 0],
    },
    {
      id: 'ic::1',
      nodeId: 'ic',
      title: 'Insuficiencia Cardíaca',
      sectionTitle: 'Tratamiento',
      sectionAnchor: 'reader-sec-tratamiento',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'med',
      specialty: 'Medicina Interna',
      tags: 'disnea',
      text: 'Furosemida endovenosa en bolos y oxígeno suplementario.',
      embedding: [0.6, 0.8, 0],
    },
    {
      id: 'tep::0',
      nodeId: 'tep',
      title: 'Tromboembolismo Pulmonar',
      sectionTitle: 'Diagnóstico',
      sectionAnchor: 'reader-sec-diagnostico',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'urg',
      specialty: 'Urgencias',
      tags: 'd-dimero',
      text: 'AngioTC de tórax cuando la probabilidad clínica es alta.',
      embedding: [0.2, 0.98, 0],
    },
  ]

  it('rescata resultados puramente conceptuales sobre el umbral y descarta ruido bajo umbral', () => {
    const semHits = rankSemanticChunks(chunks, [1, 0, 0], undefined, 0.72, 10)
    expect(semHits.map((h) => h.chunk.id)).toEqual(['ic::0'])
  })

  it('fusiona ranking léxico y semántico con RRF y agrupa múltiples secciones del mismo artículo', () => {
    const idx = buildChunkIndex(chunks)
    const grouped = fuseAndGroupHybridResults({
      query: 'disnea',
      chunkIndex: idx,
      allChunks: chunks,
      queryEmbedding: [1, 0, 0],
      semanticThreshold: 0.72,
    })

    expect(grouped).toHaveLength(1)
    expect(grouped[0]?.nodeId).toBe('ic')
    expect(grouped[0]?.matchKind).toBe('hybrid')
    expect(grouped[0]?.primaryHit.sectionTitle).toBe('Clínica')
    expect(grouped[0]?.extraMatchesCount).toBe(1)
    expect(grouped[0]?.secondaryHits[0]?.sectionTitle).toBe('Tratamiento')
  })

  it('incluye hits solo semánticos cuando no hay coincidencia literal', () => {
    const customChunks: SemanticCandidateChunk[] = [
      {
        id: 'ic::pure',
        nodeId: 'ic-pure',
        title: 'Miocardiopatía',
        sectionTitle: 'General',
        sectionAnchor: null,
        pageNumber: null,
        sourceKind: 'markdown',
        rootFolderId: 'med',
        specialty: 'Cardiología',
        tags: '',
        text: 'Disfunción ventricular avanzada con remodelado adverso.',
        embedding: [0.99, 0.05, 0],
      },
    ]
    const idx = buildChunkIndex(customChunks)
    const grouped = fuseAndGroupHybridResults({
      query: 'xyznonexistent',
      chunkIndex: idx,
      allChunks: customChunks,
      queryEmbedding: [0.99, 0.05, 0],
      semanticThreshold: 0.72,
    })

    expect(grouped).toHaveLength(1)
    expect(grouped[0]?.nodeId).toBe('ic-pure')
    expect(grouped[0]?.matchKind).toBe('semantic')
  })

  it('construye snippets seguros resaltando términos sin acentos', () => {
    const segments = buildHighlightedSnippet(
      'Iniciar furosemida intravenosa precozmente ante sobrecarga hídrica en edema pulmonar.',
      'furosemida hidrica',
      70,
    )
    const highlighted = segments.filter((s) => s.highlight).map((s) => s.text.toLowerCase())
    expect(highlighted).toContain('furosemida')
    expect(segments.map((s) => s.text).join('').length).toBeLessThanOrEqual(76)
  })
})
