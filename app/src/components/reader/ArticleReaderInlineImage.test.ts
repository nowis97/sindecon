import { describe, it, expect } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ArticleReader } from './ArticleReader'

describe('imágenes inline asset://', () => {
  it('renderiza una imagen embebida en un párrafo sin mostrar el markdown crudo', () => {
    const markdown =
      'Hallazgo: ![1.00](asset://e7a776a5-1dd6-496d-b6ec0b98f484e912) en el oído medio.'

    const html = renderToStaticMarkup(
      React.createElement(ArticleReader, {
        markdown,
        onWikiLinkClick: () => {},
        articleTitle: 'Oído externo y medio',
        hideReaderToolbar: true,
      }),
    )

    expect(html).not.toContain('![1.00]')
    expect(html).toContain('image-placeholder')
  })
})
