import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ArticleWorkspaceView,
  type ArticleWorkspaceViewProps,
} from './ArticleWorkspaceView'
import type { ArticleReaderProps } from './ArticleReader'
import type { PdfDocumentViewerProps } from './PdfDocumentViewer'
import { computeScaledPageHeight } from '../../utils/pdfAnnotationUtils'

describe('ArticleWorkspaceView Component Contract', () => {
  it('exporta ArticleWorkspaceView como componente funcional de React', () => {
    expect(typeof ArticleWorkspaceView).toBe('function')
  })

  it('acepta las props completas de lectura, edición y herramientas clínicas', () => {
    let editModeToggled: boolean | null = null
    let flashcardsOpened = false
    let smartImportOpened = false
    let pdfOpened = false
    let movedTarget: string | null | undefined = undefined
    let duplicatedId: string | null = null
    let deletedId: string | null = null

    const props: ArticleWorkspaceViewProps = {
      articleNode: {
        id: 'art-ic',
        parent_id: null,
        kind: 'article',
        title: 'Insuficiencia Cardíaca',
        order: 0,
        system: null,
        created_at: 1732147200000,
        updated_at: 1732147200000,
        deleted_at: null,
      },
      nodes: [],
      tags: ['cardiologia', 'uci'],
      currentBody: '# Insuficiencia Cardíaca\n\n## Definición\nSíndrome clínico.',
      isArticleReady: true,
      isPdfArticle: false,
      effectiveEditMode: false,
      editorRevision: 0,
      editorRef: { current: null },
      backlinks: [],
      isFavorite: true,
      onToggleFavorite: () => {},
      onRenameArticle: () => {},
      onSelectNode: () => {},
      onSelectArticle: () => {},
      onSetEditMode: (val) => {
        editModeToggled = val
      },
      onSaveMarkdown: () => {},
      onOpenExportPdf: () => {
        pdfOpened = true
      },
      onOpenExportGoogleDocs: () => {},
      onOpenFlashcards: () => {
        flashcardsOpened = true
      },
      onOpenSmartImport: () => {
        smartImportOpened = true
      },
      onCreateArticle: () => {},
      onOpenCommandPalette: () => {},
      onMoveArticle: (_nodeId, targetFolderId) => {
        movedTarget = targetFolderId
      },
      onDuplicateArticle: (nodeId) => {
        duplicatedId = nodeId
      },
      onDeleteArticle: (nodeId) => {
        deletedId = nodeId
      },
    }

    props.onSetEditMode(true)
    props.onOpenFlashcards()
    props.onOpenSmartImport()
    props.onOpenExportPdf()
    props.onMoveArticle?.('art-ic', 'folder-cardio')
    props.onDuplicateArticle?.('art-ic')
    props.onDeleteArticle?.('art-ic')

    expect(editModeToggled).toBe(true)
    expect(flashcardsOpened).toBe(true)
    expect(smartImportOpened).toBe(true)
    expect(pdfOpened).toBe(true)
    expect(movedTarget).toBe('folder-cardio')
    expect(duplicatedId).toBe('art-ic')
    expect(deletedId).toBe('art-ic')
  })

  it('acepta props opcionales de salto directo desde búsqueda (targetSectionAnchor, targetPdfPage)', () => {
    let consumed = false
    const props: ArticleWorkspaceViewProps = {
      articleNode: {
        id: 'art-ic',
        parent_id: null,
        kind: 'article',
        title: 'Insuficiencia Cardíaca',
        order: 0,
        system: null,
        created_at: 1732147200000,
        updated_at: 1732147200000,
        deleted_at: null,
      },
      nodes: [],
      tags: [],
      currentBody: '# IC\n\n## Tratamiento\nFurosemida.',
      isArticleReady: true,
      isPdfArticle: false,
      effectiveEditMode: false,
      editorRevision: 0,
      editorRef: { current: null },
      backlinks: [],
      isFavorite: false,
      onToggleFavorite: () => {},
      onRenameArticle: () => {},
      onSelectNode: () => {},
      onSelectArticle: () => {},
      onSetEditMode: () => {},
      onSaveMarkdown: () => {},
      onOpenExportPdf: () => {},
      onOpenExportGoogleDocs: () => {},
      onOpenFlashcards: () => {},
      onOpenSmartImport: () => {},
      targetSectionAnchor: 'reader-sec-tratamiento',
      targetPdfPage: 4,
      onConsumeSearchTarget: () => {
        consumed = true
      },
    }

    expect(props.targetSectionAnchor).toBe('reader-sec-tratamiento')
    expect(props.targetPdfPage).toBe(4)
    props.onConsumeSearchTarget?.()
    expect(consumed).toBe(true)
  })

  it('propaga onConsumeSearchTarget hacia onPdfInitialPageConsumed y onInitialPageConsumed para PDFs', () => {
    let consumedCount = 0
    const workspaceProps: ArticleWorkspaceViewProps = {
      articleNode: {
        id: 'art-pdf',
        parent_id: null,
        kind: 'article',
        title: 'Guía PDF',
        order: 0,
        system: null,
        created_at: 1732147200000,
        updated_at: 1732147200000,
        deleted_at: null,
      },
      nodes: [],
      tags: [],
      currentBody: ':::pdf[Guía PDF](asset://pdf-1)',
      isArticleReady: true,
      isPdfArticle: true,
      effectiveEditMode: false,
      editorRevision: 0,
      editorRef: { current: null },
      backlinks: [],
      isFavorite: false,
      onToggleFavorite: () => {},
      onRenameArticle: () => {},
      onSelectNode: () => {},
      onSelectArticle: () => {},
      onSetEditMode: () => {},
      onSaveMarkdown: () => {},
      onOpenExportPdf: () => {},
      onOpenExportGoogleDocs: () => {},
      onOpenFlashcards: () => {},
      onOpenSmartImport: () => {},
      targetPdfPage: 5,
      onConsumeSearchTarget: () => {
        consumedCount += 1
      },
    }

    const readerProps: ArticleReaderProps = {
      markdown: workspaceProps.currentBody,
      onWikiLinkClick: () => {},
      initialPdfPage: workspaceProps.targetPdfPage,
      onPdfInitialPageConsumed: workspaceProps.onConsumeSearchTarget,
    }

    const pdfProps: PdfDocumentViewerProps = {
      src: 'asset://pdf-1',
      title: workspaceProps.articleNode.title,
      initialPage: readerProps.initialPdfPage,
      onInitialPageConsumed: readerProps.onPdfInitialPageConsumed,
    }

    pdfProps.onInitialPageConsumed?.()
    expect(consumedCount).toBe(1)
  })

  it('renderiza anclas consistentes en el lector y escala proporcionalmente la altura estimada de página PDF', () => {
    expect(computeScaledPageHeight(792, 1.25)).toBe(990)
    expect(computeScaledPageHeight(792, 1.5)).toBe(1188)
    expect(computeScaledPageHeight(0, 1.5)).toBe(0)

    const html = renderToStaticMarkup(
      createElement(ArticleWorkspaceView, {
        articleNode: {
          id: 'art-ic',
          parent_id: null,
          kind: 'article',
          title: 'Protocolo',
          order: 0,
          system: null,
          created_at: 1732147200000,
          updated_at: 1732147200000,
          deleted_at: null,
        },
        nodes: [],
        tags: [],
        currentBody: '# Protocolo\n\n## ⚠️\nAlerta.\n\n## Manejo agudo (Parte 2)\nFurosemida.',
        isArticleReady: true,
        isPdfArticle: false,
        effectiveEditMode: false,
        editorRevision: 0,
        editorRef: { current: null },
        backlinks: [],
        isFavorite: false,
        onToggleFavorite: () => {},
        onRenameArticle: () => {},
        onSelectNode: () => {},
        onSelectArticle: () => {},
        onSetEditMode: () => {},
        onSaveMarkdown: () => {},
        onOpenExportPdf: () => {},
        onOpenExportGoogleDocs: () => {},
        onOpenFlashcards: () => {},
        onOpenSmartImport: () => {},
      }),
    )

    expect(html).toContain('id="reader-sec-inicio"')
    expect(html).toContain('id="reader-sec-manejo-agudo"')
  })
})
