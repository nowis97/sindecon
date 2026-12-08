import 'fake-indexeddb/auto'
import { describe, it, expect, vi } from 'vitest'
import {
  buildSemanticCandidateChunks,
  chunkNeedsEmbedding,
  computeSpecialtyOptions,
  handleBackfillError,
  shouldAutoTriggerBackfill,
} from './useSearch'
import type { ArticleRow, NodeRow, SearchChunkRow } from '../db/db'
import { EMBEDDING_MODEL_ID } from '../domain/ai/clinicalMlClient'

describe('computeSpecialtyOptions', () => {
  const now = Date.now()
  const nodes: NodeRow[] = [
    { id: 'f-med', parent_id: null, kind: 'folder', title: 'Medicina Interna', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'f-cardio', parent_id: 'f-med', kind: 'folder', title: 'Cardiología', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'a-fa', parent_id: 'f-cardio', kind: 'article', title: 'FA', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'a-root', parent_id: null, kind: 'article', title: 'Suelto', order: 1, system: null, created_at: now, updated_at: now, deleted_at: null },
    { id: 'f-tpl', parent_id: null, kind: 'folder', title: 'Plantillas', order: 2, system: 'templates', created_at: now, updated_at: now, deleted_at: null },
    { id: 'a-tpl', parent_id: 'f-tpl', kind: 'article', title: 'SOAP', order: 0, system: 'templates', created_at: now, updated_at: now, deleted_at: null },
  ]

  it('agrupa artículos por carpeta raíz excluyendo Plantillas e incluye __none__ si hay artículos en raíz', () => {
    const opts = computeSpecialtyOptions(nodes)
    expect(opts).toEqual([
      { id: 'f-med', title: 'Medicina Interna', count: 1 },
      { id: '__none__', title: 'Sin carpeta', count: 1 },
    ])
  })

  it('ordena carpetas raíz por order, excluye eliminados y omite __none__ cuando no hay artículos sueltos', () => {
    const cleanNodes: NodeRow[] = [
      { id: 'f-ped', parent_id: null, kind: 'folder', title: 'Pediatría', order: 2, system: null, created_at: now, updated_at: now, deleted_at: null },
      { id: 'f-cir', parent_id: null, kind: 'folder', title: 'Cirugía', order: 1, system: null, created_at: now, updated_at: now, deleted_at: null },
      { id: 'f-del', parent_id: null, kind: 'folder', title: 'Eliminada', order: 0, system: null, created_at: now, updated_at: now, deleted_at: now },
      { id: 'a-cir', parent_id: 'f-cir', kind: 'article', title: 'Apendicitis', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
      { id: 'a-del', parent_id: 'f-ped', kind: 'article', title: 'Borrado', order: 0, system: null, created_at: now, updated_at: now, deleted_at: now },
    ]
    const opts = computeSpecialtyOptions(cleanNodes)
    expect(opts).toEqual([
      { id: 'f-cir', title: 'Cirugía', count: 1 },
      { id: 'f-ped', title: 'Pediatría', count: 0 },
    ])
  })
})

describe('useSearch helpers (offline fallback, retry guard, model_id check, template defense-in-depth)', () => {
  it('buildSemanticCandidateChunks excluye plantillas por node.system o ctx.isTemplate antes de indexar', () => {
    const now = Date.now()
    const nodes: NodeRow[] = [
      { id: 'f-cardio', parent_id: null, kind: 'folder', title: 'Cardiología', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
      { id: 'a-fa', parent_id: 'f-cardio', kind: 'article', title: 'FA', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
      { id: 'f-tpl', parent_id: null, kind: 'folder', title: 'Plantillas', order: 1, system: 'templates', created_at: now, updated_at: now, deleted_at: null },
      { id: 'a-tpl-sys', parent_id: null, kind: 'article', title: 'Tpl Directa', order: 2, system: 'templates', created_at: now, updated_at: now, deleted_at: null },
      { id: 'a-tpl-child', parent_id: 'f-tpl', kind: 'article', title: 'Tpl Hija', order: 0, system: null, created_at: now, updated_at: now, deleted_at: null },
    ]
    const articles: ArticleRow[] = [
      { node_id: 'a-fa', body_md: 'Amiodarona', tags: ['arritmia'] },
      { node_id: 'a-tpl-sys', body_md: 'Plantilla sistema', tags: [] },
      { node_id: 'a-tpl-child', body_md: 'Plantilla heredada', tags: [] },
    ]
    const rawChunks: SearchChunkRow[] = [
      {
        id: 'a-fa::0',
        node_id: 'a-fa',
        chunk_index: 0,
        root_folder_id: 'f-cardio',
        source_kind: 'markdown',
        section_title: 'Tratamiento',
        section_anchor: 'reader-sec-tratamiento',
        page_number: null,
        text: 'Amiodarona 150 mg IV.',
        content_hash: 'h1',
        updated_at: now,
      },
      {
        id: 'a-tpl-sys::0',
        node_id: 'a-tpl-sys',
        chunk_index: 0,
        root_folder_id: null,
        source_kind: 'markdown',
        section_title: 'Base',
        section_anchor: 'reader-sec-base',
        page_number: null,
        text: 'Plantilla sistema.',
        content_hash: 'h2',
        updated_at: now,
      },
      {
        id: 'a-tpl-child::0',
        node_id: 'a-tpl-child',
        chunk_index: 0,
        root_folder_id: 'f-tpl',
        source_kind: 'markdown',
        section_title: 'Base',
        section_anchor: 'reader-sec-base',
        page_number: null,
        text: 'Plantilla heredada.',
        content_hash: 'h3',
        updated_at: now,
      },
    ]

    const result = buildSemanticCandidateChunks(rawChunks, nodes, articles)
    expect(result).toHaveLength(1)
    expect(result[0]?.nodeId).toBe('a-fa')
  })

  it('shouldAutoTriggerBackfill detiene reintentos en estado error y alinea detección con embedding_model', () => {
    const baseChunk: SearchChunkRow = {
      id: 'c1',
      node_id: 'a1',
      chunk_index: 0,
      root_folder_id: null,
      source_kind: 'markdown',
      section_title: 'Manejo',
      section_anchor: 'reader-sec-manejo',
      page_number: null,
      text: 'Texto clínico suficientemente largo para requerir embedding.',
      content_hash: 'h1',
      updated_at: 1,
      embedding: [0.1, 0.2],
      embedding_model: 'modelo-viejo',
    }

    expect(chunkNeedsEmbedding(baseChunk)).toBe(true)
    expect(chunkNeedsEmbedding({ ...baseChunk, embedding_model: EMBEDDING_MODEL_ID })).toBe(false)
    expect(shouldAutoTriggerBackfill(true, 'error', [baseChunk])).toBe(false)
    expect(shouldAutoTriggerBackfill(false, 'idle', [baseChunk])).toBe(false)
    expect(shouldAutoTriggerBackfill(true, 'ready', [baseChunk])).toBe(true)
  })

  it('handleBackfillError revierte preferencia cuando no hay modelo cacheado offline manteniendo el aviso de error', async () => {
    const persistEnabled = vi.fn(async () => {})
    const setEnabled = vi.fn()
    const setStatus = vi.fn()
    const setError = vi.fn()

    await handleBackfillError({
      checkCached: async () => false,
      persistEnabled,
      setEnabled,
      setStatus,
      setError,
    })

    expect(setEnabled).toHaveBeenCalledWith(false)
    expect(persistEnabled).toHaveBeenCalledWith(false)
    expect(setStatus).toHaveBeenCalledWith('error')
    expect(setError).toHaveBeenCalledWith(
      'Modelo conceptual no disponible offline; usando búsqueda textual.',
    )

    // Si sí estaba cacheado, no revierte semanticEnabled pero igual reporta error
    setEnabled.mockClear()
    persistEnabled.mockClear()
    await handleBackfillError({
      checkCached: async () => true,
      persistEnabled,
      setEnabled,
      setStatus,
      setError,
    })
    expect(setEnabled).not.toHaveBeenCalled()
    expect(persistEnabled).not.toHaveBeenCalled()
    expect(setStatus).toHaveBeenLastCalledWith('error')
  })
})
