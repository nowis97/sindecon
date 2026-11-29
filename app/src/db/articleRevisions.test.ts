import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './db'
import { listArticleRevisions, saveArticleRevision } from './articleRevisions'

describe('article revisions', () => {
  beforeEach(async () => {
    await db.article_revisions.clear()
  })

  it('guarda versiones y no duplica la última', async () => {
    await saveArticleRevision('a1', 'v1', 'before_edit')
    await saveArticleRevision('a1', 'v1', 'replace')
    await saveArticleRevision('a1', 'v2', 'replace')

    const rows = await listArticleRevisions('a1')
    expect(rows.map((row) => row.body_md)).toEqual(['v2', 'v1'])
  })

  it('separa versiones por artículo', async () => {
    await saveArticleRevision('a1', 'uno', 'before_edit')
    await saveArticleRevision('a2', 'dos', 'before_edit')

    expect((await listArticleRevisions('a1')).map((row) => row.body_md)).toEqual(['uno'])
    expect((await listArticleRevisions('a2')).map((row) => row.body_md)).toEqual(['dos'])
  })

  it('conserva como máximo 20 versiones por artículo', async () => {
    for (let i = 0; i < 25; i += 1) {
      await saveArticleRevision('a1', `v${i}`, 'before_edit')
    }
    const rows = await listArticleRevisions('a1')
    expect(rows).toHaveLength(20)
    expect(rows[0].body_md).toBe('v24')
  })
})
