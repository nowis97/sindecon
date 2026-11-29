import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { FlashcardLivePreview } from './FlashcardLivePreview'
import {
  GenerateFlashcardsModal,
  type FolderDeckArticleInput,
} from './GenerateFlashcardsModal'

describe('FlashcardLivePreview & GenerateFlashcardsModal (ML Clínico ONNX)', () => {
  it('FlashcardLivePreview renderiza badge ML Clínico para sourceType=local_ml y preserva badges previos', () => {
    const mlHtml = renderToStaticMarkup(
      React.createElement(FlashcardLivePreview, {
        front: 'El {{c1::haloperidol intravenoso}} prolonga el QT.',
        back: '**haloperidol intravenoso**',
        sourceType: 'local_ml',
      }),
    )
    expect(mlHtml).toContain('ML Clínico')

    const structuralHtml = renderToStaticMarkup(
      React.createElement(FlashcardLivePreview, {
        front: 'Pregunta estructural',
        back: 'Respuesta estructural',
        sourceType: 'structural',
      }),
    )
    expect(structuralHtml).toContain('Estructural')
  })

  it('GenerateFlashcardsModal muestra 4 modos en artículo y solo 2 en modo carpeta', () => {
    const articleHtml = renderToStaticMarkup(
      React.createElement(GenerateFlashcardsModal, {
        isOpen: true,
        onClose: () => {},
        nodeId: 'n1',
        articleTitle: 'Agitación',
        bodyMd: '# Agitación\nContenido clínico de prueba suficiente.',
      }),
    )
    expect(articleHtml).toContain('Extractor Rápido')
    expect(articleHtml).toContain('ML Clínico (ONNX)')
    expect(articleHtml).toContain('IA Local (WebGPU)')
    expect(articleHtml).toContain('IA Cloud')
    expect(articleHtml).toContain('data-testid="ml-mode-tab"')
    expect(articleHtml).toContain('data-testid="generate-trigger-btn"')
    expect(articleHtml).toContain('data-testid="save-deck-btn"')
    expect(articleHtml).toContain('Extraer Flashcards del Artículo')

    const articles: FolderDeckArticleInput[] = [
      {
        nodeId: 'n1',
        articleTitle: 'Agitación',
        bodyMd:
          '# Agitación\nEl haloperidol intravenoso requiere monitorización electrocardiográfica estrecha por riesgo de prolongación del intervalo QTc y torsades de pointes en pacientes críticos.',
      },
      {
        nodeId: 'n2',
        articleTitle: 'Delirium',
        bodyMd:
          '# Delirium\nEl diagnóstico clínico de delirium se apoya en la escala CAM evaluando inicio agudo, curso fluctuante, inatención y pensamiento desorganizado.',
      },
    ]

    const folderHtml = renderToStaticMarkup(
      React.createElement(GenerateFlashcardsModal, {
        isOpen: true,
        onClose: () => {},
        nodeId: 'folder-1',
        articleTitle: 'Psiquiatría',
        bodyMd: '',
        folderDeckContext: {
          folderTitle: 'Psiquiatría',
          articles,
        },
      }),
    )
    expect(folderHtml).toContain('ML Clínico (ONNX)')
    expect(folderHtml).toContain('Extractor Rápido')
    expect(folderHtml).toContain('2 artículos')
    expect(folderHtml).toContain('Psiquiatría')
    expect(folderHtml).toContain('Generar Mazo de Carpeta con ML Clínico')
    expect(folderHtml).toContain('palabras')
    expect(folderHtml).toContain('data-testid="ml-mode-tab"')
    expect(folderHtml).toContain('data-testid="generate-trigger-btn"')
    expect(folderHtml).toContain('data-testid="save-deck-btn"')
    expect(folderHtml).not.toContain('IA Local (WebGPU)')
    expect(folderHtml).not.toContain('IA Cloud')
  })

  it('GenerateFlashcardsModal no renderiza markup cuando isOpen es false', () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(GenerateFlashcardsModal, {
        isOpen: false,
        onClose: () => {},
        nodeId: 'n1',
        articleTitle: 'Agitación',
        bodyMd: 'Texto clínico',
      }),
    )
    expect(closedHtml).toBe('')
  })
})
