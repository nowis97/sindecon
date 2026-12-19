import React, { useState, useMemo, useEffect, useRef } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  Folder,
  FolderOpen,
  FileText,
  Search,
  MoreVertical,
  Trash2,
  FolderInput,
  Download,
  Pencil,
  Printer,
  Tag,
  CheckSquare,
  Square,
  AlertTriangle,
  OctagonAlert,
  CheckCircle2,
  Plus,
  ArrowLeft,
  ArrowUpDown,
  Sparkles,
  FileUp,
  Star,
  X,
  Check,
  FileDown,
  ChevronDown,
  ArrowUpRight,
  Brain,
  Camera,
  ChevronRight,
  FolderPlus,
  Layers,
} from 'lucide-react'
import { db, type NodeRow, type ArticleRow } from '../../db/db'
import { saveArticle } from '../../db/articles'
import {
  childrenOf,
  canMove,
  pathTo,
  sortNodesBy,
  type SortCriteria,
} from '../../domain/tree'
import { useConceptSearch, type SearchNavigationTarget } from '../../hooks/useSearch'
import { ConceptSearchResults } from '../search/ConceptSearchResults'
import { ClinicalBackTrail } from '../common/ClinicalBackTrail'
import {
  CLINICAL_MARK_META,
  computeFolderSearchAllowedNodeIds,
  mergeClinicalMarks,
  readAllClinicalMarks,
  saveAllClinicalMarks,
  type ClinicalMark,
} from '../../utils/clinicalMarks'
import { downloadMarkdownFile } from '../../utils/exportMarkdown'
import type { Theme } from '../../hooks/useTheme'
import type { AppMode } from '../../hooks/useAppMode'
import type { SyncProgress, SyncState } from '../../pwa/syncEngine'

export type { ClinicalMark }
import {
  ClinicalBottomDock,
  DOCK_BTN_ACTIVE,
  DOCK_BTN_BASE,
  DOCK_BTN_IDLE,
} from '../common/ClinicalBottomDock'
import { ClinicalStationHeader } from '../common/ClinicalStationHeader'


export interface FolderExplorerViewProps {
  folderNode: NodeRow
  nodes: NodeRow[]
  initialFilterText?: string
  onSelectNode: (id: string) => void
  onSelectSearchHit?: (nodeId: string, target?: SearchNavigationTarget) => void
  onCreateArticle: (folderId: string) => void
  onCreateSubfolder: (folderId: string) => void
  onSmartImport?: (folderId: string) => void
  onBulkImport?: (folderId: string) => void
  onBulkExportPdf?: (folderId: string, selectedIds?: string[]) => void
  onGenerateFolderDeck?: (folderId: string, selectedIds?: string[]) => void
  onUploadPdf?: (folderId: string) => void
  onSortFolderAlphabetically?: (folderId: string) => void
  onToggleFavorite?: (nodeId: string) => void
  onRenameNode?: (nodeId: string) => void
  favoriteIds?: string[]
  onMoveNodeDirect?: (nodeId: string, targetFolderId: string | null) => void
  onDeleteNode?: (nodeId: string) => void
  onEditArticle?: (nodeId: string) => void
  onPrintArticle?: (nodeId: string) => void
  onGoBack?: () => void
  onGoHome?: () => void
  onOpenQuickCapture?: () => void
  onOpenCommandPalette?: (initial?: { query?: string; specialtyId?: string }) => void
  templates?: Array<{ node: NodeRow; body: string }>
  onCreateFromTemplate?: (templateTitle: string, parentId: string | null) => void
  onOpenStudy?: (folderArticleIds?: string[]) => void
  dueFlashcardsCount?: number
  appMode?: AppMode
  onChangeAppMode?: (mode: AppMode) => void
  onOpenPharmaCheck?: () => void
  userName?: string
  theme?: Theme
  onToggleTheme?: () => void
  onOpenSecuritySettings?: () => void
  onLockTerminal?: () => void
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
  onInstallPwa?: () => void
  canInstallPwa?: boolean
}

function formatClinicalDate(timestamp: number): string {
  if (!timestamp) return '—'
  try {
    return new Intl.DateTimeFormat('es-CL', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(timestamp))
  } catch {
    return new Date(timestamp).toLocaleDateString()
  }
}


export function FolderExplorerView({
  folderNode,
  nodes,
  initialFilterText,
  onSelectNode,
  onSelectSearchHit,
  onCreateArticle,
  onCreateSubfolder,
  onSmartImport,
  onBulkImport,
  onBulkExportPdf,
  onGenerateFolderDeck,
  onUploadPdf,
  onSortFolderAlphabetically,
  onToggleFavorite,
  onRenameNode,
  favoriteIds = [],
  onMoveNodeDirect,
  onDeleteNode,
  onEditArticle,
  onPrintArticle,
  onGoBack,
  onGoHome,
  onOpenQuickCapture,
  onOpenCommandPalette,
  templates = [],
  onCreateFromTemplate,
  onOpenStudy,
  dueFlashcardsCount = 0,
  appMode,
  onChangeAppMode,
  onOpenPharmaCheck,
  userName = 'Médico de Guardia',
  theme = 'light',
  onToggleTheme,
  onOpenSecuritySettings,
  onLockTerminal,
  isGoogleConnected = false,
  isGoogleSessionExpired = false,
  googleHasPendingChanges = false,
  googleSyncState = 'idle',
  googleSyncProgress = null,
  googleLastSyncedAt = null,
  onOpenGoogleDriveSync,
  onOpenCalendar,
  calendarEnabled = false,
  calendarOnline = true,
  calendarPendingCount = 0,
  calendarSessionExpired = false,
  calendarNeedsConsent = false,
  onInstallPwa,
  canInstallPwa = false,
}: FolderExplorerViewProps) {
  const [filterText, setFilterText] = useState(initialFilterText ?? '')
  const [searchScope, setSearchScope] = useState<'folder' | 'all'>('folder')
  const [sortMode, setSortMode] = useState<SortCriteria>('manual')
  const [markFilter, setMarkFilter] = useState<'all' | ClinicalMark>('all')
  const [showTemplatePicker, setShowTemplatePicker] = useState(false)
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null)
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null)

  // Context Menu (`⋮`), Inline Tag Editor (`Etiqueta`), Inline Move Picker (`Mover a`), & Multi-select (`Seleccionar`)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [editingTagNodeId, setEditingTagNodeId] = useState<string | null>(null)
  const [tagDraft, setTagDraft] = useState('')
  const [movingNodeId, setMovingNodeId] = useState<string | null>(null)
  const [isSelectionMode, setIsSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [isBatchMoveOpen, setIsBatchMoveOpen] = useState(false)
  const [isOrbDrawerOpen, setIsOrbDrawerOpen] = useState(false)
  const [isFolderSwitcherOpen, setIsFolderSwitcherOpen] = useState(false)
  const [switcherFolderId, setSwitcherFolderId] = useState<string>(folderNode.id)
  const [switcherSearch, setSwitcherSearch] = useState('')
  const [clinicalMarks, setClinicalMarks] = useState<Record<string, ClinicalMark>>(() =>
    readAllClinicalMarks(),
  )

  // Hydrate from IndexedDB db.meta if present (e.g. after .zip restore or Google Drive sync)
  const metaClinicalMarks = useLiveQuery(
    () => db.meta.get('clinical_marks'),
    [],
    undefined,
  )

  const effectiveClinicalMarks = useMemo(
    () => mergeClinicalMarks(metaClinicalMarks?.value, clinicalMarks),
    [metaClinicalMarks, clinicalMarks],
  )

  const menuContainerRef = useRef<HTMLDivElement | null>(null)

  // Live query for all articles in IndexedDB to get their tags and body_md
  const articleRows = useLiveQuery(() => db.articles.toArray(), [], [] as ArticleRow[])

  const articleMap = useMemo(() => {
    const map = new Map<string, ArticleRow>()
    for (const row of articleRows ?? []) {
      map.set(row.node_id, row)
    }
    return map
  }, [articleRows])

  // Close open row menu on outside click or Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenuId(null)
        setEditingTagNodeId(null)
        setMovingNodeId(null)
        setIsOrbDrawerOpen(false)
        setIsFolderSwitcherOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // All specialty folders for the 2-column Breadcrumb Popover (Opción 1)
  const allSpecialtyFolders = useMemo(() => {
    return nodes.filter(
      (n) => n.kind === 'folder' && n.deleted_at === null && n.system !== 'templates',
    )
  }, [nodes])

  const filteredSwitcherFolders = useMemo(() => {
    const q = switcherSearch.trim().toLowerCase()
    if (!q) return allSpecialtyFolders
    return allSpecialtyFolders.filter((f) => f.title.toLowerCase().includes(q))
  }, [allSpecialtyFolders, switcherSearch])

  const activeSwitcherFolder = useMemo(() => {
    return (
      allSpecialtyFolders.find((f) => f.id === switcherFolderId) ?? folderNode
    )
  }, [allSpecialtyFolders, switcherFolderId, folderNode])

  const switcherFolderArticles = useMemo(() => {
    const q = switcherSearch.trim().toLowerCase()
    if (q) {
      return nodes
        .filter(
          (n) =>
            n.kind === 'article' &&
            n.deleted_at === null &&
            n.title.toLowerCase().includes(q),
        )
        .slice(0, 20)
    }
    return childrenOf(nodes, activeSwitcherFolder.id).filter(
      (n) => n.kind === 'article',
    )
  }, [nodes, activeSwitcherFolder.id, switcherSearch])

  const children = useMemo(() => childrenOf(nodes, folderNode.id), [nodes, folderNode.id])

  const subfolders = useMemo(() => {
    const list = children.filter((c) => c.kind === 'folder')
    return sortNodesBy(list, sortMode)
  }, [children, sortMode])

  const allArticles = useMemo(() => {
    const list = children.filter((c) => c.kind === 'article')
    return sortNodesBy(list, sortMode)
  }, [children, sortMode])

  const folderArticleIdList = useMemo(
    () => allArticles.map((a) => a.id),
    [allArticles],
  )

  const folderSm2Stats = useLiveQuery(
    async () => {
      if (folderArticleIdList.length === 0) return { total: 0, due: 0 }
      const cards = await db.flashcards.where('node_id').anyOf(folderArticleIdList).toArray()
      const now = Date.now()
      const due = cards.filter((c) => c.due_date <= now).length
      return { total: cards.length, due }
    },
    [folderArticleIdList],
    { total: 0, due: 0 },
  )

  const filteredSubfolders = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    if (!q) return subfolders
    return subfolders.filter((f) => f.title.toLowerCase().includes(q))
  }, [subfolders, filterText])

  const filteredArticles = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    return allArticles.filter((art) => {
      const mark = effectiveClinicalMarks[art.id]
      if (markFilter !== 'all' && mark !== markFilter) return false
      if (!q) return true
      const row = articleMap.get(art.id)
      const tagsMatch = row?.tags?.some((t) => t.toLowerCase().includes(q.replace(/^#/, '')))
      const titleMatch = art.title.toLowerCase().includes(q)
      return Boolean(titleMatch || tagsMatch)
    })
  }, [allArticles, filterText, markFilter, effectiveClinicalMarks, articleMap])

  const effectiveAllowedNodeIds = useMemo(
    () =>
      computeFolderSearchAllowedNodeIds({
        nodes,
        folderId: folderNode.id,
        searchScope,
        markFilter,
        clinicalMarks: effectiveClinicalMarks,
      }),
    [nodes, folderNode.id, searchScope, markFilter, effectiveClinicalMarks],
  )

  const conceptSearch = useConceptSearch({
    query: filterText,
    allowedNodeIds: effectiveAllowedNodeIds,
    limit: 25,
  })

  // Available target folders for "Mover a"
  const availableTargetFolders = useMemo(() => {
    return nodes.filter(
      (n) =>
        n.kind === 'folder' &&
        n.deleted_at === null &&
        n.system !== 'templates' &&
        n.id !== folderNode.id,
    )
  }, [nodes, folderNode.id])

  const countSubfolderItems = (subfolderId: string) => {
    const subChildren = childrenOf(nodes, subfolderId)
    const foldersCount = subChildren.filter((c) => c.kind === 'folder').length
    const articlesCount = subChildren.filter((c) => c.kind === 'article').length
    return { foldersCount, articlesCount, total: subChildren.length }
  }

  // Mark counts inside this folder
  const markCounts = useMemo(() => {
    let warning = 0
    let critical = 0
    let verified = 0
    for (const art of allArticles) {
      const m = effectiveClinicalMarks[art.id]
      if (m === 'warning') warning++
      else if (m === 'critical') critical++
      else if (m === 'verified') verified++
    }
    return { warning, critical, verified }
  }, [allArticles, effectiveClinicalMarks])

  const folderTags = useMemo(() => {
    const tagCounts = new Map<string, number>()
    for (const art of allArticles) {
      const tags = articleMap.get(art.id)?.tags ?? []
      for (const rawTag of tags) {
        const clean = rawTag.trim()
        if (!clean) continue
        tagCounts.set(clean, (tagCounts.get(clean) ?? 0) + 1)
      }
    }
    return [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
  }, [allArticles, articleMap])

  const handleSetClinicalMark = (nodeId: string, mark: ClinicalMark | null) => {
    setClinicalMarks((prev) => {
      const next = { ...effectiveClinicalMarks, ...prev }
      if (!mark || next[nodeId] === mark) {
        delete next[nodeId]
      } else {
        next[nodeId] = mark
      }
      saveAllClinicalMarks(next)
      return next
    })
    setOpenMenuId(null)
  }

  const handleBatchSetClinicalMark = (mark: ClinicalMark | null) => {
    if (selectedIds.length === 0) return
    setClinicalMarks((prev) => {
      const next = { ...effectiveClinicalMarks, ...prev }
      for (const id of selectedIds) {
        if (!mark) delete next[id]
        else next[id] = mark
      }
      saveAllClinicalMarks(next)
      return next
    })
  }

  const handleOpenTagEditor = (nodeId: string) => {
    const existing = articleMap.get(nodeId)?.tags ?? []
    setTagDraft(existing.join(', '))
    setEditingTagNodeId(nodeId)
    setOpenMenuId(null)
  }

  const handleSaveTags = async (nodeId: string) => {
    const existingRow = articleMap.get(nodeId)
    const bodyMd = existingRow?.body_md ?? ''
    const parsedTags = Array.from(
      new Set(
        tagDraft
          .split(/[,;\s]+/)
          .map((t) => t.replace(/^#+/, '').trim())
          .filter(Boolean),
      ),
    )
    await saveArticle(nodeId, bodyMd, parsedTags)
    setEditingTagNodeId(null)
  }

  const handleRemoveSingleTag = async (nodeId: string, tagToRemove: string) => {
    const existingRow = articleMap.get(nodeId)
    if (!existingRow) return
    const updatedTags = (existingRow.tags ?? []).filter((t) => t !== tagToRemove)
    await saveArticle(nodeId, existingRow.body_md ?? '', updatedTags)
  }

  const handleToggleSelectRow = (nodeId: string) => {
    setSelectedIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId],
    )
  }

  const handleStartSelectionFromMenu = (nodeId: string) => {
    setIsSelectionMode(true)
    setSelectedIds((prev) => (prev.includes(nodeId) ? prev : [...prev, nodeId]))
    setOpenMenuId(null)
  }

  const handleSelectAllFiltered = () => {
    if (selectedIds.length === filteredArticles.length) {
      setSelectedIds([])
    } else {
      setSelectedIds(filteredArticles.map((a) => a.id))
    }
  }

  const handleExportSingleArticle = (art: NodeRow) => {
    const row = articleMap.get(art.id)
    downloadMarkdownFile(art.title, row?.body_md ?? '', row?.tags ?? [])
    setOpenMenuId(null)
  }

  const handleBatchExportMarkdown = () => {
    for (const id of selectedIds) {
      const art = allArticles.find((a) => a.id === id)
      if (!art) continue
      const row = articleMap.get(art.id)
      downloadMarkdownFile(art.title, row?.body_md ?? '', row?.tags ?? [])
    }
  }

  const handleOpenBulkPdf = (preferSelected = true) => {
    if (!onBulkExportPdf) return
    const selectedScope =
      preferSelected && isSelectionMode && selectedIds.length > 0 ? selectedIds : undefined
    onBulkExportPdf(folderNode.id, selectedScope)
  }

  const handleOpenFolderDeck = (preferSelected = true) => {
    if (!onGenerateFolderDeck) return
    const selectedScope =
      preferSelected && isSelectionMode && selectedIds.length > 0 ? selectedIds : undefined
    onGenerateFolderDeck(folderNode.id, selectedScope)
  }

  const handleBatchMoveTo = (targetFolderId: string | null) => {
    if (!onMoveNodeDirect) return
    for (const id of selectedIds) {
      if (canMove(nodes, id, targetFolderId)) {
        onMoveNodeDirect(id, targetFolderId)
      }
    }
    setSelectedIds([])
    setIsBatchMoveOpen(false)
    setIsSelectionMode(false)
  }

  const handleDragStart = (e: React.DragEvent, nodeId: string) => {
    if (folderNode.system === 'templates') return
    setDraggedNodeId(nodeId)
    e.dataTransfer.setData('text/plain', nodeId)
    e.dataTransfer.effectAllowed = 'move'
  }

  const handleDragEnd = () => {
    setDraggedNodeId(null)
    setDragOverFolderId(null)
  }

  const handleDragOverFolder = (e: React.DragEvent, targetFolderId: string) => {
    if (!onMoveNodeDirect || !draggedNodeId || draggedNodeId === targetFolderId) return
    if (!canMove(nodes, draggedNodeId, targetFolderId)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    if (dragOverFolderId !== targetFolderId) {
      setDragOverFolderId(targetFolderId)
    }
  }

  const handleDropOnFolder = (e: React.DragEvent, targetFolderId: string) => {
    e.preventDefault()
    e.stopPropagation()
    const sourceId = e.dataTransfer.getData('text/plain') || draggedNodeId
    setDraggedNodeId(null)
    setDragOverFolderId(null)
    if (!sourceId || !onMoveNodeDirect || sourceId === targetFolderId) return
    if (!canMove(nodes, sourceId, targetFolderId)) return
    onMoveNodeDirect(sourceId, targetFolderId)
  }

  const isFolderFav = favoriteIds.includes(folderNode.id)
  const folderAncestors = useMemo(
    () => pathTo(nodes, folderNode.id).slice(0, -1),
    [nodes, folderNode.id],
  )

  const renderMarkBadge = (mark: ClinicalMark | undefined) => {
    if (!mark) return null
    if (mark === 'warning') {
      return (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-amber-600/30 bg-amber-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-700 dark:text-amber-300"
          title="Marca clínica: Prioridad / Alerta"
        >
          <AlertTriangle className="h-3 w-3 shrink-0" />
          <span>Prioridad</span>
        </span>
      )
    }
    if (mark === 'critical') {
      return (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-red-600/30 bg-red-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-red-700 dark:text-red-300"
          title="Marca clínica: Crítico / Revisar"
        >
          <OctagonAlert className="h-3 w-3 shrink-0" />
          <span>Crítico</span>
        </span>
      )
    }
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
        title="Marca clínica: Verificado / Estudiado"
      >
        <CheckCircle2 className="h-3 w-3 shrink-0" />
        <span>Verificado</span>
      </span>
    )
  }

  const isDark = theme === 'dark'

  return (
    <div
      ref={menuContainerRef}
      className="clinical-home min-h-dvh w-full font-sans antialiased pb-28 transition-colors duration-150"
      data-home-theme={theme}
    >
      <div className="max-w-[1220px] mx-auto px-4 pt-4 pb-6 sm:px-6 sm:pt-5 sm:pb-8">
        {/* 1. CABECERA UNIFICADA DE ESTACIÓN CLÍNICA (misma geometría y controles que Inicio) */}
        <div className="relative z-35">
          <ClinicalStationHeader
            ariaLabel={`Cabecera de carpeta ${folderNode.title}`}
            theme={theme}
            userName={userName}
            appMode={appMode}
            onChangeAppMode={onChangeAppMode}
            onOpenPharmaCheck={onOpenPharmaCheck}
            canInstallPwa={canInstallPwa}
            onInstallPwa={onInstallPwa}
            onToggleTheme={onToggleTheme}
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
              <div className="flex items-center gap-3.5 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setSwitcherFolderId(folderNode.id)
                    setSwitcherSearch('')
                    setIsFolderSwitcherOpen((v) => !v)
                  }}
                  title="Cambiar de especialidad o saltar a otro protocolo"
                  aria-expanded={isFolderSwitcherOpen}
                  className={`w-[42px] h-[42px] rounded-[10px] flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                    isDark
                      ? 'bg-[var(--cl-surface-warm)] border border-[var(--cl-border)] text-[var(--cl-diagnostic)] hover:border-[var(--cl-accent)]'
                      : 'bg-[var(--cl-accent-soft)] border border-[var(--cl-accent-border)] text-[var(--cl-diagnostic)] hover:bg-[var(--cl-accent)] hover:text-white'
                  }`}
                >
                  <FolderOpen className="w-5 h-5" />
                </button>

                <div className="min-w-0">
                  <div className="mb-1.5">
                    <ClinicalBackTrail
                      currentKind="folder"
                      currentTitle={folderNode.title}
                      ancestors={folderAncestors}
                      onNavigateFolder={(id) =>
                        onGoBack && id === folderNode.parent_id ? onGoBack() : onSelectNode(id)
                      }
                      onNavigateHome={() => (onGoHome ? onGoHome() : onGoBack?.())}
                      trailing={
                        <button
                          type="button"
                          onClick={() => {
                            setSwitcherFolderId(folderNode.id)
                            setSwitcherSearch('')
                            setIsFolderSwitcherOpen((v) => !v)
                          }}
                          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-1 text-xs font-semibold text-[var(--cl-diagnostic)] transition hover:border-[var(--cl-accent)] hover:bg-[var(--cl-accent-soft)] cursor-pointer"
                        >
                          <span>Cambiar especialidad ▾</span>
                        </button>
                      }
                    />
                  </div>

                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSwitcherFolderId(folderNode.id)
                        setSwitcherSearch('')
                        setIsFolderSwitcherOpen((v) => !v)
                      }}
                      title="Abrir navegador desplegable de especialidades y protocolos"
                      aria-expanded={isFolderSwitcherOpen}
                      className="group inline-flex min-w-0 items-center gap-1.5 text-left cursor-pointer"
                    >
                      <h1 className="font-display text-xl sm:text-2xl font-extrabold tracking-[-0.025em] leading-[1.15] text-[var(--cl-fg)] m-0 truncate group-hover:text-[var(--cl-diagnostic)]">
                        {folderNode.title}
                      </h1>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-[var(--cl-diagnostic)] transition-transform ${
                          isFolderSwitcherOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {onRenameNode && !folderNode.system && (
                      <button
                        type="button"
                        onClick={() => onRenameNode(folderNode.id)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--cl-muted)] hover:bg-[var(--cl-surface-warm)] hover:text-[var(--cl-fg)] cursor-pointer"
                        title="Renombrar carpeta"
                        aria-label="Renombrar carpeta"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {onToggleFavorite && (
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(folderNode.id)}
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer transition ${
                          isFolderFav
                            ? 'text-amber-500'
                            : 'text-[var(--cl-muted)] hover:bg-[var(--cl-surface-warm)] hover:text-[var(--cl-fg)]'
                        }`}
                        title={isFolderFav ? 'Quitar de favoritos' : 'Anclar carpeta a favoritos'}
                        aria-label="Favorito"
                      >
                        <Star className={`h-4 w-4 ${isFolderFav ? 'fill-amber-500' : ''}`} />
                      </button>
                    )}
                  </div>

                  <p className="font-mono tabular-nums text-xs text-[var(--cl-muted)] mt-1 mb-0 flex items-center gap-2 flex-wrap">
                    <span>
                      {allArticles.length} {allArticles.length === 1 ? 'documento' : 'documentos'}
                    </span>
                    {subfolders.length > 0 && (
                      <>
                        <span>·</span>
                        <span>
                          {subfolders.length}{' '}
                          {subfolders.length === 1 ? 'subcarpeta' : 'subcarpetas'}
                        </span>
                      </>
                    )}
                    <span>·</span>
                    <span>Creada {formatClinicalDate(folderNode.created_at)}</span>
                  </p>
                </div>
              </div>
            }
          />

        {/* 2-COLUMN BREADCRUMB POPOVER MENU IN FOLDER VIEW (Opción 1) */}
        {isFolderSwitcherOpen && (
          <section
            role="dialog"
            aria-label="Navegador desplegable de especialidades y protocolos"
            className="absolute top-[calc(100%+8px)] left-4 z-50 flex w-[calc(100vw-2.5rem)] max-w-[560px] flex-col gap-3 rounded-2xl border-2 border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] p-3.5 shadow-[var(--ch-shadow-modal)] sm:left-6"
          >
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] px-3 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--ch-accent)]" />
                <input
                  type="text"
                  value={switcherSearch}
                  onChange={(e) => setSwitcherSearch(e.target.value)}
                  placeholder="Buscar carpeta o protocolo médico…"
                  aria-label="Filtrar carpetas o protocolos"
                  className="w-full bg-transparent text-xs font-medium text-[var(--ch-text-primary)] outline-none placeholder:text-[var(--ch-text-muted)]"
                  autoFocus
                />
                {switcherSearch && (
                  <button
                    type="button"
                    onClick={() => setSwitcherSearch('')}
                    className="rounded-full p-0.5 text-[var(--ch-text-muted)] hover:text-[var(--ch-text-primary)]"
                    aria-label="Limpiar filtro"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              {onOpenCommandPalette && (
                <button
                  type="button"
                  onClick={() => {
                    setIsFolderSwitcherOpen(false)
                    onOpenCommandPalette()
                  }}
                  title="Abrir paleta de comandos global (Ctrl+K)"
                  className="shrink-0 rounded border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--ch-text-muted)] transition hover:border-[var(--ch-accent)] hover:text-[var(--ch-accent)]"
                >
                  Ctrl+K
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsFolderSwitcherOpen(false)}
                className="rounded-full p-1 text-[var(--ch-text-muted)] hover:text-[var(--ch-text-primary)]"
                aria-label="Cerrar navegador desplegable"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[215px_1fr]">
              {/* Left Column: Specialty Folders */}
              <div className="flex flex-col gap-1">
                <div className="px-1.5 pb-1 font-mono text-[10px] font-semibold tracking-wider text-[var(--ch-text-muted)] uppercase">
                  Especialidades ({filteredSwitcherFolders.length})
                </div>
                <div className="flex max-h-60 flex-col gap-0.5 overflow-y-auto pr-0.5">
                  {filteredSwitcherFolders.map((folder) => {
                    const isSelected = activeSwitcherFolder.id === folder.id
                    const isCurrentFolder = folderNode.id === folder.id
                    const count = childrenOf(nodes, folder.id).filter(
                      (n) => n.kind === 'article',
                    ).length
                    return (
                      <div
                        key={folder.id}
                        className={`flex items-center gap-1 rounded-lg border pr-1 transition ${
                          isSelected
                            ? 'border-[var(--ch-accent)]/30 bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]'
                            : 'border-transparent text-[var(--ch-text-primary)] hover:bg-[var(--ch-bg-secondary)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSwitcherFolderId(folder.id)}
                          onDoubleClick={() => {
                            setIsFolderSwitcherOpen(false)
                            onSelectNode(folder.id)
                          }}
                          className="flex flex-1 min-w-0 items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs font-semibold cursor-pointer"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--ch-accent)]" />
                            <span className="truncate">{folder.title}</span>
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-[var(--ch-text-muted)]">
                            {isCurrentFolder ? `Actual (${count})` : count}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setIsFolderSwitcherOpen(false)
                            onSelectNode(folder.id)
                          }}
                          title={`Abrir carpeta ${folder.title}`}
                          aria-label={`Abrir carpeta ${folder.title}`}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ch-text-muted)] hover:bg-[var(--ch-bg-elevated)] hover:text-[var(--cl-diagnostic)] cursor-pointer"
                        >
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Right Column: Protocols in Selected Specialty */}
              <div className="flex flex-col gap-1 border-t border-[var(--ch-border-subtle)] pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3">
                <div className="px-1.5 pb-1 font-mono text-[10px] font-semibold tracking-wider text-[var(--ch-text-muted)] uppercase">
                  {switcherSearch.trim()
                    ? `Resultados (${switcherFolderArticles.length})`
                    : `Documentos en ${activeSwitcherFolder.title} (${switcherFolderArticles.length})`}
                </div>
                <div className="flex max-h-60 flex-col gap-0.5 overflow-y-auto pr-0.5">
                  {switcherFolderArticles.length === 0 ? (
                    <div className="rounded-lg bg-[var(--ch-bg-secondary)]/60 px-3 py-4 text-center text-xs text-[var(--ch-text-muted)]">
                      No hay protocolos en esta carpeta.
                    </div>
                  ) : (
                    switcherFolderArticles.map((doc) => {
                      const docMark = effectiveClinicalMarks[doc.id]
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => {
                            setIsFolderSwitcherOpen(false)
                            onSelectNode(doc.id)
                          }}
                          className="flex items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--ch-text-primary)] transition hover:border-[var(--ch-accent)]/25 hover:bg-[var(--ch-accent-soft)]/50 hover:text-[var(--ch-accent)]"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--ch-accent)]" />
                            <span className="truncate">{doc.title}</span>
                          </span>
                          <span className="flex shrink-0 items-center">
                            {docMark === 'warning' && (
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                            )}
                            {docMark === 'critical' && (
                              <OctagonAlert className="h-3.5 w-3.5 text-red-600" />
                            )}
                            {docMark === 'verified' && (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            )}
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ch-border-subtle)] pt-2.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => {
                  setIsFolderSwitcherOpen(false)
                  onCreateArticle(activeSwitcherFolder.id)
                }}
                className="inline-flex items-center gap-1 text-[var(--ch-accent)] hover:underline"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Nuevo artículo en {activeSwitcherFolder.title}</span>
              </button>

              {activeSwitcherFolder.id !== folderNode.id && (
                <button
                  type="button"
                  onClick={() => {
                    setIsFolderSwitcherOpen(false)
                    onSelectNode(activeSwitcherFolder.id)
                  }}
                  className="inline-flex items-center gap-1 text-[var(--ch-text-secondary)] transition hover:text-[var(--ch-accent)] hover:underline"
                >
                  <span>Abrir carpeta {activeSwitcherFolder.title} →</span>
                </button>
              )}
            </div>
          </section>
        )}
        </div>

        {/* 2. GRID UNIFICADO 1.58fr / 1fr (misma geometría y ancho 703/445px que Inicio) */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.58fr)_minmax(0,1fr)] gap-5 lg:gap-6 items-start">
          {/* COLUMNA IZQUIERDA (62%): Buscador + Acciones + Triage + Subcarpetas + Tabla */}
          <div className="min-w-0 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="font-display text-xl font-bold tracking-[-0.02em] text-[var(--cl-fg)] m-0">
                Protocolos y subcarpetas
              </h2>

              <div className="inline-flex items-center gap-2 min-h-[40px] w-full sm:w-auto sm:min-w-[260px] px-3.5 rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-muted)] focus-within:border-[var(--cl-accent)] transition-colors">
                <Search className="w-[15px] h-[15px] shrink-0" aria-hidden="true" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder={`Buscar en ${folderNode.title}…`}
                  aria-label="Buscar documento o etiqueta en esta carpeta"
                  className="flex-1 min-w-0 border-none bg-transparent text-sm text-[var(--cl-fg)] placeholder:text-[var(--cl-muted)] outline-none"
                />
                {filterText ? (
                  <button
                    type="button"
                    onClick={() => setFilterText('')}
                    aria-label="Limpiar búsqueda"
                    className="text-[var(--cl-muted)] hover:text-[var(--cl-fg)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  onOpenCommandPalette && (
                    <button
                      type="button"
                      onClick={() => onOpenCommandPalette()}
                      className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--cl-surface-warm)] border border-[var(--cl-border)] text-[var(--cl-fg-2)] cursor-pointer hover:border-[var(--cl-accent)]"
                      title="Abrir búsqueda global y comandos (Ctrl+K)"
                    >
                      Ctrl+K
                    </button>
                  )
                )}
              </div>
            </div>

            {/* Acciones rápidas + Tira Triage + Orden (consistente con Inicio) */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => onCreateArticle(folderNode.id)}
                className="min-h-[36px] px-3 rounded-lg border border-[var(--cl-border)] bg-[var(--cl-surface)] hover:bg-[var(--cl-surface-warm)] hover:border-[var(--cl-accent)] text-[var(--cl-fg)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--cl-diagnostic)]" />
                <span>Nuevo artículo</span>
              </button>
              <button
                type="button"
                onClick={() => onCreateSubfolder(folderNode.id)}
                className="min-h-[36px] px-3 rounded-lg border border-[var(--cl-border)] bg-[var(--cl-surface)] hover:bg-[var(--cl-surface-warm)] hover:border-[var(--cl-accent)] text-[var(--cl-fg)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5 text-[var(--cl-diagnostic)]" />
                <span>Nueva subcarpeta</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsSelectionMode((prev) => !prev)
                  if (isSelectionMode) setSelectedIds([])
                }}
                aria-pressed={isSelectionMode}
                className={`min-h-[36px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  isSelectionMode
                    ? 'border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)] text-[var(--cl-diagnostic)]'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface)] hover:bg-[var(--cl-surface-warm)] text-[var(--cl-fg-2)]'
                }`}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                <span>Seleccionar</span>
              </button>
              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortCriteria)}
                aria-label="Ordenar documentos"
                className="ml-auto min-h-[36px] rounded-lg border border-[var(--cl-border)] bg-[var(--cl-surface)] px-2.5 text-xs font-semibold text-[var(--cl-fg-2)] outline-none focus:border-[var(--cl-accent)] cursor-pointer"
              >
                <option value="manual">Orden: Manual</option>
                <option value="alpha-asc">Nombre: A → Z</option>
                <option value="alpha-desc">Nombre: Z → A</option>
                <option value="recent">Más recientes</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar carpeta por triage">
              <button
                type="button"
                onClick={() => setMarkFilter('all')}
                className={`min-h-[32px] px-2.5 py-1 rounded-full border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  markFilter === 'all'
                    ? 'bg-[var(--cl-accent)] border-[var(--cl-accent)] text-white'
                    : 'bg-[var(--cl-surface)] border-[var(--cl-border)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                }`}
              >
                <span>Todos</span>
                <span className="font-mono tabular-nums text-[10px] opacity-85">{allArticles.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setMarkFilter(markFilter === 'warning' ? 'all' : 'warning')}
                title="Filtrar por marca Prioridad (Triángulo)"
                className={`min-h-[32px] px-2.5 py-1 rounded-full border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  markFilter === 'warning'
                    ? CLINICAL_MARK_META.warning.badgeClass
                    : 'bg-[var(--cl-surface)] border-[var(--cl-border)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                }`}
              >
                <AlertTriangle className="h-3 w-3 text-[var(--cl-warn)]" />
                <span>Prioridad ({markCounts.warning})</span>
              </button>
              <button
                type="button"
                onClick={() => setMarkFilter(markFilter === 'critical' ? 'all' : 'critical')}
                title="Filtrar por marca Crítico / Revisar (Octágono)"
                className={`min-h-[32px] px-2.5 py-1 rounded-full border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  markFilter === 'critical'
                    ? CLINICAL_MARK_META.critical.badgeClass
                    : 'bg-[var(--cl-surface)] border-[var(--cl-border)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                }`}
              >
                <OctagonAlert className="h-3 w-3 text-[var(--cl-danger)]" />
                <span>Crítico ({markCounts.critical})</span>
              </button>
              <button
                type="button"
                onClick={() => setMarkFilter(markFilter === 'verified' ? 'all' : 'verified')}
                title="Filtrar por marca Verificado (Check)"
                className={`min-h-[32px] px-2.5 py-1 rounded-full border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  markFilter === 'verified'
                    ? CLINICAL_MARK_META.verified.badgeClass
                    : 'bg-[var(--cl-surface)] border-[var(--cl-border)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                }`}
              >
                <CheckCircle2 className="h-3 w-3 text-[var(--cl-success)]" />
                <span>Verificado ({markCounts.verified})</span>
              </button>
            </div>

            {filteredSubfolders.length > 0 && (
              <section aria-label="Subcarpetas" className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1">
                  <span className="font-mono text-[11px] font-semibold tracking-wider text-[var(--cl-muted)] uppercase">
                    Subcarpetas ({filteredSubfolders.length})
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {filteredSubfolders.map((sub) => {
                    const counts = countSubfolderItems(sub.id)
                    const isFav = favoriteIds.includes(sub.id)
                    const isDropTarget = dragOverFolderId === sub.id
                    return (
                      <div
                        key={sub.id}
                        draggable={folderNode.system !== 'templates'}
                        onDragStart={(e) => handleDragStart(e, sub.id)}
                        onDragEnd={handleDragEnd}
                        onDragOver={(e) => handleDragOverFolder(e, sub.id)}
                        onDrop={(e) => handleDropOnFolder(e, sub.id)}
                        onClick={() => onSelectNode(sub.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            onSelectNode(sub.id)
                          }
                        }}
                        className={`group flex cursor-pointer items-center justify-between rounded-[14px] border p-3 transition ${
                          isDropTarget
                            ? 'border-[var(--cl-accent)] bg-[var(--cl-accent-soft)]'
                            : 'border-[var(--cl-border)] bg-[var(--cl-surface)] hover:border-[var(--cl-accent)]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--cl-surface-warm)] text-[var(--cl-diagnostic)]">
                            <Folder className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-bold text-[var(--cl-fg)]">
                              {sub.title}
                            </div>
                            <div className="font-mono text-[11px] text-[var(--cl-muted)]">
                              {counts.articlesCount} docs
                              {counts.foldersCount > 0 ? ` · ${counts.foldersCount} sub` : ''}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          {onToggleFavorite && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                onToggleFavorite(sub.id)
                              }}
                              className={`rounded p-1 cursor-pointer ${
                                isFav
                                  ? 'text-amber-500'
                                  : 'text-[var(--cl-muted)] opacity-0 group-hover:opacity-100'
                              }`}
                              title="Favorito"
                            >
                              <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-amber-500' : ''}`} />
                            </button>
                          )}
                          <ChevronRight className="w-4 h-4 text-[var(--cl-muted)] shrink-0" />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Tabla de Documentos de la Carpeta */}
            {filterText.trim().length > 0 ? (
              <section
                aria-label="Resultados de búsqueda en carpeta"
                className="rounded-[14px] border border-[var(--cl-border)] bg-[var(--cl-surface)] p-3 shadow-[var(--cl-shadow-card)] flex flex-col gap-2.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="inline-flex rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-warm)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setSearchScope('folder')}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                        searchScope === 'folder'
                          ? 'bg-[var(--cl-accent)] text-white'
                          : 'text-[var(--cl-fg-2)]'
                      }`}
                    >
                      Solo en {folderNode.title}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchScope('all')}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                        searchScope === 'all'
                          ? 'bg-[var(--cl-accent)] text-white'
                          : 'text-[var(--cl-fg-2)]'
                      }`}
                    >
                      Todo SINDECON
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFilterText('')}
                    className="text-[11px] font-semibold text-[var(--cl-muted)] hover:text-[var(--cl-fg)] cursor-pointer"
                  >
                    Limpiar búsqueda
                  </button>
                </div>

                <ConceptSearchResults
                  query={filterText}
                  results={conceptSearch.results}
                  specialtyOptions={[]}
                  activeSpecialtyId="all"
                  onChangeSpecialty={() => {}}
                  showSpecialtyFilter={false}
                  semanticEnabled={conceptSearch.semanticEnabled}
                  semanticStatus={conceptSearch.semanticStatus}
                  semanticProgress={conceptSearch.semanticProgress}
                  semanticError={conceptSearch.semanticError}
                  onToggleSemantic={() => void conceptSearch.toggleSemanticSearch()}
                  clinicalMarks={effectiveClinicalMarks}
                  onSelectResult={(nodeId, target) =>
                    onSelectSearchHit ? onSelectSearchHit(nodeId, target) : onSelectNode(nodeId)
                  }
                />
              </section>
            ) : (
            <section
              aria-label="Tabla de documentos de la carpeta"
              className="rounded-[14px] border border-[var(--cl-border)] bg-[var(--cl-surface)] shadow-[var(--cl-shadow-card)]"
            >
          {/* Table Header matching 'Fecha creación' and 'Etiqueta' in the sketch */}
          <div className="grid grid-cols-[1fr_auto] items-center gap-3 rounded-t-xl border-b border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-4 py-3 font-mono text-[11px] font-semibold tracking-wider text-[var(--ch-text-muted)] uppercase sm:grid-cols-[minmax(240px,1fr)_105px_125px_36px] sm:pl-5">
            <div className="flex items-center gap-2.5">
              {isSelectionMode && (
                <button
                  type="button"
                  onClick={handleSelectAllFiltered}
                  className="inline-flex items-center justify-center text-[var(--ch-accent)]"
                  title="Seleccionar todos"
                >
                  {selectedIds.length > 0 && selectedIds.length === filteredArticles.length ? (
                    <CheckSquare className="h-4 w-4" />
                  ) : (
                    <Square className="h-4 w-4" />
                  )}
                </button>
              )}
              <span>Documento</span>
            </div>
            <span className="hidden sm:block">Fecha creación</span>
            <span className="hidden sm:block">Etiqueta</span>
            <span className="sr-only">Acciones</span>
          </div>

          {/* Document Rows */}
          {filteredArticles.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]">
                <FileText className="h-6 w-6" />
              </div>
              <div className="max-w-md">
                <h3 className="text-base font-semibold text-[var(--ch-text-primary)]">
                  {filterText || markFilter !== 'all'
                    ? 'Sin documentos que coincidan con el filtro'
                    : 'Esta carpeta aún no tiene documentos'}
                </h3>
                <p className="mt-1 text-xs text-[var(--ch-text-secondary)]">
                  {filterText || markFilter !== 'all'
                    ? 'Prueba limpiando la búsqueda o cambiando el filtro de marca clínica.'
                    : 'Crea un artículo nuevo o importa apuntes con IA, Word o PDF desde la barra inferior.'}
                </p>
              </div>
              {!filterText && markFilter === 'all' && (
                <button
                  type="button"
                  onClick={() => onCreateArticle(folderNode.id)}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-[var(--ch-accent-solid)] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:opacity-95"
                >
                  <Plus className="h-4 w-4" />
                  <span>Crear primer documento</span>
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[var(--ch-border-subtle)]">
              {filteredArticles.map((art) => {
                const artRow = articleMap.get(art.id)
                const tags = artRow?.tags ?? []
                const mark = effectiveClinicalMarks[art.id]
                const isFav = favoriteIds.includes(art.id)
                const isSelected = selectedIds.includes(art.id)
                const isMenuOpen = openMenuId === art.id
                const isEditingTags = editingTagNodeId === art.id
                const isMovingRow = movingNodeId === art.id

                return (
                  <div
                    key={art.id}
                    draggable={folderNode.system !== 'templates'}
                    onDragStart={(e) => handleDragStart(e, art.id)}
                    onDragEnd={handleDragEnd}
                    className={`group relative transition ${
                      isSelected || isMenuOpen
                        ? 'bg-[var(--ch-accent-soft)]/60'
                        : 'hover:bg-[var(--ch-bg-secondary)]/75'
                    }`}
                  >
                    <div className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 sm:grid-cols-[minmax(240px,1fr)_105px_125px_36px] sm:pl-5">
                      {/* Column 1: Document Icon + Title + Clinical Status Mark */}
                      <div className="flex min-w-0 items-center gap-2.5 pr-2">
                        {isSelectionMode && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleToggleSelectRow(art.id)
                            }}
                            className="inline-flex shrink-0 items-center justify-center text-[var(--ch-accent)]"
                            aria-label={`Seleccionar ${art.title}`}
                          >
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4" />
                            ) : (
                              <Square className="h-4 w-4 text-[var(--ch-text-muted)]" />
                            )}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            isSelectionMode ? handleToggleSelectRow(art.id) : onSelectNode(art.id)
                          }
                          className="flex min-w-0 items-center gap-2.5 text-left"
                        >
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] text-[var(--ch-accent)]">
                            <FileText className="h-4 w-4" />
                          </span>
                          <span className="truncate text-sm font-semibold text-[var(--ch-text-primary)] group-hover:text-[var(--ch-accent)]">
                            {art.title}
                          </span>
                        </button>

                        {renderMarkBadge(mark)}

                        {isFav && (
                          <Star
                            className="h-3.5 w-3.5 shrink-0 fill-amber-500 text-amber-500"
                            aria-label="Favorito"
                          />
                        )}
                      </div>

                      {/* Column 2: Fecha creación */}
                      <div className="hidden font-mono text-xs tabular-nums text-[var(--ch-text-secondary)] sm:block">
                        {formatClinicalDate(art.created_at)}
                      </div>

                      {/* Column 3: Etiqueta */}
                      <div className="hidden flex-wrap items-center gap-1 sm:flex">
                        {tags.length > 0 ? (
                          tags.slice(0, 3).map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2 py-0.5 font-mono text-[11px] text-[var(--ch-text-secondary)]"
                            >
                              <span>#{tag}</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleRemoveSingleTag(art.id, tag)
                                }}
                                className="text-[var(--ch-text-muted)] hover:text-red-600"
                                title={`Quitar etiqueta #${tag}`}
                              >
                                ×
                              </button>
                            </span>
                          ))
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleOpenTagEditor(art.id)
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--ch-border-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--ch-text-muted)] opacity-75 transition hover:border-[var(--ch-accent)] hover:text-[var(--ch-accent)] hover:opacity-100"
                          >
                            <Tag className="h-2.5 w-2.5" />
                            <span>+ etiqueta</span>
                          </button>
                        )}
                        {tags.length > 3 && (
                          <span className="font-mono text-[10px] text-[var(--ch-text-muted)]">
                            +{tags.length - 3}
                          </span>
                        )}
                      </div>

                      {/* Column 4: ⋮ Vertical 3-Dots Context Menu Trigger */}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpenMenuId(isMenuOpen ? null : art.id)
                            setEditingTagNodeId(null)
                            setMovingNodeId(null)
                          }}
                          aria-label={`Acciones para ${art.title}`}
                          aria-expanded={isMenuOpen}
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition ${
                            isMenuOpen
                              ? 'border-[var(--ch-accent)] bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]'
                              : 'border-transparent text-[var(--ch-text-secondary)] hover:border-[var(--ch-border-subtle)] hover:bg-[var(--ch-bg-elevated)]'
                          }`}
                        >
                          <MoreVertical className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Inline Tag Editor Popover when user clicks "Etiqueta" */}
                    {isEditingTags && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-4 py-2.5 sm:pl-7">
                        <Tag className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                        <span className="text-xs font-semibold text-[var(--ch-text-secondary)]">
                          Etiquetas:
                        </span>
                        <input
                          type="text"
                          value={tagDraft}
                          onChange={(e) => setTagDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void handleSaveTags(art.id)
                            } else if (e.key === 'Escape') {
                              setEditingTagNodeId(null)
                            }
                          }}
                          placeholder="ej: cardiologia, uci, protocolo"
                          autoFocus
                          className="min-w-[200px] flex-1 rounded-md border border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] px-2.5 py-1 font-mono text-xs text-[var(--ch-text-primary)] outline-none focus:border-[var(--ch-accent)]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveTags(art.id)}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--ch-accent-solid)] px-3 py-1 text-xs font-semibold text-white"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Guardar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingTagNodeId(null)}
                          className="inline-flex items-center rounded-md border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2 py-1 text-xs text-[var(--ch-text-secondary)]"
                        >
                          Cancelar
                        </button>
                      </div>
                    )}

                    {/* Inline Destination Folder Picker when user clicks "Mover a" */}
                    {isMovingRow && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-4 py-2.5 sm:pl-7">
                        <FolderInput className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                        <span className="text-xs font-semibold text-[var(--ch-text-secondary)]">
                          Mover «{art.title}» a:
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {folderNode.parent_id !== null && onMoveNodeDirect && (
                            <button
                              type="button"
                              onClick={() => {
                                onMoveNodeDirect(art.id, null)
                                setMovingNodeId(null)
                              }}
                              className="rounded-md border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ch-text-primary)] hover:border-[var(--ch-accent)]"
                            >
                              Raíz (Mi Repositorio)
                            </button>
                          )}
                          {availableTargetFolders.map((target) => (
                            <button
                              key={target.id}
                              type="button"
                              onClick={() => {
                                onMoveNodeDirect?.(art.id, target.id)
                                setMovingNodeId(null)
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] px-2.5 py-1 text-xs font-semibold text-[var(--ch-text-primary)] hover:border-[var(--ch-accent)] hover:text-[var(--ch-accent)]"
                            >
                              <Folder className="h-3 w-3 text-[var(--ch-accent)]" />
                              <span>{target.title}</span>
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setMovingNodeId(null)}
                          className="ml-auto text-xs font-semibold text-[var(--ch-text-muted)] hover:text-[var(--ch-text-primary)]"
                        >
                          Cancelar
                        </button>
                      </div>
                    )}

                    {/* ⋮ CONTEXT MENU POPOVER WITH ALL 8 HANDWRITTEN ACTIONS + 3 CLINICAL STATUS MARKS */}
                    {isMenuOpen && (
                      <div
                        role="menu"
                        aria-label={`Menú de acciones para ${art.title}`}
                        className=" right-12 z-30 mx-4 mb-3 rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-elevated)] p-1.5 shadow-[var(--ch-shadow-modal)] sm:absolute sm:top-10 sm:mx-0 sm:mb-0 sm:w-64"
                      >
                        {/* 1. Editar */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null)
                            if (onEditArticle) onEditArticle(art.id)
                            else onSelectNode(art.id)
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--ch-text-primary)] transition hover:bg-[var(--ch-bg-secondary)]"
                        >
                          <span className="flex items-center gap-2">
                            <Pencil className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                            <span>Editar</span>
                          </span>
                          <span className="font-mono text-[10px] text-[var(--ch-text-muted)]">
                            Editor
                          </span>
                        </button>

                        {/* 2. Imprimir */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null)
                            if (onPrintArticle) onPrintArticle(art.id)
                            else onSelectNode(art.id)
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--ch-text-primary)] transition hover:bg-[var(--ch-bg-secondary)]"
                        >
                          <span className="flex items-center gap-2">
                            <Printer className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                            <span>Imprimir</span>
                          </span>
                          <span className="font-mono text-[10px] text-[var(--ch-text-muted)]">
                            PDF
                          </span>
                        </button>

                        {/* 3. Exportar */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleExportSingleArticle(art)}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--ch-text-primary)] transition hover:bg-[var(--ch-bg-secondary)]"
                        >
                          <span className="flex items-center gap-2">
                            <Download className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                            <span>Exportar</span>
                          </span>
                          <span className="font-mono text-[10px] text-[var(--ch-text-muted)]">
                            .MD
                          </span>
                        </button>

                        {/* 4. Etiqueta */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleOpenTagEditor(art.id)}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--ch-text-primary)] transition hover:bg-[var(--ch-bg-secondary)]"
                        >
                          <span className="flex items-center gap-2">
                            <Tag className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                            <span>Etiqueta</span>
                          </span>
                          <span className="font-mono text-[10px] text-[var(--ch-text-muted)]">
                            {tags.length > 0 ? `${tags.length} tags` : '#tags'}
                          </span>
                        </button>

                        {/* 5. Seleccionar */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleStartSelectionFromMenu(art.id)}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--ch-text-primary)] transition hover:bg-[var(--ch-bg-secondary)]"
                        >
                          <span className="flex items-center gap-2">
                            <CheckSquare className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                            <span>Seleccionar</span>
                          </span>
                          <span className="font-mono text-[10px] text-[var(--ch-text-muted)]">
                            Lote
                          </span>
                        </button>

                        {/* 6. Mover a */}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMovingNodeId(art.id)
                            setOpenMenuId(null)
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--ch-text-primary)] transition hover:bg-[var(--ch-bg-secondary)]"
                        >
                          <span className="flex items-center gap-2">
                            <FolderInput className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                            <span>Mover a…</span>
                          </span>
                        </button>

                        {/* 7. Marcar -> 3 Visual Clinical Marks (⚠ Triangle, 🛑 Octagon, ☑ Checked Box) */}
                        <div className="my-1 rounded-lg bg-[var(--ch-bg-secondary)] p-2">
                          <div className="mb-1.5 flex items-center justify-between">
                            <span className="text-[11px] font-semibold text-[var(--ch-text-secondary)]">
                              Marcar estado clínico:
                            </span>
                            {mark && (
                              <button
                                type="button"
                                onClick={() => handleSetClinicalMark(art.id, null)}
                                className="font-mono text-[10px] text-[var(--ch-text-muted)] hover:underline"
                              >
                                Quitar
                              </button>
                            )}
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleSetClinicalMark(art.id, 'warning')}
                              aria-label="Marcar Prioridad"
                              title="Prioridad / Importante (Triángulo)"
                              className={`flex flex-col items-center justify-center gap-0.5 rounded-md border py-1.5 text-[10px] font-semibold transition ${
                                mark === 'warning'
                                  ? 'border-amber-600 bg-amber-500/20 text-amber-700 dark:text-amber-300'
                                  : 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-amber-600 hover:border-amber-500/50'
                              }`}
                            >
                              <AlertTriangle className="h-4 w-4" />
                              <span>Prioridad</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSetClinicalMark(art.id, 'critical')}
                              aria-label="Marcar Crítico"
                              title="Crítico / Revisar (Octágono)"
                              className={`flex flex-col items-center justify-center gap-0.5 rounded-md border py-1.5 text-[10px] font-semibold transition ${
                                mark === 'critical'
                                  ? 'border-red-600 bg-red-500/20 text-red-700 dark:text-red-300'
                                  : 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-red-600 hover:border-red-500/50'
                              }`}
                            >
                              <OctagonAlert className="h-4 w-4" />
                              <span>Crítico</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSetClinicalMark(art.id, 'verified')}
                              aria-label="Marcar Verificado"
                              title="Verificado / Estudiado (Check)"
                              className={`flex flex-col items-center justify-center gap-0.5 rounded-md border py-1.5 text-[10px] font-semibold transition ${
                                mark === 'verified'
                                  ? 'border-emerald-600 bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                  : 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-emerald-600 hover:border-emerald-500/50'
                              }`}
                            >
                              <CheckCircle2 className="h-4 w-4" />
                              <span>Verificado</span>
                            </button>
                          </div>
                        </div>

                        <div className="my-1 h-px bg-[var(--ch-border-subtle)]" />

                        {/* 8. Eliminar */}
                        {onDeleteNode && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuId(null)
                              onDeleteNode(art.id)
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-red-600 transition hover:bg-red-500/10"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Eliminar</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
            )}
          </div>

        {/* 3. RIGHT COLUMN: Panel clínico de carpeta matching Dashboard (Repaso SM-2 + Índice rápido + Triage/Etiquetas/Plantillas) */}
        <aside
          aria-label="Panel clínico e índice rápido de carpeta"
          className="flex flex-col gap-3.5 min-w-0"
        >
          {/* Repaso Activo SM-2 (ámbito de esta carpeta) */}
          <section className="bg-[var(--cl-surface-warm)] border border-[var(--cl-border)] rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <h3 className="text-sm font-bold text-[var(--cl-fg)] m-0">Repaso Activo SM-2</h3>
              <span className="font-mono tabular-nums text-xs font-bold px-2.5 py-0.5 rounded-md bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[var(--cl-fg-2)]">
                {folderSm2Stats.total > 0 ? folderSm2Stats.due : dueFlashcardsCount} para hoy
              </span>
            </div>
            <p className="text-xs text-[var(--cl-muted)] m-0 mb-2.5">
              {folderSm2Stats.total > 0
                ? `${folderSm2Stats.total} ${folderSm2Stats.total === 1 ? 'flashcard médica' : 'flashcards médicas'} dentro de «${folderNode.title}».`
                : dueFlashcardsCount > 0
                  ? `Sin flashcards propias en esta carpeta. Tienes ${dueFlashcardsCount} pendientes en el mazo general.`
                  : 'Genera o practica tarjetas de repaso clínico desde las fichas de esta carpeta.'}
            </p>
            {onOpenStudy && (
              <button
                type="button"
                onClick={() =>
                  onOpenStudy(folderSm2Stats.total > 0 ? folderArticleIdList : undefined)
                }
                className="w-full min-h-[44px] rounded-[10px] bg-[var(--cl-accent)] hover:bg-[var(--cl-accent-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Brain className="w-4 h-4" />
                <span>
                  {folderSm2Stats.due > 0
                    ? `Repasar carpeta (${folderSm2Stats.due})`
                    : folderSm2Stats.total > 0
                      ? 'Practicar flashcards de carpeta'
                      : dueFlashcardsCount > 0
                        ? `Iniciar sesión SM-2 (${dueFlashcardsCount})`
                        : 'Practicar mazo SM-2'}
                </span>
              </button>
            )}
          </section>

          {/* Índice Rápido de Documentos */}
          <section className="bg-[var(--cl-surface)] border border-[var(--cl-border)] rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <h3 className="text-sm font-bold text-[var(--cl-fg)] m-0">Índice rápido</h3>
              <span className="font-mono tabular-nums text-[11px] font-semibold text-[var(--cl-muted)]">
                {filteredArticles.length} {filteredArticles.length === 1 ? 'ficha' : 'fichas'}
              </span>
            </div>

            {filteredArticles.length === 0 ? (
              <p className="text-xs text-[var(--cl-muted)] m-0 py-2">
                Sin coincidencias para el filtro actual.
              </p>
            ) : (
              <div className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto pr-0.5">
                {filteredArticles.map((art) => {
                  const mark = effectiveClinicalMarks[art.id]
                  const artTags = articleMap.get(art.id)?.tags ?? []
                  return (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => onSelectNode(art.id)}
                      className="w-full px-2.5 py-2 rounded-lg bg-[var(--cl-surface-muted)] border border-[var(--cl-border-soft)] hover:border-[var(--cl-accent)] text-xs text-[var(--cl-fg)] flex items-center justify-between gap-2 text-left cursor-pointer transition-colors"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--cl-diagnostic)]" />
                        <span className="truncate font-medium">{art.title}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {mark ? (
                          <span
                            className={`px-1.5 py-0.5 rounded-full border font-mono text-[10px] font-bold leading-none ${CLINICAL_MARK_META[mark].badgeClass}`}
                          >
                            {CLINICAL_MARK_META[mark].shortLabel}
                          </span>
                        ) : (
                          artTags[0] && (
                            <span className="font-mono text-[10px] text-[var(--cl-muted)]">
                              #{artTags[0]}
                            </span>
                          )
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          {/* Filtrar Triage, Etiquetas y Plantillas */}
          <section className="bg-[var(--cl-surface)] border border-[var(--cl-border)] rounded-2xl p-4 flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[var(--cl-fg)] m-0">Filtrar Triage</h3>
                {markFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setMarkFilter('all')}
                    className="text-[11px] font-semibold text-[var(--cl-diagnostic)] hover:underline cursor-pointer"
                  >
                    Ver todos
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { key: 'critical', count: markCounts.critical, icon: OctagonAlert },
                    { key: 'warning', count: markCounts.warning, icon: AlertTriangle },
                    { key: 'verified', count: markCounts.verified, icon: CheckCircle2 },
                  ] as const
                ).map(({ key, count, icon: Icon }) => {
                  const active = markFilter === key
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setMarkFilter((prev) => (prev === key ? 'all' : key))}
                      className={`min-h-[34px] flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold transition cursor-pointer ${
                        active
                          ? CLINICAL_MARK_META[key].badgeClass
                          : 'border-[var(--cl-border)] bg-[var(--cl-surface-muted)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                      }`}
                      title={`Filtrar por ${CLINICAL_MARK_META[key].label}`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="whitespace-nowrap">{CLINICAL_MARK_META[key].shortLabel}</span>
                      <span className="font-mono text-[10px] opacity-80">{count}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {folderTags.length > 0 && (
              <div className="border-t border-[var(--cl-border-soft)] pt-2.5">
                <div className="mb-1.5 text-[11px] font-bold text-[var(--cl-muted)]">
                  Etiquetas aquí
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {folderTags.map(([tag, count]) => {
                    const active = filterText.trim().toLowerCase() === `#${tag.toLowerCase()}`
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          setFilterText((prev) =>
                            prev.trim().toLowerCase() === `#${tag.toLowerCase()}` ? '' : `#${tag}`,
                          )
                        }
                        className={`min-h-[30px] rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition cursor-pointer ${
                          active
                            ? 'border-[var(--cl-fg)] bg-[var(--cl-fg)] text-[var(--cl-bg)]'
                            : 'border-[var(--cl-border)] bg-[var(--cl-surface-muted)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                        }`}
                      >
                        #{tag} ({count})
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {templates.length > 0 && onCreateFromTemplate && (
              <select
                defaultValue=""
                aria-label="Crear artículo en esta carpeta desde plantilla médica"
                onChange={(e) => {
                  const val = e.currentTarget.value
                  e.currentTarget.value = ''
                  if (val) onCreateFromTemplate(val, folderNode.id)
                }}
                className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] text-xs font-semibold text-[var(--cl-fg)] cursor-pointer"
              >
                <option value="" disabled>
                  Crear aquí desde plantilla ({templates.length})…
                </option>
                {templates.map((tpl) => (
                  <option key={tpl.node.id} value={tpl.node.title}>
                    {tpl.node.title}
                  </option>
                ))}
              </select>
            )}
          </section>
        </aside>
        </div>
      </div>

      {/* BATCH SELECTION BAR (Visible when 'Seleccionar' mode is active) */}
      {isSelectionMode && (
        <div className="fixed bottom-20 left-1/2 z-40 flex w-[94%] max-w-3xl -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--ch-accent)] bg-[var(--ch-bg-elevated)] px-4 py-2.5 shadow-[var(--ch-shadow-modal)]">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--ch-text-primary)]">
            <CheckSquare className="h-4 w-4 text-[var(--ch-accent)]" />
            <span>
              {selectedIds.length}{' '}
              {selectedIds.length === 1 ? 'documento seleccionado' : 'documentos seleccionados'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleBatchSetClinicalMark('warning')}
              disabled={selectedIds.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-700 disabled:opacity-40 dark:text-amber-300"
              title="Marcar lote como Prioridad"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>Prioridad</span>
            </button>
            <button
              type="button"
              onClick={() => handleBatchSetClinicalMark('critical')}
              disabled={selectedIds.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-700 disabled:opacity-40 dark:text-red-300"
              title="Marcar lote como Crítico"
            >
              <OctagonAlert className="h-3.5 w-3.5" />
              <span>Crítico</span>
            </button>
            <button
              type="button"
              onClick={() => handleBatchSetClinicalMark('verified')}
              disabled={selectedIds.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-700 disabled:opacity-40 dark:text-emerald-300"
              title="Marcar lote como Verificado"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Verificado</span>
            </button>

            {onBulkExportPdf && (
              <button
                type="button"
                onClick={() => handleOpenBulkPdf(true)}
                disabled={selectedIds.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--cl-diagnostic)] hover:border-[var(--cl-accent)] disabled:opacity-40 cursor-pointer"
                title="Exportar artículos seleccionados a Compendio PDF"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>Exportar PDF</span>
              </button>
            )}

            {onGenerateFolderDeck && (
              <button
                type="button"
                data-testid="folder-deck-btn"
                onClick={() => handleOpenFolderDeck(true)}
                disabled={selectedIds.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--cl-diagnostic)] hover:border-[var(--cl-accent)] disabled:opacity-40 cursor-pointer"
                title="Crear mazo de flashcards con los artículos seleccionados"
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Crear mazo</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleBatchExportMarkdown}
              disabled={selectedIds.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2.5 py-1 text-xs font-semibold text-[var(--ch-text-primary)] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Exportar (.md)</span>
            </button>

            {onMoveNodeDirect && (
              <button
                type="button"
                onClick={() => setIsBatchMoveOpen((v) => !v)}
                disabled={selectedIds.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2.5 py-1 text-xs font-semibold text-[var(--ch-text-primary)] disabled:opacity-40"
              >
                <FolderInput className="h-3.5 w-3.5" />
                <span>Mover a…</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setIsSelectionMode(false)
                setSelectedIds([])
                setIsBatchMoveOpen(false)
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ch-border-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--ch-text-secondary)] hover:text-[var(--ch-text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
              <span>Salir</span>
            </button>
          </div>

          {isBatchMoveOpen && (
            <div className="mt-1 flex w-full flex-wrap items-center gap-1.5 border-t border-[var(--ch-border-subtle)] pt-2">
              <span className="text-xs font-semibold text-[var(--ch-text-secondary)]">
                Destino del lote:
              </span>
              {folderNode.parent_id !== null && (
                <button
                  type="button"
                  onClick={() => handleBatchMoveTo(null)}
                  className="rounded-md border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2.5 py-1 text-xs font-semibold text-[var(--ch-text-primary)] hover:border-[var(--ch-accent)]"
                >
                  Raíz (Mi Repositorio)
                </button>
              )}
              {availableTargetFolders.map((target) => (
                <button
                  key={target.id}
                  type="button"
                  onClick={() => handleBatchMoveTo(target.id)}
                  className="rounded-md border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-secondary)] px-2.5 py-1 text-xs font-semibold text-[var(--ch-text-primary)] hover:border-[var(--ch-accent)]"
                >
                  {target.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* CENTER ORB QUICK CREATION DRAWER */}
      {isOrbDrawerOpen && (
        <div
          role="dialog"
          aria-label="Crear o importar en esta carpeta"
          className="fixed bottom-[86px] left-1/2 z-50 w-[min(560px,calc(100vw-24px))] -translate-x-1/2 rounded-2xl border border-[var(--cl-border)] bg-[var(--cl-surface)] p-4"
          style={{ boxShadow: 'var(--cl-shadow-dock)' }}
        >
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-bold text-[var(--cl-fg)]">
              Acciones en «{folderNode.title}»
            </h3>
            <button
              type="button"
              onClick={() => {
                setShowTemplatePicker(false)
                setIsOrbDrawerOpen(false)
              }}
              aria-label="Cerrar panel"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] text-[var(--cl-fg-2)] hover:text-[var(--cl-fg)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setIsOrbDrawerOpen(false)
                onCreateArticle(folderNode.id)
              }}
              className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
            >
              <FileText className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
              <div className="min-w-0">
                <span className="block text-xs font-bold text-[var(--cl-fg)]">Nuevo artículo</span>
                <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                  Ficha Markdown dentro de esta carpeta
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsOrbDrawerOpen(false)
                onCreateSubfolder(folderNode.id)
              }}
              className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
            >
              <FolderPlus className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
              <div className="min-w-0">
                <span className="block text-xs font-bold text-[var(--cl-fg)]">Nueva subcarpeta</span>
                <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                  Subtema o módulo clínico
                </span>
              </div>
            </button>

            {onSmartImport && (
              <button
                type="button"
                onClick={() => {
                  setIsOrbDrawerOpen(false)
                  onSmartImport(folderNode.id)
                }}
                className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
              >
                <Sparkles className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-[var(--cl-fg)]">Importar con IA</span>
                  <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                    Texto, Word (.docx) o ChatGPT
                  </span>
                </div>
              </button>
            )}

            {onUploadPdf && (
              <button
                type="button"
                onClick={() => {
                  setIsOrbDrawerOpen(false)
                  onUploadPdf(folderNode.id)
                }}
                className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
              >
                <FileUp className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-[var(--cl-fg)]">Subir PDF</span>
                  <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                    Paper, guía o protocolo local
                  </span>
                </div>
              </button>
            )}

            {onBulkImport && (
              <button
                type="button"
                onClick={() => {
                  setIsOrbDrawerOpen(false)
                  onBulkImport(folderNode.id)
                }}
                className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
              >
                <Download className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-[var(--cl-fg)]">Importar .md</span>
                  <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                    Lote de archivos Markdown
                  </span>
                </div>
              </button>
            )}

            {onBulkExportPdf && (
              <button
                type="button"
                onClick={() => {
                  setIsOrbDrawerOpen(false)
                  handleOpenBulkPdf(true)
                }}
                className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
              >
                <FileDown className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-[var(--cl-fg)]">Compendio PDF</span>
                  <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                    {isSelectionMode && selectedIds.length > 0
                      ? `Exportar ${selectedIds.length} seleccionados`
                      : 'Exportar carpeta completa'}
                  </span>
                </div>
              </button>
            )}

            {onOpenQuickCapture && (
              <button
                type="button"
                onClick={() => {
                  setIsOrbDrawerOpen(false)
                  onOpenQuickCapture()
                }}
                className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
              >
                <Camera className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-[var(--cl-fg)]">Captura rápida</span>
                  <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                    Foto o nota directa al Inbox
                  </span>
                </div>
              </button>
            )}

            {onSortFolderAlphabetically && children.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  setIsOrbDrawerOpen(false)
                  onSortFolderAlphabetically(folderNode.id)
                }}
                className="flex min-h-[48px] items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
              >
                <ArrowUpDown className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-[var(--cl-fg)]">Ordenar A–Z</span>
                  <span className="block text-[11px] text-[var(--cl-muted)] truncate">
                    Guardar orden alfabético
                  </span>
                </div>
              </button>
            )}

            {templates.length > 0 && onCreateFromTemplate && (
              <div className="sm:col-span-2 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => setShowTemplatePicker((prev) => !prev)}
                  aria-expanded={showTemplatePicker}
                  className="flex w-full min-h-[48px] items-center justify-between gap-2 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-surface-muted)] px-3 py-2 text-left hover:border-[var(--cl-accent)] hover:bg-[var(--cl-surface-warm)] cursor-pointer"
                >
                  <div>
                    <span className="block text-xs font-bold text-[var(--cl-fg)]">
                      Desde plantilla clínica ({templates.length})
                    </span>
                    <span className="block text-[11px] text-[var(--cl-muted)]">
                      Crear directamente dentro de «{folderNode.title}»
                    </span>
                  </div>
                  <ChevronRight
                    className={`h-4 w-4 shrink-0 text-[var(--cl-diagnostic)] transition-transform ${
                      showTemplatePicker ? 'rotate-90' : ''
                    }`}
                  />
                </button>

                {showTemplatePicker && (
                  <div className="grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto rounded-[10px] border border-[var(--cl-border-soft)] bg-[var(--cl-surface)] p-1.5 sm:grid-cols-2">
                    {templates.map((tpl) => (
                      <button
                        key={tpl.node.id}
                        type="button"
                        onClick={() => {
                          setShowTemplatePicker(false)
                          setIsOrbDrawerOpen(false)
                          onCreateFromTemplate(tpl.node.title, folderNode.id)
                        }}
                        className="min-h-[38px] rounded-lg border border-[var(--cl-border-soft)] bg-[var(--cl-surface-muted)] px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--cl-fg)] truncate hover:border-[var(--cl-accent)] hover:bg-[var(--cl-accent-soft)] cursor-pointer transition-colors"
                        title={tpl.node.title}
                      >
                        {tpl.node.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. BOTTOM TOOLS BAR WITH CENTERED CIRCULAR BUTTON (Consistente con Inicio) */}
      <ClinicalBottomDock
        ariaLabel="Barra inferior de herramientas de carpeta"
        dockTrigger={true}
        zIndexClass="z-40"
        orbLabel="Abrir menú central de creación e importación"
        orbTitle="Crear o importar en esta carpeta"
        onOrbClick={() => {
          setShowTemplatePicker(false)
          setIsOrbDrawerOpen((prev) => !prev)
        }}
        orbIcon={
          <Plus
            className={`h-6 w-6 stroke-[2.4] transition-transform ${isOrbDrawerOpen ? 'rotate-45' : ''}`}
          />
        }
        left={
          <>
            {onGoBack && (
              <button
                type="button"
                onClick={onGoBack}
                title="Volver al Inicio del repositorio"
                aria-label="Inicio"
                className={`inline-flex sm:px-3 ${DOCK_BTN_BASE} ${DOCK_BTN_IDLE}`}
              >
                <ArrowLeft className="h-4 w-4 shrink-0" />
                <span className="hidden sm:inline">Inicio</span>
              </button>
            )}

            {onOpenQuickCapture && (
              <button
                type="button"
                onClick={onOpenQuickCapture}
                title="Captura rápida a 1 toque (foto + nota) al Inbox"
                aria-label="Captura rápida"
                className={`inline-flex sm:px-3 ${DOCK_BTN_BASE} ${DOCK_BTN_IDLE}`}
              >
                <Camera className="h-4 w-4 shrink-0" />
                <span className="hidden sm:inline">Captura</span>
              </button>
            )}

            {onOpenStudy && (
              <button
                type="button"
                onClick={() =>
                  onOpenStudy(folderSm2Stats.total > 0 ? folderArticleIdList : undefined)
                }
                title={
                  folderSm2Stats.total > 0
                    ? `Repasar flashcards SM-2 de «${folderNode.title}»`
                    : 'Repaso activo de flashcards SM-2'
                }
                aria-label="Repaso SM-2"
                className={`inline-flex sm:px-3 ${DOCK_BTN_BASE} ${DOCK_BTN_IDLE}`}
              >
                <Brain className="h-4 w-4 shrink-0" />
                <span className="hidden sm:inline">SM-2</span>
                {folderSm2Stats.due > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-[var(--cl-accent)] text-white text-[10px] font-bold tabular-nums leading-none">
                    {folderSm2Stats.due}
                  </span>
                )}
              </button>
            )}
          </>
        }
        right={
          <>
            <button
              type="button"
              onClick={() => {
                setIsSelectionMode((prev) => !prev)
                if (isSelectionMode) setSelectedIds([])
              }}
              title="Seleccionar múltiples documentos"
              aria-label="Seleccionar"
              className={`inline-flex sm:px-3 ${DOCK_BTN_BASE} ${isSelectionMode ? DOCK_BTN_ACTIVE : DOCK_BTN_IDLE}`}
            >
              <CheckSquare className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Seleccionar</span>
            </button>

            {onSmartImport && (
              <button
                type="button"
                onClick={() => onSmartImport(folderNode.id)}
                className={`inline-flex sm:px-3 ${DOCK_BTN_BASE} ${DOCK_BTN_IDLE}`}
                title="Importar apuntes con IA en esta carpeta"
                aria-label="Importar IA"
              >
                <Sparkles className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <span className="hidden md:inline">Importar IA</span>
              </button>
            )}

            {onUploadPdf && (
              <button
                type="button"
                onClick={() => onUploadPdf(folderNode.id)}
                className={`hidden sm:inline-flex sm:px-3 ${DOCK_BTN_BASE} ${DOCK_BTN_IDLE}`}
                title="Subir documento PDF a esta carpeta"
                aria-label="Subir PDF"
              >
                <FileUp className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <span>Subir PDF</span>
              </button>
            )}

            {onBulkExportPdf && allArticles.length > 0 && (
              <button
                type="button"
                onClick={() => handleOpenBulkPdf(true)}
                className={`hidden md:inline-flex md:px-3 ${DOCK_BTN_BASE} ${DOCK_BTN_IDLE}`}
                title={
                  isSelectionMode && selectedIds.length > 0
                    ? `Exportar ${selectedIds.length} seleccionados como Compendio PDF`
                    : 'Exportar carpeta como Compendio PDF'
                }
                aria-label="Compendio PDF"
              >
                <Printer className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <span>Compendio PDF</span>
              </button>
            )}

            {onGenerateFolderDeck && (
              <button
                type="button"
                data-testid="folder-deck-btn"
                onClick={() => handleOpenFolderDeck(true)}
                className={`inline-flex md:px-3 ${DOCK_BTN_BASE} ${DOCK_BTN_IDLE}`}
                title={
                  isSelectionMode && selectedIds.length > 0
                    ? `Crear mazo con ${selectedIds.length} seleccionados`
                    : 'Crear mazo de flashcards de esta carpeta'
                }
                aria-label="Crear mazo"
              >
                <Layers className="h-4 w-4 shrink-0 text-[var(--cl-diagnostic)]" />
                <span className="hidden md:inline">Crear mazo</span>
              </button>
            )}
          </>
        }
      />
    </div>
  )
}
