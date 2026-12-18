import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react'
import {
  fetchNextSpecialCase,
  submitSpecialAnswer,
  type McqLetter,
  type SpecialAnswerResponse,
  type SpecialCasePayload,
  type SpecialNextResponse,
  type SpecialQuota,
} from '../../domain/specialMcqsApi'
import type { SpecialPracticeTarget } from '../decks/DecksModal'
import {
  MCQ_LETTERS,
  appendExcludedCaseId,
  formatSpecialQuotaLabel,
  getSpecialOptionVisualState,
  groupSpecialJustifications,
  mapSpecialStudyError,
  type SpecialStudyErrorState,
} from './specialStudyHelpers'

export interface SpecialStudyModalProps {
  target: SpecialPracticeTarget | null
  onClose: () => void
  onBackToCatalog?: () => void
  onLogin?: () => void
}

export interface SpecialStudyModalViewProps {
  target: SpecialPracticeTarget
  currentCase: SpecialCasePayload | null
  answer: SpecialAnswerResponse | null
  quota: SpecialQuota | null
  reviewTodayOnly: boolean
  loading: boolean
  submitting: boolean
  submittingOption: McqLetter | null
  error: SpecialStudyErrorState | null
  submitError: SpecialStudyErrorState | null
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>
  onClose: () => void
  onBackToCatalog?: () => void
  onLogin?: () => void
  onSelectOption: (letter: McqLetter) => void
  onNextCase: () => void
  onReviewToday?: () => void
  onRetry?: () => void
}

function optionCardClasses(state: 'default' | 'correct' | 'wrong' | 'muted'): string {
  switch (state) {
    case 'correct':
      return 'border-emerald-500 bg-emerald-500/12 text-[var(--ch-text-primary)]'
    case 'wrong':
      return 'border-red-500 bg-red-500/12 text-[var(--ch-text-primary)]'
    case 'muted':
      return 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/45 text-[var(--ch-text-secondary)] opacity-80'
    case 'default':
    default:
      return 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-[var(--ch-text-primary)] hover:border-[var(--ch-accent)] hover:bg-[var(--ch-bg-secondary)]/70'
  }
}

function optionLetterBadgeClasses(state: 'default' | 'correct' | 'wrong' | 'muted'): string {
  switch (state) {
    case 'correct':
      return 'border-emerald-500/60 bg-emerald-500/15 text-[var(--cl-success)]'
    case 'wrong':
      return 'border-red-500/60 bg-red-500/15 text-[var(--cl-danger)]'
    case 'muted':
      return 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-[var(--ch-text-muted)]'
    case 'default':
    default:
      return 'border-[var(--ch-border-strong)] bg-[var(--ch-bg-secondary)] text-[var(--ch-text-primary)]'
  }
}

/**
 * Vista Opción A para práctica clínica 1-a-1 de Casos Especiales EUNACOM.
 */
export const SpecialStudyModalView: React.FC<SpecialStudyModalViewProps> = ({
  target,
  currentCase,
  answer,
  quota,
  reviewTodayOnly,
  loading,
  submitting,
  submittingOption,
  error,
  submitError,
  scrollContainerRef,
  onClose,
  onBackToCatalog,
  onLogin,
  onSelectOption,
  onNextCase,
  onReviewToday,
  onRetry,
}) => {
  const displayArea = currentCase?.area ?? target.area
  const displaySubArea = currentCase?.subArea ?? target.subArea
  const quotaLabel = formatSpecialQuotaLabel(quota)
  const justifications =
    currentCase && answer ? groupSpecialJustifications(currentCase, answer) : null

  return (
    <div
      className="special-mcq-protected select-none fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-3 backdrop-blur-xs sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Casos Especiales: ${displayArea} · ${displaySubArea}`}
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onClick={onClose}
    >
      <div
        data-testid="special-study-modal"
        className="clinical-home flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-[22px] border border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] text-[var(--ch-text-primary)] shadow-[var(--ch-shadow-modal)]"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--ch-border-subtle)] px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="m-0 truncate text-sm font-bold text-[var(--ch-text-primary)] sm:text-base">
                {displayArea} · {displaySubArea}
              </h2>
              {currentCase && (
                <p className="m-0 mt-0.5 font-mono text-[11px] text-[var(--ch-text-muted)]">
                  {currentCase.subareaProgress.answered} / {currentCase.subareaProgress.total}{' '}
                  respondidos en subárea
                  {reviewTodayOnly ? ' · Repaso hoy' : ''}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {quotaLabel && (
              <span
                data-testid="special-study-quota-chip"
                className={`inline-flex items-center rounded-full border px-2.5 py-1 font-mono text-xs font-semibold ${
                  quota?.remainingToday === 0
                    ? 'border-amber-500/40 bg-amber-500/12 text-[var(--cl-warn)]'
                    : 'border-[var(--ch-border-strong)] bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]'
                }`}
              >
                {quotaLabel}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] text-[var(--ch-text-muted)] transition hover:border-[var(--ch-accent)] hover:text-[var(--ch-text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div
          ref={scrollContainerRef}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5"
          aria-live="polite"
        >
          {error ? (
            <div
              data-testid={
                error.code === 'daily_quota_reached'
                  ? 'special-quota-reached-banner'
                  : error.canLogin
                    ? 'special-study-auth-banner'
                    : 'special-study-error-banner'
              }
              className={`space-y-3 rounded-2xl border p-4 ${
                error.code === 'daily_quota_reached'
                  ? 'border-amber-500/40 bg-amber-500/10'
                  : error.canLogin
                    ? 'border-[var(--ch-border-strong)] bg-[var(--ch-bg-secondary)]'
                    : 'border-red-500/40 bg-red-500/10'
              }`}
            >
              <div className="flex items-start gap-3">
                <ShieldAlert
                  className={`mt-0.5 h-5 w-5 shrink-0 ${
                    error.code === 'daily_quota_reached'
                      ? 'text-[var(--cl-warn)]'
                      : error.canLogin
                        ? 'text-[var(--ch-accent)]'
                        : 'text-[var(--cl-danger)]'
                  }`}
                />
                <div className="space-y-1">
                  <p className="m-0 text-sm font-semibold text-[var(--ch-text-primary)]">
                    {error.code === 'daily_quota_reached'
                      ? 'Cuota diaria alcanzada'
                      : error.canLogin
                        ? 'Sesión requerida'
                        : 'No se pudo continuar'}
                  </p>
                  <p className="m-0 text-xs leading-relaxed text-[var(--ch-text-secondary)]">
                    {error.message}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {error.canReviewToday && onReviewToday && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={onReviewToday}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-[var(--ch-accent-solid)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-95 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    <span>Repasar casos ya vistos hoy</span>
                  </button>
                )}

                {error.canLogin && onLogin && (
                  <button
                    type="button"
                    onClick={onLogin}
                    className="inline-flex min-h-[40px] items-center justify-center rounded-xl bg-[var(--ch-accent-solid)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-95"
                  >
                    Iniciar sesión con Google
                  </button>
                )}

                {(error.canRetryNext || error.canLogin) && onRetry && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={onRetry}
                    className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                      error.canLogin
                        ? 'border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-[var(--ch-text-primary)] hover:border-[var(--ch-accent)]'
                        : 'bg-[var(--ch-accent-solid)] text-white hover:opacity-95'
                    }`}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    <span>{error.canLogin ? 'Reintentar' : 'Intentar de nuevo'}</span>
                  </button>
                )}

                {error.canBackToCatalog && onBackToCatalog && (
                  <button
                    type="button"
                    onClick={onBackToCatalog}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--ch-text-primary)] transition hover:border-[var(--ch-accent)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Volver al catálogo</span>
                  </button>
                )}
              </div>
            </div>
          ) : loading && !currentCase ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-12 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-[var(--ch-accent)]" />
              <p className="m-0 text-xs font-medium text-[var(--ch-text-secondary)]">
                Cargando caso clínico…
              </p>
            </div>
          ) : currentCase ? (
            <>
              <div
                data-testid="special-watermark-band"
                className="pointer-events-none select-none opacity-45 text-[11px] font-mono flex items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/50 px-3 py-1.5 text-[var(--ch-text-muted)]"
              >
                <span className="truncate">{currentCase.watermarkLabel}</span>
                <span className="shrink-0 uppercase tracking-wider">Uso personal</span>
              </div>

              <section className="space-y-2.5">
                <h3 className="m-0 font-display text-base font-bold leading-snug text-[var(--ch-text-primary)] sm:text-lg">
                  {currentCase.title}
                </h3>
                <div className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/45 p-3.5 sm:p-4">
                  <p className="m-0 whitespace-pre-line text-sm leading-relaxed text-[var(--ch-text-primary)] sm:text-[15px]">
                    {currentCase.vignette}
                  </p>
                </div>
              </section>

              {submitError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/12 px-3.5 py-2.5 text-xs text-[var(--ch-text-primary)]"
                >
                  {submitError.message}
                </div>
              )}

              <div className="space-y-2.5" role="group" aria-label="Opciones de respuesta">
                {MCQ_LETTERS.map((letter) => {
                  const visualState = getSpecialOptionVisualState(letter, answer)
                  const isBusyOption = submitting && submittingOption === letter
                  return (
                    <button
                      key={letter}
                      type="button"
                      data-testid={`special-option-${letter}`}
                      disabled={Boolean(answer) || submitting || loading}
                      onClick={() => onSelectOption(letter)}
                      className={`flex min-h-[48px] w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition disabled:cursor-default ${optionCardClasses(
                        visualState,
                      )}`}
                    >
                      <span
                        className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold uppercase ${optionLetterBadgeClasses(
                          visualState,
                        )}`}
                      >
                        {letter}
                      </span>
                      <span className="min-w-0 flex-1 text-sm leading-relaxed">
                        {currentCase.options[letter]}
                      </span>
                      {isBusyOption && (
                        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[var(--ch-accent)]" />
                      )}
                      {visualState === 'correct' && (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-success)]" />
                      )}
                      {visualState === 'wrong' && (
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-danger)]" />
                      )}
                    </button>
                  )
                })}
              </div>

              {answer && justifications && (
                <div className="space-y-3 pt-1">
                  <div
                    data-testid="special-correct-explanation"
                    className="space-y-1.5 rounded-xl border border-emerald-500 bg-emerald-500/12 p-4 text-[var(--ch-text-primary)]"
                  >
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-[var(--cl-success)]">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        Opción correcta ({justifications.correctItem.letter.toUpperCase()})
                      </span>
                    </div>
                    <p className="m-0 text-xs font-semibold text-[var(--ch-text-primary)]">
                      {justifications.correctItem.optionText}
                    </p>
                    <p className="m-0 whitespace-pre-line text-sm leading-relaxed text-[var(--ch-text-primary)]">
                      {justifications.correctItem.explanation}
                    </p>
                  </div>

                  {justifications.chosenWrongItem && (
                    <div
                      data-testid="special-wrong-explanation"
                      className="space-y-1.5 rounded-xl border border-red-500 bg-red-500/12 p-4 text-[var(--ch-text-primary)]"
                    >
                      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-[var(--cl-danger)]">
                        <XCircle className="h-4 w-4 shrink-0" />
                        <span>
                          Por qué no aplica tu elección (
                          {justifications.chosenWrongItem.letter.toUpperCase()})
                        </span>
                      </div>
                      <p className="m-0 text-xs font-semibold text-[var(--ch-text-primary)]">
                        {justifications.chosenWrongItem.optionText}
                      </p>
                      <p className="m-0 whitespace-pre-line text-sm leading-relaxed text-[var(--ch-text-primary)]">
                        {justifications.chosenWrongItem.explanation}
                      </p>
                    </div>
                  )}

                  <details
                    data-testid="special-other-distractors"
                    className="group rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/55 p-3.5"
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-[var(--ch-text-primary)] [&::-webkit-details-marker]:hidden">
                      <span>Ver los otros distractores y síntesis clínica</span>
                      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--ch-text-muted)] transition-transform group-open:rotate-180" />
                    </summary>

                    <div className="mt-3 space-y-3 border-t border-[var(--ch-border-subtle)] pt-3">
                      <div className="space-y-1 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] p-3">
                        <span className="block text-[11px] font-bold uppercase tracking-wide text-[var(--ch-accent)]">
                          Síntesis clínica
                        </span>
                        <p className="m-0 whitespace-pre-line text-xs leading-relaxed text-[var(--ch-text-primary)] sm:text-sm">
                          {justifications.synthesis}
                        </p>
                      </div>

                      <div className="space-y-2">
                        {justifications.otherDistractors.map((item) => (
                          <div
                            key={item.letter}
                            className="rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] p-3"
                          >
                            <p className="m-0 text-xs font-semibold text-[var(--ch-text-primary)]">
                              <span className="font-mono uppercase">{item.letter})</span>{' '}
                              {item.optionText}
                            </p>
                            <p className="m-0 mt-1 whitespace-pre-line text-xs leading-relaxed text-[var(--ch-text-secondary)]">
                              {item.explanation}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </details>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {onBackToCatalog && (
                      <button
                        type="button"
                        disabled={loading}
                        onClick={onBackToCatalog}
                        className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-4 py-2 text-xs font-semibold text-[var(--ch-text-secondary)] transition hover:border-[var(--ch-accent)] hover:text-[var(--ch-text-primary)] disabled:opacity-50"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        <span>Volver al catálogo</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="special-next-case-btn"
                      disabled={loading}
                      onClick={onNextCase}
                      className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-[var(--ch-accent-solid)] px-5 py-2 text-sm font-semibold text-white shadow-xs transition hover:opacity-95 disabled:opacity-55"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Cargando…</span>
                        </>
                      ) : (
                        <span>Siguiente caso →</span>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}

interface SpecialStudySessionProps {
  target: SpecialPracticeTarget
  onClose: () => void
  onBackToCatalog?: () => void
  onLogin?: () => void
}

const SpecialStudySession: React.FC<SpecialStudySessionProps> = ({
  target,
  onClose,
  onBackToCatalog,
  onLogin,
}) => {
  const [currentCase, setCurrentCase] = useState<SpecialCasePayload | null>(null)
  const [attemptToken, setAttemptToken] = useState<string | null>(null)
  const [answer, setAnswer] = useState<SpecialAnswerResponse | null>(null)
  const [excludeIds, setExcludeIds] = useState<number[]>([])
  const [quota, setQuota] = useState<SpecialQuota | null>(null)
  const [reviewTodayOnly, setReviewTodayOnly] = useState(() => Boolean(target.reviewTodayOnly))
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [submittingOption, setSubmittingOption] = useState<McqLetter | null>(null)
  const [error, setError] = useState<SpecialStudyErrorState | null>(null)
  const [submitError, setSubmitError] = useState<SpecialStudyErrorState | null>(null)

  const requestSeqRef = useRef(0)
  const submittingRef = useRef(false)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)

  const applyCaseResponse = useCallback((res: SpecialNextResponse) => {
    setCurrentCase(res.case)
    setAttemptToken(res.attemptToken)
    setAnswer(null)
    setQuota(res.quota)
    setExcludeIds((prev) => appendExcludedCaseId(prev, res.case.id))
    scrollContainerRef.current?.scrollTo({ top: 0 })
  }, [])

  const applyCaseError = useCallback((err: unknown) => {
    const mapped = mapSpecialStudyError(err)
    setCurrentCase(null)
    setAttemptToken(null)
    setAnswer(null)
    if (mapped.quota) {
      setQuota(mapped.quota)
    }
    setError(mapped)
  }, [])

  const loadNextCase = useCallback(
    async (
      activeTarget: SpecialPracticeTarget,
      reviewMode: boolean,
      currentExcludeIds: readonly number[],
    ) => {
      const seq = ++requestSeqRef.current
      setLoading(true)
      setError(null)
      setSubmitError(null)
      try {
        const res = await fetchNextSpecialCase({
          subAreaId: activeTarget.subAreaId,
          excludeIds: [...currentExcludeIds],
          turnstileToken: activeTarget.turnstileToken,
          reviewTodayOnly: reviewMode,
        })
        if (seq !== requestSeqRef.current) return
        applyCaseResponse(res)
      } catch (err) {
        if (seq !== requestSeqRef.current) return
        applyCaseError(err)
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [applyCaseResponse, applyCaseError],
  )

  useEffect(() => {
    let cancelled = false
    const seq = ++requestSeqRef.current
    const initialMode = Boolean(target.reviewTodayOnly)

    async function fetchInitial() {
      try {
        const res = await fetchNextSpecialCase({
          subAreaId: target.subAreaId,
          excludeIds: [],
          turnstileToken: target.turnstileToken,
          reviewTodayOnly: initialMode,
        })
        if (cancelled || seq !== requestSeqRef.current) return
        applyCaseResponse(res)
      } catch (err) {
        if (cancelled || seq !== requestSeqRef.current) return
        applyCaseError(err)
      } finally {
        if (!cancelled && seq === requestSeqRef.current) {
          setLoading(false)
        }
      }
    }

    void fetchInitial()
    return () => {
      cancelled = true
      requestSeqRef.current += 1
    }
  }, [target.subAreaId, target.reviewTodayOnly, target.turnstileToken, applyCaseResponse, applyCaseError])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const handleSelectOption = useCallback(
    async (letter: McqLetter) => {
      if (!attemptToken || answer || submitting || submittingRef.current || loading) return
      submittingRef.current = true
      const seq = requestSeqRef.current
      setSubmitting(true)
      setSubmittingOption(letter)
      setSubmitError(null)
      try {
        const res = await submitSpecialAnswer({
          attemptToken,
          chosenOption: letter,
        })
        if (seq !== requestSeqRef.current) return
        setAnswer(res)
      } catch (err) {
        if (seq !== requestSeqRef.current) return
        const mapped = mapSpecialStudyError(err)
        if (
          mapped.canLogin ||
          mapped.code === 'special_access_denied' ||
          mapped.code === 'turnstile_required' ||
          mapped.code === 'invalid_attempt_token'
        ) {
          setCurrentCase(null)
          setAttemptToken(null)
          setError(mapped)
        } else {
          setSubmitError(mapped)
        }
      } finally {
        submittingRef.current = false
        if (seq === requestSeqRef.current) {
          setSubmitting(false)
          setSubmittingOption(null)
        }
      }
    },
    [attemptToken, answer, submitting, loading],
  )

  const handleNextCase = useCallback(() => {
    if (loading || submitting || submittingRef.current) return
    void loadNextCase(target, reviewTodayOnly, excludeIds)
  }, [target, loading, submitting, loadNextCase, reviewTodayOnly, excludeIds])

  const handleReviewToday = useCallback(() => {
    if (loading || submitting || submittingRef.current) return
    setReviewTodayOnly(true)
    void loadNextCase(target, true, excludeIds)
  }, [target, loading, submitting, loadNextCase, excludeIds])

  const handleRetry = useCallback(() => {
    if (loading || submitting || submittingRef.current) return
    void loadNextCase(target, reviewTodayOnly, excludeIds)
  }, [target, loading, submitting, loadNextCase, reviewTodayOnly, excludeIds])

  return (
    <SpecialStudyModalView
      target={target}
      currentCase={currentCase}
      answer={answer}
      quota={quota}
      reviewTodayOnly={reviewTodayOnly}
      loading={loading}
      submitting={submitting}
      submittingOption={submittingOption}
      error={error}
      submitError={submitError}
      scrollContainerRef={scrollContainerRef}
      onClose={onClose}
      onBackToCatalog={onBackToCatalog}
      onLogin={onLogin}
      onSelectOption={(letter) => void handleSelectOption(letter)}
      onNextCase={handleNextCase}
      onReviewToday={handleReviewToday}
      onRetry={handleRetry}
    />
  )
}

/**
 * Modal efímero 1-a-1 para Casos Especiales EUNACOM sin persistencia local ni giro 3D.
 */
export const SpecialStudyModal: React.FC<SpecialStudyModalProps> = ({
  target,
  onClose,
  onBackToCatalog,
  onLogin,
}) => {
  if (!target) return null

  const sessionKey = `${target.subAreaId}-${target.reviewTodayOnly ? '1' : '0'}-${target.turnstileToken ?? ''}`

  return (
    <SpecialStudySession
      key={sessionKey}
      target={target}
      onClose={onClose}
      onBackToCatalog={onBackToCatalog}
      onLogin={onLogin}
    />
  )
}
