import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SYSTEM_CLINICAL_TEMPLATES } from '../../domain/clinical/presets'
import { ClinicalTemplateEditorModal } from './ClinicalTemplateEditorModal'
import { ClinicalNoteCopyModal } from './ClinicalNoteCopyModal'

describe('ClinicalTemplateEditorModal & ClinicalNoteCopyModal', () => {
  it('renderiza clonación de plantilla maestra con controles ↑/↓ y campos de examen físico', () => {
    const html = renderToStaticMarkup(
      createElement(ClinicalTemplateEditorModal, {
        isOpen: true,
        mode: 'clone',
        initialTemplate: SYSTEM_CLINICAL_TEMPLATES[0],
        onSave: async () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('data-testid="tpl-editor-title"')
    expect(html).toContain('data-testid="tpl-editor-type"')
    expect(html).toContain('data-testid="tpl-editor-age"')
    expect(html).toContain('Atención Aguda (copia)')
    expect(html).toContain('Orden de anamnesis')
    expect(html).toContain('Signos vitales')
    expect(html).toContain('Examen físico segmentario')
    expect(html).toContain('data-testid="tpl-sec-up-1"')
  })

  it('renderiza textarea seleccionable en ClinicalNoteCopyModal', () => {
    const html = renderToStaticMarkup(
      createElement(ClinicalNoteCopyModal, {
        isOpen: true,
        noteText: '# Nota de prueba',
        onClose: () => {},
      }),
    )
    expect(html).toContain('# Nota de prueba')
    expect(html).toContain('data-testid="clinical-copy-fallback-textarea"')
  })
})
