export interface MergeableClinicalRow {
  id: string
  updated_at: number
  deleted_at: number | null
  is_system?: boolean
}

export function mergeClinicalByIdLww<T extends MergeableClinicalRow>(
  local: readonly T[],
  incoming: readonly T[],
  options?: { protectSystem?: boolean },
): T[] {
  const protectSystem = options?.protectSystem === true
  const map = new Map<string, T>()

  for (const row of local) {
    map.set(row.id, row)
  }

  for (const inc of incoming) {
    if (protectSystem && inc.is_system) continue
    const existing = map.get(inc.id)
    if (!existing) {
      map.set(inc.id, inc)
      continue
    }
    if (protectSystem && existing.is_system) continue

    if (inc.updated_at > existing.updated_at) {
      map.set(inc.id, inc)
    } else if (inc.updated_at === existing.updated_at) {
      if (inc.deleted_at !== null && existing.deleted_at === null) {
        map.set(inc.id, inc)
      }
    }
  }

  return Array.from(map.values())
}
