import { useMemo, useState } from 'react'
import { AlertTriangle, ClipboardPaste, Plus, Trash2, X } from 'lucide-react'
import {
  resolveMedications,
  splitPastedMedicationText,
  suggestMedications,
} from '../../domain/pharma'
import type { CatalogIndex, ResolutionResult } from '../../domain/pharma'
import { CLINICAL_FIELD_CLASS, PILL_BTN_PRIMARY, PILL_BTN_SECONDARY } from '../common/DialogModal'

export interface PharmaMedicationPickerProps {
  catalogIndex: CatalogIndex
  resolution: ResolutionResult
  onAddQueries: (queries: string[]) => void
  onChooseAmbiguous: (query: string, drugId: string) => void
  onDiscardAmbiguous: (query: string) => void
  onEditUnresolved: (originalQuery: string, nextQuery: string) => void
  onRemoveResolved: (rawQuery: string, drugId: string) => void
}

/**
 * Captura de esquema farmacológico mediante búsqueda con autocompletado o pegado de listas,
 * mostrando fármacos resueltos, ambiguos y no reconocidos para resolución clínica explícita.
 */
export function PharmaMedicationPicker({
  catalogIndex,
  resolution,
  onAddQueries,
  onChooseAmbiguous,
  onDiscardAmbiguous,
  onEditUnresolved,
  onRemoveResolved,
}: PharmaMedicationPickerProps) {
  const [query, setQuery] = useState('')
  const [pastedText, setPastedText] = useState('')
  const [isPasteMode, setIsPasteMode] = useState(false)
  const [editing, setEditing] = useState<Record<string, string>>({})

  const suggestions = useMemo(
    () => suggestMedications(query, catalogIndex, 8),
    [query, catalogIndex],
  )

  const pasteTokens = useMemo(
    () => (isPasteMode ? splitPastedMedicationText(pastedText) : []),
    [isPasteMode, pastedText],
  )

  const pastePreview = useMemo(
    () => (isPasteMode && pasteTokens.length > 0 ? resolveMedications(pasteTokens, catalogIndex) : null),
    [isPasteMode, pasteTokens, catalogIndex],
  )

  const handleAddSingle = (value: string) => {
    const trimmed = value.trim()
    if (trimmed.length === 0) return
    onAddQueries([trimmed])
    setQuery('')
  }

  const handleConfirmPaste = () => {
    if (!pastePreview || pasteTokens.length === 0) return
    onAddQueries(pasteTokens)
    setPastedText('')
    setIsPasteMode(false)
  }

  return (
    <section className="flex flex-col gap-3">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--ch-text-primary)]">Esquema de medicación</h3>
        <button
          type="button"
          onClick={() => setIsPasteMode((prev) => !prev)}
          aria-pressed={isPasteMode}
          className={PILL_BTN_SECONDARY}
          data-testid="pharma-toggle-paste"
        >
          <ClipboardPaste className="h-3.5 w-3.5" />
          <span>{isPasteMode ? 'Volver al buscador' : 'Pegar lista'}</span>
        </button>
      </header>

      {!isPasteMode ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleAddSingle(query)
                }
              }}
              placeholder="Ej. Truvada, Norvir, Simvastatina 20 mg…"
              className={CLINICAL_FIELD_CLASS}
              data-testid="pharma-medication-input"
              aria-label="Buscar fármaco en el catálogo"
            />
            <button type="button" onClick={() => handleAddSingle(query)} className={PILL_BTN_PRIMARY}>
              <Plus className="h-3.5 w-3.5" />
              <span>Agregar</span>
            </button>
          </div>

          {suggestions.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" data-testid="pharma-suggestions">
              {suggestions.map((suggestion, idx) => (
                <li key={`${suggestion.kind}:${suggestion.drugId ?? suggestion.comboId ?? idx}`}>
                  <button
                    type="button"
                    onClick={() => handleAddSingle(suggestion.label)}
                    className="rounded-full border border-[var(--ch-border-subtle)] px-2.5 py-1 text-xs text-[var(--ch-text-secondary)] hover:border-[var(--ch-accent)]"
                  >
                    {suggestion.label}
                    {suggestion.subtitle ? (
                      <span className="ml-1 text-[10px] text-[var(--ch-text-muted)]">
                        {suggestion.subtitle}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <textarea
            value={pastedText}
            onChange={(event) => setPastedText(event.target.value)}
            rows={5}
            placeholder={'Truvada 200/300 mg\nSimvastatina 20 mg\nLosartán 50 mg'}
            className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] p-3 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            data-testid="pharma-paste-textarea"
            aria-label="Pegar lista de fármacos"
          />

          {pastePreview && (
            <p className="text-xs text-[var(--ch-text-muted)]" data-testid="pharma-paste-preview">
              {pastePreview.resolved.length} resueltos · {pastePreview.ambiguous.length} ambiguos ·{' '}
              {pastePreview.unresolved.length} no reconocidos
            </p>
          )}

          <button
            type="button"
            onClick={handleConfirmPaste}
            disabled={!pastePreview}
            className={PILL_BTN_PRIMARY}
            data-testid="pharma-paste-confirm"
          >
            <span>Confirmar lista</span>
          </button>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <h4 className="text-xs font-semibold text-[var(--ch-text-secondary)]">
          Resueltos ({resolution.resolved.length})
        </h4>
        {resolution.resolved.length === 0 ? (
          <p className="text-xs text-[var(--ch-text-muted)]">
            Aún no hay fármacos en el esquema.
          </p>
        ) : (
          <ul className="flex flex-wrap gap-1.5" data-testid="pharma-resolved-list">
            {resolution.resolved.map((item, idx) => {
              const drug = catalogIndex.drugsById.get(item.medication.drugId)
              const sourceLabel = item.medication.sourceLabel ?? item.rawQuery
              const chipLabel =
                item.matchedBy === 'combination' && drug?.inn
                  ? `${drug.inn} (${sourceLabel})`
                  : item.matchedBy === 'id'
                    ? (drug?.inn ?? item.medication.sourceLabel ?? item.medication.drugId)
                    : (item.medication.sourceLabel ?? drug?.inn ?? item.medication.drugId)

              return (
                <li
                  key={`${item.rawQuery}:${item.medication.drugId}:${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ch-accent-soft)] px-2.5 py-1 text-xs text-[var(--ch-accent)]"
                >
                  <span>{chipLabel}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveResolved(item.rawQuery, item.medication.drugId)}
                    aria-label={`Quitar ${chipLabel}`}
                    className="cursor-pointer hover:opacity-70"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {resolution.ambiguous.length > 0 && (
        <div
          className="rounded-xl border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] p-3"
          data-testid="pharma-ambiguous-list"
        >
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--cl-warn)]">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Ambiguos: elige una opción</span>
          </h4>
          <ul className="mt-2 flex flex-col gap-2">
            {resolution.ambiguous.map((entry, idx) => (
              <li key={`${entry.query}:${idx}`} className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-[var(--ch-text-secondary)]">{entry.query}:</span>
                {entry.candidateDrugIds.map((drugId) => (
                  <button
                    key={drugId}
                    type="button"
                    onClick={() => onChooseAmbiguous(entry.query, drugId)}
                    className="rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2.5 py-1 text-xs font-medium hover:border-[var(--ch-accent)]"
                  >
                    {catalogIndex.drugsById.get(drugId)?.inn ?? drugId}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onDiscardAmbiguous(entry.query)}
                  className="inline-flex items-center gap-1 text-xs text-[var(--ch-text-muted)] hover:underline"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Descartar</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {resolution.unresolved.length > 0 && (
        <div
          className="rounded-xl border border-[var(--cl-danger-border)] bg-[var(--cl-danger-soft)] p-3"
          data-testid="pharma-unresolved-list"
        >
          <h4 className="text-xs font-semibold text-[var(--cl-danger)]">
            No reconocidos (no se evaluarán)
          </h4>
          <ul className="mt-2 flex flex-col gap-2">
            {resolution.unresolved.map((originalQuery, idx) => {
              const rowKey = `${originalQuery}:${idx}`
              const draftValue = editing[rowKey] ?? originalQuery
              const submitUnresolvedEdit = () => {
                const next = draftValue.trim()
                if (next.length === 0) return
                setEditing((prev) => {
                  const updated = { ...prev }
                  delete updated[rowKey]
                  return updated
                })
                onEditUnresolved(originalQuery, next)
              }

              return (
                <li key={rowKey} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={draftValue}
                    onChange={(event) =>
                      setEditing((prev) => ({ ...prev, [rowKey]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        submitUnresolvedEdit()
                      }
                    }}
                    className={CLINICAL_FIELD_CLASS}
                    aria-label={`Corregir ${originalQuery}`}
                  />
                  <button
                    type="button"
                    onClick={submitUnresolvedEdit}
                    className={PILL_BTN_SECONDARY}
                  >
                    <span>Corregir</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}
