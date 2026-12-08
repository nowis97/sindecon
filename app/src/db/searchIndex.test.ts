import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { db } from './db'
import { createNode, deleteNodeCascade, moveNode } from './nodes'
import { saveArticle } from './articles'
import { SYSTEM_TEMPLATES_FOLDER_ID } from './templates'
import {
  clearSearchEmbeddings,
  ensureSearchEmbeddings,
  getSemanticSearchEnabled,
  getSemanticSearchPreference,
  reconcileSearchChunks,
  setSemanticSearchEnabled,
  syncArticleSearchChunks,
} from './searchIndex'
import * as clinicalMlClient from '../domain/ai/clinicalMlClient'
import { hasEmbeddingModelCached } from '../domain/ai/clinicalMlClient'
import type { ClinicalMlBackend } from '../domain/ai/clinicalMlTypes'

beforeEach(async () => {
  await Promise.all([
    db.nodes.clear(),
    db.articles.clear(),
    db.assets.clear(),
    db.meta.clear(),
    db.search_chunks.clear(),
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('db/searchIndex incremental', () => {
  it('indexa secciones Markdown, excluye Plantillas y preserva embeddings de secciones sin cambios', async () => {
    const cardio = await createNode({ kind: 'folder', title: 'Cardiología' })
    const fa = await createNode({ kind: 'article', title: 'Fibrilación Auricular', parent_id: cardio.id })
    await saveArticle(
      fa.id,
      '## Clínica\nPalpitaciones irregulares sostenidas en el tiempo.\n\n## Tratamiento\nAmiodarona 150 mg IV.',
    )

    const tplFolder = await createNode({
      id: SYSTEM_TEMPLATES_FOLDER_ID,
      kind: 'folder',
      title: 'Plantillas',
      system: 'templates',
    })
    const tpl = await createNode({
      kind: 'article',
      title: 'Plantilla Test',
      parent_id: tplFolder.id,
      system: 'templates',
    })
    await saveArticle(tpl.id, '## Definición\nTexto plantilla.')

    const chunksBefore = await db.search_chunks.where('node_id').equals(fa.id).toArray()
    expect(chunksBefore).toHaveLength(2)
    expect(chunksBefore[0]?.root_folder_id).toBe(cardio.id)
    expect(await db.search_chunks.where('node_id').equals(tpl.id).count()).toBe(0)

    const mockBackend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map(() => [0.5, 0.5, 0.5])
      },
      async ner() {
        return []
      },
    }
    const embeddedCount = await ensureSearchEmbeddings({ backend: mockBackend })
    expect(embeddedCount).toBe(2)

    // Editar solo la segunda sección: la primera debe conservar su embedding
    await saveArticle(
      fa.id,
      '## Clínica\nPalpitaciones irregulares sostenidas en el tiempo.\n\n## Tratamiento\nPropafenona 600 mg VO.',
    )

    const chunksAfter = (await db.search_chunks.where('node_id').equals(fa.id).toArray()).sort(
      (a, b) => a.chunk_index - b.chunk_index,
    )
    expect(chunksAfter[0]?.embedding).toEqual([0.5, 0.5, 0.5])
    expect(chunksAfter[1]?.embedding).toBeUndefined()

    await clearSearchEmbeddings()
    const cleared = await db.search_chunks.where('node_id').equals(fa.id).toArray()
    expect(cleared.every((c) => c.embedding === undefined)).toBe(true)
  })

  it('actualiza root_folder_id al mover carpeta y borra chunks al eliminar en cascada', async () => {
    const med = await createNode({ kind: 'folder', title: 'Medicina' })
    const urg = await createNode({ kind: 'folder', title: 'Urgencias' })
    const art = await createNode({ kind: 'article', title: 'Shock', parent_id: med.id })
    await saveArticle(art.id, '## Manejo\nNoradrenalina en BIC.')

    await moveNode(art.id, urg.id)
    const movedChunks = await db.search_chunks.where('node_id').equals(art.id).toArray()
    expect(movedChunks[0]?.root_folder_id).toBe(urg.id)

    await deleteNodeCascade(urg.id)
    expect(await db.search_chunks.where('node_id').equals(art.id).count()).toBe(0)
  })

  it('reconcileSearchChunks indexa artículos previos sin filas en search_chunks', async () => {
    const folder = await createNode({ kind: 'folder', title: 'Nefrología' })
    const art = await createNode({ kind: 'article', title: 'Hiperkalemia', parent_id: folder.id })
    await db.articles.put({ node_id: art.id, body_md: '## Manejo\nGluconato de calcio.', tags: ['k+'] })

    expect(await db.search_chunks.count()).toBe(0)
    const indexed = await reconcileSearchChunks()
    expect(indexed).toBe(1)
    expect(await db.search_chunks.where('node_id').equals(art.id).count()).toBe(1)
  })

  it('indexa PDFs con fallback mínimo cuando no tienen texto seleccionable', async () => {
    const assetId = '00000000-0000-4000-8000-000000000001'
    const art = await createNode({ kind: 'article', title: 'Guía MINSAL Escaneada' })
    await db.assets.add({
      id: assetId,
      node_id: art.id,
      blob: new Blob(['%PDF']),
      mime: 'application/pdf',
    })
    await db.articles.put({ node_id: art.id, body_md: `[pdf](asset://${assetId})`, tags: [] })

    await syncArticleSearchChunks(art.id, {
      loadPdf: async () => ({
        numPages: 1,
        async getPage() {
          return {
            async getTextContent() {
              return { items: [] }
            },
          }
        },
      }),
    })

    const rows = await db.search_chunks.where('node_id').equals(art.id).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.source_kind).toBe('pdf')
    expect(rows[0]?.page_number).toBe(1)
  })

  it('indexa PDFs con texto seleccionable por página', async () => {
    const folder = await createNode({ kind: 'folder', title: 'Cardiología' })
    const assetId = '00000000-0000-4000-8000-000000000002'
    const art = await createNode({ kind: 'article', title: 'Guía HTA', parent_id: folder.id })
    await db.assets.add({
      id: assetId,
      node_id: art.id,
      blob: new Blob(['%PDF']),
      mime: 'application/pdf',
    })
    await db.articles.put({ node_id: art.id, body_md: `[pdf](asset://${assetId})`, tags: [] })

    await syncArticleSearchChunks(art.id, {
      loadPdf: async () => ({
        numPages: 2,
        async getPage(pageNumber) {
          return {
            async getTextContent() {
              return {
                items: [{ str: pageNumber === 1 ? 'Criterios diagnósticos' : 'Enalapril 10 mg' }],
              }
            },
          }
        },
      }),
    })

    const rows = (await db.search_chunks.where('node_id').equals(art.id).toArray()).sort(
      (a, b) => a.chunk_index - b.chunk_index,
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]?.root_folder_id).toBe(folder.id)
    expect(rows[0]?.section_title).toBe('Página 1')
    expect(rows[0]?.text).toBe('Criterios diagnósticos')
    expect(rows[1]?.page_number).toBe(2)
    expect(rows[1]?.text).toBe('Enalapril 10 mg')
  })

  it('persiste flag semantic_search_enabled y degrada hasEmbeddingModelCached sin Cache API', async () => {
    expect(await getSemanticSearchPreference()).toBeNull()
    expect(await getSemanticSearchEnabled()).toBe(false)
    await setSemanticSearchEnabled(true)
    expect(await getSemanticSearchPreference()).toBe(true)
    expect(await getSemanticSearchEnabled()).toBe(true)
    await setSemanticSearchEnabled(false)
    expect(await getSemanticSearchPreference()).toBe(false)
    expect(await getSemanticSearchEnabled()).toBe(false)
    expect(await hasEmbeddingModelCached()).toBe(false)
  })

  it('actualiza root_folder_id en reconcileSearchChunks tras mover carpeta padre remotamente sin descartar embeddings', async () => {
    const med = await createNode({ kind: 'folder', title: 'Medicina Interna' })
    const urg = await createNode({ kind: 'folder', title: 'Urgencias' })
    const sub = await createNode({ kind: 'folder', title: 'Cardiología', parent_id: med.id })
    const art = await createNode({ kind: 'article', title: 'Taquicardia', parent_id: sub.id })
    await saveArticle(
      art.id,
      '## Manejo\nAdenosina 6 mg IV en bolo rápido ante taquicardia supraventricular estable.',
    )

    const mockBackend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map(() => [0.2, 0.8, 0.1])
      },
      async ner() {
        return []
      },
    }
    expect(await ensureSearchEmbeddings({ backend: mockBackend })).toBe(1)

    // Simular merge remoto (ZIP / Drive): cambia parent_id de la carpeta padre sin tocar updated_at del artículo
    await db.nodes.update(sub.id, { parent_id: urg.id, updated_at: Date.now() + 5000 })

    const updated = await reconcileSearchChunks()
    expect(updated).toBe(1)

    const chunksAfter = await db.search_chunks.where('node_id').equals(art.id).toArray()
    expect(chunksAfter).toHaveLength(1)
    expect(chunksAfter[0]?.root_folder_id).toBe(urg.id)
    expect(chunksAfter[0]?.embedding).toEqual([0.2, 0.8, 0.1])
  })

  it('coalesce llamadas concurrentes por defecto a ensureSearchEmbeddings en un único batch del worker', async () => {
    const folder = await createNode({ kind: 'folder', title: 'UCI' })
    const art = await createNode({ kind: 'article', title: 'Sepsis', parent_id: folder.id })
    await saveArticle(
      art.id,
      '## Reanimación\nAdministrar cristaloides balanceados 30 mL/kg IV en las primeras 3 horas.',
    )

    const embedSpy = vi.fn(async (texts: string[]) => {
      await new Promise((resolve) => setTimeout(resolve, 25))
      return texts.map(() => [0.1, 0.2, 0.3])
    })
    const factorySpy = vi
      .spyOn(clinicalMlClient, 'createWorkerClinicalMlBackend')
      .mockReturnValue({
        embed: embedSpy,
        ner: async () => [],
      })

    const [c1, c2, c3] = await Promise.all([
      ensureSearchEmbeddings(),
      ensureSearchEmbeddings(),
      ensureSearchEmbeddings(),
    ])

    expect(factorySpy).toHaveBeenCalledTimes(1)
    expect(embedSpy).toHaveBeenCalledTimes(1)
    expect(c1).toBe(1)
    expect(c2).toBe(1)
    expect(c3).toBe(1)
  })

  it('saveArticle no lanza excepción si falla la indexación de búsqueda y respeta skipSearchSync', async () => {
    const folder = await createNode({ kind: 'folder', title: 'Neurología' })
    const art = await createNode({ kind: 'article', title: 'Cefalea', parent_id: folder.id })

    await saveArticle(art.id, '## Definición\nCefalea primaria.', undefined, {
      skipSearchSync: true,
    })
    expect(await db.search_chunks.where('node_id').equals(art.id).count()).toBe(0)

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const querySpy = vi.spyOn(db.search_chunks, 'bulkPut').mockRejectedValueOnce(new Error('IDB fail'))

    const saved = await saveArticle(art.id, '## Manejo\nSumatriptán 50 mg VO en crisis aguda.')
    expect(saved.body_md).toContain('Sumatriptán')
    const persisted = await db.articles.get(art.id)
    expect(persisted?.body_md).toContain('Sumatriptán')
    expect(warnSpy).toHaveBeenCalled()
    expect(querySpy).toHaveBeenCalledTimes(1)
  })

  it('incluye el título del artículo en el texto enviado a embeddings sin duplicar si coincide con la sección', async () => {
    const folder = await createNode({ kind: 'folder', title: 'Cardiología' })
    const art = await createNode({
      kind: 'article',
      title: 'Edema Agudo de Pulmón',
      parent_id: folder.id,
    })
    await saveArticle(
      art.id,
      '## Manejo\nAdministrar furosemida intravenosa y ventilación no invasiva en urgencias.',
    )

    const flatArt = await createNode({
      kind: 'article',
      title: 'Crisis Hipertensiva',
      parent_id: folder.id,
    })
    await saveArticle(
      flatArt.id,
      'Elevación severa de presión arterial con o sin daño de órgano blanco.',
    )

    const capturedTexts: string[] = []
    await ensureSearchEmbeddings({
      backend: {
        async embed(texts) {
          capturedTexts.push(...texts)
          return texts.map(() => [0.1, 0.2, 0.3])
        },
        async ner() {
          return []
        },
      },
    })

    expect(capturedTexts.some((t) => t.startsWith('Edema Agudo de Pulmón · Manejo: '))).toBe(true)
    expect(capturedTexts.some((t) => t.startsWith('Crisis Hipertensiva: '))).toBe(true)
    expect(capturedTexts.some((t) => t.startsWith('Crisis Hipertensiva · Crisis Hipertensiva'))).toBe(false)
  })
})
