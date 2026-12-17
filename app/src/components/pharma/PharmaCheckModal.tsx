import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Pill, RotateCcw } from 'lucide-react'
import { createDexiePharmaCatalogStore, loadMergedCatalogIndex } from '../../db/pharmaCatalog'
import {
  PHARMA_CONDITION_OPTIONS,
  buildPatientContext,
  createCoreCatalogIndex,
  createOnlineIngestor,
  describeUncoveredRules,
  evaluatePatientRegimen,
  formatClinicalSummary,
  formatDeprescribingPlan,
  rankDeprescribingCandidates,
  resolveMedications,
  simulateDeprescribingImpact,
} from '../../domain/pharma'
import type {
  CatalogIndex,
  DrugEntry,
  MissingFlag,
  PatientMedicationInput,
  PharmaConditionOption,
  PharmaTriState,
  RawMedicationInput,
  ResolutionResult,
} from '../../domain/pharma'
import { BaseModal, CLINICAL_FIELD_CLASS, PILL_BTN_SECONDARY } from '../common/DialogModal'
import { DrugMonographPanel } from './DrugMonographPanel'
import {
  PharmaMedicationPicker,
  type MedicationMetadataPatch,
} from './PharmaMedicationPicker'
import { PharmaReportPanel } from './PharmaReportPanel'

export interface PharmaCheckModalProps {
  isOpen: boolean
  onClose: () => void
}

const CORE_CATALOG_INDEX = createCoreCatalogIndex()

const CONDITION_LABEL_BY_CODE = new Map(PHARMA_CONDITION_OPTIONS.map((o) => [o.code, o.label]))

function getRawInputQuery(input: RawMedicationInput): string {
  return typeof input === 'string' ? input : input.query
}

type RawMedicationObject = Exclude<RawMedicationInput, string>

function extractObjectMetadata(input: RawMedicationInput): Omit<RawMedicationObject, 'query'> {
  if (typeof input === 'string') return {}
  const { query: _query, ...rest } = input
  return rest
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
  const current = prev[idx]
  const resolvedItems = resolveMedications([current], index).resolved
  if (resolvedItems.length > 1) {
    const inheritedMeta = extractObjectMetadata(current)
    const hasMeta = Object.keys(inheritedMeta).length > 0
    const remainingEntries: RawMedicationInput[] = resolvedItems
      .filter((r) => r.medication.drugId !== drugId)
      .map((r) =>
        hasMeta ? { query: r.medication.drugId, ...inheritedMeta } : r.medication.drugId,
      )
    next.splice(idx, 1, ...remainingEntries)
    return next
  }

  next.splice(idx, 1)
  return next
}

/**
 * Aplica al listado real de entradas el retiro simulado de los `dropDrugIds` seleccionados,
 * dividiendo combinaciones a dosis fija para conservar componentes no simulados.
 */
// oxlint-disable-next-line react/only-export-components -- Pure session helpers exported for unit testing alongside the modal component
export function applySimulatedDrops(
  prev: readonly RawMedicationInput[],
  dropDrugIds: readonly string[],
  resolvedItems: ResolutionResult['resolved'],
  index: CatalogIndex,
): RawMedicationInput[] {
  if (dropDrugIds.length === 0) return [...prev]

  const rawQueryByDrugId = new Map<string, string>()
  for (const item of resolvedItems) {
    if (!rawQueryByDrugId.has(item.medication.drugId)) {
      rawQueryByDrugId.set(item.medication.drugId, item.rawQuery)
    }
  }

  let next = [...prev]
  for (const drugId of dropDrugIds) {
    const rawQuery = rawQueryByDrugId.get(drugId) ?? drugId
    while (
      resolveMedications(next, index).resolved.some((item) => item.medication.drugId === drugId)
    ) {
      const updated = removeResolvedInput(next, rawQuery, drugId, index)
      if (updated.length === next.length && updated.every((entry, i) => entry === next[i])) {
        break
      }
      next = updated
    }
  }
  return next
}

/**
 * Sustituye una entrada ambigua por el principio activo elegido sin duplicar fármacos ya resueltos,
 * preservando los metadatos clínicos si la entrada original era un objeto.
 */
// oxlint-disable-next-line react/only-export-components -- Pure session helpers exported for unit testing alongside the modal component
export function chooseAmbiguousInput(
  prev: readonly RawMedicationInput[],
  alreadyResolvedDrugIds: readonly string[],
  query: string,
  drugId: string,
): RawMedicationInput[] {
  const trimmedQuery = query.trim()
  const matchedEntry = prev.find((input) => getRawInputQuery(input).trim() === trimmedQuery)
  const without = prev.filter((input) => getRawInputQuery(input).trim() !== trimmedQuery)
  const alreadyPresent =
    alreadyResolvedDrugIds.includes(drugId) ||
    without.some((input) => getRawInputQuery(input).trim() === drugId)

  if (alreadyPresent) return without

  const inheritedMeta = matchedEntry ? extractObjectMetadata(matchedEntry) : {}
  const replacement: RawMedicationInput =
    Object.keys(inheritedMeta).length > 0 ? { query: drugId, ...inheritedMeta } : drugId

  return [...without, replacement]
}

/**
 * Reemplaza en su posición la primera entrada no reconocida que coincida con `originalQuery`.
 */
// oxlint-disable-next-line react/only-export-components -- Pure session helpers exported for unit testing alongside the modal component
export function editUnresolvedInput(
  prev: readonly RawMedicationInput[],
  originalQuery: string,
  nextQuery: string,
): RawMedicationInput[] {
  const trimmedNext = nextQuery.trim()
  if (trimmedNext.length === 0) return [...prev]

  const trimmedOrig = originalQuery.trim()
  const idx = prev.findIndex((input) => getRawInputQuery(input).trim() === trimmedOrig)
  if (idx === -1) return [...prev]

  const next = [...prev]
  const current = prev[idx]
  next[idx] = typeof current === 'string' ? trimmedNext : { ...current, query: trimmedNext }
  return next
}

function applyMetadataPatch(
  base: RawMedicationObject,
  patch: MedicationMetadataPatch,
): RawMedicationObject {
  const updated: RawMedicationObject = { ...base }
  if ('doseText' in patch) {
    updated.doseText = patch.doseText ?? ''
  }
  if ('frequency' in patch) {
    updated.frequency = patch.frequency ?? ''
  }
  if ('route' in patch) {
    updated.route = patch.route ?? ''
  }
  if ('isPrn' in patch) {
    updated.isPrn = Boolean(patch.isPrn)
  }
  if ('linkedConditionCode' in patch) {
    updated.linkedConditionCode = patch.linkedConditionCode || undefined
  }
  return updated
}

/**
 * Actualiza dosis, frecuencia, vía, estado SOS/PRN o condición vinculada de un principio activo resuelto.
 * Si la entrada correspondía a una combinación a dosis fija, separa sus componentes para editar solo el seleccionado.
 */
// oxlint-disable-next-line react/only-export-components -- Pure session helpers exported for unit testing alongside the modal component
export function updateResolvedInputMetadata(
  prev: readonly RawMedicationInput[],
  rawQuery: string,
  drugId: string,
  patch: MedicationMetadataPatch,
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
  const current = prev[idx]
  const resolvedItems = resolveMedications([current], index).resolved

  if (resolvedItems.length > 1) {
    const inheritedMeta = extractObjectMetadata(current)
    const splitItems: RawMedicationInput[] = resolvedItems.map((item) => {
      const baseObj: RawMedicationObject = {
        query: item.medication.drugId,
        ...inheritedMeta,
      }
      return item.medication.drugId === drugId ? applyMetadataPatch(baseObj, patch) : baseObj
    })
    next.splice(idx, 1, ...splitItems)
    return next
  }

  const baseObj: RawMedicationObject =
    typeof current === 'string' ? { query: current } : { ...current }
  next[idx] = applyMetadataPatch(baseObj, patch)
  return next
}

function formatLookupResultNotice(
  query: string,
  status: 'ok' | 'partial' | 'not_found' | 'offline_or_error',
  warnings: readonly string[],
  inn?: string,
): string {
  const hasCimaUnauthorized = warnings.some(
    (w) => w.includes('HTTP 401') && w.includes('/api/pharma/cima'),
  )
  if (status === 'ok' || status === 'partial') {
    const label = inn ?? query
    if (hasCimaUnauthorized) {
      return `Ficha de ${label} guardada vía RxNorm/openFDA (CIMA AEMPS requiere iniciar sesión con Google).`
    }
    return `Ficha de ${label} guardada en la caché local.`
  }
  if (hasCimaUnauthorized) {
    return 'CIMA AEMPS requiere iniciar sesión con Google y RxNorm/openFDA no devolvieron ficha.'
  }
  if (status === 'offline_or_error') {
    return `No se pudo consultar fuentes externas para «${query}» (revisa tu conexión).`
  }
  return `No se encontraron fichas externas para «${query}».`
}

function PharmaCheckModalContent({ onClose }: { onClose: () => void }) {
  const [sessionKey, setSessionKey] = useState(0)
  const [catalogIndex, setCatalogIndex] = useState<CatalogIndex>(CORE_CATALOG_INDEX)
  const [cachedCount, setCachedCount] = useState<{ drugs: number; combinations: number }>({
    drugs: 0,
    combinations: 0,
  })
  const [rawInputs, setRawInputs] = useState<RawMedicationInput[]>([])
  const [conditionCodes, setConditionCodes] = useState<string[]>([])
  const [ageYears, setAgeYears] = useState('')
  const [eGfr, setEGfr] = useState('')
  const [qtcMs, setQtcMs] = useState('')
  const [pregnant, setPregnant] = useState<PharmaTriState>('')
  const [breastfeeding, setBreastfeeding] = useState<PharmaTriState>('')
  const [childPugh, setChildPugh] = useState<'' | 'A' | 'B' | 'C'>('')
  const [selectedMonographDrugId, setSelectedMonographDrugId] = useState<string | null>(null)
  const [lookingUpQuery, setLookingUpQuery] = useState<string | null>(null)
  const [lookupNotice, setLookupNotice] = useState<string | null>(null)
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(true)
  const [summaryCopied, setSummaryCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [simulationSelection, setSimulationSelection] = useState<{
    drugIds: string[]
    contextSignature: string
  }>({ drugIds: [], contextSignature: '' })
  const [deprescribingPlanCopied, setDeprescribingPlanCopied] = useState(false)
  const deprescribingCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const ageInputRef = useRef<HTMLInputElement | null>(null)
  const egfrInputRef = useRef<HTMLInputElement | null>(null)
  const qtcInputRef = useRef<HTMLInputElement | null>(null)
  const pregnantSelectRef = useRef<HTMLSelectElement | null>(null)
  const breastfeedingSelectRef = useRef<HTMLSelectElement | null>(null)
  const childPughSelectRef = useRef<HTMLSelectElement | null>(null)

  useEffect(() => {
    let cancelled = false
    const store = createDexiePharmaCatalogStore()
    Promise.all([loadMergedCatalogIndex(store), store.countCached()])
      .then(([merged, counts]) => {
        if (cancelled) return
        setCatalogIndex(merged)
        setCachedCount(counts)
      })
      .catch(() => {
        // Entorno sin IndexedDB o modo restringido: opera sin caché externa sobre Core Pack
      })
      .finally(() => {
        if (!cancelled) setIsLoadingCatalog(false)
      })

    return () => {
      cancelled = true
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      if (deprescribingCopyTimerRef.current) clearTimeout(deprescribingCopyTimerRef.current)
    }
  }, [])

  const refreshMergedCatalog = async () => {
    const store = createDexiePharmaCatalogStore()
    const [merged, counts] = await Promise.all([loadMergedCatalogIndex(store), store.countCached()])
    setCatalogIndex(merged)
    setCachedCount(counts)
  }

  const resolution = useMemo(
    () => resolveMedications(rawInputs, catalogIndex),
    [rawInputs, catalogIndex],
  )

  const medications = useMemo<PatientMedicationInput[]>(
    () => resolution.resolved.map((item) => item.medication),
    [resolution],
  )

  const resolvedDrugs = useMemo<DrugEntry[]>(
    () =>
      medications
        .map((item) => catalogIndex.drugsById.get(item.drugId))
        .filter((drug): drug is DrugEntry => Boolean(drug)),
    [medications, catalogIndex],
  )

  const resolvedDrugIds = useMemo(() => medications.map((item) => item.drugId), [medications])

  const patientContextSignature = useMemo(
    () =>
      JSON.stringify({
        conditionCodes,
        ageYears,
        eGfr,
        qtcMs,
        pregnant,
        breastfeeding,
        childPugh,
      }),
    [conditionCodes, ageYears, eGfr, qtcMs, pregnant, breastfeeding, childPugh],
  )

  const simulatedDropDrugIds = useMemo(() => {
    if (simulationSelection.contextSignature !== patientContextSignature) return []
    if (simulationSelection.drugIds.length === 0) return []
    const resolvedSet = new Set(resolvedDrugIds)
    return simulationSelection.drugIds.filter((id) => resolvedSet.has(id))
  }, [simulationSelection, patientContextSignature, resolvedDrugIds])

  const activeConditionOptions = useMemo<PharmaConditionOption[]>(
    () =>
      conditionCodes.map((code) => ({
        code,
        label: CONDITION_LABEL_BY_CODE.get(code) ?? code,
      })),
    [conditionCodes],
  )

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
    [hasMedications, patient, catalogIndex],
  )

  const uncoveredRules = useMemo(
    () => (hasMedications ? describeUncoveredRules(patient, catalogIndex) : []),
    [hasMedications, patient, catalogIndex],
  )

  const deprescribingCandidates = useMemo(
    () => (report ? rankDeprescribingCandidates(patient, catalogIndex, report) : []),
    [report, patient, catalogIndex],
  )

  const simulation = useMemo(
    () =>
      report && simulatedDropDrugIds.length > 0
        ? simulateDeprescribingImpact(patient, catalogIndex, simulatedDropDrugIds, report)
        : null,
    [report, patient, catalogIndex, simulatedDropDrugIds],
  )

  const selectedMonographDrug = useMemo(
    () => (selectedMonographDrugId ? catalogIndex.drugsById.get(selectedMonographDrugId) ?? null : null),
    [selectedMonographDrugId, catalogIndex],
  )

  const handleAddQueries = (queries: string[]) => {
    const cleaned = queries.map((q) => q.trim()).filter((q) => q.length > 0)
    if (cleaned.length === 0) return
    setRawInputs((prev) => [...prev, ...cleaned])
  }

  const handleRemoveResolved = (rawQuery: string, drugId: string) => {
    setRawInputs((prev) => removeResolvedInput(prev, rawQuery, drugId, catalogIndex))
    setSimulationSelection((prev) => ({
      contextSignature: prev.contextSignature,
      drugIds: prev.drugIds.filter((id) => id !== drugId),
    }))
    setDeprescribingPlanCopied(false)
    if (selectedMonographDrugId === drugId) {
      setSelectedMonographDrugId(null)
    }
  }

  const handleUpdateResolvedMetadata = (
    rawQuery: string,
    drugId: string,
    patch: MedicationMetadataPatch,
  ) => {
    setRawInputs((prev) =>
      updateResolvedInputMetadata(prev, rawQuery, drugId, patch, catalogIndex),
    )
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

  const handleFocusMissingFlag = (flag: MissingFlag) => {
    const refMap: Record<MissingFlag, { current: HTMLElement | null }> = {
      ageYears: ageInputRef,
      eGfr: egfrInputRef,
      qtcMs: qtcInputRef,
      pregnant: pregnantSelectRef,
      breastfeeding: breastfeedingSelectRef,
      childPugh: childPughSelectRef,
    }
    const target = refMap[flag]?.current
    if (!target) return
    target.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    target.focus()
  }

  const handleLookupOnline = async (query: string) => {
    if (lookingUpQuery) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setLookupNotice('Sin conexión a internet; no es posible consultar fuentes externas.')
      return
    }

    setLookingUpQuery(query)
    try {
      const store = createDexiePharmaCatalogStore()
      const ingestor = createOnlineIngestor({ cimaProxyBaseUrl: '/api/pharma/cima' })
      const result = await ingestor.ingestDrug(query, store)
      await refreshMergedCatalog()
      setLookupNotice(
        formatLookupResultNotice(query, result.status, result.warnings, result.drugEntry?.inn),
      )
    } catch {
      setLookupNotice(`Error al consultar fuentes externas para «${query}».`)
    } finally {
      setLookingUpQuery(null)
    }
  }

  const handleClearCache = async () => {
    try {
      const store = createDexiePharmaCatalogStore()
      await store.clearCache()
      setSelectedMonographDrugId(null)
      try {
        await refreshMergedCatalog()
      } catch {
        setCatalogIndex(CORE_CATALOG_INDEX)
        setCachedCount({ drugs: 0, combinations: 0 })
      }
      setLookupNotice('Caché farmacológica local limpiada.')
    } catch {
      setLookupNotice('No se pudo limpiar la caché local.')
    }
  }

  const handleCopySummary = async () => {
    if (!report) return
    const conditionLabels = conditionCodes.map(
      (code) => CONDITION_LABEL_BY_CODE.get(code) ?? code,
    )
    const text = formatClinicalSummary({
      resolvedDrugs,
      medications,
      conditionLabels,
      conditionLabelByCode: CONDITION_LABEL_BY_CODE,
      report,
      uncoveredRules,
      unresolvedQueries: resolution.unresolved,
    })

    try {
      await navigator.clipboard?.writeText(text)
      setSummaryCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setSummaryCopied(false), 2000)
    } catch {
      setLookupNotice('No se pudo copiar el resumen al portapapeles.')
    }
  }

  const toggleCondition = (code: string) => {
    const isRemoving = conditionCodes.includes(code)
    setConditionCodes((prev) => (isRemoving ? prev.filter((c) => c !== code) : [...prev, code]))
    if (isRemoving) {
      setRawInputs((prev) =>
        prev.map((input) =>
          typeof input !== 'string' && input.linkedConditionCode === code
            ? { ...input, linkedConditionCode: undefined }
            : input,
        ),
      )
    }
  }

  const handleToggleSimulateDrop = (drugId: string) => {
    setDeprescribingPlanCopied(false)
    setSimulationSelection((prev) => {
      const currentIds =
        prev.contextSignature === patientContextSignature
          ? prev.drugIds.filter((id) => resolvedDrugIds.includes(id))
          : []
      const nextIds = currentIds.includes(drugId)
        ? currentIds.filter((id) => id !== drugId)
        : [...currentIds, drugId]
      return {
        drugIds: nextIds,
        contextSignature: patientContextSignature,
      }
    })
  }

  const handleResetSimulation = () => {
    setDeprescribingPlanCopied(false)
    setSimulationSelection({ drugIds: [], contextSignature: patientContextSignature })
  }

  const handleApplySimulation = () => {
    if (simulatedDropDrugIds.length === 0) return
    const droppedSet = new Set(simulatedDropDrugIds)
    setRawInputs((prev) =>
      applySimulatedDrops(prev, simulatedDropDrugIds, resolution.resolved, catalogIndex),
    )
    if (selectedMonographDrugId && droppedSet.has(selectedMonographDrugId)) {
      setSelectedMonographDrugId(null)
    }
    setSimulationSelection({ drugIds: [], contextSignature: patientContextSignature })
    setDeprescribingPlanCopied(false)
  }

  const handleCopyDeprescribingPlan = async () => {
    if (!simulation || simulatedDropDrugIds.length === 0) return
    const text = formatDeprescribingPlan({
      excludedDrugIds: simulatedDropDrugIds,
      simulation,
      catalogIndex,
    })

    try {
      await navigator.clipboard?.writeText(text)
      setDeprescribingPlanCopied(true)
      if (deprescribingCopyTimerRef.current) clearTimeout(deprescribingCopyTimerRef.current)
      deprescribingCopyTimerRef.current = setTimeout(() => setDeprescribingPlanCopied(false), 2000)
    } catch {
      setLookupNotice('No se pudo copiar el plan de desprescripción al portapapeles.')
    }
  }

  const handleReset = () => {
    setSessionKey((k) => k + 1)
    setRawInputs([])
    setConditionCodes([])
    setAgeYears('')
    setEGfr('')
    setQtcMs('')
    setPregnant('')
    setBreastfeeding('')
    setChildPugh('')
    setSelectedMonographDrugId(null)
    setLookupNotice(null)
    setSummaryCopied(false)
    setSimulationSelection({ drugIds: [], contextSignature: '' })
    setDeprescribingPlanCopied(false)
  }

  return (
    <BaseModal
      isOpen={true}
      onClose={onClose}
      title="Revisión farmacoterapéutica"
      titleId="pharma-check-modal-title"
      subtitle="Interacciones, polifarmacia e indicaciones — sesión sin guardar"
      icon={<Pill className="h-5 w-5" />}
      maxWidthClass="max-w-4xl"
      bodyClassName="max-h-[72vh] overflow-y-auto px-5 py-4 sm:px-6"
      footer={
        <>
          <button
            type="button"
            onClick={() => void handleCopySummary()}
            disabled={!report}
            className={PILL_BTN_SECONDARY}
            data-testid="pharma-copy-summary-btn"
          >
            {summaryCopied ? (
              <Check className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{summaryCopied ? 'Resumen copiado' : 'Copiar resumen'}</span>
          </button>
          <button type="button" onClick={handleReset} className={PILL_BTN_SECONDARY}>
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Limpiar sesión</span>
          </button>
        </>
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
            onUpdateResolvedMetadata={handleUpdateResolvedMetadata}
            activeConditionOptions={activeConditionOptions}
            onSelectMonograph={(drugId) =>
              setSelectedMonographDrugId((prev) => (prev === drugId ? null : drugId))
            }
            selectedMonographDrugId={selectedMonographDrugId}
            onLookupOnline={(query) => void handleLookupOnline(query)}
            lookingUpQuery={lookingUpQuery}
            lookupNotice={lookupNotice}
            cachedCount={cachedCount}
            onClearCache={() => void handleClearCache()}
            isLoadingCatalog={isLoadingCatalog}
          />

          {selectedMonographDrug && (
            <DrugMonographPanel
              drug={selectedMonographDrug}
              onClose={() => setSelectedMonographDrugId(null)}
            />
          )}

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
                  ref={ageInputRef}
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
                  ref={egfrInputRef}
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
                  ref={qtcInputRef}
                  type="text"
                  inputMode="decimal"
                  value={qtcMs}
                  onChange={(event) => setQtcMs(event.target.value)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-qtc-input"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>Embarazo</span>
                <select
                  ref={pregnantSelectRef}
                  value={pregnant}
                  onChange={(event) => setPregnant(event.target.value as PharmaTriState)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-pregnant-select"
                >
                  <option value="">No evaluado</option>
                  <option value="yes">Sí</option>
                  <option value="no">No</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>Lactancia</span>
                <select
                  ref={breastfeedingSelectRef}
                  value={breastfeeding}
                  onChange={(event) => setBreastfeeding(event.target.value as PharmaTriState)}
                  className={CLINICAL_FIELD_CLASS}
                  data-testid="pharma-breastfeeding-select"
                >
                  <option value="">No evaluado</option>
                  <option value="yes">Sí</option>
                  <option value="no">No</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>Child-Pugh</span>
                <select
                  ref={childPughSelectRef}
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
          onFocusMissingFlag={handleFocusMissingFlag}
          deprescribingCandidates={deprescribingCandidates}
          simulatedDropDrugIds={simulatedDropDrugIds}
          simulation={simulation}
          onToggleSimulateDrop={handleToggleSimulateDrop}
          onResetSimulation={handleResetSimulation}
          onApplySimulation={handleApplySimulation}
          onCopyDeprescribingPlan={() => void handleCopyDeprescribingPlan()}
          deprescribingPlanCopied={deprescribingPlanCopied}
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
