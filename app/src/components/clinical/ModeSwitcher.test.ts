import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ModeSwitcher } from './ModeSwitcher'

describe('ModeSwitcher', () => {
  it('renderiza tablist accesible con Estudio y Laboral', () => {
    const html = renderToStaticMarkup(createElement(ModeSwitcher, { mode: 'work', onChange: () => {} }))
    expect(html).toContain('role="tablist"')
    expect(html).toContain('data-testid="mode-switch-study"')
    expect(html).toContain('data-testid="mode-switch-work"')
    expect(html).toContain('aria-selected="true"')
  })
})
