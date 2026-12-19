import { BookOpen, Stethoscope } from 'lucide-react'
import { useEffect, useRef, type KeyboardEvent } from 'react'
import type { AppMode } from '../../hooks/useAppMode'

export interface ModeSwitcherProps {
  mode: AppMode
  onChange: (next: AppMode) => void
}

const ITEMS: Array<{ id: AppMode; label: string; Icon: typeof BookOpen }> = [
  { id: 'study', label: 'Estudio', Icon: BookOpen },
  { id: 'work', label: 'Laboral', Icon: Stethoscope },
]

let pendingFocusMode: AppMode | null = null

export function ModeSwitcher({ mode, onChange }: ModeSwitcherProps) {
  const buttonRefs = useRef<Partial<Record<AppMode, HTMLButtonElement | null>>>({})

  useEffect(() => {
    if (pendingFocusMode === mode) {
      pendingFocusMode = null
      buttonRefs.current[mode]?.focus()
    }
  }, [mode])

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const nextMode: AppMode = mode === 'study' ? 'work' : 'study'
      pendingFocusMode = nextMode
      onChange(nextMode)
    }
  }

  return (
    <div
      role="tablist"
      aria-label="Modo de trabajo"
      onKeyDown={handleKeyDown}
      className="inline-flex shrink-0 items-center rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] p-0.5"
    >
      {ITEMS.map(({ id, label, Icon }) => {
        const active = mode === id
        return (
          <button
            key={id}
            ref={(el) => {
              buttonRefs.current[id] = el
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            data-testid={`mode-switch-${id}`}
            onClick={() => onChange(id)}
            className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${
              active
                ? 'bg-[var(--ch-accent-solid)] text-white shadow-xs'
                : 'text-[var(--cl-fg-2)] hover:text-[var(--cl-fg)]'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
