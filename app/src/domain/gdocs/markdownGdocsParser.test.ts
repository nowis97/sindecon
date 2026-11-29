import { describe, it, expect } from 'vitest'
import { parseMarkdownToClinicalBlocks, type ClinicalBlock } from './markdownGdocsParser'

describe('markdownGdocsParser', () => {
  it('extrae encabezados H1, H2 y H3', () => {
    const md = '# Título Principal\n## Subtítulo 1\n### Subsección A'
    const blocks: ClinicalBlock[] = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toEqual([
      { kind: 'heading', level: 1, text: 'Título Principal' },
      { kind: 'heading', level: 2, text: 'Subtítulo 1' },
      { kind: 'heading', level: 3, text: 'Subsección A' },
    ])
  })

  it('aísla bloques de código mermaid', () => {
    const md = 'Texto previo.\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nTexto posterior.'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toEqual({ kind: 'paragraph', text: 'Texto previo.' })
    expect(blocks[1]).toEqual({ kind: 'mermaid', code: 'graph TD\n  A --> B' })
    expect(blocks[2]).toEqual({ kind: 'paragraph', text: 'Texto posterior.' })
  })

  it('detecta callouts clínicos de advertencia y notas médicas', () => {
    const md = '> [!WARNING]\n> Dosis máxima de paracetamol: 4g/día en adultos.\n\n> [!NOTE]\n> Control en 48 horas.'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toEqual({
      kind: 'callout',
      calloutType: 'warning',
      title: 'ADVERTENCIA',
      text: 'Dosis máxima de paracetamol: 4g/día en adultos.',
    })
    expect(blocks[1]).toEqual({
      kind: 'callout',
      calloutType: 'note',
      title: 'NOTA CLÍNICA',
      text: 'Control en 48 horas.',
    })
  })

  it('procesa tablas Markdown simples', () => {
    const md = '| Parámetro | Valor |\n|---|---|\n| PAS | 120 |\n| PAD | 80 |'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('table')
    if (blocks[0].kind === 'table') {
      expect(blocks[0].headers).toEqual(['Parámetro', 'Valor'])
      expect(blocks[0].rows).toEqual([
        ['PAS', '120'],
        ['PAD', '80'],
      ])
    }
  })

  it('procesa listas desordenadas y ordenadas', () => {
    const md = '- Item 1\n- Item 2\n\n1. Paso 1\n2. Paso 2'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toEqual([
      { kind: 'list', ordered: false, items: ['Item 1', 'Item 2'] },
      { kind: 'list', ordered: true, items: ['Paso 1', 'Paso 2'] },
    ])
  })

  it('procesa callouts de dosificación, importante y consejos', () => {
    const md = '> [!DOSAGE]\n> 500mg cada 8 horas.\n\n> [!IMPORTANT]\n> Alergia a penicilina.\n\n> [!TIP]\n> Tomar con comidas.'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toEqual([
      {
        kind: 'callout',
        calloutType: 'dosage',
        title: 'DOSIFICACIÓN',
        text: '500mg cada 8 horas.',
      },
      {
        kind: 'callout',
        calloutType: 'important',
        title: 'IMPORTANTE',
        text: 'Alergia a penicilina.',
      },
      {
        kind: 'callout',
        calloutType: 'note',
        title: 'CONSEJO CLÍNICO',
        text: 'Tomar con comidas.',
      },
    ])
  })

  it('procesa bloques de código estándar no mermaid', () => {
    const md = '```json\n{"status": "ok"}\n```'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toEqual([
      {
        kind: 'code',
        language: 'json',
        code: '{"status": "ok"}',
      },
    ])
  })

  it('emite líneas con pipes aisladas (< 2 líneas) como párrafos sin perder contenido subsiguiente', () => {
    const md = '| Texto aislado |\n\nSiguiente párrafo.'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toEqual([
      { kind: 'paragraph', text: '| Texto aislado |' },
      { kind: 'paragraph', text: 'Siguiente párrafo.' },
    ])
  })

  it('soporta saltos de línea Windows CRLF (\\r\\n)', () => {
    const md = '# Título\r\n\r\n> [!NOTE]\r\n> Nota con CRLF.\r\n\r\n- Item 1\r\n- Item 2\r\n'
    const blocks = parseMarkdownToClinicalBlocks(md)

    expect(blocks).toEqual([
      { kind: 'heading', level: 1, text: 'Título' },
      { kind: 'callout', calloutType: 'note', title: 'NOTA CLÍNICA', text: 'Nota con CRLF.' },
      { kind: 'list', ordered: false, items: ['Item 1', 'Item 2'] },
    ])
  })

  it('detecta callouts naturales de la plantilla Apuntes 5to-2 y bloques :::ancho-completo', () => {
    const md = [
      'Ejemplo clínico: caso típico.',
      'Perla clínica: dato de alto rendimiento.',
      'Advertencia: urgencia vital.',
      'Definición: criterio formal.',
      ':::ancho-completo',
      '| Col 1 | Col 2 |',
      '| --- | --- |',
      '| A | B |',
      ':::',
    ].join('\n')

    const blocks = parseMarkdownToClinicalBlocks(md)
    expect(blocks).toEqual([
      { kind: 'callout', calloutType: 'example', title: 'Ejemplo clínico:', text: 'caso típico.' },
      { kind: 'callout', calloutType: 'pearl', title: 'Perla clínica:', text: 'dato de alto rendimiento.' },
      { kind: 'callout', calloutType: 'warning', title: 'Advertencia:', text: 'urgencia vital.' },
      { kind: 'callout', calloutType: 'definition', title: 'Definición:', text: 'criterio formal.' },
      { kind: 'table', headers: ['Col 1', 'Col 2'], rows: [['A', 'B']], fullWidth: true },
    ])
  })

  it('soporta marcadores explícitos de plantilla (@SUBTÍTULO:, ####, listas nivel 2, [!EJEMPLO/PERLA/ADVERTENCIA/DEFINICIÓN/NOTA], *FIGURA:*, REF:)', () => {
    const md = [
      '# Tema Principal',
      '@SUBTÍTULO: Medicina Interna · Apuntes 5to-2',
      '## Título 1',
      '### Título 2',
      '#### Título 3',
      '- Nivel 1',
      '  - Nivel 2',
      '> [!EJEMPLO]',
      '> Caso ejemplo.',
      '> [!PERLA]',
      '> Perla clínica.',
      '> [!ADVERTENCIA]',
      '> Urgencia.',
      '> [!DEFINICIÓN]',
      '> Criterio.',
      '> [!NOTA]',
      '> Nota secundaria.',
      '*FIGURA:* Pie de tabla.',
      'REF: Autor. Guía clínica. 2026.',
    ].join('\n')

    const blocks = parseMarkdownToClinicalBlocks(md)
    expect(blocks).toEqual([
      { kind: 'heading', level: 1, text: 'Tema Principal' },
      { kind: 'paragraph', text: 'Medicina Interna · Apuntes 5to-2', variant: 'subtitle' },
      { kind: 'heading', level: 2, text: 'Título 1' },
      { kind: 'heading', level: 3, text: 'Título 2' },
      { kind: 'heading', level: 4, text: 'Título 3' },
      { kind: 'list', ordered: false, items: ['Nivel 1', 'Nivel 2'], itemLevels: [0, 1] },
      { kind: 'callout', calloutType: 'example', title: 'Ejemplo clínico:', text: 'Caso ejemplo.' },
      { kind: 'callout', calloutType: 'pearl', title: 'Perla clínica:', text: 'Perla clínica.' },
      { kind: 'callout', calloutType: 'warning', title: 'Advertencia:', text: 'Urgencia.' },
      { kind: 'callout', calloutType: 'definition', title: 'Definición:', text: 'Criterio.' },
      { kind: 'paragraph', text: 'Nota secundaria.', variant: 'secondary' },
      { kind: 'paragraph', text: '*FIGURA:* Pie de tabla.', variant: 'caption' },
      { kind: 'paragraph', text: 'Autor. Guía clínica. 2026.', variant: 'bibliography' },
    ])
  })

  it('conserva nombres dados y nombres entre corchetes en perlas para Google Docs / Word', () => {
    const md = [
      '> [!PERLA] [Criterio de Light]',
      '> LDH pleural/sérica > 0.6 indica exudado.',
      '',
      '> [!PERLA: Hiponatremia en IC]',
      '',
      '> [!Signo de Beck]',
      '> Hipotensión, ruidos apagados e ingurgitación yugular.',
      '',
      '**Perla de ECG:** Onda T picuda en hiperkalemia.',
    ].join('\n')

    const blocks = parseMarkdownToClinicalBlocks(md)
    expect(blocks).toEqual([
      {
        kind: 'callout',
        calloutType: 'pearl',
        title: 'Criterio de Light',
        text: 'LDH pleural/sérica > 0.6 indica exudado.',
      },
      {
        kind: 'callout',
        calloutType: 'pearl',
        title: 'Hiponatremia en IC',
        text: '',
      },
      {
        kind: 'callout',
        calloutType: 'pearl',
        title: 'Signo de Beck',
        text: 'Hipotensión, ruidos apagados e ingurgitación yugular.',
      },
      {
        kind: 'callout',
        calloutType: 'pearl',
        title: 'Perla de ECG',
        text: 'Onda T picuda en hiperkalemia.',
      },
    ])
  })

  it('aplica [!ANCHO COMPLETO] al bloque siguiente sin emitir callout y convierte [!IMAGEN] en nota neutra', () => {
    const md = [
      '> [!ANCHO COMPLETO]',
      '',
      '| Criterio | Conducta |',
      '| --- | --- |',
      '| A | B |',
      '',
      '> [!IMAGEN]',
      '> Ecografía TV.',
      '> Archivo: cap67_p01_1.png',
    ].join('\n')

    expect(parseMarkdownToClinicalBlocks(md)).toEqual([
      { kind: 'table', headers: ['Criterio', 'Conducta'], rows: [['A', 'B']], fullWidth: true },
      {
        kind: 'callout',
        calloutType: 'note',
        title: 'Figura pendiente',
        text: 'Ecografía TV. Archivo: cap67_p01_1.png',
      },
    ])
  })
})
