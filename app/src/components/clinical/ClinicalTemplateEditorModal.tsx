import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, FilePlus2, Plus, Trash2, X } from 'lucide-react'
import {
  BaseModal,
  CLINICAL_FIELD_CLASS,
  PILL_BTN_PRIMARY,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import {
  AGE_GROUP_LABELS,
  ENCOUNTER_TYPE_LABELS,
  type AgeGroup,
  type AnamnesisSectionDef,
  type ClinicalTemplateRow,
  type EncounterType,
  type PhysicalExamSegmentDef,
  type VitalSignDef,
} from '../../domain/clinical/types'
import {
  validateClinicalTemplateDraft,
  type ClinicalTemplateDraftInput,
} from '../../domain/clinical/validation'

export interface ClinicalTemplateEditorModalProps {
  isOpen: boolean
  mode: 'create' | 'edit' | 'clone'
  initialTemplate: ClinicalTemplateRow | null
  onSave: (draft: ClinicalTemplateDraftInput) => Promise<void>
  onClose: () => void
}

function makeTempId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta
  if (target < 0 || target >= list.length) return list
  const next = list.slice()
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  return next
}

function buildInitialDraftState(
  mode: 'create' | 'edit' | 'clone',
  initialTemplate: ClinicalTemplateRow | null,
) {
  const isClone = mode === 'clone' || Boolean(initialTemplate?.is_system)
  return {
    isClone,
    title: initialTemplate
      ? isClone
        ? `${initialTemplate.title} (copia)`
        : initialTemplate.title
      : '',
    description: initialTemplate?.description ?? '',
    encounterType: initialTemplate?.encounter_type ?? ('acute' as EncounterType),
    ageGroup: initialTemplate?.age_group ?? ('any' as AgeGroup),
    reasonTags: initialTemplate ? [...initialTemplate.reason_tags] : [],
    sections: initialTemplate
      ? structuredClone(initialTemplate.anamnesis_sections)
      : [{ id: makeTempId('sec'), key: 'motivo_consulta', label: 'Motivo de consulta', required: true }],
    vitals: initialTemplate
      ? structuredClone(initialTemplate.vital_signs)
      : [
          { id: makeTempId('vs'), key: 'pa', label: 'PA', unit: 'mmHg', enabled: true },
          { id: makeTempId('vs'), key: 'fc', label: 'FC', unit: 'lpm', enabled: true },
        ],
    segments: initialTemplate
      ? structuredClone(initialTemplate.physical_exam_segments)
      : [
          {
            id: makeTempId('pe'),
            key: 'aspecto_general',
            label: 'Aspecto general',
            enabled: true,
            normal_text: 'Vigil, orientado, en buen estado general.',
          },
        ],
    examSuggestions: initialTemplate ? [...initialTemplate.default_exam_suggestions] : [],
    defaultNotes: initialTemplate?.default_notes ?? '',
  }
}

export function ClinicalTemplateEditorModal({
  isOpen,
  mode,
  initialTemplate,
  onSave,
  onClose,
}: ClinicalTemplateEditorModalProps) {
  const [initial] = useState(() => buildInitialDraftState(mode, initialTemplate))
  const isClone = mode === 'clone' || Boolean(initialTemplate?.is_system)

  const [title, setTitle] = useState(initial.title)
  const [description, setDescription] = useState(initial.description)
  const [encounterType, setEncounterType] = useState<EncounterType>(initial.encounterType)
  const [ageGroup, setAgeGroup] = useState<AgeGroup>(initial.ageGroup)
  const [reasonTags, setReasonTags] = useState<string[]>(initial.reasonTags)
  const [tagInput, setTagInput] = useState('')
  const [sections, setSections] = useState<AnamnesisSectionDef[]>(initial.sections)
  const [vitals, setVitals] = useState<VitalSignDef[]>(initial.vitals)
  const [segments, setSegments] = useState<PhysicalExamSegmentDef[]>(initial.segments)
  const [examSuggestions, setExamSuggestions] = useState<string[]>(initial.examSuggestions)
  const [examInput, setExamInput] = useState('')
  const [defaultNotes, setDefaultNotes] = useState(initial.defaultNotes)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    const next = buildInitialDraftState(mode, initialTemplate)
    setTitle(next.title)
    setDescription(next.description)
    setEncounterType(next.encounterType)
    setAgeGroup(next.ageGroup)
    setReasonTags(next.reasonTags)
    setTagInput('')
    setSections(next.sections)
    setVitals(next.vitals)
    setSegments(next.segments)
    setExamSuggestions(next.examSuggestions)
    setExamInput('')
    setDefaultNotes(next.defaultNotes)
    setError(null)
    setSaving(false)
  }, [isOpen, mode, initialTemplate])

  const addChip = (
    raw: string,
    list: string[],
    setList: (next: string[]) => void,
    clear: () => void,
  ) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    if (!list.some((x) => x.toLowerCase() === trimmed.toLowerCase())) {
      setList([...list, trimmed])
    }
    clear()
  }

  const handleSubmit = async () => {
    const draft: ClinicalTemplateDraftInput = {
      title,
      description,
      encounter_type: encounterType,
      age_group: ageGroup,
      reason_tags: reasonTags,
      anamnesis_sections: sections,
      vital_signs: vitals,
      physical_exam_segments: segments,
      default_exam_suggestions: examSuggestions,
      default_notes: defaultNotes,
    }
    const check = validateClinicalTemplateDraft(draft)
    if (!check.ok) {
      setError(check.error)
      return
    }
    setError(null)
    setSaving(true)
    try {
      await onSave(draft)
      onClose()
    } catch (e) {
      setError((e as Error)?.message || 'No se pudo guardar la plantilla.')
    } finally {
      setSaving(false)
    }
  }

  const heading =
    mode === 'edit' && !isClone
      ? 'Editar plantilla de atención'
      : isClone && initialTemplate
        ? 'Duplicar y personalizar plantilla'
        : 'Nueva plantilla de atención'

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={() => {
        if (!saving) onClose()
      }}
      closeOnBackdrop={!saving}
      title={heading}
      subtitle="Define el orden de anamnesis, signos vitales, examen segmentario y exámenes base."
      icon={<FilePlus2 className="h-5 w-5" />}
      maxWidthClass="max-w-3xl"
      bodyClassName="max-h-[70vh] overflow-y-auto px-5 py-4 sm:px-6"
      footer={
        <>
          <button type="button" className={PILL_BTN_SECONDARY} onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button
            type="button"
            data-testid="tpl-editor-save"
            className={PILL_BTN_PRIMARY}
            onClick={() => void handleSubmit()}
            disabled={saving}
          >
            {saving ? 'Guardando…' : 'Guardar plantilla'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-5 text-xs">
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--cl-danger-border)] bg-[var(--cl-danger-soft)] px-3.5 py-2.5 font-medium text-[var(--cl-danger)]"
          >
            {error}
          </div>
        )}

        {/* 1. Datos básicos */}
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2 flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Nombre de la plantilla *</span>
            <input
              type="text"
              data-testid="tpl-editor-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ej. Cefalea adulto, Control niño sano…"
              className={CLINICAL_FIELD_CLASS}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Tipo de anamnesis</span>
            <select
              data-testid="tpl-editor-type"
              value={encounterType}
              onChange={(e) => setEncounterType(e.target.value as EncounterType)}
              className={CLINICAL_FIELD_CLASS}
            >
              {(Object.keys(ENCOUNTER_TYPE_LABELS) as EncounterType[]).map((k) => (
                <option key={k} value={k}>
                  {ENCOUNTER_TYPE_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Grupo etario</span>
            <select
              data-testid="tpl-editor-age"
              value={ageGroup}
              onChange={(e) => setAgeGroup(e.target.value as AgeGroup)}
              className={CLINICAL_FIELD_CLASS}
            >
              {(Object.keys(AGE_GROUP_LABELS) as AgeGroup[]).map((k) => (
                <option key={k} value={k}>
                  {AGE_GROUP_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="sm:col-span-2 flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Descripción breve</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Cuándo conviene usar esta plantilla"
              className={CLINICAL_FIELD_CLASS}
            />
          </label>
          <div className="sm:col-span-2 flex flex-col gap-1.5">
            <span className="font-semibold text-[var(--ch-text-secondary)]">Motivos de consulta</span>
            <div className="flex gap-2">
              <input
                type="text"
                data-testid="tpl-editor-reason-input"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addChip(tagInput, reasonTags, setReasonTags, () => setTagInput(''))
                  }
                }}
                placeholder="Ej. Cefalea, disnea… y Enter"
                className={CLINICAL_FIELD_CLASS}
              />
              <button
                type="button"
                data-testid="tpl-editor-reason-add"
                className={PILL_BTN_SECONDARY}
                onClick={() => addChip(tagInput, reasonTags, setReasonTags, () => setTagInput(''))}
              >
                Agregar
              </button>
            </div>
            {reasonTags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {reasonTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-2.5 py-1 font-medium text-[var(--cl-fg-2)]"
                  >
                    {tag}
                    <button
                      type="button"
                      aria-label={`Quitar motivo ${tag}`}
                      onClick={() => setReasonTags(reasonTags.filter((x) => x !== tag))}
                      className="cursor-pointer text-[var(--cl-muted)] hover:text-[var(--cl-danger)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 2. Orden de anamnesis */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
              Orden de anamnesis
            </h3>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-2.5 py-1 font-semibold text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]"
              onClick={() =>
                setSections([
                  ...sections,
                  { id: makeTempId('sec'), key: '', label: 'Nueva sección' },
                ])
              }
            >
              <Plus className="h-3.5 w-3.5" /> Agregar sección
            </button>
          </div>
          {sections.map((sec, idx) => (
            <div
              key={sec.id}
              className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-2.5 sm:grid-cols-[1fr_1fr_auto]"
            >
              <input
                type="text"
                aria-label={`Sección de anamnesis ${idx + 1}`}
                value={sec.label}
                onChange={(e) => {
                  const next = sections.slice()
                  next[idx] = { ...sec, label: e.target.value }
                  setSections(next)
                }}
                placeholder="Nombre de sección"
                className={CLINICAL_FIELD_CLASS}
              />
              <input
                type="text"
                value={sec.hint ?? ''}
                onChange={(e) => {
                  const next = sections.slice()
                  next[idx] = { ...sec, hint: e.target.value }
                  setSections(next)
                }}
                placeholder="Guía breve opcional"
                className={CLINICAL_FIELD_CLASS}
              />
              <div className="flex items-center justify-end gap-1">
                <button
                  type="button"
                  data-testid={`tpl-sec-up-${idx}`}
                  disabled={idx === 0}
                  aria-label="Subir sección"
                  onClick={() => setSections(moveItem(sections, idx, -1))}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] disabled:opacity-35"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-testid={`tpl-sec-down-${idx}`}
                  disabled={idx === sections.length - 1}
                  aria-label="Bajar sección"
                  onClick={() => setSections(moveItem(sections, idx, 1))}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] disabled:opacity-35"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Eliminar sección"
                  onClick={() => setSections(sections.filter((_, i) => i !== idx))}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] text-[var(--cl-danger)] hover:bg-[var(--cl-danger-soft)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </section>

        {/* 3. Signos vitales */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
              Signos vitales
            </h3>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-2.5 py-1 font-semibold text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]"
              onClick={() =>
                setVitals([...vitals, { id: makeTempId('vs'), key: '', label: '', unit: '', enabled: true }])
              }
            >
              <Plus className="h-3.5 w-3.5" /> Agregar signo
            </button>
          </div>
          {vitals.map((vs, idx) => (
            <div
              key={vs.id}
              className="grid grid-cols-[auto_1fr_90px_1fr_auto] items-center gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-2"
            >
              <input
                type="checkbox"
                checked={vs.enabled}
                aria-label={`Activar ${vs.label || 'signo vital'}`}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, enabled: e.target.checked }
                  setVitals(next)
                }}
              />
              <input
                type="text"
                value={vs.label}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, label: e.target.value }
                  setVitals(next)
                }}
                placeholder="Etiqueta (ej. PA)"
                className={CLINICAL_FIELD_CLASS}
              />
              <input
                type="text"
                value={vs.unit ?? ''}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, unit: e.target.value }
                  setVitals(next)
                }}
                placeholder="Unidad"
                className={CLINICAL_FIELD_CLASS}
              />
              <input
                type="text"
                value={vs.normal_hint ?? ''}
                onChange={(e) => {
                  const next = vitals.slice()
                  next[idx] = { ...vs, normal_hint: e.target.value }
                  setVitals(next)
                }}
                placeholder="Referencia normal"
                className={CLINICAL_FIELD_CLASS}
              />
              <button
                type="button"
                aria-label="Eliminar signo vital"
                onClick={() => setVitals(vitals.filter((_, i) => i !== idx))}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] text-[var(--cl-danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </section>

        {/* 4. Examen físico segmentario */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
              Examen físico segmentario
            </h3>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-2.5 py-1 font-semibold text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]"
              onClick={() =>
                setSegments([
                  ...segments,
                  { id: makeTempId('pe'), key: '', label: '', enabled: true, normal_text: '' },
                ])
              }
            >
              <Plus className="h-3.5 w-3.5" /> Agregar segmento
            </button>
          </div>
          {segments.map((seg, idx) => (
            <div
              key={seg.id}
              className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-2.5"
            >
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={seg.enabled}
                  aria-label={`Activar segmento ${seg.label || idx + 1}`}
                  onChange={(e) => {
                    const next = segments.slice()
                    next[idx] = { ...seg, enabled: e.target.checked }
                    setSegments(next)
                  }}
                />
                <input
                  type="text"
                  value={seg.label}
                  onChange={(e) => {
                    const next = segments.slice()
                    next[idx] = { ...seg, label: e.target.value }
                    setSegments(next)
                  }}
                  placeholder="Segmento (ej. Cardiopulmonar)"
                  className={CLINICAL_FIELD_CLASS}
                />
                <button
                  type="button"
                  aria-label="Eliminar segmento"
                  onClick={() => setSegments(segments.filter((_, i) => i !== idx))}
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--cl-border)] text-[var(--cl-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <input
                type="text"
                data-testid={`tpl-seg-normal-${idx}`}
                value={seg.normal_text ?? ''}
                onChange={(e) => {
                  const next = segments.slice()
                  next[idx] = { ...seg, normal_text: e.target.value }
                  setSegments(next)
                }}
                placeholder="Texto normal prellenable (opcional)"
                className={CLINICAL_FIELD_CLASS}
              />
            </div>
          ))}
        </section>

        {/* 5. Exámenes pertinentes base e indicaciones */}
        <section className="flex flex-col gap-2">
          <h3 className="m-0 font-display text-sm font-bold text-[var(--ch-text-primary)]">
            Exámenes pertinentes base e indicaciones
          </h3>
          <div className="flex gap-2">
            <input
              type="text"
              value={examInput}
              onChange={(e) => setExamInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addChip(examInput, examSuggestions, setExamSuggestions, () => setExamInput(''))
                }
              }}
              placeholder="Ej. Hemograma, ECG… y Enter"
              className={CLINICAL_FIELD_CLASS}
            />
            <button
              type="button"
              className={PILL_BTN_SECONDARY}
              onClick={() =>
                addChip(examInput, examSuggestions, setExamSuggestions, () => setExamInput(''))
              }
            >
              Agregar
            </button>
          </div>
          {examSuggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {examSuggestions.map((ex) => (
                <span
                  key={ex}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-2.5 py-1 font-medium text-[var(--cl-fg-2)]"
                >
                  {ex}
                  <button
                    type="button"
                    aria-label={`Quitar examen ${ex}`}
                    onClick={() => setExamSuggestions(examSuggestions.filter((x) => x !== ex))}
                    className="cursor-pointer text-[var(--cl-muted)] hover:text-[var(--cl-danger)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-[var(--ch-text-secondary)]">
              Indicaciones base (se precargan en Plan / Indicaciones)
            </span>
            <textarea
              value={defaultNotes}
              onChange={(e) => setDefaultNotes(e.target.value)}
              rows={2}
              placeholder="Signos de alarma o medidas generales por defecto…"
              className="w-full rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3.5 py-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
            />
          </label>
        </section>
      </div>
    </BaseModal>
  )
}
