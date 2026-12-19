import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  Copy,
  FilePlus2,
  Pencil,
  Play,
  Plus,
  Search,
  Stethoscope,
  Trash2,
} from 'lucide-react'
import {
  claimLocalClinicalRecords,
  countUnclaimedLocalClinicalRecords,
  createClinicalTemplate,
  createEncounterFromTemplate,
  listVisibleClinicalEncounters,
  listVisibleClinicalTemplates,
  saveClinicalEncounter,
  softDeleteClinicalEncounter,
  softDeleteClinicalTemplate,
  updateClinicalTemplate,
} from '../../db/clinical'
import { formatEncounterNote } from '../../domain/clinical/formatNote'
import {
  AGE_GROUP_LABELS,
  ENCOUNTER_TYPE_LABELS,
  type AgeGroup,
  type ClinicalEncounterRow,
  type ClinicalTemplateRow,
  type EncounterType,
} from '../../domain/clinical/types'
import type { ClinicalTemplateDraftInput } from '../../domain/clinical/validation'
import type { AppMode } from '../../hooks/useAppMode'
import type { Theme } from '../../hooks/useTheme'
import type { SyncProgress, SyncState } from '../../pwa/syncEngine'
import { ClinicalStationHeader } from '../common/ClinicalStationHeader'
import {
  ConfirmDialog,
  PILL_BTN_PRIMARY,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import { ClinicalEncounterView } from './ClinicalEncounterView'
import { ClinicalNoteCopyModal } from './ClinicalNoteCopyModal'
import { ClinicalTemplateEditorModal } from './ClinicalTemplateEditorModal'

export interface ClinicalWorkstationProps {
  ownerId: string
  activeEncounterId: string | null
  onChangeActiveEncounterId: (id: string | null) => void
  appMode: AppMode
  onChangeAppMode: (mode: AppMode) => void
  userName?: string
  theme?: Theme
  onToggleTheme?: () => void
  onOpenPharmaCheck?: () => void
  onOpenSecuritySettings?: () => void
  onLockTerminal?: () => void
  canInstallPwa?: boolean
  onInstallPwa?: () => void
  isGoogleConnected?: boolean
  isGoogleSessionExpired?: boolean
  googleHasPendingChanges?: boolean
  googleSyncState?: SyncState
  googleSyncProgress?: SyncProgress | null
  googleLastSyncedAt?: Date | null
  onOpenGoogleDriveSync?: () => void
  onOpenCalendar?: () => void
  calendarEnabled?: boolean
  calendarOnline?: boolean
  calendarPendingCount?: number
  calendarSessionExpired?: boolean
  calendarNeedsConsent?: boolean
  onNotify?: (message: string) => void
}

type EncounterFilter = 'all' | 'draft' | 'completed'

const EMPTY_TEMPLATES: ClinicalTemplateRow[] = []
const EMPTY_ENCOUNTERS: ClinicalEncounterRow[] = []
const EMPTY_UNCLAIMED = { templates: 0, encounters: 0 }

export function ClinicalWorkstation({
  ownerId,
  activeEncounterId,
  onChangeActiveEncounterId,
  appMode,
  onChangeAppMode,
  userName = 'Médico de Guardia',
  theme = 'light',
  onToggleTheme,
  onOpenPharmaCheck,
  onOpenSecuritySettings,
  onLockTerminal,
  canInstallPwa,
  onInstallPwa,
  isGoogleConnected,
  isGoogleSessionExpired,
  googleHasPendingChanges,
  googleSyncState,
  googleSyncProgress,
  googleLastSyncedAt,
  onOpenGoogleDriveSync,
  onOpenCalendar,
  calendarEnabled,
  calendarOnline,
  calendarPendingCount,
  calendarSessionExpired,
  calendarNeedsConsent,
  onNotify,
}: ClinicalWorkstationProps) {
  const templates = useLiveQuery(
    () => listVisibleClinicalTemplates(ownerId),
    [ownerId],
    EMPTY_TEMPLATES,
  )

  const encounters = useLiveQuery(
    () => listVisibleClinicalEncounters(ownerId),
    [ownerId],
    EMPTY_ENCOUNTERS,
  )

  const unclaimed = useLiveQuery(
    () => (ownerId !== 'local' ? countUnclaimedLocalClinicalRecords() : Promise.resolve(EMPTY_UNCLAIMED)),
    [ownerId],
    EMPTY_UNCLAIMED,
  )

  const [typeFilter, setTypeFilter] = useState<'all' | EncounterType>('all')
  const [ageFilter, setAgeFilter] = useState<'all' | AgeGroup>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [encounterFilter, setEncounterFilter] = useState<EncounterFilter>('all')
  const [editorState, setEditorState] = useState<{
    mode: 'create' | 'edit' | 'clone'
    template: ClinicalTemplateRow | null
    key: number
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<
    { kind: 'template'; id: string; title: string } | { kind: 'encounter'; id: string; title: string } | null
  >(null)
  const [deletingEncounterId, setDeletingEncounterId] = useState<string | null>(null)
  const [showPicker, setShowPicker] = useState(false)
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null)

  const activeEncounter = useMemo(
    () => encounters.find((e) => e.id === activeEncounterId) ?? null,
    [encounters, activeEncounterId],
  )

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return templates.filter((tpl) => {
      if (typeFilter !== 'all' && tpl.encounter_type !== typeFilter) return false
      if (ageFilter !== 'all' && tpl.age_group !== ageFilter) return false
      if (!q) return true
      return (
        tpl.title.toLowerCase().includes(q) ||
        tpl.description.toLowerCase().includes(q) ||
        tpl.reason_tags.some((t) => t.toLowerCase().includes(q))
      )
    })
  }, [templates, typeFilter, ageFilter, searchQuery])

  const filteredEncounters = useMemo(
    () =>
      encounters.filter((e) =>
        encounterFilter === 'all' ? true : e.status === encounterFilter,
      ),
    [encounters, encounterFilter],
  )

  const handleStartFromTemplate = async (tpl: ClinicalTemplateRow) => {
    try {
      const created = await createEncounterFromTemplate(tpl, ownerId)
      setShowPicker(false)
      onChangeActiveEncounterId(created.id)
    } catch (err) {
      onNotify?.((err as Error)?.message || 'No se pudo iniciar la atención.')
    }
  }

  const handleSaveEditor = async (draft: ClinicalTemplateDraftInput) => {
    if (!editorState) return
    if (editorState.mode === 'edit' && editorState.template && !editorState.template.is_system) {
      await updateClinicalTemplate(editorState.template.id, ownerId, draft)
      onNotify?.('Plantilla actualizada.')
    } else {
      await createClinicalTemplate(ownerId, draft)
      onNotify?.('Plantilla guardada.')
    }
  }

  const handleQuickClone = async (tpl: ClinicalTemplateRow) => {
    setEditorState({ mode: 'clone', template: tpl, key: Date.now() })
  }

  const handleCopyEncounter = async (enc: ClinicalEncounterRow) => {
    const note = formatEncounterNote(enc)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable')
      await navigator.clipboard.writeText(note)
      onNotify?.('Nota clínica copiada.')
    } catch {
      setFallbackCopyText(note)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    if (target.kind === 'encounter') {
      setDeletingEncounterId(target.id)
    }
    try {
      if (target.kind === 'template') {
        await softDeleteClinicalTemplate(target.id, ownerId)
        onNotify?.('Plantilla eliminada.')
      } else {
        await softDeleteClinicalEncounter(target.id, ownerId)
        if (activeEncounterId === target.id) onChangeActiveEncounterId(null)
        onNotify?.('Atención eliminada.')
      }
    } catch (err) {
      onNotify?.(
        (err as Error)?.message ||
          (target.kind === 'template'
            ? 'No se pudo eliminar la plantilla.'
            : 'No se pudo eliminar la atención.'),
      )
    } finally {
      if (target.kind === 'encounter') {
        setDeletingEncounterId((cur) => (cur === target.id ? null : cur))
      }
      setDeleteTarget((cur) => (cur?.id === target.id && cur?.kind === target.kind ? null : cur))
    }
  }

  if (activeEncounter) {
    return (
      <>
        <ClinicalEncounterView
          key={activeEncounter.id}
          encounter={activeEncounter}
          suppressFlush={deletingEncounterId === activeEncounter.id}
          onSave={saveClinicalEncounter}
          onBack={() => onChangeActiveEncounterId(null)}
          onDelete={() =>
            setDeleteTarget({
              kind: 'encounter',
              id: activeEncounter.id,
              title: activeEncounter.alias || activeEncounter.template_title_snapshot,
            })
          }
          onNotify={onNotify}
        />
        {deleteTarget && (
          <ConfirmDialog
            isOpen={true}
            title="¿Eliminar atención?"
            message={`¿Deseas eliminar "${deleteTarget.title}"?`}
            confirmText="Eliminar"
            cancelText="Cancelar"
            isDestructive={true}
            onConfirm={() => void handleConfirmDelete()}
            onClose={() => setDeleteTarget(null)}
          />
        )}
      </>
    )
  }

  return (
    <div className="mx-auto max-w-[1260px] px-4 py-5 pb-20 sm:px-6">
      <ClinicalStationHeader
        ariaLabel="Cabecera de estación laboral"
        theme={theme}
        userName={userName}
        appMode={appMode}
        onChangeAppMode={onChangeAppMode}
        canInstallPwa={canInstallPwa}
        onInstallPwa={onInstallPwa}
        onToggleTheme={onToggleTheme}
        onOpenPharmaCheck={onOpenPharmaCheck}
        onOpenSecuritySettings={onOpenSecuritySettings}
        onLockTerminal={onLockTerminal}
        isGoogleConnected={isGoogleConnected}
        isGoogleSessionExpired={isGoogleSessionExpired}
        googleHasPendingChanges={googleHasPendingChanges}
        googleSyncState={googleSyncState}
        googleSyncProgress={googleSyncProgress}
        googleLastSyncedAt={googleLastSyncedAt}
        onOpenGoogleDriveSync={onOpenGoogleDriveSync}
        onOpenCalendar={onOpenCalendar}
        calendarEnabled={calendarEnabled}
        calendarOnline={calendarOnline}
        calendarPendingCount={calendarPendingCount}
        calendarSessionExpired={calendarSessionExpired}
        calendarNeedsConsent={calendarNeedsConsent}
        left={
          <div className="flex min-w-0 items-center gap-3.5">
            <div
              className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[10px] bg-[var(--ch-accent-solid)] text-white"
              aria-hidden="true"
            >
              <Stethoscope className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="m-0 truncate font-display text-xl font-extrabold tracking-[-0.025em] text-[var(--cl-fg)] sm:text-2xl">
                Estación Laboral
              </h1>
              <p className="m-0 mt-0.5 text-xs text-[var(--cl-muted)]">
                {templates.length} {templates.length === 1 ? 'plantilla' : 'plantillas'} ·{' '}
                {encounters.filter((e) => e.status === 'draft').length} borradores
              </p>
            </div>
          </div>
        }
      />

      {/* Acciones principales */}
      <div className="mb-5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          data-testid="clinical-new-encounter-btn"
          className={PILL_BTN_PRIMARY}
          onClick={() => setShowPicker((v) => !v)}
        >
          <Play className="h-3.5 w-3.5" />
          <span>Nueva atención</span>
        </button>
        <button
          type="button"
          data-testid="clinical-new-template-btn"
          className={PILL_BTN_SECONDARY}
          onClick={() => setEditorState({ mode: 'create', template: null, key: Date.now() })}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Nueva plantilla</span>
        </button>
      </div>

      {/* Selector rápido al pulsar Nueva atención */}
      {showPicker && (
        <section className="mb-6 rounded-2xl border border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)]/40 p-4">
          <h2 className="m-0 mb-2 font-display text-sm font-bold text-[var(--cl-fg)]">
            Elige una plantilla para iniciar la atención
          </h2>
          <div className="flex flex-wrap gap-2">
            {templates.length === 0 ? (
              <p className="m-0 text-xs text-[var(--cl-muted)]">
                No hay plantillas disponibles aún. Crea una nueva plantilla para empezar.
              </p>
            ) : (
              templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => void handleStartFromTemplate(tpl)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--cl-fg)] hover:border-[var(--cl-accent)]"
                >
                  <FilePlus2 className="h-3.5 w-3.5 text-[var(--cl-diagnostic)]" />
                  <span>{tpl.title}</span>
                </button>
              ))
            )}
          </div>
        </section>
      )}

      {/* Aviso de registros locales sin reclamar */}
      {ownerId !== 'local' && (unclaimed.templates > 0 || unclaimed.encounters > 0) && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] px-4 py-3 text-xs text-[var(--cl-warn)]">
          <span>
            Hay {unclaimed.templates} plantilla(s) y {unclaimed.encounters} atención(es) creadas en
            modo local en este equipo.
          </span>
          <button
            type="button"
            className={PILL_BTN_SECONDARY}
            onClick={() => {
              void claimLocalClinicalRecords(ownerId)
                .then(() => onNotify?.('Registros locales importados a tu cuenta.'))
                .catch((err: unknown) =>
                  onNotify?.(
                    (err as Error)?.message || 'No se pudieron importar los registros locales.',
                  ),
                )
            }}
          >
            Importar a mi cuenta
          </button>
        </div>
      )}

      {/* Borradores y atenciones recientes */}
      <section className="mb-8" aria-label="Borradores y atenciones recientes">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 font-display text-lg font-bold text-[var(--cl-fg)]">
            Borradores y atenciones recientes
          </h2>
          <div className="flex gap-1.5">
            {(['all', 'draft', 'completed'] as EncounterFilter[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setEncounterFilter(key)}
                className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold ${
                  encounterFilter === key
                    ? 'border-[var(--cl-accent)] bg-[var(--cl-accent-soft)] text-[var(--cl-diagnostic)]'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)]'
                }`}
              >
                {key === 'all' ? 'Todas' : key === 'draft' ? 'Borradores' : 'Finalizadas'}
              </button>
            ))}
          </div>
        </div>

        {filteredEncounters.length === 0 ? (
          <p className="m-0 rounded-2xl border border-dashed border-[var(--cl-border)] p-4 text-xs text-[var(--cl-muted)]">
            Aún no hay atenciones en esta vista. Pulsa <strong>Nueva atención</strong> para empezar.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredEncounters.map((enc) => (
              <div
                key={enc.id}
                className="flex flex-col gap-2 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="m-0 truncate font-display text-sm font-bold text-[var(--cl-fg)]">
                      {enc.alias || enc.template_title_snapshot}
                    </h3>
                    <p className="m-0 mt-0.5 text-xs text-[var(--cl-muted)]">
                      {ENCOUNTER_TYPE_LABELS[enc.encounter_type]} ·{' '}
                      {new Date(enc.updated_at).toLocaleString('es-CL')}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      enc.status === 'draft'
                        ? 'bg-[var(--cl-warn-soft)] text-[var(--cl-warn)]'
                        : 'bg-[var(--cl-success-soft)] text-[var(--cl-success)]'
                    }`}
                  >
                    {enc.status === 'draft' ? 'Borrador' : 'Finalizada'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={PILL_BTN_SECONDARY}
                    onClick={() => onChangeActiveEncounterId(enc.id)}
                  >
                    {enc.status === 'draft' ? 'Continuar' : 'Abrir'}
                  </button>
                  <button
                    type="button"
                    className={PILL_BTN_SECONDARY}
                    onClick={() => void handleCopyEncounter(enc)}
                  >
                    <Copy className="h-3.5 w-3.5" /> Copiar
                  </button>
                  <button
                    type="button"
                    aria-label={`Eliminar atención ${enc.alias || enc.template_title_snapshot}`}
                    className="inline-flex h-10 cursor-pointer items-center gap-1 rounded-full border border-[var(--cl-border)] px-3 text-xs font-semibold text-[var(--cl-danger)] hover:bg-[var(--cl-danger-soft)]"
                    onClick={() =>
                      setDeleteTarget({
                        kind: 'encounter',
                        id: enc.id,
                        title: enc.alias || enc.template_title_snapshot,
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Plantillas de atención */}
      <section aria-label="Plantillas de atención">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 font-display text-lg font-bold text-[var(--cl-fg)]">
            Plantillas de atención
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3 text-[var(--cl-muted)]">
              <Search className="h-3.5 w-3.5" />
              <input
                type="search"
                aria-label="Buscar plantilla por nombre o motivo"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por nombre o motivo…"
                className="w-44 border-none bg-transparent text-xs text-[var(--cl-fg)] outline-none"
              />
            </div>
            <select
              aria-label="Filtrar por tipo de anamnesis"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'all' | EncounterType)}
              className="h-[38px] rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3 text-xs font-semibold text-[var(--cl-fg-2)]"
            >
              <option value="all">Todos los tipos</option>
              {(Object.keys(ENCOUNTER_TYPE_LABELS) as EncounterType[]).map((k) => (
                <option key={k} value={k}>
                  {ENCOUNTER_TYPE_LABELS[k]}
                </option>
              ))}
            </select>
            <select
              aria-label="Filtrar por grupo etario"
              value={ageFilter}
              onChange={(e) => setAgeFilter(e.target.value as 'all' | AgeGroup)}
              className="h-[38px] rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] px-3 text-xs font-semibold text-[var(--cl-fg-2)]"
            >
              <option value="all">Todas las edades</option>
              {(Object.keys(AGE_GROUP_LABELS) as AgeGroup[]).map((k) => (
                <option key={k} value={k}>
                  {AGE_GROUP_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredTemplates.length === 0 ? (
          <p className="m-0 rounded-2xl border border-dashed border-[var(--cl-border)] p-4 text-xs text-[var(--cl-muted)]">
            No se encontraron plantillas con esos filtros. Ajusta la búsqueda o crea una{' '}
            <strong>Nueva plantilla</strong>.
          </p>
        ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filteredTemplates.map((tpl) => (
            <article
              key={tpl.id}
              data-testid={`clinical-tpl-card-${tpl.id}`}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="m-0 font-display text-sm font-bold text-[var(--cl-fg)]">
                    {tpl.title}
                  </h3>
                  <span className="shrink-0 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] px-2 py-0.5 text-[10px] font-semibold text-[var(--cl-fg-2)]">
                    {tpl.is_system ? 'Base' : 'Propia'}
                  </span>
                </div>
                <p className="m-0 text-xs text-[var(--cl-muted)]">
                  {ENCOUNTER_TYPE_LABELS[tpl.encounter_type]} · {AGE_GROUP_LABELS[tpl.age_group]}
                </p>
                {tpl.description && (
                  <p className="m-0 text-xs leading-relaxed text-[var(--cl-fg-2)]">
                    {tpl.description}
                  </p>
                )}
                {tpl.reason_tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {tpl.reason_tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-[var(--cl-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--cl-diagnostic)]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  type="button"
                  data-testid={`tpl-use-${tpl.id}`}
                  className={PILL_BTN_PRIMARY}
                  onClick={() => void handleStartFromTemplate(tpl)}
                >
                  Usar
                </button>
                <button
                  type="button"
                  data-testid={`tpl-clone-${tpl.id}`}
                  className={PILL_BTN_SECONDARY}
                  onClick={() => void handleQuickClone(tpl)}
                >
                  <Copy className="h-3.5 w-3.5" /> Duplicar
                </button>
                {!tpl.is_system && (
                  <>
                    <button
                      type="button"
                      data-testid={`tpl-edit-${tpl.id}`}
                      aria-label={`Editar plantilla ${tpl.title}`}
                      title={`Editar plantilla ${tpl.title}`}
                      className={PILL_BTN_SECONDARY}
                      onClick={() =>
                        setEditorState({ mode: 'edit', template: tpl, key: Date.now() })
                      }
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      data-testid={`tpl-delete-${tpl.id}`}
                      aria-label={`Eliminar plantilla ${tpl.title}`}
                      className="inline-flex h-10 cursor-pointer items-center justify-center rounded-full border border-[var(--cl-border)] px-3 text-[var(--cl-danger)] hover:bg-[var(--cl-danger-soft)]"
                      onClick={() =>
                        setDeleteTarget({ kind: 'template', id: tpl.id, title: tpl.title })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
        )}
      </section>

      {editorState && (
        <ClinicalTemplateEditorModal
          key={editorState.key}
          isOpen={true}
          mode={editorState.mode}
          initialTemplate={editorState.template}
          onSave={handleSaveEditor}
          onClose={() => setEditorState(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          isOpen={true}
          title={
            deleteTarget.kind === 'template' ? '¿Eliminar plantilla?' : '¿Eliminar atención?'
          }
          message={
            deleteTarget.kind === 'template'
              ? `¿Deseas eliminar "${deleteTarget.title}"? Los borradores ya creados seguirán intactos.`
              : `¿Deseas eliminar "${deleteTarget.title}"?`
          }
          confirmText="Eliminar"
          cancelText="Cancelar"
          isDestructive={true}
          onConfirm={() => void handleConfirmDelete()}
          onClose={() => setDeleteTarget(null)}
        />
      )}

      <ClinicalNoteCopyModal
        isOpen={fallbackCopyText !== null}
        noteText={fallbackCopyText ?? ''}
        onClose={() => setFallbackCopyText(null)}
      />
    </div>
  )
}
