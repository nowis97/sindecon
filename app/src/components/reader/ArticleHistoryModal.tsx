import { useEffect, useState } from 'react'
import { History, RotateCcw } from 'lucide-react'
import {
  BaseModal,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import { listArticleRevisions } from '../../db/articleRevisions'
import type {
  ArticleRevisionReason,
  ArticleRevisionRow,
} from '../../db/db'

const REASON_LABEL: Record<ArticleRevisionReason, string> = {
  before_edit: 'Antes de editar',
  replace: 'Antes de reemplazar',
  bulk_overwrite: 'Antes de sobrescribir',
  before_restore: 'Antes de restaurar',
}

interface ArticleHistoryModalProps {
  isOpen: boolean
  onClose: () => void
  nodeId: string
  onRestore: (body: string) => Promise<void> | void
}

export function ArticleHistoryModal({
  isOpen,
  onClose,
  nodeId,
  onRestore,
}: ArticleHistoryModalProps) {
  const [revisions, setRevisions] = useState<ArticleRevisionRow[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [restoringId, setRestoringId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen || !nodeId) return
    let active = true
    setIsLoading(true)
    setError(null)
    void listArticleRevisions(nodeId)
      .then((rows) => {
        if (active) setRevisions(rows)
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : 'No se pudo cargar el historial')
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => {
      active = false
    }
  }, [isOpen, nodeId])

  const handleRestore = async (revision: ArticleRevisionRow) => {
    const confirmed = window.confirm(
      '¿Restaurar esta versión? La versión actual se guardará en el historial.',
    )
    if (!confirmed) return
    setRestoringId(revision.id ?? null)
    setError(null)
    try {
      await onRestore(revision.body_md)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo restaurar la versión')
    } finally {
      setRestoringId(null)
    }
  }

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Historial de versiones"
      subtitle="Versiones anteriores de este apunte"
      icon={<History className="h-5 w-5" />}
      maxWidthClass="max-w-2xl"
      bodyClassName="px-5 py-4 sm:px-6"
      footer={
        <button type="button" className={PILL_BTN_SECONDARY} onClick={onClose}>
          Cerrar
        </button>
      }
    >
      {error && (
        <p className="mb-3 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-700">
          {error}
        </p>
      )}

      {isLoading ? (
        <p className="text-xs text-[var(--ch-text-secondary)]">Cargando versiones…</p>
      ) : revisions.length === 0 ? (
        <p className="text-xs text-[var(--ch-text-secondary)]">
          Todavía no hay versiones anteriores. Se guardará una al empezar a editar o
          antes de reemplazar el apunte.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {revisions.map((revision) => {
            const isRestoring = restoringId === revision.id
            return (
              <div
                key={revision.id}
                className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-[var(--ch-text-muted)]">
                    {new Date(revision.created_at).toLocaleString()}
                  </span>
                  <span className="rounded-full border border-[var(--ch-border-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ch-text-secondary)]">
                    {REASON_LABEL[revision.reason] ?? revision.reason}
                  </span>
                </div>
                <pre className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-[var(--ch-text-primary)]">
                  {revision.body_md.trim() || '(versión vacía)'}
                </pre>
                <button
                  type="button"
                  disabled={restoringId !== null}
                  onClick={() => void handleRestore(revision)}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--ch-border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ch-text-primary)] hover:bg-[var(--ch-bg-muted)] disabled:opacity-60"
                >
                  <RotateCcw className="h-3 w-3" />
                  {isRestoring ? 'Restaurando…' : 'Restaurar esta versión'}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </BaseModal>
  )
}
