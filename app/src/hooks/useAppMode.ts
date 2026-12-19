import { useCallback, useState } from 'react'

export type AppMode = 'study' | 'work'
export const APP_MODE_STORAGE_KEY = 'sindecon_app_mode'

export function readStoredAppMode(
  storage?: Pick<Storage, 'getItem'> | null,
): AppMode {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null
    const raw = target?.getItem(APP_MODE_STORAGE_KEY)
    return raw === 'work' ? 'work' : 'study'
  } catch {
    return 'study'
  }
}

export function writeStoredAppMode(
  mode: AppMode,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
          ? window.localStorage
          : null
    target?.setItem(APP_MODE_STORAGE_KEY, mode)
  } catch {
    // Modo privado o cuota restringida.
  }
}

export function useAppMode() {
  const [mode, setModeState] = useState<AppMode>(() => readStoredAppMode())
  const setMode = useCallback((next: AppMode) => {
    setModeState(next)
    writeStoredAppMode(next)
  }, [])
  return { mode, setMode }
}
