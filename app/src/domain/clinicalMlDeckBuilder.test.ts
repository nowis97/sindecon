import { describe, it, expect } from 'vitest'
import {
  expandSpanishClinicalSpan,
  clusterEmbeddingsKMeans,
  buildClinicalMlDeck,
} from './clinicalMlDeckBuilder'
import type { ClinicalMlBackend, ClinicalNerEntity } from './ai/clinicalMlTypes'
import { isCloze } from './cloze'

function unitVec(a: number, b: number, c = 0): number[] {
  const n = Math.hypot(a, b, c) || 1
  return [a / n, b / n, c / n]
}

describe('clinicalMlDeckBuilder', () => {
  it('expandSpanishClinicalSpan absorbe adjetivo clínico y complemento corto sin cruzar comas ni dejar preposiciones colgando', () => {
    const s1 = 'El haloperidol intravenoso no es de rutina.'
    const idx1 = s1.indexOf('haloperidol')
    expect(
      expandSpanishClinicalSpan(s1, {
        word: 'haloperidol',
        entity_group: 'CHEM',
        score: 0.99,
        start: idx1,
        end: idx1 + 'haloperidol'.length,
      }).text,
    ).toBe('haloperidol intravenoso')

    const s2 = 'Una orina completa no detecta metabolitos de cocaína, ni anfetaminas.'
    const idx2 = s2.indexOf('metabolitos')
    expect(
      expandSpanishClinicalSpan(s2, {
        word: 'metabolitos',
        entity_group: 'CHEM',
        score: 0.95,
        start: idx2,
        end: idx2 + 'metabolitos'.length,
      }).text,
    ).toBe('metabolitos de cocaína')

    const s3 = 'Las benzodiacepinas pueden agravar el cuadro clínico en encefalopatía hepática grave.'
    const idx3 = s3.indexOf('encefalopatía')
    expect(
      expandSpanishClinicalSpan(s3, {
        word: 'encefalopatía',
        entity_group: 'DISO',
        score: 0.97,
        start: idx3,
        end: idx3 + 'encefalopatía'.length,
      }).text,
    ).toBe('encefalopatía hepática')

    const s4 = 'El metabolito de es tóxico.'
    const idx4 = s4.indexOf('metabolito')
    expect(
      expandSpanishClinicalSpan(s4, {
        word: 'metabolito',
        entity_group: 'CHEM',
        score: 0.9,
        start: idx4,
        end: idx4 + 'metabolito'.length,
      }).text,
    ).toBe('metabolito')

    expect(
      expandSpanishClinicalSpan(s1, {
        word: '',
        entity_group: 'CHEM',
        score: 0.9,
        start: 5,
        end: 5,
      }).text,
    ).toBe('')
  })

  it('clusterEmbeddingsKMeans agrupa vectores ortogonales en clústeres separados y resiste vectores vacíos o de dimensión 0', () => {
    const vecs = [
      unitVec(1, 0, 0),
      unitVec(0.95, 0.05, 0),
      unitVec(0, 1, 0),
      unitVec(0.05, 0.95, 0),
      unitVec(0, 0, 1),
      unitVec(0.05, 0, 0.95),
    ]
    const labels = clusterEmbeddingsKMeans(vecs, 3)
    expect(labels[0]).toBe(labels[1])
    expect(labels[2]).toBe(labels[3])
    expect(labels[4]).toBe(labels[5])
    expect(new Set(labels).size).toBe(3)

    expect(clusterEmbeddingsKMeans([], 3)).toEqual([])
    expect(clusterEmbeddingsKMeans([[], [], []], 3)).toEqual([0, 0, 0])
  })

  it('deduplica contra tarjetas ya guardadas y genera cloze NER en texto plano sin negritas', async () => {
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map((t) => {
          const l = t.toLowerCase()
          if (l.includes('tac cerebral')) return unitVec(1, 0, 0)
          if (l.includes('encefalopatía hepática')) return unitVec(0, 1, 0)
          if (l.includes('haloperidol')) return unitVec(0, 0, 1)
          return unitVec(0.5, 0.5, 0)
        })
      },
      async ner(sentences) {
        return sentences.map((s) => {
          const idx = s.indexOf('encefalopatía')
          if (idx >= 0) {
            return [{ word: 'encefalopatía', entity_group: 'DISO', score: 0.97, start: idx, end: idx + 13 }]
          }
          const h = s.indexOf('haloperidol')
          if (h >= 0) {
            return [{ word: 'haloperidol', entity_group: 'CHEM', score: 0.99, start: h, end: h + 11 }]
          }
          return []
        })
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Agitación',
          bodyMd: [
            '# Agitación',
            '## Neuroimagen',
            'La TAC cerebral sin contraste está indicada ante déficit focal.',
            '',
            '## Farmacología',
            'Las benzodiacepinas pueden agravar el cuadro clínico en encefalopatía hepática grave.',
            'El haloperidol intravenoso debe evitarse por riesgo de arritmias graves.',
          ].join('\n'),
        },
      ],
      existingCards: [
        {
          id: 'c-old',
          node_id: 'n1',
          front: '¿Cuándo pedir TAC cerebral sin contraste?',
          back: 'Déficit focal.',
        },
      ],
      backend,
    })

    expect(res.skippedDuplicates.some((d) => d.reason === 'already_in_deck')).toBe(true)
    const cloze = res.candidates.find((c) => isCloze(c.front))
    expect(cloze).toBeDefined()
    expect(cloze!.front).toContain('{{c1::encefalopatía hepática}}')
    expect(cloze!.nodeId).toBe('n1')
    expect(cloze!.sourceType).toBe('local_ml')
  })

  it('degrada con elegancia si el modelo NER falla manteniendo tarjetas y orden multi-artículo', async () => {
    let nerCalls = 0
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map((_, i) => unitVec(Math.cos(i), Math.sin(i), 0))
      },
      async ner() {
        nerCalls++
        throw new Error('Fallo descargando NER')
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Delirium',
          bodyMd: '# Delirium\n## Criterios\nLa combinación de **agitación + inatención** obliga a sospechar delirium.',
        },
        {
          nodeId: 'n2',
          articleTitle: 'Sepsis',
          bodyMd:
            '# Sepsis\n## Manejo\nEn adultos mayores con sepsis grave siempre debe iniciarse antibiótico dentro de 60 minutos.',
        },
      ],
      existingCards: [],
      backend,
    })

    expect(nerCalls).toBe(1)
    expect(res.warnings.length).toBeGreaterThan(0)
    expect(res.candidates.length).toBe(2)
    expect(res.candidates.map((c) => c.nodeId).sort()).toEqual(['n1', 'n2'])
    const sepsisCard = res.candidates.find((c) => c.nodeId === 'n2')
    expect(sepsisCard).toBeDefined()
    expect(sepsisCard!.front).toContain('{{c1::60 minutos}}')
  })

  it('omite NER cuando las oraciones restantes ya tienen negrita explícita (fast-path Paso 4)', async () => {
    let nerCalls = 0
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map((_, i) => unitVec(Math.cos(i), Math.sin(i), 0))
      },
      async ner() {
        nerCalls++
        return []
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Sepsis',
          bodyMd:
            '# Sepsis\n## Manejo\nEn adultos mayores existe un **alto índice de sospecha de sepsis** ante confusión aguda.',
        },
      ],
      existingCards: [],
      backend,
    })

    expect(nerCalls).toBe(0)
    expect(res.candidates).toHaveLength(1)
    expect(res.candidates[0].front).toContain('{{c1::alto índice de sospecha de sepsis}}')
  })

  it('sale temprano sin llamar embed ni ner si no se extrae contenido clínico', async () => {
    let embedCalls = 0
    let nerCalls = 0
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        embedCalls++
        return texts.map(() => unitVec(1, 0, 0))
      },
      async ner() {
        nerCalls++
        return []
      },
    }

    const emptyRes = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n-empty',
          articleTitle: 'Vacío',
          bodyMd: '# Vacío\n\n## Bibliografía\n1. Referencia extensa de guía clínica publicada en 2025.',
        },
      ],
      existingCards: [
        { id: 'c1', node_id: 'n-empty', front: 'Pregunta existente', back: 'Respuesta existente' },
      ],
      backend,
    })

    expect(embedCalls).toBe(0)
    expect(nerCalls).toBe(0)
    expect(emptyRes).toEqual({ candidates: [], skippedDuplicates: [], warnings: [] })
  })

  it('filtra entidades NER con offsets inválidos (start >= end, negativos, fuera de rango o no enteros)', async () => {
    const sentence = 'El haloperidol intravenoso debe evitarse por riesgo de arritmias graves.'
    const validStart = sentence.indexOf('haloperidol')
    const validEnd = validStart + 'haloperidol'.length

    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map(() => unitVec(1, 0, 0))
      },
      async ner(sentences) {
        return sentences.map(() => [
          { word: '', entity_group: 'CHEM', score: 0.99, start: 0, end: 0 },
          { word: 'invertido', entity_group: 'DISO', score: 0.99, start: 10, end: 5 },
          { word: 'negativo', entity_group: 'DISO', score: 0.99, start: -2, end: 4 },
          { word: 'desborde', entity_group: 'PROC', score: 0.99, start: 0, end: sentence.length + 10 },
          { word: 'decimal', entity_group: 'ANAT', score: 0.99, start: 1.5, end: 6 },
          { word: 'bajo', entity_group: 'CHEM', score: 0.4, start: validStart, end: validEnd },
          { word: 'grupo', entity_group: 'ORG', score: 0.99, start: validStart, end: validEnd },
          {
            word: 'haloperidol',
            entity_group: 'CHEM',
            score: 0.95,
            start: validStart,
            end: validEnd,
          } satisfies ClinicalNerEntity,
        ])
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Agitación',
          bodyMd: `# Agitación\n## Fármacos\n${sentence}`,
        },
      ],
      existingCards: [],
      backend,
    })

    expect(res.candidates).toHaveLength(1)
    expect(res.candidates[0].front).toContain('{{c1::haloperidol intravenoso}}')
  })

  it('detecta covered_by_table, duplicate_across_articles contra structural acceptedCandidates y respeta maxTotalCards', async () => {
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map((t) => {
          const l = t.toLowerCase()
          if (l.includes('olanzapina')) return unitVec(1, 0, 0)
          if (l.includes('lorazepam')) return unitVec(0, 1, 0)
          if (l.includes('quetiapina')) return unitVec(0, 0, 1)
          return unitVec(0.5, 0.5, 0.5)
        })
      },
      async ner(sentences) {
        return sentences.map((s) => {
          const idx = s.indexOf('lorazepam')
          if (idx >= 0) {
            return [{ word: 'lorazepam', entity_group: 'CHEM', score: 0.96, start: idx, end: idx + 9 }]
          }
          return []
        })
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Protocolo A',
          bodyMd: [
            '# Protocolo A',
            '| Fármaco | Dosis |',
            '|---|---|',
            '| Olanzapina | 10 mg IM |',
            '',
            '## Prosa A',
            'La olanzapina intramuscular suele indicarse en agitación intensa y siempre debe monitorizarse.',
          ].join('\n'),
        },
        {
          nodeId: 'n2',
          articleTitle: 'Protocolo B',
          bodyMd: [
            '# Protocolo B',
            '## Prosa B',
            'La olanzapina parenteral debe evitarse en combinación con benzodiacepinas por riesgo respiratorio.',
            'El lorazepam oral debe evitarse en encefalopatía hepática por riesgo neurológico.',
            'La quetiapina oral siempre debe titularse lentamente en adultos mayores frágiles.',
          ].join('\n'),
        },
      ],
      existingCards: [],
      backend,
      maxTotalCards: 2,
    })

    expect(res.skippedDuplicates.some((d) => d.nodeId === 'n1' && d.reason === 'covered_by_table')).toBe(true)
    expect(
      res.skippedDuplicates.some((d) => d.nodeId === 'n2' && d.reason === 'duplicate_across_articles'),
    ).toBe(true)
    expect(res.candidates.length).toBeLessThanOrEqual(2)
    expect(res.candidates.some((c) => c.front.includes('Olanzapina'))).toBe(true)
  })

  it('ordena por clúster y score en mazo multi-artículo (>= 6 tarjetas) sin colisionar clusterLabel', async () => {
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map((t) => {
          const l = t.toLowerCase()
          if (l.includes('alfa')) return unitVec(1, 0, 0)
          if (l.includes('beta')) return unitVec(0, 1, 0)
          if (l.includes('gamma')) return unitVec(0, 0, 1)
          return unitVec(0.577, 0.577, 0.577)
        })
      },
      async ner() {
        return []
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Guía Principal',
          bodyMd: [
            '# Guía Principal',
            '## Sección Alfa',
            '- **Alfa uno:** Definición clínica relevante del primer elemento alfa.',
            'En alfa clínica siempre debe monitorizarse la respuesta con **criterio alfa estricto** cada hora.',
            '## Sección Beta',
            '- **Beta uno:** Definición clínica relevante del primer elemento beta.',
            '- **Beta dos:** Definición clínica relevante del segundo elemento beta.',
          ].join('\n'),
        },
        {
          nodeId: 'n2',
          articleTitle: 'Guía Principal',
          bodyMd: [
            '# Guía Principal',
            '## Sección Gamma',
            '- **Gamma uno:** Definición clínica relevante del primer elemento gamma.',
            '- **Gamma dos:** Definición clínica relevante del segundo elemento gamma.',
          ].join('\n'),
        },
      ],
      existingCards: [],
      backend,
    })

    expect(res.candidates).toHaveLength(6)
    const clusterIds = res.candidates.map((c) => c.clusterId)
    expect(clusterIds.every((id) => typeof id === 'number')).toBe(true)
    for (let i = 1; i < res.candidates.length; i++) {
      const prev = res.candidates[i - 1]
      const curr = res.candidates[i]
      expect(curr.clusterId!).toBeGreaterThanOrEqual(prev.clusterId!)
      if (curr.clusterId === prev.clusterId) {
        expect(curr.score).toBeLessThanOrEqual(prev.score)
      }
    }

    const labelByCluster = new Map<number, string>()
    for (const c of res.candidates) {
      expect(c.clusterLabel).toBeTruthy()
      const prev = labelByCluster.get(c.clusterId!)
      if (prev !== undefined) {
        expect(prev).toBe(c.clusterLabel)
      } else {
        labelByCluster.set(c.clusterId!, c.clusterLabel!)
      }
    }
    expect(new Set(labelByCluster.values()).size).toBe(labelByCluster.size)
  })
})
