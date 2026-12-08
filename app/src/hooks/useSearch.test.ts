import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { computeSpecialtyOptions } from './useSearch'
import type { NodeRow } from '../db/db'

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
