import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { AiSettingsModal } from './AiSettingsModal'
import { DEFAULT_CLINICAL_NER_MODEL } from '../../db/flashcards'

describe('AiSettingsModal ML ONNX section', () => {
  it('renderiza sección de configuración y caché ML Clínico Local (ONNX)', () => {
    const html = renderToStaticMarkup(
      React.createElement(AiSettingsModal, {
        isOpen: true,
        onClose: () => {},
      }),
    )
    expect(html).toContain('ML Clínico Local (ONNX)')
    expect(html).toContain('e5-small')
    expect(html).toContain(DEFAULT_CLINICAL_NER_MODEL)
    expect(html).toContain('Sin descargar')
    expect(html).toContain('Limpiar caché ML')
    expect(html).toContain('Modelo NER avanzado')
  })

  it('no renderiza markup cuando isOpen es false', () => {
    const html = renderToStaticMarkup(
      React.createElement(AiSettingsModal, {
        isOpen: false,
        onClose: () => {},
      }),
    )
    expect(html).toBe('')
  })
})
