import { db, type NodeRow, type NodeKind, type SystemMarker } from './db'
import { canMove, collectDescendantIds, sortNodesBy } from '../domain/tree'
import { deleteSearchChunksForNodes, syncSubtreeSpecialtyForMove } from './searchIndex'

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    return ('10000000-1000-4000-8000-100000000000').replace(/[018]/g, (c: string) => {
      const n = Number(c)
      return (n ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (n / 4)))).toString(16)
    })
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export interface CreateNodeInput {
  id?: string
  kind: NodeKind
  title: string
  parent_id?: string | null
  system?: SystemMarker
}

/** Crea un nodo al final de sus hermanos, con uuid y timestamps. */
export async function createNode(input: CreateNodeInput): Promise<NodeRow> {
  let parentId = input.parent_id ?? null

  // Si se intenta crear un nodo no-plantilla dentro de Plantillas, forzar parent_id a null (raíz)
  if (parentId && input.system !== 'templates') {
    const parent = await db.nodes.get(parentId)
    if (parent?.system === 'templates') {
      parentId = null
    }
  }

  const siblings = await db.nodes
    .filter((n) => n.parent_id === parentId && n.deleted_at === null)
    .toArray()
  const order = siblings.length
  const now = Date.now()
  const node: NodeRow = {
    id: input.id ?? newId(),
    parent_id: parentId,
    kind: input.kind,
    title: input.title,
    order,
    system: input.system ?? null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }
  await db.nodes.add(node)
  // Antes creábamos una fila vacía de db.articles aquí, pero eso abría
  // una carrera: useArticle devolvía la fila vacía entre createNode y
  // saveArticle(templateBody), el editor montaba con '' y sobreescribía
  // el contenido recién sembrado. La fila se crea de forma lazy en
  // saveArticle.
  return node
}

/**
 * Detecta y consolida/elimina carpetas o artículos duplicados de sistema
 * ('Inbox' y 'Plantillas') preservando siempre las notas del usuario.
 */
export async function deduplicateSystemNodes(): Promise<{
  inboxFixed: number
  templatesFixed: number
}> {
  let inboxFixed = 0
  let templatesFixed = 0
  const now = Date.now()

  await db.transaction('rw', db.nodes, async () => {
    const liveNodes = await db.nodes.filter((n) => n.deleted_at === null).toArray()

    // 1. Deduplicar carpetas Inbox
    const inboxFolders = liveNodes.filter(
      (n) =>
        n.kind === 'folder' &&
        (n.system === 'inbox' || (n.title === 'Inbox' && n.parent_id === null)),
    )

    if (inboxFolders.length > 1) {
      const canonical =
        inboxFolders.find((n) => n.id === 'sys-folder-inbox') ??
        inboxFolders.sort((a, b) => a.created_at - b.created_at)[0]

      for (const dup of inboxFolders) {
        if (dup.id === canonical.id) continue
        const children = liveNodes.filter((n) => n.parent_id === dup.id)
        for (const child of children) {
          await db.nodes.update(child.id, { parent_id: canonical.id, updated_at: now })
        }
        await db.nodes.update(dup.id, { deleted_at: now, updated_at: now })
        inboxFixed++
      }
    }

    // 2. Deduplicar carpetas Plantillas
    const templateFolders = liveNodes.filter(
      (n) =>
        n.kind === 'folder' &&
        (n.system === 'templates' || (n.title === 'Plantillas' && n.parent_id === null)),
    )

    if (templateFolders.length > 1) {
      const canonical =
        templateFolders.find((n) => n.id === 'sys-folder-templates') ??
        templateFolders.sort((a, b) => a.created_at - b.created_at)[0]

      for (const dup of templateFolders) {
        if (dup.id === canonical.id) continue
        const children = liveNodes.filter((n) => n.parent_id === dup.id)
        for (const child of children) {
          await db.nodes.update(child.id, { parent_id: canonical.id, updated_at: now })
        }
        await db.nodes.update(dup.id, { deleted_at: now, updated_at: now })
        templatesFixed++
      }
    }

    // 3. Deduplicar artículos de plantilla repetidos por título
    const currentNodes = await db.nodes.toArray()
    const activeTemplateFolders = currentNodes.filter(
      (n) =>
        n.kind === 'folder' &&
        n.deleted_at === null &&
        (n.system === 'templates' || (n.title === 'Plantillas' && n.parent_id === null)),
    )
    for (const folder of activeTemplateFolders) {
      const folderArticles = currentNodes.filter(
        (n) => n.parent_id === folder.id && n.kind === 'article' && n.deleted_at === null,
      )
      const seenTitles = new Map<string, NodeRow>()
      for (const art of folderArticles) {
        const prev = seenTitles.get(art.title)
        if (!prev) {
          seenTitles.set(art.title, art)
        } else {
          const keep = art.id.startsWith('sys-tpl-')
            ? art
            : prev.id.startsWith('sys-tpl-')
              ? prev
              : art.updated_at >= prev.updated_at
                ? art
                : prev
          const discard = keep.id === art.id ? prev : art
          await db.nodes.update(discard.id, { deleted_at: now, updated_at: now })
          seenTitles.set(art.title, keep)
          templatesFixed++
        }
      }
    }

    // 4. Rescatar nodos de usuario que hayan quedado accidentalmente dentro de Plantillas
    const templateFolderIds = new Set(activeTemplateFolders.map((f) => f.id))
    for (const node of currentNodes) {
      if (
        node.deleted_at === null &&
        node.parent_id &&
        templateFolderIds.has(node.parent_id) &&
        node.system !== 'templates'
      ) {
        await db.nodes.update(node.id, { parent_id: null, updated_at: now })
        templatesFixed++
      }
    }
  })

  return { inboxFixed, templatesFixed }
}

/** Lista hijos vivos de un padre, ordenados. parentId null = raíces (Temas). */
export async function listChildren(parentId: string | null): Promise<NodeRow[]> {
  const rows = await db.nodes
    .filter((n) => n.parent_id === parentId && n.deleted_at === null)
    .toArray()
  return rows.sort((a, b) => a.order - b.order)
}

export async function renameNode(id: string, title: string): Promise<void> {
  await db.nodes.update(id, { title, updated_at: Date.now() })
}

/**
 * Mueve un nodo (con su descendencia) bajo otro padre.
 * Rechaza ciclos: no se puede mover algo dentro de sí mismo.
 */
export async function moveNode(id: string, newParentId: string | null): Promise<void> {
  const all = await db.nodes.filter((n) => n.deleted_at === null).toArray()
  if (!canMove(all, id, newParentId)) {
    throw new Error('Movimiento inválido: el destino es el propio nodo o su descendiente')
  }
  const siblings = all.filter((n) => n.parent_id === newParentId)
  await db.nodes.update(id, {
    parent_id: newParentId,
    order: siblings.length,
    updated_at: Date.now(),
  })
  await syncSubtreeSpecialtyForMove(id)
}

/**
 * Elimina un nodo y TODA su descendencia en cascada (tombstones).
 * Los tombstones permiten que la fusión propague la eliminación.
 */
export async function deleteNodeCascade(id: string): Promise<number> {
  const all = await db.nodes.toArray()
  const ids = [id, ...collectDescendantIds(all, id)]
  const now = Date.now()
  await db.transaction('rw', db.nodes, async () => {
    for (const nid of ids) {
      await db.nodes.update(nid, { deleted_at: now, updated_at: now })
    }
  })
  await deleteSearchChunksForNodes(ids)
  return ids.length
}

/**
 * Reordena atómicamente en IndexedDB todos los hijos vivos de una carpeta
 * según el criterio especificado (por defecto alfabético A-Z).
 * Actualiza el campo `order` ordinal (0, 1, 2...) y `updated_at`.
 */
export async function sortChildrenInFolder(
  parentId: string | null,
  criteria: 'alpha-asc' | 'alpha-desc' = 'alpha-asc',
  groupFoldersFirst = true
): Promise<number> {
  const now = Date.now()
  let updatedCount = 0

  await db.transaction('rw', db.nodes, async () => {
    const liveChildren = await db.nodes
      .filter((n) => n.parent_id === parentId && n.deleted_at === null)
      .toArray()

    if (liveChildren.length <= 1) return

    const sorted = sortNodesBy(liveChildren, criteria, groupFoldersFirst)

    for (let index = 0; index < sorted.length; index++) {
      const item = sorted[index]
      if (item.order !== index) {
        await db.nodes.update(item.id, {
          order: index,
          updated_at: now,
        })
        updatedCount++
      }
    }
  })

  return updatedCount
}
