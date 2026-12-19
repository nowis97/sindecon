import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  FolderExplorerView,
  type FolderExplorerViewProps,
} from './FolderExplorerView'
import { computeFolderSearchAllowedNodeIds } from '../../utils/clinicalMarks'
import { buildChunkIndex } from '../../domain/search'
import { fuseAndGroupHybridResults } from '../../domain/hybridSearch'
import type { NodeRow } from '../../db/db'

describe('FolderExplorerView Component Contract', () => {
  it('exporta FolderExplorerView como componente funcional de React', () => {
    expect(typeof FolderExplorerView).toBe('function')
  })

  it('acepta las props del explorador de carpeta con las 8 acciones del menú contextual', () => {
    let deletedId: string | null = null
    let editedId: string | null = null
    let printedId: string | null = null
    let backCalled = false

    const props: FolderExplorerViewProps = {
      folderNode: {
        id: 'folder-cardio',
        parent_id: null,
        kind: 'folder',
        title: 'Cardiología',
        order: 0,
        system: null,
        created_at: 1732147200000,
        updated_at: 1732147200000,
        deleted_at: null,
      },
      nodes: [],
      onSelectNode: () => {},
      onCreateArticle: () => {},
      onCreateSubfolder: () => {},
      onDeleteNode: (id) => {
        deletedId = id
      },
      onEditArticle: (id) => {
        editedId = id
      },
      onPrintArticle: (id) => {
        printedId = id
      },
      onGoBack: () => {
        backCalled = true
      },
    }

    props.onDeleteNode?.('art-1')
    props.onEditArticle?.('art-2')
    props.onPrintArticle?.('art-3')
    props.onGoBack?.()

    expect(deletedId).toBe('art-1')
    expect(editedId).toBe('art-2')
    expect(printedId).toBe('art-3')
    expect(backCalled).toBe(true)
  })

  it('acepta props opcionales de estación unificada (SM-2, plantillas, cabecera global)', () => {
    let templateCall: { title: string; parentId?: string | null } | null = null
    let studyScope: string[] | undefined

    const props: FolderExplorerViewProps = {
      folderNode: {
        id: 'folder-uci',
        parent_id: null,
        kind: 'folder',
        title: 'UCI Adulto',
        order: 0,
        system: null,
        created_at: 1732147200000,
        updated_at: 1732147200000,
        deleted_at: null,
      },
      nodes: [],
      onSelectNode: () => {},
      onCreateArticle: () => {},
      onCreateSubfolder: () => {},
      theme: 'dark',
      onToggleTheme: () => {},
      dueFlashcardsCount: 4,
      onOpenStudy: (nodeIds) => {
        studyScope = nodeIds
      },
      templates: [],
      onCreateFromTemplate: (title, parentId) => {
        templateCall = { title, parentId }
      },
    }

    props.onCreateFromTemplate?.('Protocolo Sepsis', 'folder-uci')
    props.onOpenStudy?.(['art-sepsis'])

    expect(templateCall).toEqual({ title: 'Protocolo Sepsis', parentId: 'folder-uci' })
    expect(studyScope).toEqual(['art-sepsis'])
  })

  it('acepta onBulkExportPdf con folderId y lista opcional de artículos seleccionados', () => {
    let exportCall: { folderId: string; selectedIds?: string[] } | null = null

    const props: FolderExplorerViewProps = {
      folderNode: {
        id: 'folder-cardio',
        parent_id: null,
        kind: 'folder',
        title: 'Cardiología',
        order: 0,
        system: null,
        created_at: 1732147200000,
        updated_at: 1732147200000,
        deleted_at: null,
      },
      nodes: [],
      onSelectNode: () => {},
      onCreateArticle: () => {},
      onCreateSubfolder: () => {},
      onBulkExportPdf: (folderId, selectedIds) => {
        exportCall = { folderId, selectedIds }
      },
    }

    props.onBulkExportPdf?.('folder-cardio', ['art-iam', 'art-fa'])
    expect(exportCall).toEqual({ folderId: 'folder-cardio', selectedIds: ['art-iam', 'art-fa'] })

    props.onBulkExportPdf?.('folder-cardio')
    expect(exportCall).toEqual({ folderId: 'folder-cardio', selectedIds: undefined })
  })

  it('propaga calendarNeedsConsent a ClinicalStationHeader en vista de carpeta', () => {
    const html = renderToStaticMarkup(
      createElement(FolderExplorerView, {
        folderNode: {
          id: 'folder-uci',
          parent_id: null,
          kind: 'folder',
          title: 'UCI Adulto',
          order: 0,
          system: null,
          created_at: 1732147200000,
          updated_at: 1732147200000,
          deleted_at: null,
        },
        nodes: [],
        onSelectNode: () => {},
        onCreateArticle: () => {},
        onCreateSubfolder: () => {},
        onOpenCalendar: () => {},
        calendarEnabled: true,
        calendarNeedsConsent: true,
      }),
    )

    expect(html).toContain('data-testid="header-calendar-btn"')
    expect(html).toContain('aria-label="Agenda: permisos requeridos"')
    expect(html).toContain('bg-[var(--cl-warn-soft)]')
  })

  it('renderiza pill de alcance local/global y propaga onSelectSearchHit cuando hay búsqueda activa', () => {
    let hitCall: { id: string; page?: number | null } | null = null

    const folderNode = {
      id: 'folder-cardio',
      parent_id: null,
      kind: 'folder' as const,
      title: 'Cardiología',
      order: 0,
      system: null,
      created_at: 1732147200000,
      updated_at: 1732147200000,
      deleted_at: null,
    }

    const html = renderToStaticMarkup(
      createElement(FolderExplorerView, {
        folderNode,
        nodes: [folderNode],
        initialFilterText: 'amiodarona',
        onSelectNode: () => {},
        onSelectSearchHit: (id, target) => {
          hitCall = { id, page: target?.pageNumber }
        },
        onCreateArticle: () => {},
        onCreateSubfolder: () => {},
      }),
    )

    expect(html).toContain('Solo en Cardiología')
    expect(html).toContain('Todo SINDECON')
    expect(hitCall).toBeNull()
  })

  it('aplica markFilter antes de limit: 25 mediante computeFolderSearchAllowedNodeIds sin truncar resultados', () => {
    const now = Date.now()
    const folder: NodeRow = {
      id: 'f-urg',
      parent_id: null,
      kind: 'folder',
      title: 'Urgencias',
      order: 0,
      system: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    }
    const otherFolder: NodeRow = {
      id: 'f-ped',
      parent_id: null,
      kind: 'folder',
      title: 'Pediatría',
      order: 1,
      system: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    }

    const articles: NodeRow[] = Array.from({ length: 28 }, (_, idx) => ({
      id: `art-${idx}`,
      parent_id: idx === 27 ? otherFolder.id : folder.id,
      kind: 'article',
      title: idx === 26 ? 'Nota Crítica' : `Protocolo ${idx}`,
      order: idx,
      system: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    }))
    const allNodes = [folder, otherFolder, ...articles]
    const clinicalMarks = { 'art-26': 'critical' as const, 'art-27': 'critical' as const }

    const folderCriticalIds = computeFolderSearchAllowedNodeIds({
      nodes: allNodes,
      folderId: folder.id,
      searchScope: 'folder',
      markFilter: 'critical',
      clinicalMarks,
    })
    expect(folderCriticalIds).toEqual(new Set(['art-26']))

    const globalCriticalIds = computeFolderSearchAllowedNodeIds({
      nodes: allNodes,
      folderId: folder.id,
      searchScope: 'all',
      markFilter: 'critical',
      clinicalMarks,
    })
    expect(globalCriticalIds).toEqual(new Set(['art-26', 'art-27']))

    const chunks = articles.map((a, idx) => ({
      id: `${a.id}::0`,
      nodeId: a.id,
      title: a.title,
      sectionTitle: 'Manejo',
      sectionAnchor: 'reader-sec-manejo',
      pageNumber: null,
      sourceKind: 'markdown' as const,
      rootFolderId: a.parent_id,
      specialty: a.parent_id === folder.id ? 'Urgencias' : 'Pediatría',
      tags: '',
      text: idx < 26 ? 'sepsis sepsis sepsis manejo inicial' : 'sepsis manejo',
    }))

    const results = fuseAndGroupHybridResults({
      query: 'sepsis',
      chunkIndex: buildChunkIndex(chunks),
      allChunks: chunks,
      filter: { allowedNodeIds: folderCriticalIds },
      limit: 25,
    })

    expect(results).toHaveLength(1)
    expect(results[0]?.nodeId).toBe('art-26')
  })

  it('reenvía appMode, onChangeAppMode y onOpenPharmaCheck a la cabecera compartida', () => {
    const folderNode: NodeRow = {
      id: 'folder-urg',
      parent_id: null,
      kind: 'folder',
      title: 'Urgencias',
      order: 0,
      system: null,
      created_at: 1732147200000,
      updated_at: 1732147200000,
      deleted_at: null,
    }
    const html = renderToStaticMarkup(
      createElement(FolderExplorerView, {
        folderNode,
        nodes: [folderNode],
        onSelectNode: () => {},
        onCreateArticle: () => {},
        onCreateSubfolder: () => {},
        appMode: 'study',
        onChangeAppMode: () => {},
        onOpenPharmaCheck: () => {},
      }),
    )
    expect(html).toContain('data-testid="mode-switch-study"')
    expect(html).toContain('data-testid="mode-switch-work"')
    expect(html).toContain('data-testid="header-pharma-btn"')
  })
})
