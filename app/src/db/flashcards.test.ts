import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from './db'
import {
  createFlashcard,
  getFlashcardsByNodes,
  getAiConfig,
  saveAiConfig,
  DEFAULT_CLINICAL_NER_MODEL,
} from './flashcards'

describe('flashcards repository extensions', () => {
  beforeEach(async () => {
    await db.flashcards.clear()
    await db.meta.clear()
  })

  it('getFlashcardsByNodes devuelve tarjetas de múltiples artículos y vacía si no hay IDs', async () => {
    expect(await getFlashcardsByNodes([])).toEqual([])

    await createFlashcard({
      nodeId: 'art-1',
      front: 'Pregunta 1',
      back: 'Respuesta 1',
      sourceType: 'local_ml',
    })
    await createFlashcard({
      nodeId: 'art-2',
      front: 'Pregunta 2',
      back: 'Respuesta 2',
      sourceType: 'structural',
    })
    await createFlashcard({
      nodeId: 'art-3',
      front: 'Pregunta 3',
      back: 'Respuesta 3',
      sourceType: 'manual',
    })

    const result = await getFlashcardsByNodes(['art-1', 'art-2'])
    expect(result).toHaveLength(2)
    expect(result.map((c) => c.node_id).sort()).toEqual(['art-1', 'art-2'])
    expect(result.find((c) => c.node_id === 'art-1')?.source_type).toBe('local_ml')
  })

  it('persiste y restaura clinicalNerModelId en AiConfig con fallback por defecto', async () => {
    const initial = await getAiConfig()
    expect(initial.clinicalNerModelId).toBe(DEFAULT_CLINICAL_NER_MODEL)

    await saveAiConfig({
      ...initial,
      clinicalNerModelId: 'nowis97/custom-clinical-ner-onnx',
    })

    const reloaded = await getAiConfig()
    expect(reloaded.clinicalNerModelId).toBe('nowis97/custom-clinical-ner-onnx')
  })

  it('usa DEFAULT_CLINICAL_NER_MODEL si clinicalNerModelId falta o está en blanco en AiConfig guardado', async () => {
    await db.meta.put({
      key: 'ai_config',
      value: { provider: 'gemini', modelName: 'gemini-3.5-flash' },
    })
    expect((await getAiConfig()).clinicalNerModelId).toBe(DEFAULT_CLINICAL_NER_MODEL)

    await db.meta.put({
      key: 'ai_config',
      value: { provider: 'gemini', clinicalNerModelId: '   ' },
    })
    expect((await getAiConfig()).clinicalNerModelId).toBe(DEFAULT_CLINICAL_NER_MODEL)
  })
})
