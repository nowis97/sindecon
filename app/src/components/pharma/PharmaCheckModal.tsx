import { useMemo, useState } from 'react'
import { Pill, RotateCcw } from 'lucide-react'
import {
  PHARMA_CONDITION_OPTIONS,
  buildPatientContext,
  createCoreCatalogIndex,
  describeUncoveredRules,
  evaluatePatientRegimen,
  resolveMedications,
} from '../../domain/pharma'
import type { CatalogIndex, PatientMedicationInput, RawMedicationInput } from '../../domain/pharma'
import { BaseModal, CLINICAL_FIELD_CLASS, PILL_BTN_SECONDARY } from '../common/DialogModal'
import { PharmaMedicationPicker } from './PharmaMedicationPicker'
import { PharmaReportPanel } from './PharmaReportPanel'

export interface PharmaCheckModalProps {
  isOpen: boolean
  onClose: () => void
}

const catalogIndex = createCoreCatalogIndex()

function getRawInputQuery(input: RawMedicationInput): string {
  return typeof input === 'string' ? input : input.query
}

/**
 * Elimina un principio activo resuelto del listado de entradas de sesión.
 * Si la entrada correspondía a una combinación a dosis fija, conserva los demás componentes.
 */
// oxlint-disable-next-line react/only-export-components -- Pure session helpers exported for unit testing alongside the modal component
export function removeResolvedInput(
  prev: readonly RawMedicationInput[],
  rawQuery: string,
  drugId: string,
  index: CatalogIndex,
): RawMedicationInput[] {
  let idx = prev.findIndex((input) => getRawInputQuery(input) === rawQuery)
  if (idx === -1) {
    idx = prev.findIndex((input) =>
      resolveMedications([input], index).resolved.some((r) => r.medication.drugId === drugId),
    )
  }
  if (idx === -1) return [...prev]

  const next = [...prev]
  const resolvedItems = resolveMedications([prev[idx]], index).resolved
  if (resolvedItems.length > 1) {
    const remainingIds = resolvedItems
      .filter((r) => r.medication.drugId !== drugId)
      .map((r) => r.medication.drugId)
    next.splice(idx, 1, ...remainingIds)
    return next
  }

  next.splice(idx, 1)
  return next
}

/**
 * Resuelve una entrada ambigua reemplazándola por el `drugId` seleccionado, sin duplicar
 * si dicho principio activo ya está presente en el esquema.
 */
// oxlint-disable-next-line react/only-export-components -- Pure session helpers exported for unit testing alongside the modal component
export function chooseAmbiguousInput(
  prev: readonly RawMedicationInput[],
  alreadyResolvedDrugIds: readonly string[],
  query: string,
  drugId: string,
): RawMedicationInput[] {
  const trimmedQuery = query.trim()
  const without = prev.filter((input) => getRawInputQuery(input).trim() !== trimmedQuery)
  const alreadyInWithout = without.some((input) => getRawInputQuery(input).trim() === drugId)
  if (alreadyResolvedDrugIds.includes(drugId) || alreadyInWithout) {
    return without
  }
  return [...without, drugId]
}

/**
 * Reemplaza en su posición original la primera entrada no reconocida que coincida con `originalQuery`.
 */
// oxlint-disable-next-line react/only-export-components -- Pure session helpers exported for unit testing alongside the modal component
export function editUnresolvedInput(
  prev: readonly RawMedicationInput[],
  originalQuery: string,
  nextQuery: string,
): RawMedicationInput[] {
  const trimmedNext = nextQuery.trim()
  if (trimmedNext.length === 0) return [...prev]

  const trimmedOriginal = originalQuery.trim()
  const idx = prev.findIndex((input) => getRawInputQuery(input).trim() === trimmedOriginal)
  if (idx === -1) return [...prev]

  const next = [...prev]
  const existing = next[idx]
  next[idx] = typeof existing === 'string' ? trimmedNext : { ...existing, query: trimmedNext }
  return next
}

function PharmaCheckModalContent({ onClose }: { onClose: () => void }) {
  const [sessionKey, setSessionKey] = useState(0)
  const [rawInputs, setRawInputs] = useState<RawMedicationInput[]>([])
  const [conditionCodes, setConditionCodes] = useState<string[]>([])
  const [ageYears, setAgeYears] = useState('')
  const [eGfr, setEGfr] = useState('')
  const [qtcMs, setQtcMs] = useState('')
  const [pregnant, setPregnant] = useState(false)
  const [breastfeeding, setBreastfeeding] = useState(false)
  const [childPugh, setChildPugh] = useState<'' | 'A' | 'B' | 'C'>('')

  const resolution = useMemo(() => resolveMedications(rawInputs, catalogIndex), [rawInputs])

  const medications = useMemo<PatientMedicationInput[]>(
    () => resolution.resolved.map((item) => item.medication),
    [resolution],
  )

  const resolvedDrugIds = useMemo(() => medications.map((item) => item.drugId), [medications])

  const patient = useMemo(
    () =>
      buildPatientContext({
        medications,
        conditionCodes,
        ageYears,
        eGfr,
        qtcMs,
        pregnant,
        breastfeeding,
        childPugh,
      }),
    [medications, conditionCodes, ageYears, eGfr, qtcMs, pregnant, breastfeeding, childPugh],
  )

  const hasMedications = medications.length > 0

  const report = useMemo(
    () => (hasMedications ? evaluatePatientRegimen(patient, catalogIndex) : null),
    [hasMedications, patient],
  )

  const uncoveredRules = useMemo(
    () => (hasMedications ? describeUncoveredRules(patient, catalogIndex) : []),
    [hasMedications, patient],
  )

  const handleAddQueries = (queries: string[]) => {
    const cleaned = queries.map((q) => q.trim()).filter((q) => q.length > 0)
    if (cleaned.length === 0) return
    setRawInputs((prev) => [...prev, ...cleaned])
  }

  const handleRemoveResolved = (rawQuery: string, drugId: string) => {
    setRawInputs((prev) => removeResolvedInput(prev, rawQuery, drugId, catalogIndex))
  }

  const handleChooseAmbiguous = (query: string, drugId: string) => {
    setRawInputs((prev) => chooseAmbiguousInput(prev, resolvedDrugIds, query, drugId))
  }

  const handleDiscardAmbiguous = (query: string) => {
    const trimmedQuery = query.trim()
    setRawInputs((prev) => prev.filter((input) => getRawInputQuery(input).trim() !== trimmedQuery))
  }

  const handleEditUnresolved = (originalQuery: string, nextQuery: string) => {
    setRawInputs((prev) => editUnresolvedInput(prev, originalQuery, nextQuery))
  }

  const toggleCondition = (code: string) => {
    setConditionCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    )
  }

  const handleReset = () => {
    setSessionKey((k) => k + 1)
    setRawInputs([])
    setConditionCodes([])
    setAgeYears('')
    setEGfr('')
    setQtcMs('')
    setPregnant(false)
    setBreastfeeding(false)
    setChildPugh('')
  }

  return (
    <BaseModal
      isOpen={true}
      onClose={onClose}
      title="Revisión farmacoterapéutica"
      subtitle="Interacciones, polifarmacia e indicaciones — sesión sin guardar"
      icon={<Pill className="h-5 w-5" />}
      maxWidthClass="max-w-4xl"
      bodyClassName="max-h-[72vh] overflow-y-auto px-5 py-4 sm:px-6"
      footer={
        <button type="button" onClick={handleReset} className={PILL_BTN_SECONDARY}>
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Limpiar sesión</span>
        </button>
      }
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <PharmaMedicationPicker
            key={`picker-${sessionKey}`}
            catalogIndex={catalogIndex}
            resolution={resolution}
            onAddQueries={handleAddQueries}
            onChooseAmbiguous={handleChooseAmbiguous}
            onDiscardAmbiguous={handleDiscardAmbiguous}
            onEditUnresolved={handleEditUnresolved}
            onRemoveResolved={handleRemoveResolved}
          />

          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-bold text-[var(--ch-text-primary)]">Perfil clínico</h3>
            <ul className="flex flex-wrap gap-1.5" data-testid="pharma-condition-chips">
              {PHARMA_CONDITION_OPTIONS.map((option) => {
                const isSelected = conditionCodes.includes(option.code)
                return (
                  <li key={option.code}>
                    <button
                      type="button"
                      onClick={() => toggleCondition(option.code)}
                      aria-pressed={isSelected}
                      className={`rounded-full border px-2.5 py-1 text-xs transition ${
                        isSelected
                          ? 'border-[var(--ch-accent)] bg-[var(--ch-accent-soft)] font-semibold text-[var(--ch-accent)]'
                          : 'border-[var(--ch-border-subtle)] text-[var(--ch-text-secondary)] hover:border-[var(--ch-accent)]'
                      }`}
                    >
                      {option.label}
                    </button>
                  </li>
                )
              })}
            </ul>

            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>Edad (años)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={ageYears}
                  onChange={(event) => setAgeYears(event.target.value)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-age-input"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>eGFR (mL/min)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={eGfr}
                  onChange={(event) => setEGfr(event.target.value)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-egfr-input"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>QTc (ms)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={qtcMs}
                  onChange={(event) => setQtcMs(event.target.value)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-qtc-input"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-1.5 text-xs text-[var(--ch-text-secondary)]">
                <input
                  type="checkbox"
                  checked={pregnant}
                  onChange={(event) => setPregnant(event.target.checked)}
                  data-testid="pharma-pregnant-checkbox"
                />
                <span>Embarazo</span>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-[var(--ch-text-secondary)]">
                <input
                  type="checkbox"
                  checked={breastfeeding}
                  onChange={(event) => setBreastfeeding(event.target.checked)}
                />
                <span>Lactancia</span>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-[var(--ch-text-secondary)]">
                <span>Child-Pugh</span>
                <select
                  value={childPugh}
                  onChange={(event) => setChildPugh(event.target.value as '' | 'A' | 'B' | 'C')}
                  className={CLINICAL_FIELD_CLASS}
                >
                  <option value="">No evaluado</option>
                  <option value="A">A</option>
                  <option value="B">B</option>
                  <option value="C">C</option>
                </select>
              </label>
            </div>
          </section>
        </div>

        <PharmaReportPanel
          key={`report-${sessionKey}`}
          catalogIndex={catalogIndex}
          report={report}
          uncoveredRules={uncoveredRules}
          unresolvedQueries={resolution.unresolved}
        />
      </div>
    </BaseModal>
  )
}

/**
 * Modal orquestador de revisión farmacoterapéutica en sesión efímera (sin persistencia ni PII).
 * Al cerrarse desmonta el contenido para garantizar un estado limpio en la siguiente apertura.
 */
export function PharmaCheckModal({ isOpen, onClose }: PharmaCheckModalProps) {
  if (!isOpen) return null
  return <PharmaCheckModalContent onClose={onClose} />
}
