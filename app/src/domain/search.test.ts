import { describe, it, expect } from 'vitest'
import {
  buildChunkIndex,
  buildIndex,
  hashSearchContent,
  normalizeSearchText,
  searchChunkIndex,
  searchIndex,
  stripMarkdownForSearch,
  type IndexedChunk,
} from './search'

describe('búsqueda local (spec search)', () => {
  const corpus = [
    {
      id: 'a',
      title: 'Fibrilación auricular',
      body: 'Arritmia supraventricular con R irregular. Tratamiento: amiodarona.',
      tags: 'arritmia corazón palpitaciones',
    },
    {
      id: 'b',
      title: 'Hipertensión arterial',
      body: 'Presión arterial elevada sostenida. CHA2DS2-VASc para riesgo.',
      tags: 'cardio presión',
    },
    {
      id: 'c',
      title: 'Diabetes mellitus tipo 2',
      body: 'Resistencia a la insulina. Metformina primera línea.',
      tags: 'endocrino insulina glucosa',
    },
  ]

  it('buildIndex no falla con corpus vacío', () => {
    const idx = buildIndex([])
    expect(searchIndex(idx, 'cualquier cosa')).toEqual([])
  })

  it('encuentra por título (con boost)', () => {
    const idx = buildIndex(corpus)
    const results = searchIndex(idx, 'hipertensión')
    expect(results[0].id).toBe('b')
  })

  it('encuentra por contenido del cuerpo', () => {
    const idx = buildIndex(corpus)
    const results = searchIndex(idx, 'amiodarona')
    expect(results[0].id).toBe('a')
  })

  it('encuentra por tag', () => {
    const idx = buildIndex(corpus)
    const results = searchIndex(idx, 'palpitaciones')
    expect(results[0].id).toBe('a')
  })

  it('query vacía no devuelve nada', () => {
    const idx = buildIndex(corpus)
    expect(searchIndex(idx, '')).toEqual([])
    expect(searchIndex(idx, '   ')).toEqual([])
  })

  it('respeta el límite', () => {
    const idx = buildIndex(corpus)
    const results = searchIndex(idx, 'la', 2)
    expect(results.length).toBeLessThanOrEqual(2)
  })
})

describe('búsqueda léxica por chunks, normalización y especialidad', () => {
  const chunks: IndexedChunk[] = [
    {
      id: 'art-ic::0',
      nodeId: 'art-ic',
      title: 'Insuficiencia Cardíaca',
      sectionTitle: 'Tratamiento agudo',
      sectionAnchor: 'reader-sec-tratamiento-agudo',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: 'esp-med-interna',
      specialty: 'Medicina Interna / Cardiología',
      tags: 'disnea edema',
      text: 'Furosemida intravenosa y vasodilatadores según presión arterial.',
    },
    {
      id: 'art-ped::0',
      nodeId: 'art-ped',
      title: 'Bronquiolitis',
      sectionTitle: 'Página 2',
      sectionAnchor: null,
      pageNumber: 2,
      sourceKind: 'pdf',
      rootFolderId: 'esp-pediatria',
      specialty: 'Pediatría',
      tags: 'lactante VRS',
      text: 'Oxigenoterapia si saturación menor a 90% y aseo nasal.',
    },
    {
      id: 'art-root::0',
      nodeId: 'art-root',
      title: 'Anión Gap',
      sectionTitle: 'Fórmula',
      sectionAnchor: 'reader-sec-formula',
      pageNumber: null,
      sourceKind: 'markdown',
      rootFolderId: null,
      specialty: 'Sin carpeta',
      tags: 'acidosis',
      text: 'Anión gap = Na - (Cl + HCO3).',
    },
  ]

  it('normaliza diacríticos y limpia markdown para snippets', () => {
    expect(normalizeSearchText('Hipertensión Arterial (Crónica)')).toBe('hipertension arterial (cronica)')
    expect(stripMarkdownForSearch('## Dosis\n> [!PERLA]\nUsar **amiodarona** `150 mg` [ver](https://x.cl)'))
      .toContain('Usar amiodarona 150 mg ver')
    expect(hashSearchContent('abc')).toBe(hashSearchContent('abc'))
    expect(hashSearchContent('abc')).not.toBe(hashSearchContent('abd'))
  })

  it('encuentra términos sin tilde dentro del cuerpo y filtra por especialidad', () => {
    const idx = buildChunkIndex(chunks)

    const allHits = searchChunkIndex(idx, 'anion gap')
    expect(allHits.map((r) => r.nodeId)).toEqual(['art-root'])

    const cardioHits = searchChunkIndex(idx, 'furosemida', { specialtyId: 'esp-med-interna' })
    expect(cardioHits).toHaveLength(1)
    expect(cardioHits[0]?.sectionTitle).toBe('Tratamiento agudo')

    const wrongSpecHits = searchChunkIndex(idx, 'furosemida', { specialtyId: 'esp-pediatria' })
    expect(wrongSpecHits).toHaveLength(0)

    const rootOnlyHits = searchChunkIndex(idx, 'acidosis', { specialtyId: '__none__' })
    expect(rootOnlyHits.map((r) => r.nodeId)).toEqual(['art-root'])
  })

  it('filtra por conjunto explícito de nodeIds cuando se busca solo en subcarpeta', () => {
    const idx = buildChunkIndex(chunks)
    const allowedNodeIds = new Set(['art-ped'])
    const hits = searchChunkIndex(idx, 'oxigenoterapia', { allowedNodeIds })
    expect(hits.map((r) => r.nodeId)).toEqual(['art-ped'])
  })
})
