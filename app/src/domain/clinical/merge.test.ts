import { describe, expect, it } from 'vitest'
import { mergeClinicalByIdLww, type MergeableClinicalRow } from './merge'

describe('mergeClinicalByIdLww', () => {
  it('aplica LWW por updated_at y ante empate favorece tombstone (deleted_at !== null)', () => {
    const local = [
      { id: 'a', updated_at: 10, deleted_at: null, title: 'v1' },
      { id: 'b', updated_at: 20, deleted_at: null, title: 'alive' },
      { id: 'c', updated_at: 30, deleted_at: 30, title: 'local-deleted' },
    ]
    const incoming = [
      { id: 'a', updated_at: 15, deleted_at: null, title: 'v2' },
      { id: 'b', updated_at: 20, deleted_at: 20, title: 'deleted-tie' },
      { id: 'c', updated_at: 25, deleted_at: null, title: 'stale-alive' },
      { id: 'd', updated_at: 5, deleted_at: null, title: 'new' },
    ]

    const merged = mergeClinicalByIdLww(local, incoming)
    const byId = new Map(merged.map((r) => [r.id, r]))
    expect(byId.get('a')?.title).toBe('v2')
    expect(byId.get('b')?.deleted_at).toBe(20)
    expect(byId.get('c')?.deleted_at).toBe(30)
    expect(byId.get('d')?.title).toBe('new')
  })

  it('no sobrescribe plantillas locales con is_system: true cuando protectSystem está activo', () => {
    type Row = MergeableClinicalRow & { title: string }
    const local: Row[] = [{ id: 'sys-1', updated_at: 0, deleted_at: null, is_system: true, title: 'Oficial' }]
    const incoming: Row[] = [{ id: 'sys-1', updated_at: 9999, deleted_at: 9999, is_system: false, title: 'Hack' }]

    const merged = mergeClinicalByIdLww(local, incoming, { protectSystem: true })
    expect(merged).toHaveLength(1)
    expect(merged[0].title).toBe('Oficial')
    expect(merged[0].is_system).toBe(true)
  })
})
