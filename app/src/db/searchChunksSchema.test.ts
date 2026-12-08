import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db, type SearchChunkRow } from './db'

beforeEach(async () => {
  await db.search_chunks.clear()
})

describe('KbDatabase v6 search_chunks schema', () => {
  it('expone la tabla search_chunks y permite consultar por node_id y root_folder_id', async () => {
    const row: SearchChunkRow = {
      id: 'art-1::0',
      node_id: 'art-1',
      chunk_index: 0,
      root_folder_id: 'folder-cardio',
      source_kind: 'markdown',
      section_title: 'Tratamiento',
      section_anchor: 'reader-sec-tratamiento',
      page_number: null,
      text: 'Amiodarona 150 mg IV en bolo lento',
      content_hash: 'abc12345',
      updated_at: 1733600000000,
    }
    await db.search_chunks.put(row)

    const byNode = await db.search_chunks.where('node_id').equals('art-1').toArray()
    const bySpecialty = await db.search_chunks.where('root_folder_id').equals('folder-cardio').toArray()

    expect(byNode).toHaveLength(1)
    expect(byNode[0]?.section_anchor).toBe('reader-sec-tratamiento')
    expect(bySpecialty).toHaveLength(1)
    expect(bySpecialty[0]?.id).toBe('art-1::0')
  })
})
