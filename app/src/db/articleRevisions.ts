import { db, type ArticleRevisionReason, type ArticleRevisionRow } from './db'

const MAX_REVISIONS_PER_ARTICLE = 20

/** Guarda una versión previa del artículo, sin duplicar la última. */
export async function saveArticleRevision(
  nodeId: string,
  body_md: string,
  reason: ArticleRevisionReason = 'before_edit',
): Promise<void> {
  const rows = await db.article_revisions.where('node_id').equals(nodeId).toArray()
  rows.sort(
    (a, b) => b.created_at - a.created_at || (b.id ?? 0) - (a.id ?? 0),
  )
  if (rows[0]?.body_md === body_md) return

  await db.article_revisions.add({
    node_id: nodeId,
    body_md,
    created_at: Date.now(),
    reason,
  })

  const all = await db.article_revisions.where('node_id').equals(nodeId).toArray()
  all.sort(
    (a, b) => b.created_at - a.created_at || (b.id ?? 0) - (a.id ?? 0),
  )
  const stale = all.slice(MAX_REVISIONS_PER_ARTICLE)
  const staleIds = stale
    .map((row) => row.id)
    .filter((id): id is number => typeof id === 'number')
  if (staleIds.length > 0) {
    await db.article_revisions.bulkDelete(staleIds)
  }
}

export async function listArticleRevisions(
  nodeId: string,
): Promise<ArticleRevisionRow[]> {
  const rows = await db.article_revisions.where('node_id').equals(nodeId).toArray()
  return rows.sort((a, b) => b.created_at - a.created_at)
}
