import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import {
  Sparkles,
  Zap,
  Cpu,
  BrainCircuit,
  AlertTriangle,
  FileText,
  FolderOpen,
  SlidersHorizontal,
  PenLine,
  Eye,
  Loader2,
  Check,
  Settings,
  ChevronDown,
  ChevronUp,
  Layers,
} from 'lucide-react'
import {
  extractCardsFromMarkdown,
  estimateFlashcardsFromWords,
  type ExtractedCard,
} from '../../domain/cardExtractor'
import {
  buildClinicalMlDeck,
  type FolderDeckArticleInput,
  type SkippedDuplicateCandidate,
} from '../../domain/clinicalMlDeckBuilder'
import {
  createWorkerClinicalMlBackend,
  disposeClinicalMlWorker,
} from '../../domain/ai/clinicalMlClient'
import type { ClinicalMlProgress } from '../../domain/ai/clinicalMlTypes'
import { generateFlashcardsWithCloudAi } from '../../domain/ai/cloudAiClient'
import {
  generateFlashcardsWithWebLlm,
  checkWebGPUSupport,
  type LocalGenerationProgress,
  DEFAULT_LOCAL_MODEL,
  AVAILABLE_LOCAL_MODELS,
} from '../../domain/ai/webLlmClient'
import {
  getAiConfig,
  getFlashcardsByNodes,
  upsertFlashcards,
  type AiConfig,
} from '../../db/flashcards'
import { newId } from '../../db/nodes'
import { FlashcardLivePreview } from './FlashcardLivePreview'
import type { FlashcardRow } from '../../db/db'
import { BaseModal, PILL_BTN_PRIMARY, PILL_BTN_SECONDARY } from '../common/DialogModal'

export type { FolderDeckArticleInput }

export interface GenerateFlashcardsModalProps {
  isOpen: boolean
  onClose: () => void
  nodeId: string
  articleTitle: string
  bodyMd: string
  folderDeckContext?: {
    folderTitle: string
    articles: FolderDeckArticleInput[]
  }
  onCardsAdded?: () => void
  onOpenAiSettings?: () => void
}

type GeneratorMode = 'structural' | 'local_ml' | 'local_ai' | 'cloud_ai'

interface CandidateCardItem extends ExtractedCard {
  nodeId: string
  articleTitle?: string
  sectionTitle?: string
  clusterId?: number
  clusterLabel?: string
  score?: number
  selected: boolean
}

interface CandidateClusterGroup {
  clusterLabel: string | null
  items: Array<{ card: CandidateCardItem; index: number }>
}

function resolveEffectiveGeneratorMode(
  mode: GeneratorMode,
  isFolderMode: boolean,
): GeneratorMode {
  if (isFolderMode && (mode === 'local_ai' || mode === 'cloud_ai')) {
    return 'local_ml'
  }
  return mode
}

function extractStructuralCandidatesForArticles(
  articles: FolderDeckArticleInput[],
): CandidateCardItem[] {
  const items: CandidateCardItem[] = []
  for (const art of articles) {
    const cards = extractCardsFromMarkdown(art.articleTitle, art.bodyMd)
    for (const card of cards) {
      items.push({
        ...card,
        nodeId: art.nodeId,
        articleTitle: art.articleTitle,
        selected: true,
      })
    }
  }
  return items
}

function buildFlashcardRowsForSave(
  candidates: CandidateCardItem[],
  fallbackNodeId: string,
  now = Date.now(),
): FlashcardRow[] {
  return candidates
    .filter((c) => c.selected && c.front.trim() && c.back.trim())
    .map((c) => ({
      id: newId(),
      node_id: c.nodeId || fallbackNodeId,
      front: c.front.trim(),
      back: c.back.trim(),
      source_type: c.sourceType,
      interval: 0,
      ease_factor: 2.5,
      reps: 0,
      lapses: 0,
      due_date: now,
      created_at: now,
      updated_at: now,
    }))
}

function groupCandidatesByCluster(candidates: CandidateCardItem[]): CandidateClusterGroup[] {
  const hasAnyCluster = candidates.some((c) => Boolean(c.clusterLabel))
  if (!hasAnyCluster) {
    return [
      {
        clusterLabel: null,
        items: candidates.map((card, index) => ({ card, index })),
      },
    ]
  }

  const groups = new Map<string, Array<{ card: CandidateCardItem; index: number }>>()
  candidates.forEach((card, index) => {
    const label = card.clusterLabel?.trim() || 'Otros conceptos clínicos'
    const bucket = groups.get(label)
    if (bucket) {
      bucket.push({ card, index })
    } else {
      groups.set(label, [{ card, index }])
    }
  })

  return Array.from(groups.entries()).map(([clusterLabel, items]) => ({
    clusterLabel,
    items,
  }))
}

function formatSkippedReason(reason: SkippedDuplicateCandidate['reason']): string {
  switch (reason) {
    case 'already_in_deck':
      return 'Ya en mazo'
    case 'covered_by_table':
      return 'Cubierta por tabla'
    case 'duplicate_across_articles':
      return 'Duplicado entre artículos'
  }
}

const GenerateFlashcardsModalInner: React.FC<GenerateFlashcardsModalProps> = ({
  isOpen,
  onClose,
  nodeId,
  articleTitle,
  bodyMd,
  folderDeckContext,
  onCardsAdded,
  onOpenAiSettings,
}) => {
  const isFolderMode = Boolean(folderDeckContext?.articles.length)

  const targetArticles = useMemo<FolderDeckArticleInput[]>(() => {
    if (folderDeckContext?.articles.length) {
      return folderDeckContext.articles
    }
    return [{ nodeId, articleTitle, bodyMd }]
  }, [folderDeckContext, nodeId, articleTitle, bodyMd])

  const combinedBodyMd = useMemo(
    () => targetArticles.map((art) => art.bodyMd).join('\n\n'),
    [targetArticles],
  )

  const wordEstimate = useMemo(() => estimateFlashcardsFromWords(combinedBodyMd), [combinedBodyMd])

  const [mode, setMode] = useState<GeneratorMode>(() =>
    isFolderMode ? 'local_ml' : 'structural',
  )
  const effectiveMode = resolveEffectiveGeneratorMode(mode, isFolderMode)

  const [aiConfig, setAiConfig] = useState<AiConfig | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [progressMsg, setProgressMsg] = useState('')
  const [localProgress, setLocalProgress] = useState<LocalGenerationProgress | null>(null)
  const [mlProgress, setMlProgress] = useState<ClinicalMlProgress | null>(null)
  const [mlWarnings, setMlWarnings] = useState<string[]>([])
  const [skippedDuplicates, setSkippedDuplicates] = useState<SkippedDuplicateCandidate[]>([])
  const [showSkipped, setShowSkipped] = useState(false)
  const [webGpuSupported, setWebGpuSupported] = useState<boolean | null>(null)
  const [webGpuReason, setWebGpuReason] = useState<string>('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [previewCardIndex, setPreviewCardIndex] = useState<number | null>(null)

  const [targetCardCount, setTargetCardCount] = useState<number>(() =>
    wordEstimate.estimatedCards > 0 ? wordEstimate.estimatedCards : 6,
  )

  const [candidates, setCandidates] = useState<CandidateCardItem[]>([])

  const isMountedRef = useRef(true)
  const activeRunIdRef = useRef(0)
  const isMlRunningRef = useRef(false)

  const cancelActiveRun = useCallback(() => {
    activeRunIdRef.current += 1
    if (isMlRunningRef.current) {
      isMlRunningRef.current = false
      void disposeClinicalMlWorker().catch(() => {})
    }
  }, [])

  useEffect(() => {
    isMountedRef.current = true
    let cancelled = false

    getAiConfig()
      .then((cfg) => {
        if (!cancelled && isMountedRef.current) {
          setAiConfig(cfg)
        }
      })
      .catch(() => {})

    if (!isFolderMode) {
      checkWebGPUSupport()
        .then((gpu) => {
          if (!cancelled && isMountedRef.current) {
            setWebGpuSupported(gpu.supported)
            if (gpu.reason) setWebGpuReason(gpu.reason)
          }
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
      isMountedRef.current = false
      cancelActiveRun()
    }
  }, [isFolderMode, cancelActiveRun])

  const handleClose = useCallback(() => {
    cancelActiveRun()
    setLoading(false)
    setProgressMsg('')
    setLocalProgress(null)
    setMlProgress(null)
    onClose()
  }, [cancelActiveRun, onClose])

  const handleSelectMode = (nextMode: GeneratorMode) => {
    if (loading) return
    setMode(resolveEffectiveGeneratorMode(nextMode, isFolderMode))
    setErrorMsg(null)
  }

  const runExtraction = async (requestedMode: GeneratorMode, countOverride?: number) => {
    const safeMode = resolveEffectiveGeneratorMode(requestedMode, isFolderMode)
    cancelActiveRun()
    const runId = ++activeRunIdRef.current
    const isCancelled = () => !isMountedRef.current || activeRunIdRef.current !== runId

    setLoading(true)
    setErrorMsg(null)
    setLocalProgress(null)
    setMlProgress(null)
    setMlWarnings([])
    setSkippedDuplicates([])
    setShowSkipped(false)
    setCandidates([])
    setPreviewCardIndex(null)
    setMode(safeMode)

    const activeCount = countOverride || targetCardCount

    try {
      let nextCandidates: CandidateCardItem[] = []
      let nextSkipped: SkippedDuplicateCandidate[] = []
      let nextWarnings: string[] = []

      if (safeMode === 'structural') {
        setProgressMsg(
          isFolderMode
            ? 'Analizando estructura clínica de la carpeta…'
            : 'Analizando estructura clínica del artículo…',
        )
        nextCandidates = extractStructuralCandidatesForArticles(targetArticles)
      } else if (safeMode === 'local_ml') {
        isMlRunningRef.current = true
        setProgressMsg('Preparando modelos ML Clínico (ONNX)…')

        const [existingCards, resolvedConfig] = await Promise.all([
          getFlashcardsByNodes(targetArticles.map((art) => art.nodeId)),
          aiConfig ? Promise.resolve(aiConfig) : getAiConfig(),
        ])
        if (isCancelled()) return
        if (!aiConfig) {
          setAiConfig(resolvedConfig)
        }

        const backend = createWorkerClinicalMlBackend({
          nerModelId: resolvedConfig.clinicalNerModelId,
          onProgress: (prog) => {
            if (isCancelled()) return
            setMlProgress(prog)
            setProgressMsg(prog.text)
          },
        })

        const result = await buildClinicalMlDeck({
          articles: targetArticles,
          existingCards,
          backend,
        })
        if (isCancelled()) return

        nextCandidates = result.candidates.map((c) => ({ ...c, selected: true }))
        nextSkipped = result.skippedDuplicates
        nextWarnings = result.warnings
      } else if (safeMode === 'local_ai') {
        const localModel = aiConfig?.localModelId || DEFAULT_LOCAL_MODEL
        const modelMeta = AVAILABLE_LOCAL_MODELS.find((m) => m.id === localModel)
        setProgressMsg(`Iniciando motor local WebLLM (${modelMeta?.name || 'Qwen 2.5'})…`)
        const extracted = await generateFlashcardsWithWebLlm(
          articleTitle,
          bodyMd,
          activeCount,
          localModel,
          (prog) => {
            if (isCancelled()) return
            setLocalProgress(prog)
            setProgressMsg(prog.text)
          },
        )
        if (isCancelled()) return
        nextCandidates = extracted.map((c) => ({ ...c, nodeId, articleTitle, selected: true }))
      } else if (safeMode === 'cloud_ai') {
        if (!aiConfig || !aiConfig.apiKey) {
          throw new Error(
            'Configura tu API Key de Gemini, Groq u OpenAI en Ajustes para usar este modo.',
          )
        }
        setProgressMsg(
          `Consultando ${aiConfig.provider.toUpperCase()} para generar ${activeCount} flashcards clínicas…`,
        )
        const extracted = await generateFlashcardsWithCloudAi(
          articleTitle,
          bodyMd,
          aiConfig,
          activeCount,
        )
        if (isCancelled()) return
        nextCandidates = extracted.map((c) => ({ ...c, nodeId, articleTitle, selected: true }))
      }

      if (isCancelled()) return

      if (nextCandidates.length === 0) {
        if (safeMode === 'local_ml' && nextSkipped.length > 0) {
          setCandidates([])
          setSkippedDuplicates(nextSkipped)
          setMlWarnings(nextWarnings)
        } else {
          setErrorMsg(
            isFolderMode
              ? 'No se detectaron preguntas en los artículos de la carpeta con este método.'
              : 'No se detectaron preguntas en el artículo con este método.',
          )
        }
      } else {
        setCandidates(nextCandidates)
        setSkippedDuplicates(nextSkipped)
        setMlWarnings(nextWarnings)
      }
    } catch (err: unknown) {
      if (isCancelled()) return
      setErrorMsg(err instanceof Error ? err.message : 'Error al generar flashcards.')
    } finally {
      if (safeMode === 'local_ml') {
        isMlRunningRef.current = false
      }
      if (!isCancelled()) {
        setLoading(false)
        setProgressMsg('')
      }
    }
  }

  const handleToggleSelect = (index: number) => {
    setCandidates((prev) =>
      prev.map((c, i) => (i === index ? { ...c, selected: !c.selected } : c)),
    )
  }

  const handleEditCard = (index: number, field: 'front' | 'back', val: string) => {
    setCandidates((prev) =>
      prev.map((c, i) => (i === index ? { ...c, [field]: val } : c)),
    )
  }

  const handleSaveToDeck = async () => {
    const rows = buildFlashcardRowsForSave(candidates, nodeId)
    if (rows.length === 0 || saving) return

    setSaving(true)
    try {
      await upsertFlashcards(rows)
      if (!isMountedRef.current) return
      if (onCardsAdded) onCardsAdded()
      handleClose()
    } catch (err: unknown) {
      if (!isMountedRef.current) return
      setErrorMsg(err instanceof Error ? err.message : 'Error al guardar flashcards en el mazo.')
    } finally {
      if (isMountedRef.current) {
        setSaving(false)
      }
    }
  }

  const clusteredCandidates = useMemo(() => groupCandidatesByCluster(candidates), [candidates])
  const selectedCount = candidates.filter((c) => c.selected && c.front.trim() && c.back.trim()).length
  const modalSubtitle = isFolderMode
    ? `${folderDeckContext?.folderTitle ?? articleTitle} · ${targetArticles.length} ${
        targetArticles.length === 1 ? 'artículo' : 'artículos'
      }`
    : articleTitle

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={handleClose}
      closeOnBackdrop={!loading && !saving}
      title="Generador de Flashcards"
      subtitle={modalSubtitle}
      icon={<Sparkles className="h-5 w-5" />}
      maxWidthClass="max-w-3xl"
      footer={
        <>
          <button type="button" className={PILL_BTN_SECONDARY} onClick={handleClose}>
            Cancelar
          </button>
          <button
            type="button"
            data-testid="save-deck-btn"
            className={PILL_BTN_PRIMARY}
            onClick={handleSaveToDeck}
            disabled={loading || saving || selectedCount === 0}
          >
            <Check className="h-3.5 w-3.5" />
            <span>
              Guardar {selectedCount} Tarjeta{selectedCount === 1 ? '' : 's'} en Mazo
            </span>
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Folder Scope Banner */}
        {isFolderMode && folderDeckContext && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[var(--ch-text-primary)]">
              <FolderOpen className="h-4 w-4 shrink-0 text-[var(--ch-accent)]" />
              <span>Mazo de carpeta: {folderDeckContext.folderTitle}</span>
            </div>
            <span className="rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ch-accent)]">
              {folderDeckContext.articles.length}{' '}
              {folderDeckContext.articles.length === 1 ? 'artículo' : 'artículos'}
            </span>
          </div>
        )}

        {/* Generator Modes Pill Switcher */}
        <div
          className={`grid grid-cols-1 gap-2 rounded-2xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] p-1.5 ${
            isFolderMode ? 'sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-4'
          }`}
        >
          <button
            type="button"
            onClick={() => handleSelectMode('structural')}
            disabled={loading}
            className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
              effectiveMode === 'structural'
                ? 'bg-[var(--ch-accent-solid)] text-white shadow-xs'
                : 'text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            <span>Extractor Rápido (Offline)</span>
          </button>

          <button
            type="button"
            data-testid="ml-mode-tab"
            onClick={() => handleSelectMode('local_ml')}
            disabled={loading}
            className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
              effectiveMode === 'local_ml'
                ? 'bg-[var(--ch-accent-solid)] text-white shadow-xs'
                : 'text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]'
            }`}
          >
            <BrainCircuit className="h-3.5 w-3.5" />
            <span>ML Clínico (ONNX)</span>
          </button>

          {!isFolderMode && (
            <>
              <button
                type="button"
                onClick={() => handleSelectMode('local_ai')}
                disabled={loading}
                className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
                  effectiveMode === 'local_ai'
                    ? 'bg-[var(--ch-accent-solid)] text-white shadow-xs'
                    : 'text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>IA Local (WebGPU)</span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectMode('cloud_ai')}
                disabled={loading}
                className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
                  effectiveMode === 'cloud_ai'
                    ? 'bg-[var(--ch-accent-solid)] text-white shadow-xs'
                    : 'text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>IA Cloud</span>
              </button>
            </>
          )}
        </div>

        {/* WebGPU Warning */}
        {!isFolderMode && effectiveMode === 'local_ai' && webGpuSupported === false && (
          <div className="flex flex-col gap-2 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-200">
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>WebGPU no disponible en este navegador</span>
            </div>
            <p className="opacity-90">
              {webGpuReason ||
                'Se requiere un navegador compatible con WebGPU (Chrome/Edge 113+, Safari 18+).'}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleSelectMode('structural')}
                className="rounded-full border border-amber-600/30 bg-white/70 px-3 py-1 font-semibold text-amber-900 dark:bg-slate-900/50 dark:text-amber-200"
              >
                Usar Extractor Rápido
              </button>
              <button
                type="button"
                onClick={() => handleSelectMode('cloud_ai')}
                className="rounded-full border border-amber-600/30 bg-white/70 px-3 py-1 font-semibold text-amber-900 dark:bg-slate-900/50 dark:text-amber-200"
              >
                Usar IA Cloud
              </button>
            </div>
          </div>
        )}

        {/* Word Count Estimate */}
        {wordEstimate.wordCount >= 30 && (
          <div className="flex items-center gap-2.5 rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-4 py-2 text-xs text-[var(--ch-text-secondary)]">
            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--ch-accent)]" />
            <span>
              <strong>{wordEstimate.wordCount} palabras</strong> ({wordEstimate.densityDescription}) ·
              Recomendadas: <strong>~{wordEstimate.estimatedCards} flashcards clínicas</strong>
            </span>
          </div>
        )}

        {/* Card Count Stepper */}
        {!isFolderMode && (effectiveMode === 'cloud_ai' || effectiveMode === 'local_ai') && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/50 p-3.5">
            <div className="flex items-center gap-2.5">
              <SlidersHorizontal className="h-4 w-4 text-[var(--ch-accent)]" />
              <div>
                <span className="block text-xs font-semibold text-[var(--ch-text-primary)]">
                  Cantidad de flashcards a generar
                </span>
                <span className="text-[11px] text-[var(--ch-text-muted)]">
                  {effectiveMode === 'local_ai'
                    ? 'Qwen 2.5 segmentará el artículo en secciones clínicas'
                    : 'Ajusta la profundidad del mazo'}
                </span>
              </div>
            </div>

            <div className="inline-flex items-center gap-2">
              <button
                type="button"
                disabled={targetCardCount <= 2 || loading}
                onClick={() => setTargetCardCount((prev) => Math.max(2, prev - 1))}
                aria-label="Disminuir cantidad"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] font-mono text-sm font-bold text-[var(--ch-text-primary)] disabled:opacity-40"
              >
                −
              </button>
              <span className="min-w-[82px] text-center font-mono text-xs font-semibold text-[var(--ch-text-primary)]">
                {targetCardCount} tarjetas
              </span>
              <button
                type="button"
                disabled={targetCardCount >= 25 || loading}
                onClick={() => setTargetCardCount((prev) => Math.min(25, prev + 1))}
                aria-label="Aumentar cantidad"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] font-mono text-sm font-bold text-[var(--ch-text-primary)] disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>
        )}

        {/* Primary Generate Action */}
        <button
          type="button"
          data-testid="generate-trigger-btn"
          className={`${PILL_BTN_PRIMARY} w-full`}
          onClick={() => runExtraction(effectiveMode, targetCardCount)}
          disabled={loading || (effectiveMode === 'local_ai' && webGpuSupported === false)}
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{progressMsg || 'Generando flashcards…'}</span>
            </>
          ) : effectiveMode === 'local_ml' ? (
            <>
              <BrainCircuit className="h-4 w-4" />
              <span>
                {isFolderMode
                  ? 'Generar Mazo de Carpeta con ML Clínico'
                  : 'Analizar Artículo con ML Clínico (ONNX)'}
              </span>
            </>
          ) : effectiveMode === 'local_ai' ? (
            <>
              <Cpu className="h-4 w-4" />
              <span>Generar {targetCardCount} Flashcards Locales (WebGPU)</span>
            </>
          ) : effectiveMode === 'cloud_ai' ? (
            <>
              <Sparkles className="h-4 w-4" />
              <span>
                Generar {targetCardCount} Flashcards con{' '}
                {aiConfig?.provider ? aiConfig.provider.toUpperCase() : 'IA Cloud'}
              </span>
            </>
          ) : (
            <>
              <Zap className="h-4 w-4" />
              <span>
                {isFolderMode ? 'Extraer Flashcards de la Carpeta' : 'Extraer Flashcards del Artículo'}
              </span>
            </>
          )}
        </button>

        {/* Loading / Local Model Download */}
        {loading && (
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/50 p-4 text-center">
            {effectiveMode === 'local_ml' && mlProgress ? (
              <div className="w-full space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                  <span>
                    {mlProgress.stage === 'downloading'
                      ? `Descargando ${mlProgress.model === 'ner' ? 'NER clínico' : 'Embeddings (e5-small)'}…`
                      : mlProgress.stage === 'loading'
                        ? `Cargando ${mlProgress.model === 'ner' ? 'NER clínico' : 'Embeddings (e5-small)'}…`
                        : mlProgress.stage === 'inferring'
                          ? `Analizando contenido (${mlProgress.model === 'ner' ? 'NER clínico' : 'Embeddings'})…`
                          : mlProgress.text}
                  </span>
                  <span className="font-mono">
                    {Math.max(0, Math.min(100, Math.round(mlProgress.progress * 100)))}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--ch-bg-elevated)]">
                  <div
                    className="h-full bg-[var(--ch-accent)] transition-all"
                    style={{
                      width: `${Math.max(5, Math.min(100, Math.round(mlProgress.progress * 100)))}%`,
                    }}
                  />
                </div>
                <span className="block text-[11px] text-[var(--ch-text-muted)]">
                  {mlProgress.stage === 'downloading'
                    ? 'Se descarga una única vez en caché del navegador para uso offline.'
                    : mlProgress.text}
                </span>
              </div>
            ) : localProgress && localProgress.stage === 'downloading' ? (
              <div className="w-full space-y-1.5">
                <div className="flex justify-between text-xs font-semibold">
                  <span>
                    Descargando{' '}
                    {AVAILABLE_LOCAL_MODELS.find(
                      (m) => m.id === (aiConfig?.localModelId || DEFAULT_LOCAL_MODEL),
                    )?.name || 'Qwen 2.5'}
                    …
                  </span>
                  <span className="font-mono">{Math.round(localProgress.progress * 100)}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--ch-bg-elevated)]">
                  <div
                    className="h-full bg-[var(--ch-accent)] transition-all"
                    style={{
                      width: `${Math.max(5, Math.round(localProgress.progress * 100))}%`,
                    }}
                  />
                </div>
                <span className="block text-[11px] text-[var(--ch-text-muted)]">
                  Se descarga una única vez para uso offline.
                </span>
              </div>
            ) : (
              <p className="text-xs text-[var(--ch-text-secondary)]">
                {progressMsg || 'Procesando contenido clínico…'}
              </p>
            )}
          </div>
        )}

        {/* Partial Warnings from ML Pipeline */}
        {!loading && mlWarnings.length > 0 && (
          <div className="flex flex-col gap-1.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-200">
            {mlWarnings.map((warning, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{warning}</span>
              </div>
            ))}
          </div>
        )}

        {/* Error Box */}
        {errorMsg && (
          <div className="flex flex-col gap-2 rounded-2xl border border-red-500/35 bg-red-500/10 p-3.5 text-xs text-red-700 dark:text-red-300">
            <div className="flex items-center gap-2 font-medium">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {effectiveMode === 'local_ml' && (
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null)
                    void runExtraction('structural')
                  }}
                  className="rounded-full border border-red-500/30 bg-white/70 px-3 py-1 font-semibold dark:bg-slate-900/50"
                >
                  Usar Extractor Rápido (0 MB)
                </button>
              )}
              {!isFolderMode && effectiveMode === 'local_ai' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null)
                      void runExtraction('cloud_ai')
                    }}
                    className="rounded-full border border-red-500/30 bg-white/70 px-3 py-1 font-semibold dark:bg-slate-900/50"
                  >
                    Cambiar a IA Cloud
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null)
                      void runExtraction('structural')
                    }}
                    className="rounded-full border border-red-500/30 bg-white/70 px-3 py-1 font-semibold dark:bg-slate-900/50"
                  >
                    Usar Extractor Rápido
                  </button>
                </>
              )}
              {onOpenAiSettings && (
                <button
                  type="button"
                  onClick={() => {
                    handleClose()
                    onOpenAiSettings()
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-3 py-1 font-semibold text-[var(--ch-text-primary)]"
                >
                  <Settings className="h-3 w-3 text-[var(--ch-accent)]" />
                  <span>Configurar IA</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Empty Initial State */}
        {!loading && !errorMsg && candidates.length === 0 && skippedDuplicates.length === 0 && (
          <div className="flex flex-col items-center rounded-2xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/35 p-6 text-center">
            <span className="mb-2 flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]">
              {effectiveMode === 'local_ml' ? (
                <BrainCircuit className="h-5 w-5" />
              ) : effectiveMode === 'local_ai' ? (
                <Cpu className="h-5 w-5" />
              ) : effectiveMode === 'cloud_ai' ? (
                <Sparkles className="h-5 w-5" />
              ) : (
                <Zap className="h-5 w-5" />
              )}
            </span>
            <h4 className="font-display text-sm font-semibold text-[var(--ch-text-primary)]">
              Listo para crear flashcards clínicas
            </h4>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--ch-text-muted)]">
              {effectiveMode === 'local_ml'
                ? isFolderMode
                  ? `Pulsa el botón superior para analizar ${targetArticles.length} artículos con modelos ONNX locales, deduplicar contra tu mazo y agrupar por tema.`
                  : 'Pulsa el botón superior para extraer conceptos clave con embeddings + NER clínico (ONNX) 100% offline en tu navegador.'
                : effectiveMode === 'local_ai'
                  ? `Pulsa el botón superior para ejecutar Qwen 2.5 localmente y generar ${targetCardCount} tarjetas offline.`
                  : effectiveMode === 'cloud_ai'
                    ? `Pulsa el botón superior para consultar ${aiConfig?.provider?.toUpperCase() || 'Gemini'} y generar ${targetCardCount} tarjetas.`
                    : isFolderMode
                      ? `Pulsa el botón superior para analizar callouts, dosis y encabezados de ${targetArticles.length} artículos.`
                      : 'Pulsa el botón superior para analizar callouts, dosis y encabezados del artículo.'}
            </p>
          </div>
        )}

        {/* All Candidates Deduplicated Notice */}
        {!loading && !errorMsg && candidates.length === 0 && skippedDuplicates.length > 0 && (
          <div className="rounded-2xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/50 p-4 text-center text-xs text-[var(--ch-text-secondary)]">
            Todas las tarjetas detectadas ya estaban cubiertas en tu mazo o tablas clínicas.
          </div>
        )}

        {/* Collapsible Skipped Duplicates Summary */}
        {!loading && skippedDuplicates.length > 0 && (
          <div className="rounded-2xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/45">
            <button
              type="button"
              aria-expanded={showSkipped}
              onClick={() => setShowSkipped((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs font-semibold text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]"
            >
              <span>Omitidas por duplicado ({skippedDuplicates.length})</span>
              {showSkipped ? (
                <ChevronUp className="h-4 w-4 shrink-0" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0" />
              )}
            </button>
            {showSkipped && (
              <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto border-t border-[var(--ch-border-subtle)] px-4 py-2.5">
                {skippedDuplicates.map((dup, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-3 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0 flex-1 truncate text-[var(--ch-text-primary)]">
                      {isFolderMode && (
                        <span className="mr-1.5 font-semibold text-[var(--ch-accent)]">
                          [{dup.articleTitle}]
                        </span>
                      )}
                      <span>{dup.front}</span>
                    </div>
                    <span className="shrink-0 rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2 py-0.5 font-mono text-[10px] text-[var(--ch-text-muted)]">
                      {formatSkippedReason(dup.reason)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Candidates List */}
        {!loading && candidates.length > 0 && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between px-1">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[var(--ch-text-primary)]">
                <input
                  type="checkbox"
                  checked={candidates.every((c) => c.selected)}
                  onChange={(e) =>
                    setCandidates((prev) =>
                      prev.map((c) => ({ ...c, selected: e.target.checked })),
                    )
                  }
                  className="h-4 w-4 accent-[var(--ch-accent)]"
                />
                <span>Seleccionar todas ({candidates.length})</span>
              </label>
              <span className="rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ch-text-muted)]">
                {effectiveMode === 'structural'
                  ? 'Estructural'
                  : effectiveMode === 'local_ml'
                    ? 'ML Clínico ONNX'
                    : effectiveMode === 'local_ai'
                      ? 'IA Local Qwen 2.5'
                      : 'IA Cloud'}
              </span>
            </div>

            <div className="flex max-h-80 flex-col gap-3 overflow-y-auto pr-1">
              {clusteredCandidates.map((group, groupIdx) => (
                <div key={group.clusterLabel ?? `flat-${groupIdx}`} className="flex flex-col gap-2">
                  {group.clusterLabel && (
                    <div className="flex items-center justify-between rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-3 py-1.5 text-xs font-semibold text-[var(--ch-text-primary)]">
                      <span className="inline-flex items-center gap-1.5">
                        <Layers className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                        <span>{group.clusterLabel}</span>
                      </span>
                      <span className="font-mono text-[10px] text-[var(--ch-text-muted)]">
                        {group.items.length} {group.items.length === 1 ? 'tarjeta' : 'tarjetas'}
                      </span>
                    </div>
                  )}

                  {group.items.map(({ card, index: idx }) => (
                    <div
                      key={idx}
                      className={`rounded-2xl border p-3.5 transition ${
                        card.selected
                          ? 'border-[var(--ch-accent)]/45 bg-[var(--ch-accent-soft)]/25'
                          : 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/30 opacity-75'
                      }`}
                    >
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[var(--ch-text-primary)]">
                            <input
                              type="checkbox"
                              checked={card.selected}
                              onChange={() => handleToggleSelect(idx)}
                              className="h-4 w-4 accent-[var(--ch-accent)]"
                            />
                            <span className="font-mono">Tarjeta #{idx + 1}</span>
                          </label>
                          {isFolderMode && card.articleTitle && (
                            <span className="rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--ch-text-secondary)]">
                              {card.articleTitle}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setPreviewCardIndex(previewCardIndex === idx ? null : idx)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                            previewCardIndex === idx
                              ? 'border-[var(--ch-accent-solid)] bg-[var(--ch-accent-solid)] text-white'
                              : 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-[var(--ch-text-secondary)]'
                          }`}
                        >
                          {previewCardIndex === idx ? (
                            <>
                              <PenLine className="h-3 w-3" />
                              <span>Editar</span>
                            </>
                          ) : (
                            <>
                              <Eye className="h-3 w-3" />
                              <span>Vista Previa</span>
                            </>
                          )}
                        </button>
                      </div>

                      {previewCardIndex === idx ? (
                        <FlashcardLivePreview
                          front={card.front}
                          back={card.back}
                          articleTitle={card.articleTitle || articleTitle}
                          sourceType={card.sourceType}
                        />
                      ) : (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div>
                            <span className="mb-1 block font-mono text-[10px] font-semibold text-[var(--ch-text-muted)] uppercase">
                              Pregunta
                            </span>
                            <textarea
                              rows={2}
                              value={card.front}
                              onChange={(e) => handleEditCard(idx, 'front', e.target.value)}
                              placeholder="Enunciado…"
                              className="w-full rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] p-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
                            />
                          </div>
                          <div>
                            <span className="mb-1 block font-mono text-[10px] font-semibold text-[var(--ch-text-muted)] uppercase">
                              Respuesta
                            </span>
                            <textarea
                              rows={2}
                              value={card.back}
                              onChange={(e) => handleEditCard(idx, 'back', e.target.value)}
                              placeholder="Respuesta clínica…"
                              className="w-full rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] p-2 text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </BaseModal>
  )
}

export const GenerateFlashcardsModal: React.FC<GenerateFlashcardsModalProps> = (props) => {
  if (!props.isOpen) return null
  const scopeKey = `${props.nodeId}:${props.folderDeckContext?.folderTitle ?? ''}:${
    props.folderDeckContext?.articles.length ?? 0
  }`
  return <GenerateFlashcardsModalInner key={scopeKey} {...props} />
}
