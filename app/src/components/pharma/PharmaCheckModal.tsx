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
  parseIspChileCsv,
  resolveMedications,
} from '../../domain/pharma'
import type {
  CatalogIndex,
  DrugEntry,
  PatientMedicationInput,
  PharmaTriState,
  RawMedicationInput,
} from '../../domain/pharma'
import { BaseModal, CLINICAL_FIELD_CLASS, PILL_BTN_SECONDARY } from '../common/DialogModal'
import { DrugMonographPanel } from './DrugMonographPanel'
import { PharmaMedicationPicker } from './PharmaMedicationPicker'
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
 * Sustituye una entrada ambigua por el principio activo elegido sin duplicar fármacos ya resueltos.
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
  const alreadyPresent =
    alreadyResolvedDrugIds.includes(drugId) ||
    without.some((input) => getRawInputQuery(input).trim() === drugId)

  return alreadyPresent ? without : [...without, drugId]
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
  const [summaryCopied, setSummaryCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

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

    return () => {
      cancelled = true
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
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
    if (selectedMonographDrugId === drugId) {
      setSelectedMonographDrugId(null)
    }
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

  const handleImportIspCsv = async (csvText: string) => {
    const parsed = parseIspChileCsv(csvText)
    if (parsed.drugs.length === 0 && parsed.combinations.length === 0) {
      setLookupNotice(
        'No se detectaron fármacos ni combinaciones válidas en el archivo CSV del ISP.',
      )
      return
    }

    try {
      const store = createDexiePharmaCatalogStore()
      await store.saveIngestedBatch({ drugs: parsed.drugs, combinations: parsed.combinations })
      await refreshMergedCatalog()
      setLookupNotice(
        `CSV ISP importado: ${parsed.drugs.length} fármacos y ${parsed.combinations.length} combinaciones (${parsed.skippedRows} filas omitidas).`,
      )
    } catch {
      setLookupNotice('No se pudo guardar el listado CSV en IndexedDB.')
    }
  }

  const handleClearCache = async () => {
    try {
      const store = createDexiePharmaCatalogStore()
      await store.clearCache()
      setCatalogIndex(CORE_CATALOG_INDEX)
      setCachedCount({ drugs: 0, combinations: 0 })
      setSelectedMonographDrugId(null)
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
      conditionLabels,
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
    setPregnant('')
    setBreastfeeding('')
    setChildPugh('')
    setSelectedMonographDrugId(null)
    setLookupNotice(null)
    setSummaryCopied(false)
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
            onSelectMonograph={(drugId) =>
              setSelectedMonographDrugId((prev) => (prev === drugId ? null : drugId))
            }
            selectedMonographDrugId={selectedMonographDrugId}
            onLookupOnline={(query) => void handleLookupOnline(query)}
            lookingUpQuery={lookingUpQuery}
            lookupNotice={lookupNotice}
            onImportIspCsv={(csvText) => void handleImportIspCsv(csvText)}
            cachedCount={cachedCount}
            onClearCache={() => void handleClearCache()}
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

            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--ch-text-muted)]">
                <span>Embarazo</span>
                <select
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
