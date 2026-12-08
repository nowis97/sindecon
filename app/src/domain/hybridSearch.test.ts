import { describe, it, expect } from 'vitest'
import { buildChunkIndex } from './search'
import {
  DEFAULT_SEMANTIC_THRESHOLD,
  DEFAULT_SEMANTIC_TOP_BAND,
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

  it('calibrates default threshold (0.84) and top-band (0.025) to reject e5-small clinical baseline noise', () => {
    expect(DEFAULT_SEMANTIC_THRESHOLD).toBe(0.84)
    expect(DEFAULT_SEMANTIC_TOP_BAND).toBe(0.025)

    // Helper: unit vector at exact cosine similarity `sim` from [1, 0, 0]
    const atCos = (sim: number) => [sim, Math.sqrt(Math.max(0, 1 - sim * sim)), 0]

    const calibratedChunks: SemanticCandidateChunk[] = [
      { ...chunks[0]!, id: 'ic::top', nodeId: 'ic-top', embedding: atCos(0.88) },
      { ...chunks[0]!, id: 'ic::close', nodeId: 'ic-close', embedding: atCos(0.86) },
      { ...chunks[0]!, id: 'cad::tail', nodeId: 'cad-tail', embedding: atCos(0.845) },
      { ...chunks[0]!, id: 'men::noise', nodeId: 'men-noise', embedding: atCos(0.835) },
    ]

    // With top=0.88 and band=0.025, cutoff is max(0.84, 0.855) = 0.855:
    // ic::top (0.88) and ic::close (0.86) pass; cad::tail (0.845, diff 0.035) and men::noise (0.835) are filtered
    const hitsWithStrongTop = rankSemanticChunks(calibratedChunks, [1, 0, 0])
    expect(hitsWithStrongTop.map((h) => h.chunk.id)).toEqual(['ic::top', 'ic::close'])

    // Unrelated query where best note is only 0.835 (< 0.84) returns zero semantic hits
    const noiseOnly = rankSemanticChunks([calibratedChunks[3]!], [1, 0, 0])
    expect(noiseOnly).toEqual([])
  })
})
