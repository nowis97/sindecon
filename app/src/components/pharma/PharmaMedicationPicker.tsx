import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookOpenText,
  ClipboardPaste,
  Globe,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import {
  MEDICATION_ROUTE_OPTIONS,
  classifyDrugCoverage,
  formatMedicationAnnotation,
  resolveMedications,
  splitPastedMedicationText,
  suggestClosestMedications,
  suggestMedications,
} from '../../domain/pharma'
import type {
  CatalogIndex,
  PatientMedicationInput,
  PharmaConditionOption,
  ResolutionResult,
} from '../../domain/pharma'
import { CLINICAL_FIELD_CLASS, PILL_BTN_PRIMARY, PILL_BTN_SECONDARY } from '../common/DialogModal'

export type MedicationMetadataPatch = Partial<
  Omit<PatientMedicationInput, 'drugId' | 'sourceLabel'>
>

export interface PharmaMedicationPickerProps {
  catalogIndex: CatalogIndex
  resolution: ResolutionResult
  onAddQueries: (queries: string[]) => void
  onChooseAmbiguous: (query: string, drugId: string) => void
  onDiscardAmbiguous: (query: string) => void
  onEditUnresolved: (originalQuery: string, nextQuery: string) => void
  onRemoveResolved: (rawQuery: string, drugId: string) => void
  onUpdateResolvedMetadata?: (
    rawQuery: string,
    drugId: string,
    patch: MedicationMetadataPatch,
  ) => void
  activeConditionOptions?: readonly PharmaConditionOption[]
  onSelectMonograph?: (drugId: string) => void
  selectedMonographDrugId?: string | null
  onLookupOnline?: (query: string) => void
  lookingUpQuery?: string | null
  lookupNotice?: string | null
  cachedCount?: { drugs: number; combinations: number }
  onClearCache?: () => void
  isLoadingCatalog?: boolean
  initialQuery?: string
}

/**
 * Captura de esquema farmacológico mediante búsqueda con autocompletado o pegado de listas,
 * permitiendo ajustar vía, dosis, frecuencia, pauta SOS/PRN e indicación vinculada por fármaco.
 */
export function PharmaMedicationPicker({
  catalogIndex,
  resolution,
  onAddQueries,
  onChooseAmbiguous,
  onDiscardAmbiguous,
  onEditUnresolved,
  onRemoveResolved,
  onUpdateResolvedMetadata,
  activeConditionOptions = [],
  onSelectMonograph,
  selectedMonographDrugId,
  onLookupOnline,
  lookingUpQuery,
  lookupNotice,
  cachedCount,
  onClearCache,
  isLoadingCatalog = false,
  initialQuery = '',
}: PharmaMedicationPickerProps) {
  const [query, setQuery] = useState(initialQuery)
  const [pastedText, setPastedText] = useState('')
  const [isPasteMode, setIsPasteMode] = useState(false)
  const [editing, setEditing] = useState<Record<string, string>>({})
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({})
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(-1)

  const conditionLabelByCode = useMemo(
    () => new Map(activeConditionOptions.map((opt) => [opt.code, opt.label])),
    [activeConditionOptions],
  )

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
    setActiveSuggestionIdx(-1)
  }

  const handleConfirmPaste = () => {
    if (!pastePreview || pasteTokens.length === 0) return
    onAddQueries(pasteTokens)
    setPastedText('')
    setIsPasteMode(false)
  }

  const toggleItemPosology = (itemKey: string) => {
    setExpandedItems((prev) => ({ ...prev, [itemKey]: !prev[itemKey] }))
  }

  const totalCached = (cachedCount?.drugs ?? 0) + (cachedCount?.combinations ?? 0)

  return (
    <section className="flex flex-col gap-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--ch-text-primary)]">Esquema de medicación</h3>
        <div className="flex flex-wrap items-center gap-1.5">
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
        </div>
      </header>

      {(totalCached > 0 || lookupNotice) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] px-3 py-2 text-[11px] text-[var(--ch-text-secondary)]">
          <div className="flex flex-col gap-0.5">
            {totalCached > 0 && cachedCount && (
              <span data-testid="pharma-cache-badge">
                Caché local: {cachedCount.drugs} fármacos · {cachedCount.combinations} combos
              </span>
            )}
            {lookupNotice && (
              <span data-testid="pharma-lookup-notice" className="text-[var(--ch-text-muted)]">
                {lookupNotice}
              </span>
            )}
          </div>
          {totalCached > 0 && onClearCache && (
            <button
              type="button"
              onClick={onClearCache}
              className="font-semibold text-[var(--cl-danger)] hover:underline"
              data-testid="pharma-clear-cache-btn"
            >
              Limpiar caché
            </button>
          )}
        </div>
      )}

      {!isPasteMode ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActiveSuggestionIdx(-1)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' && suggestions.length > 0) {
                  event.preventDefault()
                  setActiveSuggestionIdx((prev) => (prev + 1) % suggestions.length)
                } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
                  event.preventDefault()
                  setActiveSuggestionIdx((prev) =>
                    prev <= 0 ? suggestions.length - 1 : prev - 1,
                  )
                } else if (event.key === 'Enter') {
                  event.preventDefault()
                  const picked =
                    activeSuggestionIdx >= 0 && activeSuggestionIdx < suggestions.length
                      ? suggestions[activeSuggestionIdx].label
                      : query
                  handleAddSingle(picked)
                }
              }}
              placeholder="Ej. Paracetamol 1 g c/8h SOS, Diclofenaco tópico, Simvastatina 20 mg…"
              className={CLINICAL_FIELD_CLASS}
              data-testid="pharma-medication-input"
              aria-label="Buscar fármaco en el catálogo"
            />
            <button type="button" onClick={() => handleAddSingle(query)} className={PILL_BTN_PRIMARY}>
              <Plus className="h-3.5 w-3.5" />
              <span>Agregar</span>
            </button>
          </div>

          {isLoadingCatalog && (
            <p
              className="text-[11px] text-[var(--ch-text-muted)]"
              data-testid="pharma-catalog-loading"
            >
              Cargando catálogo extendido…
            </p>
          )}

          {suggestions.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" data-testid="pharma-suggestions">
              {suggestions.map((suggestion, idx) => {
                const isActive = idx === activeSuggestionIdx
                const suggestionTierLabel =
                  suggestion.sourceTier === 'core'
                    ? 'Core'
                    : suggestion.sourceTier === 'atc'
                      ? 'ATC'
                      : null
                return (
                  <li key={`${suggestion.kind}:${suggestion.drugId ?? suggestion.comboId ?? idx}`}>
                    <button
                      type="button"
                      onClick={() => handleAddSingle(suggestion.label)}
                      aria-current={isActive ? 'true' : undefined}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition ${
                        isActive
                          ? 'border-[var(--ch-accent)] bg-[var(--ch-accent-soft)] font-semibold text-[var(--ch-accent)]'
                          : 'border-[var(--ch-border-subtle)] text-[var(--ch-text-secondary)] hover:border-[var(--ch-accent)]'
                      }`}
                    >
                      <span>{suggestion.label}</span>
                      {suggestion.subtitle ? (
                        <span className="text-[10px] text-[var(--ch-text-muted)]">
                          {suggestion.subtitle}
                        </span>
                      ) : null}
                      {suggestionTierLabel ? (
                        <span
                          data-testid={`pharma-suggestion-tier-${suggestion.drugId ?? suggestion.comboId ?? idx}`}
                          className="rounded bg-[var(--ch-bg-primary)] px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[var(--ch-text-muted)]"
                        >
                          {suggestionTierLabel}
                        </span>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <textarea
            value={pastedText}
            onChange={(event) => setPastedText(event.target.value)}
            rows={5}
            placeholder={'Paracetamol 1 g c/8h SOS\nDiclofenaco gel tópico\nLosartán 50 mg al día'}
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
          <ul className="flex flex-col gap-1.5" data-testid="pharma-resolved-list">
            {resolution.resolved.map((item, idx) => {
              const itemKey = `${item.rawQuery}:${item.medication.drugId}:${idx}`
              const drug = catalogIndex.drugsById.get(item.medication.drugId)
              const sourceLabel = item.medication.sourceLabel ?? item.rawQuery
              const chipLabel =
                item.matchedBy === 'combination' && drug?.inn
                  ? `${drug.inn} (${sourceLabel})`
                  : item.matchedBy === 'id'
                    ? (drug?.inn ?? item.medication.sourceLabel ?? item.medication.drugId)
                    : (item.medication.sourceLabel ?? drug?.inn ?? item.medication.drugId)
              const hasMonograph = Boolean(
                drug?.monographText?.indications ||
                  drug?.monographText?.posology ||
                  drug?.monographText?.contraindications ||
                  drug?.monographText?.interactions ||
                  drug?.provenance.referenceUrl,
              )
              const isSelectedMonograph = selectedMonographDrugId === item.medication.drugId
              const coverageTier = drug ? classifyDrugCoverage(drug) : 'name_only'
              const isExternalPack = drug?.provenance.source === 'external_pack'
              const tierBadgeLabel =
                coverageTier === 'atc_only' ? 'ATC' : isExternalPack ? 'EXT' : 'ISP'
              const nominalSourceLabel = isExternalPack
                ? 'Solo catálogo extendido'
                : 'Solo catálogo nominal ISP'
              const tierBadgeTitle =
                coverageTier === 'atc_only'
                  ? 'Cobertura parcial por clase WHO ATC'
                  : onLookupOnline && !hasMonograph
                    ? `${nominalSourceLabel}; usa Buscar ficha para enriquecer`
                    : nominalSourceLabel
              const lookupTarget = drug?.inn ?? chipLabel
              const isChipLookingUp = lookingUpQuery === lookupTarget

              const baseAnnotation = formatMedicationAnnotation(item.medication)
              const linkedCondLabel = item.medication.linkedConditionCode
                ? (conditionLabelByCode.get(item.medication.linkedConditionCode) ??
                  item.medication.linkedConditionCode)
                : undefined
              const metaBadgeText = [baseAnnotation, linkedCondLabel]
                .filter(Boolean)
                .join(' · ')
              const isExpanded = Boolean(expandedItems[itemKey])

              return (
                <li
                  key={itemKey}
                  className="flex flex-col gap-2 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-accent-soft)] px-3 py-2 text-xs text-[var(--ch-accent)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{chipLabel}</span>
                      {coverageTier !== 'full' && (
                        <span
                          data-testid={`pharma-chip-tier-${item.medication.drugId}`}
                          title={tierBadgeTitle}
                          className="rounded bg-[var(--ch-bg-primary)] px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--ch-text-muted)]"
                        >
                          {tierBadgeLabel}
                        </span>
                      )}
                      {metaBadgeText && (
                        <span
                          data-testid={`pharma-chip-meta-${item.medication.drugId}`}
                          className="rounded-full bg-[var(--ch-bg-primary)] px-2 py-0.5 text-[10px] font-medium text-[var(--ch-text-secondary)]"
                        >
                          {metaBadgeText}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {onSelectMonograph && hasMonograph && (
                        <button
                          type="button"
                          onClick={() => onSelectMonograph(item.medication.drugId)}
                          aria-label={`Ver ficha de ${chipLabel}`}
                          aria-pressed={isSelectedMonograph}
                          title="Ver ficha / monografía"
                          className="cursor-pointer rounded p-0.5 hover:opacity-75"
                        >
                          <BookOpenText className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                      {onLookupOnline && !hasMonograph && (
                        <button
                          type="button"
                          disabled={Boolean(lookingUpQuery)}
                          aria-busy={isChipLookingUp || undefined}
                          onClick={() => onLookupOnline(lookupTarget)}
                          aria-label={`Buscar ficha de ${chipLabel}`}
                          data-testid={`pharma-chip-lookup-${item.medication.drugId}`}
                          title="Buscar ficha clínica online (CIMA / RxNorm / FDA)"
                          className="cursor-pointer rounded p-0.5 hover:opacity-75 disabled:opacity-50"
                        >
                          <Globe
                            className={`h-3.5 w-3.5 ${isChipLookingUp ? 'animate-pulse' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                      {onUpdateResolvedMetadata && (
                        <button
                          type="button"
                          onClick={() => toggleItemPosology(itemKey)}
                          aria-label={`Posología y vía de ${chipLabel}`}
                          aria-expanded={isExpanded}
                          data-testid={`pharma-chip-posology-${item.medication.drugId}`}
                          title="Ajustar vía, dosis, frecuencia, SOS e indicación"
                          className={`cursor-pointer rounded p-0.5 hover:opacity-75 ${
                            isExpanded ? 'bg-[var(--ch-bg-primary)]' : ''
                          }`}
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveResolved(item.rawQuery, item.medication.drugId)}
                        aria-label={`Quitar ${chipLabel}`}
                        className="cursor-pointer rounded p-0.5 hover:opacity-70"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {onUpdateResolvedMetadata && isExpanded && (
                    <div
                      className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-2 text-[11px] text-[var(--ch-text-secondary)] sm:grid-cols-3"
                      data-testid={`pharma-posology-editor-${item.medication.drugId}`}
                    >
                      <label className="flex flex-col gap-0.5">
                        <span className="text-[10px] text-[var(--ch-text-muted)]">Dosis</span>
                        <input
                          type="text"
                          value={item.medication.doseText ?? ''}
                          onChange={(event) =>
                            onUpdateResolvedMetadata(item.rawQuery, item.medication.drugId, {
                              doseText: event.target.value || undefined,
                            })
                          }
                          placeholder="Ej. 500 mg"
                          className={CLINICAL_FIELD_CLASS}
                          data-testid={`pharma-med-dose-${item.medication.drugId}`}
                        />
                      </label>

                      <label className="flex flex-col gap-0.5">
                        <span className="text-[10px] text-[var(--ch-text-muted)]">Frecuencia</span>
                        <input
                          type="text"
                          value={item.medication.frequency ?? ''}
                          onChange={(event) =>
                            onUpdateResolvedMetadata(item.rawQuery, item.medication.drugId, {
                              frequency: event.target.value || undefined,
                            })
                          }
                          placeholder="Ej. c/8h, 1/día"
                          className={CLINICAL_FIELD_CLASS}
                          data-testid={`pharma-med-freq-${item.medication.drugId}`}
                        />
                      </label>

                      <label className="flex flex-col gap-0.5">
                        <span className="text-[10px] text-[var(--ch-text-muted)]">Vía</span>
                        <select
                          value={item.medication.route ?? ''}
                          onChange={(event) =>
                            onUpdateResolvedMetadata(item.rawQuery, item.medication.drugId, {
                              route: event.target.value || undefined,
                            })
                          }
                          className={CLINICAL_FIELD_CLASS}
                          data-testid={`pharma-med-route-${item.medication.drugId}`}
                        >
                          <option value="">Auto (Oral)</option>
                          {MEDICATION_ROUTE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex items-center gap-1.5 pt-2 text-[11px] font-medium text-[var(--ch-text-primary)]">
                        <input
                          type="checkbox"
                          checked={Boolean(item.medication.isPrn)}
                          onChange={(event) =>
                            onUpdateResolvedMetadata(item.rawQuery, item.medication.drugId, {
                              isPrn: event.target.checked ? true : undefined,
                            })
                          }
                          data-testid={`pharma-med-prn-${item.medication.drugId}`}
                        />
                        <span>SOS / PRN</span>
                      </label>

                      {activeConditionOptions.length > 0 && (
                        <label className="col-span-2 flex flex-col gap-0.5">
                          <span className="text-[10px] text-[var(--ch-text-muted)]">
                            Indicación vinculada
                          </span>
                          <select
                            value={item.medication.linkedConditionCode ?? ''}
                            onChange={(event) =>
                              onUpdateResolvedMetadata(item.rawQuery, item.medication.drugId, {
                                linkedConditionCode: event.target.value || undefined,
                              })
                            }
                            className={CLINICAL_FIELD_CLASS}
                            data-testid={`pharma-med-condition-${item.medication.drugId}`}
                          >
                            <option value="">Sin vincular</option>
                            {activeConditionOptions.map((opt) => (
                              <option key={opt.code} value={opt.code}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  )}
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
          <ul className="mt-2 flex flex-col gap-2.5">
            {resolution.unresolved.map((originalQuery, idx) => {
              const rowKey = `${originalQuery}:${idx}`
              const draftValue = editing[rowKey] ?? originalQuery
              const closestMatches = suggestClosestMedications(originalQuery, catalogIndex, 3)
              const clearDraft = () => {
                setEditing((prev) => {
                  const updated = { ...prev }
                  delete updated[rowKey]
                  return updated
                })
              }
              const submitUnresolvedEdit = () => {
                const next = draftValue.trim()
                if (next.length === 0) return
                clearDraft()
                onEditUnresolved(originalQuery, next)
              }

              return (
                <li key={rowKey} className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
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
                    {onLookupOnline && (
                      <button
                        type="button"
                        onClick={() => onLookupOnline(originalQuery)}
                        disabled={Boolean(lookingUpQuery)}
                        className={PILL_BTN_SECONDARY}
                        data-testid={`pharma-lookup-${idx}`}
                      >
                        <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{lookingUpQuery === originalQuery ? 'Buscando…' : 'Buscar online'}</span>
                      </button>
                    )}
                  </div>

                  {closestMatches.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ch-text-secondary)]">
                      <span>Quizás quisiste decir:</span>
                      {closestMatches.map((candidate) => (
                        <button
                          key={`${candidate.kind}:${candidate.drugId ?? candidate.comboId}`}
                          type="button"
                          onClick={() => {
                            clearDraft()
                            onEditUnresolved(originalQuery, candidate.label)
                          }}
                          className="rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2 py-0.5 text-[11px] font-medium hover:border-[var(--ch-accent)]"
                        >
                          {candidate.label}
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}
