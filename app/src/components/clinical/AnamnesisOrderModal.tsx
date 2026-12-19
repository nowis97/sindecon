import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Ban,
  Cpu,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react'
import {
  BaseModal,
  CLINICAL_FIELD_CLASS,
  PILL_BTN_PRIMARY,
  PILL_BTN_SECONDARY,
} from '../common/DialogModal'
import { getAiConfig } from '../../db/flashcards'
import {
  ZERO_SHOT_MODEL_ID,
  createWorkerClinicalMlBackend,
  disposeClinicalMlWorker,
  hasEmbeddingModelCached,
  hasZeroShotModelCached,
} from '../../domain/ai/clinicalMlClient'
import {
  AVAILABLE_LOCAL_MODELS,
  DEFAULT_LOCAL_MODEL,
  checkWebGPUSupport,
  getOrInitLocalEngine,
  isLocalModelCached,
  type WebGPUStatus,
} from '../../domain/ai/webLlmClient'
import { orderAnamnesisWithE5Small } from '../../domain/clinical/anamnesis/e5SmallEngine'
import { orderAnamnesisWithRules } from '../../domain/clinical/anamnesis/rulesEngine'
import { segmentClinicalAnamnesis } from '../../domain/clinical/anamnesis/segmenter'
import type {
  AnamnesisApplyMode,
  AnamnesisEngineId,
  AnamnesisOrderingResult,
  AnamnesisSectionProposal,
} from '../../domain/clinical/anamnesis/types'
import { orderAnamnesisWithWebLlm } from '../../domain/clinical/anamnesis/webLlmEngine'
import { orderAnamnesisWithZeroShot } from '../../domain/clinical/anamnesis/zeroShotEngine'
import type { AnamnesisSectionDef, EncounterType } from '../../domain/clinical/types'

export interface AnamnesisOrderModalProps {
  isOpen: boolean
  rawText: string
  sections: readonly AnamnesisSectionDef[]
  encounterType: EncounterType
  currentData: Record<string, string>
  onApply: (proposals: AnamnesisSectionProposal[]) => void
  onClose: () => void
}

interface ProgressState {
  text: string
  progress: number
}

interface EngineOptionMeta {
  id: AnamnesisEngineId
  title: string
  description: string
}

const ENGINE_OPTIONS: readonly EngineOptionMeta[] = [
  {
    id: 'rules',
    title: 'Reglas rápidas',
    description: 'Clasificación heurística instantánea en tu dispositivo, sin descargas.',
  },
  {
    id: 'e5_small',
    title: 'Similitud semántica (e5-small)',
    description: 'Compara cada frase literal contra las secciones mediante embeddings locales.',
  },
  {
    id: 'zero_shot_nli',
    title: 'Clasificador NLI (mDeBERTa-v3)',
    description: 'Clasificación zero-shot multilingüe en navegador para frases ambiguas.',
  },
  {
    id: 'webllm',
    title: 'IA local (WebLLM / Qwen 2.5)',
    description: 'Separa frases mixtas en un borrador editable (requiere WebGPU).',
  },
]

const APPLY_MODE_LABELS: Record<AnamnesisApplyMode, string> = {
  skip: 'No modificar',
  add: 'Agregar al final',
  replace: 'Reemplazar',
}

function defaultModeForProposed(
  proposedText: string,
  existingText: string | undefined,
): AnamnesisApplyMode {
  if (!proposedText.trim()) return 'skip'
  return existingText?.trim() ? 'add' : 'replace'
}

export function buildInitialAnamnesisModes(
  sections: readonly AnamnesisSectionDef[],
  currentData: Record<string, string>,
  result: AnamnesisOrderingResult,
): Record<string, AnamnesisApplyMode> {
  const modes: Record<string, AnamnesisApplyMode> = {}
  for (const sec of sections) {
    const proposed =
      result.engine === 'webllm'
        ? (result.draftBySection?.[sec.key] ?? '')
        : result.segments
            .filter((s) => s.sectionKey === sec.key)
            .map((s) => s.text)
            .join('\n')
    modes[sec.key] = defaultModeForProposed(proposed, currentData[sec.key])
  }
  return modes
}

export function moveAnamnesisFragment(
  state: {
    result: AnamnesisOrderingResult
    webLlmDrafts: Record<string, string>
    modes: Record<string, AnamnesisApplyMode>
  },
  segmentId: string,
  targetKey: string,
  currentData: Record<string, string>,
): {
  result: AnamnesisOrderingResult
  webLlmDrafts: Record<string, string>
  modes: Record<string, AnamnesisApplyMode>
} {
  const target = targetKey.trim()
  const segment = state.result.segments.find((s) => s.id === segmentId)
  if (!segment) return state

  const nextModes = { ...state.modes }
  const activateTargetMode = (key: string) => {
    if (!nextModes[key] || nextModes[key] === 'skip') {
      nextModes[key] = currentData[key]?.trim() ? 'add' : 'replace'
    }
  }

  if (state.result.engine === 'webllm' && target) {
    const prevDraft = (state.webLlmDrafts[target] ?? '').trim()
    const appended = segment.text.trim()
    const nextDraft = prevDraft ? `${prevDraft}\n${appended}` : appended
    activateTargetMode(target)
    return {
      result: {
        ...state.result,
        segments: state.result.segments.filter((s) => s.id !== segmentId),
      },
      webLlmDrafts: {
        ...state.webLlmDrafts,
        [target]: nextDraft,
      },
      modes: nextModes,
    }
  }

  const nextSectionKey = target || null
  const nextSegments = state.result.segments.map((s) =>
    s.id === segmentId ? { ...s, sectionKey: nextSectionKey } : s,
  )
  if (
    segment.sectionKey &&
    segment.sectionKey !== nextSectionKey &&
    nextModes[segment.sectionKey] !== 'skip' &&
    !nextSegments.some((s) => s.sectionKey === segment.sectionKey)
  ) {
    nextModes[segment.sectionKey] = 'skip'
  }
  if (nextSectionKey) {
    activateTargetMode(nextSectionKey)
  }

  return {
    result: {
      ...state.result,
      segments: nextSegments,
    },
    webLlmDrafts: state.webLlmDrafts,
    modes: nextModes,
  }
}

export function buildAnamnesisProposals(
  sections: readonly AnamnesisSectionDef[],
  result: AnamnesisOrderingResult,
  webLlmDrafts: Record<string, string>,
  modes: Record<string, AnamnesisApplyMode>,
): AnamnesisSectionProposal[] {
  return sections.map((sec) => {
    const text =
      result.engine === 'webllm'
        ? (webLlmDrafts[sec.key] ?? '').trim()
        : result.segments
            .filter((s) => s.sectionKey === sec.key)
            .map((s) => s.text)
            .join('\n')
            .trim()
    return {
      sectionKey: sec.key,
      text,
      mode: modes[sec.key] ?? 'skip',
    }
  })
}

export function AnamnesisOrderModal(props: AnamnesisOrderModalProps) {
  if (!props.isOpen) return null
  return <AnamnesisOrderModalContent {...props} />
}

function AnamnesisOrderModalContent({
  rawText,
  sections,
  encounterType,
  currentData,
  onApply,
  onClose,
}: AnamnesisOrderModalProps) {
  const [selectedEngine, setSelectedEngine] = useState<AnamnesisEngineId>('rules')
  const [embedCached, setEmbedCached] = useState(false)
  const [zeroShotCached, setZeroShotCached] = useState(false)
  const [webGpuStatus, setWebGpuStatus] = useState<WebGPUStatus | null>(null)
  const [localModelId, setLocalModelId] = useState(DEFAULT_LOCAL_MODEL)
  const [webLlmCached, setWebLlmCached] = useState(false)

  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<ProgressState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<AnamnesisOrderingResult | null>(null)
  const [webLlmDrafts, setWebLlmDrafts] = useState<Record<string, string>>({})
  const [modes, setModes] = useState<Record<string, AnamnesisApplyMode>>({})

  const activeRunIdRef = useRef(0)
  const runningEngineRef = useRef<AnamnesisEngineId | null>(null)
  const userPickedEngineRef = useRef(false)

  const cancelActiveRun = (disposeOnnx = true) => {
    activeRunIdRef.current += 1
    const activeEngine = runningEngineRef.current
    runningEngineRef.current = null
    if (
      disposeOnnx &&
      (activeEngine === 'e5_small' || activeEngine === 'zero_shot_nli')
    ) {
      void disposeClinicalMlWorker()
    }
  }

  useEffect(() => {
    let cancelled = false

    void (async () => {
      const [embedRes, zeroShotRes, gpuRes, aiConfigRes] = await Promise.allSettled([
        hasEmbeddingModelCached(),
        hasZeroShotModelCached(),
        checkWebGPUSupport(),
        getAiConfig(),
      ])

      const nextEmbedCached = embedRes.status === 'fulfilled' && embedRes.value
      const nextZeroShotCached = zeroShotRes.status === 'fulfilled' && zeroShotRes.value
      const nextGpuStatus: WebGPUStatus =
        gpuRes.status === 'fulfilled'
          ? gpuRes.value
          : {
              supported: false,
              reason: 'No se pudo verificar el soporte WebGPU en este dispositivo.',
            }
      const nextModelId =
        (aiConfigRes.status === 'fulfilled'
          ? aiConfigRes.value.localModelId?.trim()
          : '') || DEFAULT_LOCAL_MODEL

      let nextWebLlmCached = false
      if (nextGpuStatus.supported) {
        try {
          nextWebLlmCached = await isLocalModelCached(nextModelId)
        } catch {
          nextWebLlmCached = false
        }
      }

      if (cancelled) return

      setEmbedCached(nextEmbedCached)
      setZeroShotCached(nextZeroShotCached)
      setWebGpuStatus(nextGpuStatus)
      setLocalModelId(nextModelId)
      setWebLlmCached(nextWebLlmCached)
      if (!userPickedEngineRef.current) {
        setSelectedEngine(nextEmbedCached ? 'e5_small' : 'rules')
      }
    })()

    return () => {
      cancelled = true
      cancelActiveRun(true)
    }
  }, [])

  const handleClose = () => {
    cancelActiveRun(true)
    setRunning(false)
    setProgress(null)
    onClose()
  }

  const handleCancelRunning = () => {
    cancelActiveRun(true)
    setRunning(false)
    setProgress(null)
  }

  const runAnalysis = async (engine: AnamnesisEngineId) => {
    if (!rawText.trim()) return

    cancelActiveRun(true)
    const runId = activeRunIdRef.current
    const isStale = () => activeRunIdRef.current !== runId

    userPickedEngineRef.current = true
    runningEngineRef.current = engine
    setSelectedEngine(engine)
    setError(null)
    setRunning(true)
    setProgress(
      engine === 'rules'
        ? null
        : { text: 'Preparando motor local…', progress: 0 },
    )

    try {
      let nextResult: AnamnesisOrderingResult

      if (engine === 'rules') {
        const { segments, warnings } = segmentClinicalAnamnesis(rawText, {
          enforceLimits: false,
        })
        const ordered = orderAnamnesisWithRules(segments, sections, encounterType)
        nextResult = {
          ...ordered,
          warnings: [...warnings, ...ordered.warnings],
        }
      } else if (engine === 'e5_small') {
        const { segments, warnings } = segmentClinicalAnamnesis(rawText)
        const backend = createWorkerClinicalMlBackend({
          onProgress: (p) => {
            if (!isStale()) {
              setProgress({ text: p.text, progress: p.progress })
            }
          },
        })
        const ordered = await orderAnamnesisWithE5Small(
          segments,
          sections,
          encounterType,
          backend.embed,
        )
        nextResult = {
          ...ordered,
          warnings: [...warnings, ...ordered.warnings],
        }
      } else if (engine === 'zero_shot_nli') {
        const { segments, warnings } = segmentClinicalAnamnesis(rawText)
        const backend = createWorkerClinicalMlBackend({
          onProgress: (p) => {
            if (!isStale()) {
              setProgress({ text: p.text, progress: p.progress })
            }
          },
        })
        if (!backend.classifyZeroShot) {
          throw new Error('El clasificador zero-shot local no está disponible.')
        }
        const ordered = await orderAnamnesisWithZeroShot(
          segments,
          sections,
          backend.classifyZeroShot,
        )
        nextResult = {
          ...ordered,
          warnings: [...warnings, ...ordered.warnings],
        }
      } else {
        const gpuCheck = await checkWebGPUSupport()
        if (isStale()) return
        if (!gpuCheck.supported) {
          setWebGpuStatus(gpuCheck)
          throw new Error(
            gpuCheck.reason || 'WebGPU no está disponible en este dispositivo.',
          )
        }
        const engineInstance = await getOrInitLocalEngine(localModelId, (p) => {
          if (!isStale()) {
            setProgress({ text: p.text, progress: p.progress })
          }
        })
        if (isStale()) return
        setProgress({ text: 'Ordenando relato con IA local…', progress: 0.75 })
        nextResult = await orderAnamnesisWithWebLlm(
          rawText,
          sections,
          encounterType,
          async (prompt, maxTokens) => {
            const completion = await engineInstance.chat.completions.create({
              model: localModelId,
              messages: [{ role: 'user', content: prompt }],
              temperature: 0.1,
              max_tokens: maxTokens,
            })
            return completion.choices[0]?.message?.content ?? ''
          },
        )
      }

      if (isStale()) return

      const nextDrafts =
        nextResult.engine === 'webllm' ? { ...(nextResult.draftBySection ?? {}) } : {}
      setResult(nextResult)
      setWebLlmDrafts(nextDrafts)
      setModes(buildInitialAnamnesisModes(sections, currentData, nextResult))

      if (engine === 'e5_small') setEmbedCached(true)
      if (engine === 'zero_shot_nli') setZeroShotCached(true)
      if (engine === 'webllm') setWebLlmCached(true)
    } catch (err) {
      if (isStale()) return
      const detail = err instanceof Error ? err.message : String(err)
      setError(`No se pudo completar el análisis local: ${detail}`)
    } finally {
      if (!isStale()) {
        runningEngineRef.current = null
        setRunning(false)
        setProgress(null)
      }
    }
  }

  const handleMoveFragment = (segmentId: string, targetKey: string) => {
    if (!result) return
    const next = moveAnamnesisFragment(
      { result, webLlmDrafts, modes },
      segmentId,
      targetKey,
      currentData,
    )
    setResult(next.result)
    setWebLlmDrafts(next.webLlmDrafts)
    setModes(next.modes)
  }

  const handleApply = () => {
    if (!result) return
    const proposals = buildAnamnesisProposals(sections, result, webLlmDrafts, modes)
    onApply(proposals)
    handleClose()
  }

  const localModelMeta = AVAILABLE_LOCAL_MODELS.find((m) => m.id === localModelId)
  const webGpuUnavailable = webGpuStatus !== null && !webGpuStatus.supported
  const unclassifiedSegments = result
    ? result.segments.filter((s) => s.sectionKey === null)
    : []
  const showConfidence =
    result?.engine === 'e5_small' || result?.engine === 'zero_shot_nli'

  const getEngineBadge = (id: AnamnesisEngineId): string => {
    if (id === 'rules') return 'Instantáneo'
    if (id === 'e5_small') return embedCached ? 'En caché' : 'Descarga única'
    if (id === 'zero_shot_nli') {
      return zeroShotCached ? 'En caché' : 'Primera descarga ~300–600 MB cuantizado'
    }
    if (webGpuUnavailable) return 'Requiere WebGPU'
    if (webLlmCached) return 'En caché'
    return localModelMeta?.size ? `Descarga ${localModelMeta.size}` : 'Descarga única'
  }

  return (
    <BaseModal
      isOpen
      onClose={handleClose}
      title="Ordenar anamnesis"
      subtitle="Clasifica el relato libre en las secciones de esta plantilla antes de aplicarlo."
      icon={<Sparkles className="h-5 w-5" />}
      maxWidthClass="max-w-3xl"
      footer={
        <>
          {running ? (
            <button
              type="button"
              className={PILL_BTN_SECONDARY}
              onClick={handleCancelRunning}
            >
              <Ban className="h-3.5 w-3.5" />
              Cancelar
            </button>
          ) : (
            <button type="button" className={PILL_BTN_SECONDARY} onClick={handleClose}>
              Cancelar
            </button>
          )}
          <button
            type="button"
            data-testid="anamnesis-apply-btn"
            className={PILL_BTN_PRIMARY}
            disabled={!result || running}
            onClick={handleApply}
          >
            Aplicar a la anamnesis
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Privacy badge */}
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>100% local · ningún dato del paciente sale de tu dispositivo</span>
        </div>

        {/* Engine selector */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {ENGINE_OPTIONS.map((opt) => {
            const isSelected = selectedEngine === opt.id
            const isDisabled = running || (opt.id === 'webllm' && webGpuUnavailable)
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`anamnesis-engine-${opt.id}`}
                aria-pressed={isSelected}
                disabled={isDisabled}
                title={opt.id === 'zero_shot_nli' ? ZERO_SHOT_MODEL_ID : undefined}
                onClick={() => {
                  userPickedEngineRef.current = true
                  setSelectedEngine(opt.id)
                  setError(null)
                }}
                className={`flex flex-col gap-1 rounded-xl border p-3 text-left transition ${
                  isSelected
                    ? 'border-[var(--ch-accent)] bg-[var(--ch-accent-soft)]'
                    : 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] hover:border-[var(--ch-border-strong)]'
                } disabled:cursor-not-allowed disabled:opacity-55`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ch-text-primary)]">
                    {opt.id === 'rules' ? (
                      <Zap className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                    ) : (
                      <Cpu className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                    )}
                    {opt.title}
                  </span>
                  <span className="rounded-full bg-[var(--ch-bg-secondary)] px-2 py-0.5 text-[10px] font-medium text-[var(--ch-text-muted)]">
                    {getEngineBadge(opt.id)}
                  </span>
                </div>
                <span className="text-[11px] leading-snug text-[var(--ch-text-muted)]">
                  {opt.description}
                </span>
                {opt.id === 'webllm' && webGpuUnavailable && (
                  <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    {webGpuStatus.reason || 'WebGPU no está disponible en este dispositivo.'}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* Size warning before first mDeBERTa download */}
        {selectedEngine === 'zero_shot_nli' && !zeroShotCached && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              La primera ejecución de mDeBERTa-v3 requiere descargar{' '}
              <strong>~300–600 MB cuantizado</strong> y guardarlo en el caché local del
              navegador.
            </span>
          </div>
        )}

        {/* Fidelity warning for WebLLM */}
        {(selectedEngine === 'webllm' || result?.engine === 'webllm') &&
          !webGpuUnavailable && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Revisa que el modelo no haya omitido ni parafraseado datos clínicos</span>
            </div>
          )}

        {/* Analyze CTA + progress */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/50 px-3.5 py-2.5">
          <p className="m-0 text-xs text-[var(--ch-text-secondary)]">
            El relato original se conserva intacto en todo momento.
          </p>
          <button
            type="button"
            data-testid="anamnesis-analyze-btn"
            className={PILL_BTN_PRIMARY}
            disabled={
              running ||
              !rawText.trim() ||
              (selectedEngine === 'webllm' && webGpuUnavailable)
            }
            onClick={() => void runAnalysis(selectedEngine)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {running ? 'Analizando…' : 'Analizar relato'}
          </button>
        </div>

        {running && progress && (
          <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--ch-text-secondary)]">
              <span className="truncate">{progress.text}</span>
              <span className="shrink-0 font-mono text-[11px] font-semibold">
                {Math.round(Math.max(0, Math.min(1, progress.progress)) * 100)}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ch-bg-secondary)]">
              <div
                className="h-full bg-[var(--ch-accent-solid)] transition-all"
                style={{
                  width: `${Math.round(Math.max(0, Math.min(1, progress.progress)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Error with 1-click fallback to rules */}
        {error && (
          <div className="flex flex-col gap-2.5 rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-3 text-xs text-red-700 dark:text-red-300">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <div>
              <button
                type="button"
                className={PILL_BTN_SECONDARY}
                onClick={() => void runAnalysis('rules')}
              >
                <Zap className="h-3.5 w-3.5" />
                Usar Reglas rápidas ahora
              </button>
            </div>
          </div>
        )}

        {/* Preview */}
        {result && (
          <div className="flex flex-col gap-3">
            {result.warnings.length > 0 && (
              <div className="flex flex-col gap-1 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                {result.warnings.map((warning, idx) => (
                  <p key={idx} className="m-0">
                    {warning}
                  </p>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-2.5">
              {sections.map((sec) => {
                const sectionMode = modes[sec.key] ?? 'skip'
                const hasExisting = Boolean(currentData[sec.key]?.trim())
                const assignedSegments =
                  result.engine === 'webllm'
                    ? []
                    : result.segments.filter((s) => s.sectionKey === sec.key)

                return (
                  <div
                    key={sec.id}
                    className="flex flex-col gap-2 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-xs font-semibold text-[var(--ch-text-primary)]">
                          {sec.label}
                        </span>
                        {hasExisting && (
                          <span className="ml-2 rounded-full bg-[var(--ch-bg-secondary)] px-2 py-0.5 text-[10px] font-medium text-[var(--ch-text-muted)]">
                            Ya tiene texto
                          </span>
                        )}
                      </div>
                      <select
                        aria-label={`Modo para ${sec.label}`}
                        value={sectionMode}
                        onChange={(e) => {
                          const nextMode = e.target.value as AnamnesisApplyMode
                          setModes((prev) => ({ ...prev, [sec.key]: nextMode }))
                        }}
                        className="h-8 rounded-lg border border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] px-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
                      >
                        {(['skip', 'add', 'replace'] as const).map((mode) => (
                          <option key={mode} value={mode}>
                            {APPLY_MODE_LABELS[mode]}
                          </option>
                        ))}
                      </select>
                    </div>

                    {result.engine === 'webllm' ? (
                      <textarea
                        aria-label={`Texto propuesto para ${sec.label}`}
                        value={webLlmDrafts[sec.key] ?? ''}
                        onChange={(e) => {
                          const value = e.target.value
                          const wasEmpty = !(webLlmDrafts[sec.key] ?? '').trim()
                          setWebLlmDrafts((prev) => ({ ...prev, [sec.key]: value }))
                          if (wasEmpty && value.trim() && sectionMode === 'skip') {
                            setModes((prev) => ({
                              ...prev,
                              [sec.key]: hasExisting ? 'add' : 'replace',
                            }))
                          } else if (!value.trim() && sectionMode === 'replace') {
                            setModes((prev) => ({ ...prev, [sec.key]: 'skip' }))
                          }
                        }}
                        rows={2}
                        placeholder="Sin texto propuesto para esta sección"
                        className={`${CLINICAL_FIELD_CLASS} h-auto min-h-[60px] py-2 font-normal`}
                      />
                    ) : assignedSegments.length === 0 ? (
                      <p className="m-0 text-[11px] italic text-[var(--ch-text-muted)]">
                        Sin fragmentos asignados
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {assignedSegments.map((seg) => (
                          <div
                            key={seg.id}
                            className="flex flex-col gap-2 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/45 px-2.5 py-2 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--ch-text-primary)]">
                              <span>{seg.text}</span>
                              {showConfidence && (
                                <span className="ml-2 inline-flex rounded-full bg-[var(--ch-accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ch-accent)]">
                                  {Math.round(seg.confidence * 100)}%
                                </span>
                              )}
                            </div>
                            <select
                              aria-label="Mover fragmento"
                              value={seg.sectionKey ?? ''}
                              onChange={(e) => handleMoveFragment(seg.id, e.target.value)}
                              className="h-8 shrink-0 rounded-lg border border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] px-2 text-[11px] text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)] sm:max-w-[190px]"
                            >
                              {sections.map((targetSec) => (
                                <option key={targetSec.key} value={targetSec.key}>
                                  {targetSec.label}
                                </option>
                              ))}
                              <option value="">Sin clasificar</option>
                            </select>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {/* Unclassified section */}
            <section
              data-testid="anamnesis-unclassified-section"
              className="flex flex-col gap-2 rounded-xl border border-dashed border-[var(--ch-border-strong)] bg-[var(--ch-bg-secondary)]/35 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="m-0 text-xs font-semibold text-[var(--ch-text-primary)]">
                  Sin clasificar
                </h4>
                <span className="text-[11px] text-[var(--ch-text-muted)]">
                  {unclassifiedSegments.length}{' '}
                  {unclassifiedSegments.length === 1 ? 'fragmento' : 'fragmentos'}
                </span>
              </div>
              {unclassifiedSegments.length === 0 ? (
                <p className="m-0 text-[11px] italic text-[var(--ch-text-muted)]">
                  Todos los fragmentos fueron asignados.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {unclassifiedSegments.map((seg) => (
                    <div
                      key={seg.id}
                      className="flex flex-col gap-2 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] px-2.5 py-2 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--ch-text-primary)]">
                        <span>{seg.text}</span>
                        {showConfidence && (
                          <span className="ml-2 inline-flex rounded-full bg-[var(--ch-bg-secondary)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ch-text-muted)]">
                            {Math.round(seg.confidence * 100)}%
                          </span>
                        )}
                      </div>
                      <select
                        aria-label="Mover fragmento"
                        value=""
                        onChange={(e) => handleMoveFragment(seg.id, e.target.value)}
                        className="h-8 shrink-0 rounded-lg border border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] px-2 text-[11px] text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)] sm:max-w-[190px]"
                      >
                        <option value="">Sin clasificar</option>
                        {sections.map((targetSec) => (
                          <option key={targetSec.key} value={targetSec.key}>
                            {targetSec.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </BaseModal>
  )
}
