import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CommandPalette } from './CommandPalette'

describe('CommandPalette Concept Search Contract', () => {
  it('renderiza filtros de especialidad e IA conceptual cuando está abierto', () => {
    const html = renderToStaticMarkup(
      createElement(CommandPalette, {
        isOpen: true,
        onClose: () => {},
        nodes: [
          {
            id: 'f-med',
            parent_id: null,
            kind: 'folder',
            title: 'Medicina Interna',
            order: 0,
            system: null,
            created_at: 1,
            updated_at: 1,
            deleted_at: null,
          },
        ],
        onSelectArticle: () => {},
        onOpenCreatePrompt: () => {},
        onOpenQuickCapture: () => {},
        onToggleTheme: () => {},
        onGoHome: () => {},
        onGoInbox: () => {},
        initialQuery: 'amiodarona',
      }),
    )

    expect(html).toContain('Todas')
    expect(html).toContain('Medicina Interna')
    expect(html).toContain('IA conceptual')
  })

  it('marca data-action-index y data-active-action en comandos coincidentes cuando hay búsqueda activa', () => {
    const html = renderToStaticMarkup(
      createElement(CommandPalette, {
        isOpen: true,
        onClose: () => {},
        nodes: [],
        onSelectArticle: () => {},
        onOpenCreatePrompt: () => {},
        onOpenQuickCapture: () => {},
        onToggleTheme: () => {},
        onGoHome: () => {},
        onGoInbox: () => {},
        initialQuery: 'nuevo',
      }),
    )

    expect(html).toContain('data-action-index="0"')
    expect(html).toContain('data-active-action="true"')
  })

  it('muestra la acción de revisión farmacoterapéutica solo cuando se pasa onOpenPharmaCheck', () => {
    const baseProps = {
      isOpen: true,
      onClose: () => {},
      nodes: [],
      onSelectArticle: () => {},
      onOpenCreatePrompt: () => {},
      onOpenQuickCapture: () => {},
      onToggleTheme: () => {},
      onGoHome: () => {},
      onGoInbox: () => {},
    }

    const withoutHandlerHtml = renderToStaticMarkup(createElement(CommandPalette, baseProps))
    expect(withoutHandlerHtml).not.toContain('Revisar interacciones de fármacos')

    const withHandlerHtml = renderToStaticMarkup(
      createElement(CommandPalette, {
        ...baseProps,
        onOpenPharmaCheck: () => {},
      }),
    )
    expect(withHandlerHtml).toContain('Revisar interacciones de fármacos')
  })
})
