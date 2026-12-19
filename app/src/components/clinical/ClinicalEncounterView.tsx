import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCopy,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  CLINICAL_FIELD_CLASS,
  PILL_BTN_DANGER,
  PILL_BTN_PRIMARY,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import { applyAnamnesisProposal } from '../../domain/clinical/anamnesis/applyProposal'
import { formatEncounterNote } from '../../domain/clinical/formatNote'
import {
  ENCOUNTER_TYPE_LABELS,
  type ClinicalEncounterRow,
} from '../../domain/clinical/types'
import { AnamnesisOrderModal } from './AnamnesisOrderModal'
import { ClinicalNoteCopyModal } from './ClinicalNoteCopyModal'

export interface ClinicalEncounterViewProps {
  encounter: ClinicalEncounterRow
  onSave: (next: ClinicalEncounterRow) => Promise<ClinicalEncounterRow>
  onBack: () => void
  onDelete: () => void
  onNotify?: (message: string) => void
  suppressFlush?: boolean
}

type SaveStatus = 'saved' | 'saving' | 'error'

function tempItemId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

export function ClinicalEncounterView({
  encounter,
  onSave,
  onBack,
  onDelete,
  onNotify,
  suppressFlush = false,
}: ClinicalEncounterViewProps) {
  const [draft, setDraft] = useState<ClinicalEncounterRow>(encounter)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved')
  const [dxInput, setDxInput] = useState('')
  const [examInput, setExamInput] = useState('')
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null)
  const [isOrderModalOpen, setIsOrderModalOpen] = useState(false)

  const latestDraftRef = useRef<ClinicalEncounterRow>(draft)
  const dirtyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onSaveRef = useRef(onSave)
  const suppressFlushRef = useRef(suppressFlush)
  const prevSuppressFlushRef = useRef(suppressFlush)
  const saveChainRef = useRef<Promise<boolean>>(Promise.resolve(true))

  useEffect(() => {
    onSaveRef.current = onSave
  }, [onSave])

  const persistNow = useCallback((snapshot: ClinicalEncounterRow): Promise<boolean> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setSaveStatus('saving')
    const run = saveChainRef.current.then(async () => {
      if (suppressFlushRef.current) {
        return false
      }
      try {
        await onSaveRef.current(snapshot)
        if (latestDraftRef.current === snapshot) {
          dirtyRef.current = false
          setSaveStatus('saved')
        }
        return true
      } catch {
        if (latestDraftRef.current === snapshot) {
          setSaveStatus('error')
        }
        return false
      }
    })
    saveChainRef.current = run.catch(() => false)
    return run
  }, [])

  useEffect(() => {
    const wasSuppressed = prevSuppressFlushRef.current
    prevSuppressFlushRef.current = suppressFlush
    suppressFlushRef.current = suppressFlush
    if (suppressFlush && timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    } else if (wasSuppressed && !suppressFlush && dirtyRef.current && timerRef.current === null) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        if (!suppressFlushRef.current) {
          void persistNow(latestDraftRef.current)
        }
      }, 400)
    }
  }, [suppressFlush, persistNow])

  const scheduleSave = useCallback(
    (next: ClinicalEncounterRow) => {
      latestDraftRef.current = next
      dirtyRef.current = true
      setDraft(next)
      setSaveStatus('saving')
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        if (!suppressFlushRef.current) {
          void persistNow(latestDraftRef.current)
        }
      }, 400)
    },
    [persistNow],
  )

  const updateDraft = useCallback(
    (updater: (prev: ClinicalEncounterRow) => ClinicalEncounterRow) => {
      scheduleSave(updater(latestDraftRef.current))
    },
    [scheduleSave],
  )

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (dirtyRef.current && !suppressFlushRef.current) {
        const snapshot = latestDraftRef.current
        saveChainRef.current = saveChainRef.current
          .then(() => {
            if (suppressFlushRef.current) return false
            return onSaveRef.current(snapshot).then(
              () => true,
              () => false,
            )
          })
          .catch(() => false)
      }
    }
  }, [])

  const handleBack = async () => {
    if (dirtyRef.current) {
      const ok = await persistNow(latestDraftRef.current)
      if (!ok) {
        onNotify?.('No se pudo guardar los cambios. Reintenta o copia la nota antes de salir.')
        return
      }
    }
    onBack()
  }

  const handleCopy = async () => {
    if (dirtyRef.current) await persistNow(latestDraftRef.current)
    const note = formatEncounterNote(latestDraftRef.current)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable')
      await navigator.clipboard.writeText(note)
      onNotify?.('Nota clínica copiada al portapapeles.')
    } catch {
      setFallbackCopyText(note)
    }
  }

  const handleToggleFinish = async () => {
    const nextStatus = latestDraftRef.current.status === 'completed' ? 'draft' : 'completed'
    const next: ClinicalEncounterRow = { ...latestDraftRef.current, status: nextStatus }
    latestDraftRef.current = next
    dirtyRef.current = true
    setDraft(next)
    const ok = await persistNow(next)
    if (ok) {
      onNotify?.(
        nextStatus === 'completed'
          ? 'Atención marcada como finalizada.'
          : 'Atención reabierta como borrador.',
      )
    } else {
      onNotify?.('No se pudo actualizar el estado de la atención. Intenta nuevamente.')
    }
  }

  const handleFillAllNormal = () => {
    const prev = latestDraftRef.current
    let changed = false
    const nextExam = { ...prev.physical_exam_data }
    for (const seg of prev.sections_snapshot.physical_exam_segments) {
      if (!seg.enabled || !seg.normal_text) continue
      if (!(nextExam[seg.key] ?? '').trim()) {
        nextExam[seg.key] = seg.normal_text
        changed = true
      }
    }
    if (!changed) return
    scheduleSave({ ...prev, physical_exam_data: nextExam })
  }

  const addDiagnosis = () => {
    const label = dxInput.trim()
    if (!label) return
    updateDraft((prev) => ({
      ...prev,
      diagnoses: [...prev.diagnoses, { id: tempItemId('dx'), label }],
    }))
    setDxInput('')
  }

  const addExam = () => {
    const name = examInput.trim()
    if (!name) return
    updateDraft((prev) => ({
      ...prev,
      pertinent_exams: [...prev.pertinent_exams, { id: tempItemId('ex'), name, selected: true }],
    }))
    setExamInput('')
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 pb-20">
      {/* Barra superior */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cl-border)] pb-4">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            data-testid="encounter-back-btn"
            onClick={() => void handleBack()}
            className={PILL_BTN_SECONDARY}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Laboral</span>
          </button>
          <div className="min-w-0">
            <h1 className="m-0 truncate font-display text-lg font-extrabold text-[var(--cl-fg)]">
              {draft.template_title_snapshot}
            </h1>
            <p className="m-0 flex items-center gap-2 text-xs text-[var(--cl-muted)]">
              <span>{ENCOUNTER_TYPE_LABELS[draft.encounter_type]}</span>
              <span>·</span>
              <span
                data-testid="encounter-save-status"
                className={
                  saveStatus === 'error'
                    ? 'font-semibold text-[var(--cl-danger)]'
                    : saveStatus === 'saving'
                      ? 'text-[var(--cl-warn)]'
                      : 'text-[var(--cl-success)]'
                }
              >
                {saveStatus === 'saving'
                  ? 'Guardando…'
                  : saveStatus === 'error'
                    ? 'Error al guardar'
                    : 'Guardado'}
              </span>
              {saveStatus === 'error' && (
                <button
                  type="button"
                  onClick={() => void persistNow(latestDraftRef.current)}
                  className="cursor-pointer text-[var(--cl-diagnostic)] underline"
                >
                  Reintentar
                </button>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="encounter-copy-note"
            className={PILL_BTN_PRIMARY}
            onClick={() => void handleCopy()}
          >
            <ClipboardCopy className="h-3.5 w-3.5" />
            <span>Copiar nota</span>
          </button>
          <button
            type="button"
            data-testid="encounter-finish-btn"
            className={PILL_BTN_SECONDARY}
            onClick={() => void handleToggleFinish()}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>{draft.status === 'completed' ? 'Reabrir borrador' : 'Finalizar'}</span>
          </button>
          <button
            type="button"
            data-testid="encounter-delete-btn"
            className={PILL_BTN_DANGER}
            onClick={onDelete}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Eliminar</span>
          </button>
        </div>
      </div>

      {/* Aviso de privacidad */}
      <div className="mb-5 flex items-start gap-2 rounded-xl border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] px-3.5 py-2.5 text-xs text-[var(--cl-warn)]">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Evita ingresar nombre completo, RUT u otros identificadores del paciente si usas
          sincronización con Google Drive.
        </span>
      </div>

      <div className="flex flex-col gap-6">
        {/* Alias */}
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-[var(--cl-fg-2)]">
            Alias / etiqueta opcional (sin datos identificables)
          </span>
          <input
            type="text"
            data-testid="encounter-alias-input"
            value={draft.alias}
            onChange={(e) => {
              const value = e.target.value
              updateDraft((prev) => ({ ...prev, alias: value }))
            }}
            placeholder="Ej. Control HTA 64a — box 2"
            className={CLINICAL_FIELD_CLASS}
          />
        </label>

        {/* Anamnesis */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">Anamnesis</h2>

          <div className="flex flex-col gap-1.5 rounded-xl border border-dashed border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)]/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--cl-diagnostic)]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Notas rápidas / relato desordenado (100% local en tu navegador)</span>
              </div>
              <button
                type="button"
                data-testid="encounter-order-anamnesis-btn"
                disabled={!draft.anamnesis_raw_text.trim()}
                onClick={() => setIsOrderModalOpen(true)}
                className={PILL_BTN_SECONDARY}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Ordenar anamnesis
              </button>
            </div>
            <textarea
              data-testid="encounter-raw-anamnesis"
              value={draft.anamnesis_raw_text}
              onChange={(e) => {
                const value = e.target.value
                updateDraft((prev) => ({ ...prev, anamnesis_raw_text: value }))
              }}
              rows={3}
              placeholder="Escribe aquí frases sueltas mientras el paciente relata por partes…"
              className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            />
          </div>

          {draft.sections_snapshot.anamnesis_sections.map((sec) => (
            <label key={sec.id} className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-[var(--cl-fg-2)]">
                {sec.label}
                {sec.hint && (
                  <span className="ml-2 font-normal text-[var(--cl-muted)]">— {sec.hint}</span>
                )}
              </span>
              <textarea
                data-testid={`encounter-anam-${sec.key}`}
                value={draft.anamnesis_sections_data[sec.key] ?? ''}
                onChange={(e) => {
                  const value = e.target.value
                  updateDraft((prev) => ({
                    ...prev,
                    anamnesis_sections_data: {
                      ...prev.anamnesis_sections_data,
                      [sec.key]: value,
                    },
                  }))
                }}
                rows={2}
                className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
              />
            </label>
          ))}
        </section>

        {/* Signos vitales */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">Signos vitales</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {draft.sections_snapshot.vital_signs
              .filter((v) => v.enabled)
              .map((vs) => (
                <label key={vs.id} className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-[var(--cl-fg-2)]">
                    {vs.label} {vs.unit ? `(${vs.unit})` : ''}
                  </span>
                  <input
                    type="text"
                    data-testid={`encounter-vs-${vs.key}`}
                    value={draft.vital_signs_data[vs.key] ?? ''}
                    onChange={(e) => {
                      const value = e.target.value
                      updateDraft((prev) => ({
                        ...prev,
                        vital_signs_data: { ...prev.vital_signs_data, [vs.key]: value },
                      }))
                    }}
                    placeholder={vs.normal_hint ?? ''}
                    className={CLINICAL_FIELD_CLASS}
                  />
                </label>
              ))}
          </div>
        </section>

        {/* Examen físico segmentario */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">
              Examen físico segmentario
            </h2>
            <button
              type="button"
              data-testid="encounter-fill-all-normal"
              className={PILL_BTN_SECONDARY}
              onClick={handleFillAllNormal}
            >
              Rellenar vacíos con normal
            </button>
          </div>
          {draft.sections_snapshot.physical_exam_segments
            .filter((s) => s.enabled)
            .map((seg) => (
              <div key={seg.id} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={`pe-${seg.key}`}
                    className="text-xs font-semibold text-[var(--cl-fg-2)]"
                  >
                    {seg.label}
                  </label>
                  {seg.normal_text && (
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          physical_exam_data: {
                            ...prev.physical_exam_data,
                            [seg.key]: seg.normal_text ?? '',
                          },
                        }))
                      }
                      className="cursor-pointer text-[11px] font-semibold text-[var(--cl-diagnostic)] hover:underline"
                    >
                      Rellenar normal
                    </button>
                  )}
                </div>
                <textarea
                  id={`pe-${seg.key}`}
                  data-testid={`encounter-pe-${seg.key}`}
                  value={draft.physical_exam_data[seg.key] ?? ''}
                  onChange={(e) => {
                    const value = e.target.value
                    updateDraft((prev) => ({
                      ...prev,
                      physical_exam_data: {
                        ...prev.physical_exam_data,
                        [seg.key]: value,
                      },
                    }))
                  }}
                  rows={2}
                  className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
                />
              </div>
            ))}
        </section>

        {/* Hipótesis, exámenes y plan */}
        <section className="flex flex-col gap-4 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4">
          <div className="flex flex-col gap-2">
            <h2 className="m-0 font-display text-base font-bold text-[var(--cl-fg)]">
              Hipótesis diagnósticas
            </h2>
            <p className="m-0 text-[11px] text-[var(--cl-muted)]">
              Codificación asistida CIE-11 disponible en el próximo módulo; por ahora ingresa texto libre.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="Hipótesis diagnóstica"
                value={dxInput}
                onChange={(e) => setDxInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addDiagnosis()
                  }
                }}
                placeholder="Agregar hipótesis diagnóstica…"
                className={CLINICAL_FIELD_CLASS}
              />
              <button type="button" className={PILL_BTN_SECONDARY} onClick={addDiagnosis}>
                <Plus className="h-3.5 w-3.5" /> Agregar
              </button>
            </div>
            {draft.diagnoses.map((dx) => (
              <div
                key={dx.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-3 py-2 text-xs"
              >
                <span>
                  {dx.label}
                  {dx.system === 'icd11' && dx.code ? ` [CIE-11: ${dx.code}]` : ''}
                </span>
                <button
                  type="button"
                  aria-label={`Eliminar hipótesis ${dx.label}`}
                  onClick={() =>
                    updateDraft((prev) => ({
                      ...prev,
                      diagnoses: prev.diagnoses.filter((x) => x.id !== dx.id),
                    }))
                  }
                  className="cursor-pointer text-[var(--cl-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--cl-fg)]">
              Exámenes pertinentes
            </h3>
            <div className="flex flex-wrap gap-2">
              {draft.pertinent_exams.map((ex, idx) => (
                <label
                  key={ex.id}
                  data-testid={`encounter-exam-${idx}`}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    ex.selected
                      ? 'border-[var(--cl-accent)] bg-[var(--cl-accent-soft)] text-[var(--cl-diagnostic)]'
                      : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={ex.selected}
                    onChange={(e) => {
                      const checked = e.target.checked
                      updateDraft((prev) => ({
                        ...prev,
                        pertinent_exams: prev.pertinent_exams.map((item) =>
                          item.id === ex.id ? { ...item, selected: checked } : item,
                        ),
                      }))
                    }}
                  />
                  <span>{ex.name}</span>
                </label>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="Otro examen pertinente"
                value={examInput}
                onChange={(e) => setExamInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addExam()
                  }
                }}
                placeholder="Agregar otro examen…"
                className={CLINICAL_FIELD_CLASS}
              />
              <button type="button" className={PILL_BTN_SECONDARY} onClick={addExam}>
                Agregar
              </button>
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-display text-sm font-bold text-[var(--cl-fg)]">
              Plan / Indicaciones
            </span>
            <textarea
              value={draft.plan_notes}
              onChange={(e) => {
                const value = e.target.value
                updateDraft((prev) => ({ ...prev, plan_notes: value }))
              }}
              rows={3}
              className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            />
          </label>
        </section>
      </div>

      <ClinicalNoteCopyModal
        isOpen={fallbackCopyText !== null}
        noteText={fallbackCopyText ?? ''}
        onClose={() => setFallbackCopyText(null)}
      />

      <AnamnesisOrderModal
        isOpen={isOrderModalOpen}
        rawText={draft.anamnesis_raw_text}
        sections={draft.sections_snapshot.anamnesis_sections}
        encounterType={draft.encounter_type}
        currentData={draft.anamnesis_sections_data}
        onApply={(proposals) => {
          updateDraft((prev) => ({
            ...prev,
            anamnesis_sections_data: applyAnamnesisProposal(
              prev.anamnesis_sections_data,
              prev.sections_snapshot.anamnesis_sections,
              proposals,
            ),
          }))
          onNotify?.('Anamnesis ordenada aplicada. El relato original se conserva intacto.')
        }}
        onClose={() => setIsOrderModalOpen(false)}
      />
    </div>
  )
}
