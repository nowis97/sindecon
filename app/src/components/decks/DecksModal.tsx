import React, { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Download,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react'
import {
  deckCardIds,
  getDecksState,
  pruneDeckState,
  saveDecksState,
  type DeckState,
} from '../../db/decks'
import { db } from '../../db/db'
import {
  downloadBlock,
  fetchIndex,
  fetchManifest,
  type DeckBlockMeta,
  type DeckManifest,
  type DeckSummary,
} from '../../domain/deckDownloader'
import {
  fetchSpecialCatalog,
  type SpecialCatalogResponse,
} from '../../domain/specialMcqsApi'
import {
  buildSpecialPracticeTarget,
  evaluateTurnstileGate,
  getDefaultExpandedAreaIds,
  mapSpecialCatalogError,
  summarizeAreaStats,
  toggleExpandedAreaId,
} from './specialDecksHelpers'

interface TurnstileRenderOptions {
  sitekey: string
  callback?: (token: string) => void
  'expired-callback'?: () => void
  'error-callback'?: () => void
  theme?: 'light' | 'dark' | 'auto'
}

interface TurnstileGlobal {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string
  remove?: (widgetId: string) => void
}

type WindowWithTurnstile = Window & {
  turnstile?: TurnstileGlobal
}

const rawTurnstileSiteKey = import.meta.env?.VITE_TURNSTILE_SITE_KEY
const TURNSTILE_SITE_KEY =
  typeof rawTurnstileSiteKey === 'string' ? rawTurnstileSiteKey.trim() : ''
const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

let turnstileScriptPromise: Promise<TurnstileGlobal> | null = null

function ensureTurnstileScript(): Promise<TurnstileGlobal> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('turnstile_no_dom'))
  }
  const win = window as WindowWithTurnstile
  if (win.turnstile) {
    return Promise.resolve(win.turnstile)
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise
  }

  turnstileScriptPromise = new Promise<TurnstileGlobal>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`,
    )
    if (existing) {
      existing.addEventListener(
        'load',
        () => {
          if (win.turnstile) {
            resolve(win.turnstile)
          } else {
            turnstileScriptPromise = null
            reject(new Error('turnstile_unavailable'))
          }
        },
        { once: true },
      )
      existing.addEventListener(
        'error',
        () => {
          turnstileScriptPromise = null
          reject(new Error('turnstile_script_failed'))
        },
        { once: true },
      )
      return
    }

    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_URL
    script.async = true
    script.defer = true
    script.dataset.specialTurnstile = '1'
    script.onload = () => {
      if (win.turnstile) {
        resolve(win.turnstile)
      } else {
        turnstileScriptPromise = null
        script.remove()
        reject(new Error('turnstile_unavailable'))
      }
    }
    script.onerror = () => {
      turnstileScriptPromise = null
      script.remove()
      reject(new Error('turnstile_script_failed'))
    }
    document.head.appendChild(script)
  })

  return turnstileScriptPromise
}

function downloadErrorMessage(e: unknown): { message: string; auth: boolean } {
  const raw = e instanceof Error ? e.message : 'Error al descargar el bloque'
  if (raw.includes('401')) {
    return {
      message: 'Tu sesión expiró. Inicia sesión de nuevo para descargar los mazos.',
      auth: true,
    }
  }
  if (raw.includes('429')) {
    return {
      message: 'Demasiadas solicitudes. Espera un minuto y vuelve a intentar.',
      auth: false,
    }
  }
  if (raw.includes('404')) {
    return {
      message:
        'No se encontró el bloque. Cierra y vuelve a abrir Mazos para actualizar la lista.',
      auth: false,
    }
  }
  return { message: raw, auth: false }
}

export interface SpecialPracticeTarget {
  subAreaId: number
  subArea: string
  area: string
  turnstileToken?: string
  reviewTodayOnly?: boolean
}

interface DecksModalProps {
  isOpen: boolean
  onClose: () => void
  /** Se llama tras una descarga para refrescar conteos del dashboard. */
  onDownloaded?: () => void
  /** Vincula la sesión de Google (la API exige cookie de servidor). */
  onLogin?: () => void
  /** Inicia un repaso con las tarjetas descargadas de un mazo. */
  onStudyDeck?: (cardIds: string[]) => void
  /** Abre la práctica 1-a-1 protegida de una subárea de Casos Especiales. */
  onPracticeSpecialSubarea?: (target: SpecialPracticeTarget) => void
  /** Incrementar para recargar el catálogo especial al regresar del modal de práctica. */
  specialRefreshKey?: number
}

export const DecksModal: React.FC<DecksModalProps> = ({
  isOpen,
  onClose,
  onDownloaded,
  onLogin,
  onStudyDeck,
  onPracticeSpecialSubarea,
  specialRefreshKey = 0,
}) => {
  const [activeTab, setActiveTab] = useState<'classic' | 'special'>('classic')

  // Mazos Clásicos (offline-first en IndexedDB)
  const [decks, setDecks] = useState<DeckSummary[]>([])
  const [manifests, setManifests] = useState<Record<string, DeckManifest>>({})
  const [state, setState] = useState<DeckState>({ blocks: {}, nextDayIndex: 0 })
  const [newPerDay, setNewPerDay] = useState(20)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [needsAuth, setNeedsAuth] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  // Casos Especiales (100% efímero en memoria; jamás persiste en IndexedDB/localStorage)
  const [specialCatalog, setSpecialCatalog] = useState<SpecialCatalogResponse | null>(null)
  const [expandedAreaIds, setExpandedAreaIds] = useState<Set<number>>(() => new Set([1]))
  const [specialLoading, setSpecialLoading] = useState(false)
  const [specialError, setSpecialError] = useState<string | null>(null)
  const [specialErrorCode, setSpecialErrorCode] = useState<string | null>(null)
  const [specialNeedsAuth, setSpecialNeedsAuth] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>(undefined)
  const [turnstileLoadError, setTurnstileLoadError] = useState<string | null>(null)
  const [specialRetryNonce, setSpecialRetryNonce] = useState(0)
  const [turnstileRetryNonce, setTurnstileRetryNonce] = useState(0)

  const onDownloadedRef = useRef(onDownloaded)
  const hasInitializedExpandedRef = useRef(false)
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    onDownloadedRef.current = onDownloaded
  }, [onDownloaded])

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false

    async function load() {
      setError(null)
      setMessage(null)
      setNeedsAuth(false)
      try {
        const index = await fetchIndex()
        if (cancelled) return
        setDecks(index.decks)
        setNewPerDay(index.new_per_day ?? 20)

        const loaded = await Promise.all(
          index.decks.map((d) => fetchManifest(d.id).catch(() => null)),
        )
        if (cancelled) return
        const byId: Record<string, DeckManifest> = {}
        for (const m of loaded) {
          if (m) byId[m.id] = m
        }
        setManifests(byId)

        // Poda tarjetas de bloques/mazos que ya no existen en el catálogo.
        // Un manifest fallido (null) se conserva para no borrar por error.
        const validBlocks: Record<string, Set<string> | null> = {}
        for (const deck of index.decks) {
          const manifest = byId[deck.id]
          validBlocks[deck.id] = manifest
            ? new Set(manifest.blocks.map((block) => block.file))
            : null
        }
        const current = await getDecksState()
        const pruned = pruneDeckState(current, validBlocks)
        if (pruned.removedCardIds.length > 0) {
          await db.flashcards.bulkDelete(pruned.removedCardIds)
          await saveDecksState(pruned.state)
          onDownloadedRef.current?.()
        }
        setState(pruned.state)
      } catch (e) {
        if (!cancelled) {
          const msg =
            e instanceof Error ? e.message : 'No se pudieron cargar los mazos'
          if (msg.includes('401')) {
            setNeedsAuth(true)
            setError('Inicia sesión para descargar los mazos.')
          } else {
            setError(msg)
          }
        }
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || activeTab !== 'special') return
    let cancelled = false

    async function loadSpecial() {
      setSpecialLoading(true)
      setSpecialError(null)
      setSpecialErrorCode(null)
      setSpecialNeedsAuth(false)
      setTurnstileToken(undefined)
      setTurnstileLoadError(null)
      try {
        const catalog = await fetchSpecialCatalog()
        if (cancelled) return
        setSpecialCatalog(catalog)
        if (!hasInitializedExpandedRef.current && catalog.areas.length > 0) {
          hasInitializedExpandedRef.current = true
          setExpandedAreaIds(getDefaultExpandedAreaIds(catalog.areas))
        }
      } catch (e) {
        if (cancelled) return
        const mapped = mapSpecialCatalogError(e)
        setSpecialError(mapped.message)
        setSpecialErrorCode(mapped.code)
        setSpecialNeedsAuth(mapped.needsAuth)
        if (mapped.clearCatalog) {
          setSpecialCatalog(null)
        }
      } finally {
        if (!cancelled) {
          setSpecialLoading(false)
        }
      }
    }

    void loadSpecial()
    return () => {
      cancelled = true
    }
  }, [isOpen, activeTab, specialRefreshKey, specialRetryNonce])

  const turnstileGate = evaluateTurnstileGate(
    specialCatalog,
    TURNSTILE_SITE_KEY,
    turnstileToken,
  )
  const shouldMountTurnstile = Boolean(
    isOpen && activeTab === 'special' && !specialLoading && turnstileGate.showWidget,
  )

  useEffect(() => {
    if (!shouldMountTurnstile) return
    const container = turnstileContainerRef.current
    if (!container) return

    let cancelled = false
    let widgetId: string | null = null
    let turnstileApi: TurnstileGlobal | null = null

    async function mountTurnstile() {
      setTurnstileLoadError(null)
      try {
        const api = await ensureTurnstileScript()
        if (cancelled || !container) return
        turnstileApi = api
        container.innerHTML = ''
        widgetId = api.render(container, {
          sitekey: TURNSTILE_SITE_KEY,
          theme: 'auto',
          callback: (token: string) => {
            if (!cancelled) {
              setTurnstileToken(token)
              setTurnstileLoadError(null)
            }
          },
          'expired-callback': () => {
            if (!cancelled) {
              setTurnstileToken(undefined)
            }
          },
          'error-callback': () => {
            if (!cancelled) {
              setTurnstileToken(undefined)
              setTurnstileLoadError('No se pudo validar la verificación anti-bot. Reintenta.')
            }
          },
        })
      } catch {
        if (!cancelled) {
          setTurnstileLoadError(
            'No se pudo cargar la verificación anti-bot de Cloudflare. Revisa tu conexión e intenta de nuevo.',
          )
        }
      }
    }

    void mountTurnstile()

    return () => {
      cancelled = true
      if (widgetId && turnstileApi?.remove) {
        try {
          turnstileApi.remove(widgetId)
        } catch {
          // Widget ya desmontado
        }
      }
      container.innerHTML = ''
    }
  }, [shouldMountTurnstile, specialRefreshKey, turnstileRetryNonce])

  async function handleUpdateDeck(
    deckId: string,
    title: string,
    blocks: DeckBlockMeta[],
  ) {
    setBusy(`deck:${deckId}`)
    setError(null)
    setNeedsAuth(false)
    setMessage(null)
    try {
      for (const block of blocks) {
        await downloadBlock(deckId, block.file, newPerDay, undefined, block.hash)
      }
      setState(await getDecksState())
      setMessage(`${title}: ${blocks.length} bloque(s) actualizado(s)`)
      onDownloaded?.()
    } catch (e) {
      const info = downloadErrorMessage(e)
      setError(info.message)
      setNeedsAuth(info.auth)
    } finally {
      setBusy(null)
    }
  }

  async function handleDownload(deckId: string, file: string, hash: string) {
    const key = `${deckId}/${file}`
    const label = file.replace(/^clinica-/, '').replace(/\.json$/, '')
    setBusy(key)
    setError(null)
    setNeedsAuth(false)
    setMessage(null)
    try {
      const result = await downloadBlock(deckId, file, newPerDay, undefined, hash)
      setState(await getDecksState())
      setMessage(
        `${deckId} bloque ${label}: ${result.added} nuevas, ${result.removed} retiradas`,
      )
      onDownloaded?.()
    } catch (e) {
      const info = downloadErrorMessage(e)
      setError(info.message)
      setNeedsAuth(info.auth)
    } finally {
      setBusy(null)
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3 sm:p-4">
      <div className="clinical-home flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-[22px] border border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] text-[var(--ch-text-primary)] shadow-[var(--ch-shadow-modal)]">
        <header className="flex shrink-0 items-center justify-between border-b border-[var(--ch-border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--ch-accent)]" />
            <h2 className="m-0 text-base font-bold">Mazos de estudio</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] text-[var(--ch-text-muted)] transition hover:border-[var(--ch-accent)] hover:text-[var(--ch-text-primary)]"
            aria-label="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="shrink-0 border-b border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/55 px-5 py-2.5">
          <div
            role="tablist"
            aria-label="Categorías de mazos"
            className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'classic'}
              data-testid="decks-tab-classic"
              onClick={() => setActiveTab('classic')}
              className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'classic'
                  ? 'bg-[var(--ch-bg-elevated)] text-[var(--ch-text-primary)] shadow-xs ring-1 ring-[var(--ch-border-strong)]'
                  : 'text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5 shrink-0" />
              <span>Mazos Clásicos</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'special'}
              data-testid="decks-tab-special"
              onClick={() => setActiveTab('special')}
              className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'special'
                  ? 'bg-[var(--ch-bg-elevated)] text-[var(--ch-accent)] shadow-xs ring-1 ring-[var(--ch-border-strong)]'
                  : 'text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>Casos Especiales</span>
            </button>
          </div>
        </div>

        {activeTab === 'classic' ? (
          <>
            {(error || message || (needsAuth && onLogin)) && (
              <div
                className="shrink-0 space-y-2 border-b border-[var(--ch-border-subtle)] px-5 py-3"
                aria-live="polite"
              >
                {error && (
                  <p className="m-0 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-700">
                    {error}
                  </p>
                )}
                {message && (
                  <p className="m-0 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-700">
                    {message}
                  </p>
                )}
                {needsAuth && onLogin && (
                  <button
                    type="button"
                    onClick={onLogin}
                    className="w-full rounded-lg bg-[var(--ch-accent-solid)] px-3 py-2 text-xs font-semibold text-white"
                  >
                    Iniciar sesión con Google
                  </button>
                )}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <p className="mt-0 text-xs text-[var(--ch-text-secondary)]">
                Descarga los bloques que quieras estudiar. Cada bloque se reparte a{' '}
                {newPerDay} tarjetas nuevas por día.
              </p>

              {decks.length === 0 && !error && (
                <p className="text-xs text-[var(--ch-text-secondary)]">
                  No hay mazos publicados todavía.
                </p>
              )}

              {decks.map((deck) => {
                const manifest = manifests[deck.id]
                const cardIds = deckCardIds(state, deck.id)
                const outdated = (manifest?.blocks ?? []).filter((block) => {
                  const saved = state.blocks[`${deck.id}/${block.file}`]
                  return saved && saved.hash !== block.hash
                })
                const deckBusy = busy === `deck:${deck.id}`
                return (
                  <section
                    key={deck.id}
                    className="mt-3 rounded-xl border border-[var(--ch-border-subtle)] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="m-0 text-sm font-bold">{deck.title}</h3>
                      <span className="font-mono text-xs text-[var(--ch-text-secondary)]">
                        {deck.cards} tarjetas
                      </span>
                    </div>

                    {cardIds.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {onStudyDeck && (
                          <button
                            type="button"
                            onClick={() => onStudyDeck(cardIds)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ch-accent-solid)] px-2.5 py-1.5 text-xs font-semibold text-white"
                          >
                            <BookOpen className="h-3 w-3" />
                            Estudiar este mazo ({cardIds.length})
                          </button>
                        )}
                        {outdated.length > 0 && (
                          <button
                            type="button"
                            disabled={deckBusy}
                            onClick={() =>
                              void handleUpdateDeck(deck.id, deck.title, outdated)
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ch-border-subtle)] px-2.5 py-1.5 text-xs font-semibold hover:bg-[var(--ch-bg-secondary)] disabled:opacity-60"
                          >
                            {deckBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            {deckBusy
                              ? 'Actualizando…'
                              : `Actualizar mazo (${outdated.length})`}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="mt-2 flex flex-wrap gap-2">
                      {(manifest?.blocks ?? []).map((block) => {
                        const key = `${deck.id}/${block.file}`
                        const label = block.file
                          .replace(/^clinica-/, '')
                          .replace(/\.json$/, '')
                        const saved = state.blocks[key]
                        const upToDate = saved?.hash === block.hash
                        const isBusy = busy === key
                        return (
                          <button
                            key={block.file}
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDownload(deck.id, block.file, block.hash)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ch-border-subtle)] px-2.5 py-1.5 text-xs font-semibold hover:bg-[var(--ch-bg-secondary)] disabled:opacity-60"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : upToDate ? (
                              <RefreshCw className="h-3 w-3" />
                            ) : (
                              <Download className="h-3 w-3" />
                            )}
                            {isBusy
                              ? 'Descargando…'
                              : upToDate
                                ? `Bloque ${label} al día`
                                : saved
                                  ? `Actualizar bloque ${label}`
                                  : `Bajar bloque ${label} (${block.count})`}
                          </button>
                        )
                      })}
                      {!manifest && (
                        <span className="text-xs text-[var(--ch-text-secondary)]">
                          Cargando bloques…
                        </span>
                      )}
                    </div>
                  </section>
                )
              })}
            </div>
          </>
        ) : (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4" aria-live="polite">
            {/* Banner superior con cuota diaria y fecha de Chile */}
            <div className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/65 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="m-0 text-xs text-[var(--ch-text-secondary)]">
                  Práctica clínica EUNACOM 1 a 1 en línea. Sin descarga local.
                </p>
                <button
                  type="button"
                  disabled={specialLoading}
                  onClick={() => setSpecialRetryNonce((n) => n + 1)}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ch-text-secondary)] transition hover:border-[var(--ch-accent)] hover:text-[var(--ch-text-primary)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${specialLoading ? 'animate-spin' : ''}`} />
                  <span>Actualizar</span>
                </button>
              </div>

              {specialCatalog && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <span
                    data-testid="special-quota-chip"
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-xs font-semibold ${
                      specialCatalog.quota.remainingToday === 0
                        ? 'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                        : 'border-[var(--ch-border-strong)] bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]'
                    }`}
                  >
                    {specialCatalog.quota.remainingToday} / {specialCatalog.quota.limit} casos
                    nuevos hoy
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ch-text-muted)]">
                    Fecha Chile: {specialCatalog.quota.dayKey}
                  </span>
                </div>
              )}

              {specialCatalog && specialCatalog.quota.remainingToday === 0 && (
                <p className="mt-2 mb-0 text-xs font-medium text-amber-700 dark:text-amber-300">
                  Alcanzaste tu cuota de casos nuevos hoy. Puedes pulsar Practicar en cualquier
                  subárea para repasar los casos ya abiertos hoy.
                </p>
              )}
            </div>

            {/* Estados de autenticación, acceso denegado (403), rate limit (429) o error */}
            {specialNeedsAuth ? (
              <div
                data-testid="special-auth-banner"
                className="space-y-2.5 rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-secondary)] p-4"
              >
                <p className="m-0 text-xs font-medium text-[var(--ch-text-primary)]">
                  {specialError ??
                    'Inicia sesión con tu cuenta autorizada para acceder a los Casos Especiales.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  {onLogin && (
                    <button
                      type="button"
                      onClick={onLogin}
                      className="inline-flex min-h-[38px] items-center justify-center rounded-lg bg-[var(--ch-accent-solid)] px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-95"
                    >
                      Iniciar sesión con Google
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSpecialRetryNonce((n) => n + 1)}
                    className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--ch-text-secondary)] transition hover:border-[var(--ch-accent)] hover:text-[var(--ch-text-primary)]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Reintentar</span>
                  </button>
                </div>
              </div>
            ) : specialErrorCode === 'special_access_denied' ? (
              <div
                data-testid="special-access-denied-banner"
                className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-200"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="space-y-2">
                  <p className="m-0 font-semibold">{specialError}</p>
                  <p className="m-0 opacity-90">
                    El acceso a los Casos Especiales EUNACOM está habilitado solo para cuentas
                    autorizadas.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSpecialRetryNonce((n) => n + 1)}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-[var(--ch-bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--ch-text-primary)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>Reintentar</span>
                  </button>
                </div>
              </div>
            ) : (
              specialError && (
                <div
                  data-testid="special-error-banner"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-400/50 bg-red-500/10 p-3.5 text-xs text-red-700 dark:text-red-300"
                >
                  <p className="m-0">{specialError}</p>
                  <button
                    type="button"
                    onClick={() => setSpecialRetryNonce((n) => n + 1)}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-red-400/40 bg-[var(--ch-bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--ch-text-primary)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>Reintentar</span>
                  </button>
                </div>
              )
            )}

            {/* Verificación Turnstile (solo cuando turnstileRequired && !hasTurnstilePass && siteKey) */}
            {shouldMountTurnstile && (
              <div className="space-y-2 rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)]/55 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ch-text-primary)]">
                    {turnstileToken
                      ? 'Verificación completada'
                      : 'Completa la verificación anti-bot para habilitar Practicar'}
                  </span>
                  {turnstileToken && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Lista
                    </span>
                  )}
                </div>
                <div
                  ref={turnstileContainerRef}
                  data-testid="special-turnstile-widget"
                  className="min-h-[65px]"
                />
                {turnstileLoadError && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-red-700 dark:text-red-300">
                    <span>{turnstileLoadError}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTurnstileToken(undefined)
                        setTurnstileRetryNonce((n) => n + 1)
                      }}
                      className="rounded-lg border border-red-400/40 bg-[var(--ch-bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ch-text-primary)]"
                    >
                      Reintentar widget
                    </button>
                  </div>
                )}
              </div>
            )}

            {!specialLoading && turnstileGate.missingSiteKey && (
              <p className="m-0 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                El servidor exige verificación anti-bot Turnstile, pero falta configurar{' '}
                <code>VITE_TURNSTILE_SITE_KEY</code> en la compilación del cliente.
              </p>
            )}

            {/* Estado de carga inicial */}
            {specialLoading && !specialCatalog && (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--ch-text-secondary)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--ch-accent)]" />
                <span>Cargando áreas y subáreas especiales…</span>
              </div>
            )}

            {/* Acordeón 7 áreas × 23 subáreas */}
            {specialCatalog && specialCatalog.areas.length === 0 && !specialLoading && (
              <p className="m-0 py-4 text-center text-xs text-[var(--ch-text-secondary)]">
                No hay casos especiales publicados todavía.
              </p>
            )}

            {specialCatalog && specialCatalog.areas.length > 0 && (
              <div className="space-y-2.5">
                {specialCatalog.areas.map((areaGroup) => {
                  const isExpanded = expandedAreaIds.has(areaGroup.areaId)
                  const summary = summarizeAreaStats(areaGroup)
                  return (
                    <section
                      key={areaGroup.areaId}
                      data-testid={`special-area-${areaGroup.areaId}`}
                      className="overflow-hidden rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)]"
                    >
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedAreaIds((prev) =>
                            toggleExpandedAreaId(prev, areaGroup.areaId),
                          )
                        }
                        className="flex min-h-[48px] w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition hover:bg-[var(--ch-bg-secondary)]/70"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <ChevronDown
                            className={`h-4 w-4 shrink-0 text-[var(--ch-text-muted)] transition-transform ${
                              isExpanded ? 'rotate-180' : ''
                            }`}
                          />
                          <div className="min-w-0">
                            <h3 className="m-0 truncate text-sm font-bold text-[var(--ch-text-primary)]">
                              {areaGroup.area}
                            </h3>
                            <span className="text-[11px] text-[var(--ch-text-muted)]">
                              {areaGroup.subareas.length}{' '}
                              {areaGroup.subareas.length === 1 ? 'subárea' : 'subáreas'}
                            </span>
                          </div>
                        </div>

                        <div className="shrink-0 text-right">
                          <span className="inline-flex items-center rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2.5 py-0.5 font-mono text-xs font-semibold text-[var(--ch-text-secondary)]">
                            {summary.answered} / {summary.total}
                          </span>
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="divide-y divide-[var(--ch-border-subtle)] border-t border-[var(--ch-border-subtle)]">
                          {areaGroup.subareas.map((sub) => {
                            const subPct =
                              sub.total > 0
                                ? Math.min(100, Math.round((sub.answered / sub.total) * 100))
                                : 0
                            return (
                              <div
                                key={sub.subAreaId}
                                data-testid={`special-subarea-${sub.subAreaId}`}
                                className="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-semibold text-[var(--ch-text-primary)]">
                                    {sub.subArea}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--ch-text-secondary)]">
                                    <span className="font-mono">
                                      {sub.answered} / {sub.total} respondidos
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono">{sub.correct} aciertos</span>
                                  </div>
                                  <div
                                    className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ch-bg-secondary)]"
                                    aria-hidden="true"
                                  >
                                    <div
                                      className="h-full rounded-full bg-[var(--ch-accent-solid)] transition-all"
                                      style={{ width: `${subPct}%` }}
                                    />
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  disabled={turnstileGate.disabledPractice}
                                  onClick={() =>
                                    onPracticeSpecialSubarea?.(
                                      buildSpecialPracticeTarget({
                                        area: areaGroup,
                                        subarea: sub,
                                        quota: specialCatalog.quota,
                                        turnstileToken,
                                      }),
                                    )
                                  }
                                  className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--ch-accent-solid)] px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <Play className="h-3.5 w-3.5" />
                                  <span>Practicar</span>
                                </button>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </section>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
