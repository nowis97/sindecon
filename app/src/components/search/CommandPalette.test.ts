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
})
