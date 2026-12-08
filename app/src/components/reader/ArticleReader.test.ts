import { describe, it, expect } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ArticleReader,
  parseMarkdownBlocks,
  prepareTemplateDocument,
  partitionBlocksIntoSheets,
  estimateBlockHeight,
  paginateTwoColumnBlocks,
  groupEditorialUnits,
  buildTwoColumnBands,
  A4_TWO_COLUMN_CAPACITY_PX,
  type ArticleReaderProps,
} from './ArticleReader'

describe('parseMarkdownBlocks - Bloques Multicolumna (:::columns)', () => {
  it('parsea correctamente un bloque de 2 columnas con encabezados y listas', () => {
    const md = `
# Título Principal

:::columns
### Columna Izquierda
- Criterio 1
- Criterio 2

|||

### Columna Derecha
- Tratamiento A
- Tratamiento B
:::

Párrafo posterior
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(3)
    expect(blocks[0].type).toBe('header')
    expect(blocks[1].type).toBe('columns')
    expect(blocks[2].type).toBe('paragraph')

    if (blocks[1].type === 'columns') {
      expect(blocks[1].columns.length).toBe(2)

      // Columna 1
      const col1 = blocks[1].columns[0]
      expect(col1[0]).toEqual({ type: 'header', level: 3, text: 'Columna Izquierda' })
      expect(col1[1].type).toBe('list')

      // Columna 2
      const col2 = blocks[1].columns[1]
      expect(col2[0]).toEqual({ type: 'header', level: 3, text: 'Columna Derecha' })
      expect(col2[1].type).toBe('list')
    }
  })

  it('parsea dinámicamente 3 columnas con dos separadores |||', () => {
    const md = `
:::columns
### Leve
Amoxicilina

|||

### Moderado
Ceftriaxona

|||

### Severo
Ceftriaxona + Claritromicina
:::
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('columns')

    if (blocks[0].type === 'columns') {
      expect(blocks[0].columns.length).toBe(3)
      expect(blocks[0].columns[0][0]).toEqual({ type: 'header', level: 3, text: 'Leve' })
      expect(blocks[0].columns[1][0]).toEqual({ type: 'header', level: 3, text: 'Moderado' })
      expect(blocks[0].columns[2][0]).toEqual({ type: 'header', level: 3, text: 'Severo' })
    }
  })

  it('soporta callouts, tablas y formatos anidados dentro de las columnas', () => {
    const md = `
:::columns
> [!WARNING] Alerta
> Criterio de gravedad.

|||

| Fármaco | Dosis |
| --- | --- |
| Amikacina | 15 mg/kg |
:::
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('columns')

    if (blocks[0].type === 'columns') {
      expect(blocks[0].columns[0][0].type).toBe('callout')
      expect(blocks[0].columns[1][0].type).toBe('table')
    }
  })

  it('cierra automáticamente y sin error un bloque :::columns que no tiene delimitador de cierre al final', () => {
    const md = `
:::columns
### Columna 1
Texto columna 1

|||

### Columna 2
Texto columna 2
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('columns')
    if (blocks[0].type === 'columns') {
      expect(blocks[0].columns.length).toBe(2)
    }
  })

  it('soporta markdown serializado por WYSIWYG con tags <br /> o <br>', () => {
    const md = ':::columns<br />### Diagnóstico Clínico<br />- Criterios Framingham<br />|||<br />### Tratamiento<br />- Diuréticos<br />:::'
    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('columns')
    if (blocks[0].type === 'columns') {
      expect(blocks[0].columns.length).toBe(2)
      expect(blocks[0].columns[0][0]).toEqual({ type: 'header', level: 3, text: 'Diagnóstico Clínico' })
      expect(blocks[0].columns[0][1].type).toBe('list')
      expect(blocks[0].columns[1][0]).toEqual({ type: 'header', level: 3, text: 'Tratamiento' })
      expect(blocks[0].columns[1][1].type).toBe('list')
    }
  })

  it('soporta variantes en español y escapes de colons/pipes (:::columnas, \\:\\:\\:, \\|\\|\\|)', () => {
    const md = `
\\\\:\\\\:\\\\:columnas
### Col A
Dato 1

\\\\|\\\\|\\\\|

### Col B
Dato 2
\\\\:\\\\:\\\\:
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('columns')
    if (blocks[0].type === 'columns') {
      expect(blocks[0].columns.length).toBe(2)
      expect(blocks[0].columns[0][0]).toEqual({ type: 'header', level: 3, text: 'Col A' })
      expect(blocks[0].columns[1][0]).toEqual({ type: 'header', level: 3, text: 'Col B' })
    }
  })
})

describe('parseMarkdownBlocks - Párrafos y Bloques Estándar para Modo Lector', () => {
  it('parsea correctamente párrafos estándar, citas y listas ordenadas/desordenadas', () => {
    const md = `
# Insuficiencia Cardíaca

La insuficiencia cardíaca es un síndrome clínico complejo caracterizado por anomalías estructurales o funcionales del corazón.

> Criterio clínico fundamental: presencia de síntomas típicos acompañados de signos cardinales.

- Disnea de esfuerzo
- Ortopnea
- Edema maleolar bilateral

1. Solicitar ecocardiograma transtorácico
2. Medir biomarcadores NT-proBNP
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(5)
    expect(blocks[0]).toEqual({ type: 'header', level: 1, text: 'Insuficiencia Cardíaca' })
    expect(blocks[1].type).toBe('paragraph')
    expect(blocks[2].type).toBe('blockquote')
    expect(blocks[3].type).toBe('list')
    expect((blocks[3] as any).ordered).toBe(false)
    expect(blocks[4].type).toBe('list')
    expect((blocks[4] as any).ordered).toBe(true)
  })

  it('parsea callouts clínicos (warning, tip, dosage, note)', () => {
    const md = `
> [!WARNING] Criterios de Alarma
> Ingreso inmediato si PAS < 90 mmHg.

> [!DOSIS] Furosemida
> 20 a 40 mg IV inicial.
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(2)
    expect(blocks[0].type).toBe('callout')
    expect((blocks[0] as any).kind).toBe('warning')
    expect(blocks[1].type).toBe('callout')
    expect((blocks[1] as any).kind).toBe('dosage')
  })

  it('parsea correctamente bloques de imágenes médicas standalone', () => {
    const md = `
# Radiología de Tórax

![FIGURA 51-3 Radiografía de tórax en IC](asset://image-rx-thorax-123)

Párrafo posterior a la imagen.
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(3)
    expect(blocks[0]).toEqual({ type: 'header', level: 1, text: 'Radiología de Tórax' })
    expect(blocks[1]).toEqual({
      type: 'image',
      alt: 'FIGURA 51-3 Radiografía de tórax en IC',
      src: 'asset://image-rx-thorax-123',
    })
    expect(blocks[2].type).toBe('paragraph')
  })

  it('parsea imágenes médicas dentro de bloques de columnas paralelas (:::columns)', () => {
    const md = `
:::columns
### Panel A
![Rx A](asset://panel-a)

|||

### Panel B
![Rx B](asset://panel-b)
:::
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('columns')
    if (blocks[0].type === 'columns') {
      expect(blocks[0].columns.length).toBe(2)
      expect(blocks[0].columns[0][1]).toEqual({
        type: 'image',
        alt: 'Rx A',
        src: 'asset://panel-a',
      })
      expect(blocks[0].columns[1][1]).toEqual({
        type: 'image',
        alt: 'Rx B',
        src: 'asset://panel-b',
      })
    }
  })

  it('reconoce y parsea bloques de documentos PDF standalone', () => {
    const md = `
# Guía Clínica

[pdf](asset://1111-2222-3333)

[pdf: Guía de Hipertensión 2024](asset://4444-5555)

[algoritmo.pdf](asset://6666-7777)
`
    const blocks = parseMarkdownBlocks(md)
    expect(blocks).toHaveLength(4)
    expect(blocks[0]).toEqual({ type: 'header', level: 1, text: 'Guía Clínica' })
    expect(blocks[1]).toEqual({ type: 'pdf', src: 'asset://1111-2222-3333', title: undefined })
    expect(blocks[2]).toEqual({ type: 'pdf', src: 'asset://4444-5555', title: 'Guía de Hipertensión 2024' })
    expect(blocks[3]).toEqual({ type: 'pdf', src: 'asset://6666-7777', title: 'algoritmo.pdf' })
  })
})

describe('parseMarkdownBlocks - Callouts clínicos con corchetes escapados y directos', () => {
  it('parsea callout con corchetes escapados (ej. \\[!DOSIS\\])', () => {
    const md = `
\\[!DOSIS\\]
Dosificación: Revisar protocolo de dosis
400–800 μg.
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('callout')
    if (blocks[0].type === 'callout') {
      expect(blocks[0].kind).toBe('dosage')
      expect(blocks[0].title).toBe('Dosificación: Revisar protocolo de dosis')
      expect(blocks[0].text).toContain('400–800 μg.')
    }
  })

  it('parsea callout con bloque de cita escapado (> \\[!DOSIS\\])', () => {
    const md = `
> \\[!DOSIS\\] Pauta rápida
> 100 μg IV bolo lento.
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(1)
    expect(blocks[0].type).toBe('callout')
    if (blocks[0].type === 'callout') {
      expect(blocks[0].kind).toBe('dosage')
      expect(blocks[0].title).toBe('Pauta rápida')
      expect(blocks[0].text).toBe('100 μg IV bolo lento.')
    }
  })

  it('limpia backslashes de salto de línea al final de línea', () => {
    const md = `
Dosis

1 g IV en 10 mL\\
Concentración: 100 mg/mL.
`.trim()

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.length).toBe(3)
    if (blocks[1].type === 'paragraph') {
      expect(blocks[1].text).not.toContain('mL\\')
    }
  })
})

describe('partitionBlocksIntoSheets - Segmentación en Hojas A4', () => {
  it('retorna una única hoja vacía si no hay bloques', () => {
    const sheets = partitionBlocksIntoSheets([])
    expect(sheets.length).toBe(1)
    expect(sheets[0]).toEqual([])
  })

  it('mantiene todos los bloques en una sola hoja si no hay regla horizontal', () => {
    const md = `
# Sección 1
Texto de la primera sección.

## Sección 2
Texto de la segunda sección.
`.trim()

    const blocks = parseMarkdownBlocks(md)
    const sheets = partitionBlocksIntoSheets(blocks)

    expect(sheets.length).toBe(1)
    expect(sheets[0].length).toBe(4)
    expect(sheets[0][0].type).toBe('header')
    expect(sheets[0][1].type).toBe('paragraph')
  })

  it('segmenta en múltiples hojas A4 cuando hay saltos de página con reglas horizontales (---)', () => {
    const md = `
# Página 1
Contenido médico inicial.

---

# Página 2
Contenido médico en la siguiente hoja.

---

# Página 3
Conclusiones y tratamiento.
`.trim()

    const blocks = parseMarkdownBlocks(md)
    const sheets = partitionBlocksIntoSheets(blocks)

    expect(sheets.length).toBe(3)

    // Hoja 1
    expect(sheets[0].length).toBe(2)
    expect(sheets[0][0]).toEqual({ type: 'header', level: 1, text: 'Página 1' })
    expect(sheets[0][1]).toEqual({ type: 'paragraph', text: 'Contenido médico inicial.' })

    // Hoja 2
    expect(sheets[1].length).toBe(2)
    expect(sheets[1][0]).toEqual({ type: 'header', level: 1, text: 'Página 2' })
    expect(sheets[1][1]).toEqual({ type: 'paragraph', text: 'Contenido médico en la siguiente hoja.' })

    // Hoja 3
    expect(sheets[2].length).toBe(2)
    expect(sheets[2][0]).toEqual({ type: 'header', level: 1, text: 'Página 3' })
    expect(sheets[2][1]).toEqual({ type: 'paragraph', text: 'Conclusiones y tratamiento.' })
  })

  it('no genera hojas fantasma si hay una regla horizontal al final del documento', () => {
    const md = `
# Título
Párrafo único.

---
`.trim()

    const blocks = parseMarkdownBlocks(md)
    const sheets = partitionBlocksIntoSheets(blocks)

    expect(sheets.length).toBe(1)
    expect(sheets[0].length).toBe(2)
  })
})

describe('estimateBlockHeight', () => {
  it('calcula alturas estimadas acordes a la jerarquía de encabezados', () => {
    expect(estimateBlockHeight({ type: 'header', level: 1, text: 'H1' })).toBe(46)
    expect(estimateBlockHeight({ type: 'header', level: 2, text: 'H2' })).toBe(36)
    expect(estimateBlockHeight({ type: 'header', level: 3, text: 'H3' })).toBe(28)
  })

  it('calcula la altura de párrafos y citas en base a su longitud', () => {
    const shortP = { type: 'paragraph' as const, text: 'Corto' }
    const longP = { type: 'paragraph' as const, text: 'A'.repeat(180) }
    expect(estimateBlockHeight(shortP)).toBe(25)
    expect(estimateBlockHeight(longP)).toBe(82)
  })

  it('calcula alturas de elementos especiales (mermaid, imágenes, tablas, hr)', () => {
    expect(estimateBlockHeight({ type: 'mermaid', code: 'graph TD' })).toBe(240)
    expect(estimateBlockHeight({ type: 'image', src: 'img.png', alt: '' })).toBe(200)
    expect(estimateBlockHeight({ type: 'hr' })).toBe(0)
    expect(
      estimateBlockHeight({
        type: 'table',
        headers: ['A', 'B'],
        rows: [['1', '2'], ['3', '4']],
      })
    ).toBe(3 * 28 + 14)
  })
})

describe('paginateTwoColumnBlocks - Paginación A4 a Dos Columnas', () => {
  it('retorna [[]] para una lista de bloques vacía', () => {
    expect(paginateTwoColumnBlocks([])).toEqual([[]])
  })

  it('mantiene todos los bloques en una sola hoja si su altura total no supera la capacidad A4', () => {
    const md = `
# Diagnóstico Clínico
Paciente femenino de 45 años con cefalea tensional.
Se indica reposo e hidratación.
`.trim()
    const blocks = parseMarkdownBlocks(md)
    const sheets = paginateTwoColumnBlocks(blocks)
    expect(sheets.length).toBe(1)
    expect(sheets[0].length).toBe(blocks.length)
  })

  it('pagina secuencialmente en múltiples hojas A4 cuando el contenido excede la capacidad de dos columnas', () => {
    const paragraphs = Array.from(
      { length: 40 },
      (_, i) => `Párrafo ${i}: Observación clínica detallada con sintomatología persistente y evolución favorable del paciente.`
    ).join('\n\n')

    const md = `# Historia Clínica Completa\n\n${paragraphs}`
    const blocks = parseMarkdownBlocks(md)
    const sheets = paginateTwoColumnBlocks(blocks, A4_TWO_COLUMN_CAPACITY_PX)

    expect(sheets.length).toBeGreaterThanOrEqual(2)
    const totalBlocks = sheets.reduce((acc, s) => acc + s.length, 0)
    expect(totalBlocks).toBe(blocks.length)
    expect(sheets[0][0]).toEqual(blocks[0])
  })

  it('respeta saltos de página explícitos con reglas horizontales (---)', () => {
    const md = `
# Hoja Uno
Contenido de la primera hoja.

---

# Hoja Dos
Contenido forzado a la segunda hoja.
`.trim()
    const blocks = parseMarkdownBlocks(md)
    const sheets = paginateTwoColumnBlocks(blocks)

    expect(sheets.length).toBe(2)
    expect(sheets[0][0]).toEqual({ type: 'header', level: 1, text: 'Hoja Uno' })
    expect(sheets[1][0]).toEqual({ type: 'header', level: 1, text: 'Hoja Dos' })
  })

  it('no genera hojas vacías si el documento termina con ---', () => {
    const md = `
# Título
Texto de prueba.

---
`.trim()
    const blocks = parseMarkdownBlocks(md)
    const sheets = paginateTwoColumnBlocks(blocks)

    expect(sheets.length).toBe(1)
    expect(sheets[0].length).toBe(2)
  })

  it('asigna un bloque individual excesivamente alto a su propia hoja sin causar bucles infinitos', () => {
    const hugeBlock = {
      type: 'paragraph' as const,
      text: 'A'.repeat(7000),
    }
    const normalBlock = {
      type: 'paragraph' as const,
      text: 'Párrafo posterior normal.',
    }
    const sheets = paginateTwoColumnBlocks([hugeBlock, normalBlock], 2000)

    expect(sheets.length).toBe(2)
    expect(sheets[0]).toEqual([hugeBlock])
    expect(sheets[1]).toEqual([normalBlock])
  })
})

describe('parseMarkdownBlocks - Desempaquetado de ```markdown inicial', () => {
  it('desempaqueta ```markdown exterior permitiendo formatear encabezados, tablas y mermaid', () => {
    const wrappedMd = [
      '\`\`\`markdown',
      '# Agitación Psicomotora',
      '',
      'Definición clínica de agitación.',
      '',
      '\`\`\`mermaid',
      'flowchart TD',
      '    A[Paciente agitado] --> B[Seguridad]',
      '\`\`\`',
      '',
      'Fin del texto.',
      '\`\`\`',
    ].join('\n')

    const blocks = parseMarkdownBlocks(wrappedMd)

    // No debe ser un solo bloque de código 'code'
    expect(blocks.some((b) => b.type === 'code' && b.lang === 'markdown')).toBe(false)

    // Debe contener el header H1
    expect(blocks.some((b) => b.type === 'header' && b.text === 'Agitación Psicomotora')).toBe(true)

    // Debe contener el diagrama mermaid intacto
    const mermaidBlock = blocks.find((b) => b.type === 'mermaid')
    expect(mermaidBlock).toBeDefined()
    if (mermaidBlock && mermaidBlock.type === 'mermaid') {
      expect(mermaidBlock.code).toContain('flowchart TD')
      expect(mermaidBlock.code).toContain('A[Paciente agitado] --> B[Seguridad]')
    }

    // Debe contener el párrafo final
    expect(blocks.some((b) => b.type === 'paragraph' && b.text === 'Fin del texto.')).toBe(true)
  })
})

describe('ArticleReader - Google Docs Export Prop & Contract', () => {
  it('exporta ArticleReader y soporta el callback onOpenExportGoogleDocs en su interfaz de props', () => {
    expect(typeof ArticleReader).toBe('function')

    // Verificación de contrato de tipos en tiempo de compilación/ejecución
    const dummyProps: ArticleReaderProps = {
      markdown: '# Test',
      onWikiLinkClick: () => {},
      onOpenExportGoogleDocs: () => {},
      onOpenExportPdf: () => {},
    }
    expect(typeof dummyProps.onOpenExportGoogleDocs).toBe('function')
  })
})

describe('Plantilla Apuntes 5to-2 - Callouts naturales, bloques ancho completo y clasificación', () => {
  it('reconoce prefijos naturales de Ejemplo clínico, Perla clínica, Advertencia y Definición', () => {
    const md = [
      'Ejemplo clínico: paciente con presentación típica.',
      '',
      '**Perla clínica:** dato de alto rendimiento EUNACOM.',
      '',
      'Advertencia: contraindicación absoluta en embarazo.',
      '',
      'Definición: síndrome clínico definido por criterios formales.',
    ].join('\n')

    const blocks = parseMarkdownBlocks(md)
    expect(blocks).toHaveLength(4)
    expect(blocks[0]).toMatchObject({ type: 'callout', kind: 'example', title: 'Ejemplo clínico:', inlineFormat: true })
    expect(blocks[1]).toMatchObject({ type: 'callout', kind: 'tip', title: 'Perla clínica:', inlineFormat: true })
    expect(blocks[2]).toMatchObject({ type: 'callout', kind: 'warning', title: 'Advertencia:', inlineFormat: true })
    expect(blocks[3]).toMatchObject({ type: 'callout', kind: 'definition', title: 'Definición:', inlineFormat: true })
  })

  it('parsea bloques explícitos :::ancho-completo marcando sus bloques internos con fullWidth', () => {
    const md = [
      ':::ancho-completo',
      '### Algoritmo extendido',
      '| A | B |',
      '|---|---|',
      '| 1 | 2 |',
      ':::',
    ].join('\n')

    const blocks = parseMarkdownBlocks(md)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({ type: 'header', level: 3, text: 'Algoritmo extendido', fullWidth: true })
    expect(blocks[1]).toMatchObject({ type: 'table', fullWidth: true })
  })

  it('prepara el documento de plantilla Apuntes 5to-2 con todas las reglas Markdown explícitas (@SUBTÍTULO, ##/###/####, listas nivel 2, callouts, [!NOTA], *FIGURA:*, REF:)', () => {
    const md = [
      '# {título}',
      '@SUBTÍTULO: Neurología · Apuntes 5to-2',
      '',
      '## INTRODUCCIÓN',
      'Texto del apunte.',
      '',
      '### SUBTÍTULO CLÍNICO',
      '#### Hallazgo específico',
      '- Elemento nivel 1',
      '  - Elemento nivel 2',
      '',
      '1. Paso numerado 1',
      '',
      '> [!EJEMPLO]',
      '> Caso clínico típico.',
      '',
      '> [!PERLA]',
      '> Dato clave EUNACOM.',
      '',
      '> [!ADVERTENCIA]',
      '> Red flag crítica.',
      '',
      '> [!DEFINICIÓN]',
      '> Criterio formal.',
      '',
      '## TABLA O ALGORITMO A ANCHO COMPLETO',
      '> [!NOTA]',
      '> Nota secundaria en gris.',
      '',
      '| Situación | Hallazgo / criterio | Conducta |',
      '| --- | --- | --- |',
      '| Paciente estable | Sin criterios de gravedad | Manejo según contexto |',
      '',
      '*FIGURA:* Tabla de ejemplo.',
      '',
      '### Bibliografía',
      'REF: Autor 1. Guía 1.',
      'REF: Autor 2. Guía 2.',
    ].join('\n')

    const rawBlocks = parseMarkdownBlocks(md)
    const prepared = prepareTemplateDocument(rawBlocks, 'Cefalea Aguda', 'Neurología')

    expect(prepared.docTitle).toBe('Cefalea Aguda')
    expect(prepared.docSubtitle).toBe('Neurología · Apuntes 5to-2')

    const h1Sec = prepared.bodyBlocks[0]
    expect(h1Sec).toMatchObject({ type: 'header', level: 2, text: 'INTRODUCCIÓN' })
    expect('fullWidth' in h1Sec ? h1Sec.fullWidth : undefined).toBeUndefined()

    expect(prepared.bodyBlocks.find((b) => b.type === 'header' && b.level === 3)).toMatchObject({ text: 'SUBTÍTULO CLÍNICO' })
    expect(prepared.bodyBlocks.find((b) => b.type === 'header' && b.level === 4)).toMatchObject({ text: 'Hallazgo específico' })

    const bulletList = prepared.bodyBlocks.find((b) => b.type === 'list' && !b.ordered)
    expect(bulletList && bulletList.type === 'list' && bulletList.items[0].children).toHaveLength(1)

    expect(prepared.bodyBlocks.find((b) => b.type === 'callout' && b.kind === 'example')).toMatchObject({ text: 'Caso clínico típico.' })
    expect(prepared.bodyBlocks.find((b) => b.type === 'callout' && b.kind === 'tip')).toMatchObject({ text: 'Dato clave EUNACOM.' })
    expect(prepared.bodyBlocks.find((b) => b.type === 'callout' && b.kind === 'warning')).toMatchObject({ text: 'Red flag crítica.' })
    expect(prepared.bodyBlocks.find((b) => b.type === 'callout' && b.kind === 'definition')).toMatchObject({ text: 'Criterio formal.' })

    const hWide = prepared.bodyBlocks.find((b) => b.type === 'header' && b.text.includes('ANCHO COMPLETO'))
    expect(hWide).toMatchObject({ level: 2, fullWidth: true })

    const secNote = prepared.bodyBlocks.find((b) => b.type === 'paragraph' && b.variant === 'secondary')
    expect(secNote).toMatchObject({ text: 'Nota secundaria en gris.', fullWidth: true })

    const tableBlock = prepared.bodyBlocks.find((b) => b.type === 'table')
    expect(tableBlock).toMatchObject({ fullWidth: true })

    const captionBlock = prepared.bodyBlocks.find((b) => b.type === 'paragraph' && b.variant === 'caption')
    expect(captionBlock).toMatchObject({ text: '*FIGURA:* Tabla de ejemplo.', fullWidth: true })

    const bibHeading = prepared.bodyBlocks.find((b) => b.type === 'header' && /bibliograf/i.test(b.text))
    expect(bibHeading).toMatchObject({ level: 3 })
    expect(bibHeading && 'fullWidth' in bibHeading ? bibHeading.fullWidth : undefined).toBeUndefined()

    const bibRefs = prepared.bodyBlocks.filter((b) => b.type === 'paragraph' && b.variant === 'bibliography')
    expect(bibRefs).toHaveLength(2)
    expect(bibRefs[0]).toMatchObject({ text: 'Autor 1. Guía 1.' })
    expect(bibRefs[1]).toMatchObject({ text: 'Autor 2. Guía 2.' })
    expect('fullWidth' in bibRefs[0] ? bibRefs[0].fullWidth : undefined).toBeUndefined()
    expect('fullWidth' in bibRefs[1] ? bibRefs[1].fullWidth : undefined).toBeUndefined()
  })

  it('no genera subtítulo automático "Asignatura · Apuntes 5to-2" cuando no se escribe @SUBTÍTULO', () => {
    const preparedFromContent = prepareTemplateDocument(
      parseMarkdownBlocks('# Neumonía Adquirida en la Comunidad\n\n## Definición\nInfección aguda del parénquima pulmonar.'),
      'Neumonía Adquirida en la Comunidad',
      'Medicina Interna',
    )
    expect(preparedFromContent.docTitle).toBe('Neumonía Adquirida en la Comunidad')
    expect(preparedFromContent.docSubtitle).toBeNull()

    const preparedEmpty = prepareTemplateDocument([], 'Apunte Nuevo', 'Cardiología')
    expect(preparedEmpty.docTitle).toBe('Apunte Nuevo')
    expect(preparedEmpty.docSubtitle).toBeNull()
  })

  it('suprime el placeholder heredado "Asignatura · Apuntes 5to-2" debajo del título', () => {
    const mdWithTag = '# Shock Séptico\n@SUBTÍTULO: Asignatura · Apuntes 5to-2\n\n## Definición\nDisfunción orgánica.'
    const preparedTag = prepareTemplateDocument(parseMarkdownBlocks(mdWithTag), 'Shock Séptico', 'UCI')
    expect(preparedTag.docTitle).toBe('Shock Séptico')
    expect(preparedTag.docSubtitle).toBeNull()
    expect(preparedTag.bodyBlocks.some((b) => b.type === 'paragraph' && /Asignatura\s*·\s*Apuntes/i.test(b.text))).toBe(false)

    const mdBare = '# Shock Séptico\nAsignatura · Apuntes 5to-2\n\n## Definición\nDisfunción orgánica.'
    const preparedBare = prepareTemplateDocument(parseMarkdownBlocks(mdBare), 'Shock Séptico')
    expect(preparedBare.docTitle).toBe('Shock Séptico')
    expect(preparedBare.docSubtitle).toBeNull()
    expect(preparedBare.bodyBlocks.some((b) => b.type === 'paragraph' && /Asignatura\s*·\s*Apuntes/i.test(b.text))).toBe(false)
  })
})

describe('Opción A - Agrupación Atómica y Bandas de 2 Columnas (Imágenes + Mermaid)', () => {
  it('empareja imagen + leyenda en la misma unidad y los agrupa sin separar entre hojas', () => {
    const md = [
      'Texto introductorio extenso.',
      '',
      '![Curva hemodinámica](asset://img-1)',
      '',
      '*Figura 1: Registro comparativo.*',
    ].join('\n')

    const prepared = prepareTemplateDocument(parseMarkdownBlocks(md), 'Shock')
    const units = groupEditorialUnits(prepared.bodyBlocks)

    const figUnit = units.find((u) => u.kind === 'image-figure')
    expect(figUnit).toBeDefined()
    if (figUnit && figUnit.kind === 'image-figure') {
      expect(figUnit.image.src).toBe('asset://img-1')
      expect(figUnit.caption?.text).toBe('*Figura 1: Registro comparativo.*')
    }

    // Si justo antes del fin de hoja casi no queda margen (~1850px ocupados), imagen y caption deben saltar juntas a hoja 2
    const tightFiller = { type: 'paragraph' as const, text: 'X'.repeat(4900) }
    const paginated = paginateTwoColumnBlocks([tightFiller, ...prepared.bodyBlocks], 2000)
    expect(paginated.length).toBeGreaterThanOrEqual(2)
    const lastSheet = paginated[paginated.length - 1]
    expect(lastSheet.some((b) => b.type === 'image')).toBe(true)
    expect(lastSheet.some((b) => b.type === 'paragraph' && b.variant === 'caption')).toBe(true)
  })

  it('mantiene encabezado e intro corta pegados a su Mermaid/Tabla en banda full-width y evita encabezados huérfanos', () => {
    const md = [
      '## 1. Evaluación inicial',
      'Primer párrafo clínico detallado.',
      '',
      '- Punto A',
      '- Punto B',
      '',
      '## 2. Algoritmo de Decisión',
      '',
      '```mermaid',
      'flowchart TD',
      '  A["Inicio"] --> B["Conducta"]',
      '```',
      '',
      '![Panel vertical](asset://img-panel)',
      '',
      '*Figura 2: Panel aislado.*',
      '',
      '## 3. Posología',
      'Dosis ajustada según función renal.',
      '',
      '| Fármaco | Dosis | Vía | Rango |',
      '| --- | --- | --- | --- |',
      '| Adenosina | 6 mg | IV | Bolo |',
    ].join('\n')

    const prepared = prepareTemplateDocument(parseMarkdownBlocks(md), 'Taquiarritmias')
    const bands = buildTwoColumnBands(prepared.bodyBlocks)

    expect(bands[0].kind).toBe('flow')
    expect(bands[1].kind).toBe('full')
    expect(bands[1].units[0].blocks.map((b) => b.type)).toEqual(['header', 'mermaid'])

    expect(bands[2].kind).toBe('solo-figure')
    expect(bands[3].kind).toBe('full')
    expect(bands[3].units[0].blocks.map((b) => b.type)).toEqual(['header', 'paragraph', 'table'])

    // Tampoco debe partir el encabezado de su diagrama Mermaid entre distintas hojas A4
    const sheets = paginateTwoColumnBlocks(
      [
        { type: 'paragraph', text: 'X'.repeat(4500) },
        { type: 'header', level: 2, text: '2. Algoritmo de Decisión' },
        { type: 'mermaid', code: 'flowchart TD\nA-->B\nB-->C\nC-->D', fullWidth: true },
      ],
      2000,
    )
    expect(sheets).toHaveLength(2)
    expect(sheets[1].map((b) => b.type)).toEqual(['header', 'mermaid'])
  })
})

describe('Perlas con nombre dado y entre corchetes (Opción A con respaldo)', () => {
  it('renderiza cabecera 💡 con el nombre dado (normal, entre corchetes o en cuerpo) y listas internas', () => {
    const md = [
      '# Apunte Test',
      '',
      '> [!PERLA] [Criterio de Light]',
      '> - LDH pleural / sérica > 0.6',
      '> - Proteínas pleural / sérica > 0.5',
      '',
      '> [!PERLA: Hiponatremia en IC]',
      '',
      '> [!Signo de Beck]',
      '> Tríada de taponamiento cardíaco.',
      '',
      '> [!PERLA]',
      '> **Control hemodinámico:** Mantener PAM >= 65 mmHg.',
      '',
      '**Perla de ECG:** Onda T picuda en V2-V4.',
      '',
      '> [!PERLA]',
      '> Dato sin nombre propio usa respaldo genérico.',
    ].join('\n')

    const html = renderToStaticMarkup(
      React.createElement(ArticleReader, {
        markdown: md,
        onWikiLinkClick: () => {},
        articleTitle: 'Apunte Test',
        hideReaderToolbar: true,
      }),
    )

    expect(html).toContain('<div class="callout-header"><span class="callout-icon">💡</span><strong class="callout-title"><span>Criterio de Light</span></strong></div>')
    expect(html).toContain('<ul class="callout-list">')
    expect(html).toContain('<strong class="callout-title"><span>Hiponatremia en IC</span></strong>')
    expect(html).toContain('<strong class="callout-title"><span>Signo de Beck</span></strong>')
    expect(html).toContain('<strong class="callout-title"><span>Control hemodinámico</span></strong>')
    expect(html).toContain('<strong class="callout-title"><span>Perla de ECG</span></strong>')
    expect(html).toContain('<strong class="callout-inline-title"><span>Perla clínica:</span> </strong><span>Dato sin nombre propio usa respaldo genérico.</span>')
  })

  it('aplica [!ANCHO COMPLETO] al bloque siguiente sin renderizar caja 💡 y muestra [!IMAGEN] como placeholder limpio de figura', () => {
    const md = [
      '# Metrorragias',
      '',
      '> [!ANCHO COMPLETO]',
      '',
      '| Tipo | Conducta |',
      '| --- | --- |',
      '| Aborto | Manejo según viabilidad |',
      '',
      '[!ANCHO COMPLETO]',
      '- Punto extendido',
      '',
      '> [!IMAGEN]',
      '> Ecografía transvaginal.',
      '> Archivo: cap67_p01_1.png',
      '',
      '*FIGURA:* Hallazgo ecográfico.',
    ].join('\n')

    const parsed = parseMarkdownBlocks(md)
    expect(parsed.some((b) => b.type === 'callout')).toBe(false)
    expect(parsed[1]).toMatchObject({ type: 'table', fullWidth: true })
    expect(parsed[2]).toMatchObject({ type: 'list', fullWidth: true })
    expect(parsed[3]).toMatchObject({
      type: 'image-placeholder',
      title: 'Figura pendiente',
      text: 'Ecografía transvaginal.\nArchivo: cap67_p01_1.png',
    })

    const html = renderToStaticMarkup(
      React.createElement(ArticleReader, {
        markdown: md,
        onWikiLinkClick: () => {},
        articleTitle: 'Metrorragias',
        isPrintView: true,
        suppressDocHeader: true,
      }),
    )

    expect(html).not.toContain('ANCHO COMPLETO')
    expect(html).not.toContain('callout-tip')
    expect(html).not.toContain('💡')
    expect(html).toContain('reader-table-wrapper table-wide full-width-block')
    expect(html).toContain('reader-image-figure reader-image-placeholder')
    expect(html).toContain('Figura pendiente')
    expect(html).toContain('Archivo: cap67_p01_1.png')
    expect(html).toContain('<figcaption class="reader-caption">')
  })

  it('extrae imágenes pegadas dentro de citas > o dentro de > [!IMAGEN] para no envolverlas en reader-blockquote', () => {
    const md = [
      '# Estudio HSG',
      '',
      '> ![HSG comparativa](https://example.com/hsg.png)',
      '> *FIGURA:* Hallazgos tubáricos.',
      '',
      '> [!IMAGEN]',
      '> ![Ecografía TV](https://example.com/eco.png)',
      '',
      '> Cita médica real sin imágenes.',
    ].join('\n')

    const parsed = parseMarkdownBlocks(md)
    expect(parsed[1]).toMatchObject({
      type: 'image',
      alt: 'HSG comparativa',
      src: 'https://example.com/hsg.png',
    })
    expect(parsed[2]).toMatchObject({
      type: 'paragraph',
      variant: 'caption',
      text: '*FIGURA:* Hallazgos tubáricos.',
    })
    expect(parsed[3]).toMatchObject({
      type: 'image',
      alt: 'Ecografía TV',
      src: 'https://example.com/eco.png',
    })
    expect(parsed[4]).toMatchObject({
      type: 'blockquote',
      text: 'Cita médica real sin imágenes.',
    })

    const html = renderToStaticMarkup(
      React.createElement(ArticleReader, {
        markdown: md,
        onWikiLinkClick: () => {},
        articleTitle: 'Estudio HSG',
        isPrintView: true,
        suppressDocHeader: true,
      }),
    )

    expect(html).not.toContain('reader-image-placeholder')
    expect(html.match(/class="reader-blockquote"/g)).toHaveLength(1)
    expect(html).toContain('<img src="https://example.com/hsg.png"')
    expect(html).toContain('<img src="https://example.com/eco.png"')
  })

  it('conserva tablas con <br/> dentro de celdas sin romper filas Markdown', () => {
    const md = [
      '| Fármaco | Vía<br/>Intervalo | Observación |',
      '| --- | --- | --- |',
      '| Vancomicina | EV<br/>c/8-12h | Niveles valle 15-20 |',
    ].join('\n')

    const blocks = parseMarkdownBlocks(md)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({
      type: 'table',
      headers: ['Fármaco', 'Vía<br/>Intervalo', 'Observación'],
      rows: [['Vancomicina', 'EV<br/>c/8-12h', 'Niveles valle 15-20']],
    })

    const html = renderToStaticMarkup(
      React.createElement(ArticleReader, {
        markdown: md,
        onWikiLinkClick: () => {},
        articleTitle: 'Tablas con saltos',
        suppressDocHeader: true,
      }),
    )
    expect(html).toContain('<table class="reader-table">')
    expect(html).toContain('EV<br/>c/8-12h')
  })

  it('limpia escapes \\<, fórmulas multilínea $$...$$ con \\frac anidado e ignora citas > vacías sin ocultar precios $', () => {
    const md = [
      '# Restricción Fetal',
      '',
      '- Estimación de peso fetal \\<p10 o \\<p3 según criterios.',
      '- Costo referencial entre $50 y $100 dólares.',
      '',
      '$$',
      '\\text{Discordancia}(%)=',
      '\\frac{\\text{Peso mayor}-\\text{Peso menor}}',
      '{\\text{Peso mayor}}\\times100',
      '$$',
      '',
      '>',
      '',
      '> [!TIP]',
      '> Perla final.',
    ].join('\n')

    const blocks = parseMarkdownBlocks(md)
    expect(blocks.some((b) => b.type === 'blockquote')).toBe(false)

    const html = renderToStaticMarkup(
      React.createElement(ArticleReader, {
        markdown: md,
        onWikiLinkClick: () => {},
        articleTitle: 'Restricción Fetal',
        suppressDocHeader: true,
      }),
    )

    expect(html).toContain('&lt;p10')
    expect(html).toContain('&lt;p3')
    expect(html).not.toContain('\\&lt;')
    expect(html).toContain('$50 y $100')
    expect(html).toContain('Discordancia(%)= (Peso mayor-Peso menor)/(Peso mayor)×100')
    expect(html).not.toContain('\\frac')
    expect(html).not.toContain('\\times')
    expect(html).not.toContain('reader-blockquote')
  })

  it('acepta initialPdfPage y onPdfInitialPageConsumed en ArticleReaderProps', () => {
    let pdfConsumed = false
    const props: ArticleReaderProps = {
      markdown: ':::pdf[Guía Clínica](asset://pdf-1)',
      onWikiLinkClick: () => {},
      initialPdfPage: 7,
      onPdfInitialPageConsumed: () => {
        pdfConsumed = true
      },
    }

    expect(props.initialPdfPage).toBe(7)
    props.onPdfInitialPageConsumed?.()
    expect(pdfConsumed).toBe(true)
  })

  it('genera IDs de ancla consistentes con buildSectionAnchorId para encabezados simbólicos o divididos', () => {
    const md = [
      '# Título',
      '',
      '## ⚠️',
      'Contenido de alerta.',
      '',
      '## Manejo agudo (Parte 2)',
      'Contenido adicional.',
    ].join('\n')

    const html = renderToStaticMarkup(
      React.createElement(ArticleReader, {
        markdown: md,
        onWikiLinkClick: () => {},
        articleTitle: 'Título',
        suppressDocHeader: true,
      }),
    )

    expect(html).toContain('id="reader-sec-inicio"')
    expect(html).toContain('id="reader-sec-manejo-agudo"')
    expect(html).not.toContain('id="reader-sec-"')
  })
})





