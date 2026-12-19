import { describe, expect, it } from 'vitest'
import { APP_MODE_STORAGE_KEY, readStoredAppMode, writeStoredAppMode } from './useAppMode'

function createMemStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
  }
}

describe('useAppMode storage helpers', () => {
  it('usa study por defecto ante ausencia, valor inválido o storage nulo', () => {
    expect(readStoredAppMode(null)).toBe('study')
    expect(readStoredAppMode(createMemStorage())).toBe('study')
    expect(readStoredAppMode(createMemStorage({ [APP_MODE_STORAGE_KEY]: 'invalid' }))).toBe('study')
  })

  it('persiste y recupera work', () => {
    const store = createMemStorage()
    writeStoredAppMode('work', store)
    expect(readStoredAppMode(store)).toBe('work')
  })
})
