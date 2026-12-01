import { describe, it, expect } from 'vitest'
import {
  extractCardsFromMarkdown,
  estimateFlashcardsFromWords,
  extractStructuredAtomsAndProse,
} from './cardExtractor'
import { isCloze } from './cloze'

describe('Structural Flashcard Extractor', () => {
  it('extracts explicit Q/A and P/R pairs', () => {
    const md = `
# Cefaleas
Q: ¿Cuál es el tratamiento abortivo de primera línea en crisis de migraña moderada-grave?
A: Triptanes por vía oral o subcutánea (ej. Sumatriptán 50-100 mg).
`
    const cards = extractCardsFromMarkdown('Cefaleas', md)
    expect(cards.length).toBe(1)
    expect(cards[0].front).toContain('¿Cuál es el tratamiento abortivo')
    expect(cards[0].back).toContain('Sumatriptán')
  })

  it('extracts clinical callouts (e.g. PEARL, WARNING)', () => {
    const md = `
# Disección Aórtica
> [!PEARL] Control Hemodinámico
> Iniciar betabloqueantes antes que vasodilatadores para evitar taquicardia refleja.
`
    const cards = extractCardsFromMarkdown('Disección Aórtica', md)
    expect(cards.length).toBe(1)
    expect(cards[0].front).toBe('Disección Aórtica — 💡 Perla Clínica: Control Hemodinámico')
    expect(cards[0].back).toContain('Iniciar betabloqueantes antes')
  })

  it('extracts [!PERLA] with given/bracketed titles and Milkdown escapes without overwriting with Perla Clínica', () => {
    const md = [
      '# Derrame Pleural',
      '> \\[!PERLA\\] \\[Criterio de Light\\]',
      '> LDH pleural/sérica > 0.6 orienta a exudado.',
      '',
      '> [!Signo de Beck]',
      '> Taponamiento cardíaco clásico.',
    ].join('\n')

    const cards = extractCardsFromMarkdown('Derrame Pleural', md)
    expect(cards.some((c) => c.front === 'Derrame Pleural — 💡 Criterio de Light')).toBe(true)
    expect(cards.some((c) => c.front === 'Derrame Pleural — 💡 Signo de Beck')).toBe(true)
  })

  it('extracts bold list items (- **Term:** Definition)', () => {
    const md = `
# Síndromes Clínicos
- **Signo de Murphy:** Detención inspiratoria dolorosa a la palpación del hipocondrio derecho.
- **Tríada de Charcot:** Fiebre, dolor en hipocondrio derecho e ictericia.
`
    const cards = extractCardsFromMarkdown('Síndromes Clínicos', md)
    expect(cards.length).toBe(2)
    expect(cards[0].front).toBe('Síndromes Clínicos — ¿Qué es / Qué indica **Signo de Murphy**?')
    expect(cards[0].back).toContain('Detención inspiratoria')
    expect(cards[1].front).toBe('Síndromes Clínicos — ¿Qué es / Qué indica **Tríada de Charcot**?')
  })

  it('extracts rows from medical tables', () => {
    const md = `
# Farmacología en Shock
| Fármaco | Dosis | Mecanismo |
|---|---|---|
| Noradrenalina | 0.05 - 1 mcg/kg/min | Agonista alfa-1 > beta-1 |
| Dobutamina | 2.5 - 20 mcg/kg/min | Agonista beta-1 inotrópico |
`
    const cards = extractCardsFromMarkdown('Farmacología en Shock', md)
    expect(cards.length).toBe(2)
    expect(cards[0].front).toBe('Farmacología en Shock — Noradrenalina (Dosis, Mecanismo)')
    expect(cards[0].back).toContain('**Dosis:** 0.05 - 1 mcg/kg/min')
    expect(cards[0].back).toContain('**Mecanismo:** Agonista alfa-1 > beta-1')
  })

  it('extracts from section headings (## Section)', () => {
    const md = `
# Insuficiencia Cardíaca
## Criterios de Framingham
Se requieren 2 criterios mayores o 1 mayor y 2 menores.
- Mayores: DPN, ingurgitación yugular, estertores crepitantes.
- Menores: Edema maleolar, disnea de esfuerzo, tos nocturna.
`
    const cards = extractCardsFromMarkdown('Insuficiencia Cardíaca', md)
    expect(cards.some((c) => c.front.includes('Criterios de Framingham'))).toBe(true)
  })

  it('ignores bold bullets without inline definitions instead of capturing the next line', () => {
    const md = `
# Agitación Psicomotora
## Etiología
La agitación puede clasificarse en:

- **Orgánicas.**
- **Psiquiátricas.**
- **Reactivas.**

### Orgánicas
Contenido posterior.
`
    const cards = extractCardsFromMarkdown('Agitación Psicomotora', md)
    expect(cards.some((c) => c.front.includes('**Orgánicas.**'))).toBe(false)
    expect(cards.some((c) => c.front.includes('**Reactivas.**'))).toBe(false)
    expect(cards.some((c) => c.back.trim() === '### Orgánicas')).toBe(false)
  })

  it('cleans leading punctuation after bold term in bullet items', () => {
    const md = `
# Agitación Psicomotora
- **Haloperidol 5 mg + lorazepam 2 mg**, por vía oral o intramuscular según situación clínica.
`
    const cards = extractCardsFromMarkdown('Agitación Psicomotora', md)
    const hit = cards.find((c) => c.front.includes('Haloperidol 5 mg + lorazepam 2 mg'))
    expect(hit).toBeDefined()
    expect(hit!.back.startsWith(',')).toBe(false)
    expect(hit!.back).toMatch(/^por vía oral/i)
  })

  it('preserves distinct table rows with the same first column and skips empty rows', () => {
    const md = `
# Agitación Psicomotora
| Medicamento | Vía y dosis orientativa |
|---|---|
| **Olanzapina** | VO 5–10 mg |
| **Olanzapina** | IM 10 mg |
|   |   |
`
    const cards = extractCardsFromMarkdown('Agitación Psicomotora', md)
    const olanzapinaCards = cards.filter((c) => c.front.includes('Olanzapina'))
    expect(olanzapinaCards).toHaveLength(2)
    expect(olanzapinaCards.some((c) => c.back.includes('VO 5–10 mg'))).toBe(true)
    expect(olanzapinaCards.some((c) => c.back.includes('IM 10 mg'))).toBe(true)
  })

  it('ignores fenced mermaid code blocks, placeholder templates, and bibliography sections', () => {
    const md = `
# Protocolo Clínico
## Definición
Escribe aquí.

## Conducta práctica
\`\`\`mermaid
flowchart TD
    A["Paciente"] --> B["Seguridad"]
\`\`\`

## Bibliografía
1. Ministerio de Salud. Guía clínica extensa sobre manejo en urgencias. 2025.
`
    const cards = extractCardsFromMarkdown('Protocolo Clínico', md)
    expect(cards.some((c) => c.back.includes('flowchart TD'))).toBe(false)
    expect(cards.some((c) => c.back.includes('Escribe aquí.'))).toBe(false)
    expect(cards.some((c) => c.back.includes('Ministerio de Salud'))).toBe(false)
  })

  it('extracts lead-in colon lists as Q/A cards and resolves subject from previous sentence', () => {
    const md = `
# Agitación Psicomotora
## Etiología
### Orgánicas
Una de las causas orgánicas más importantes es el **delirium o síndrome confusional agudo**.

Debe sospecharse cuando existen:

- Inicio agudo.
- Curso fluctuante.
- Alteración de la atención.

## TAC de cerebro
Una TAC cerebral sin contraste puede estar indicada cuando existen:

- Déficit neurológico focal.
- Traumatismo craneoencefálico.
`
    const cards = extractCardsFromMarkdown('Agitación Psicomotora', md)
    const deliriumList = cards.find((c) => c.back.includes('Inicio agudo') && c.back.includes('Curso fluctuante'))
    expect(deliriumList).toBeDefined()
    expect(deliriumList!.front.toLowerCase()).toContain('delirium')

    const tacList = cards.find((c) => c.back.includes('Déficit neurológico focal'))
    expect(tacList).toBeDefined()
    expect(tacList!.front.toLowerCase()).toContain('tac cerebral sin contraste')
  })

  it('preserves gender in indicado/indicada and avoids grabbing subordinate bold risk as list subject', () => {
    const md = `
# Agitación Psicomotora
## Electrocardiograma
El ECG puede estar indicado cuando existen:
- Antecedentes cardiovasculares.
- Uso de fármacos que prolongan QT.

## 3. Contención física o mecánica
Solo debe utilizarse cuando existe un **riesgo real e inminente para el paciente o terceros** y otras medidas fallaron.

Nunca deben utilizarse como:
- Castigo.
- Medida disciplinaria.
`
    const cards = extractCardsFromMarkdown('Agitación Psicomotora', md)
    const ecgCard = cards.find((c) => c.back.includes('Antecedentes cardiovasculares'))
    expect(ecgCard).toBeDefined()
    expect(ecgCard!.front.toLowerCase()).toContain('indicado')

    const restraintCard = cards.find((c) => c.back.includes('Castigo'))
    expect(restraintCard).toBeDefined()
    expect(restraintCard!.front.toLowerCase()).not.toContain('riesgo real')
    expect(restraintCard!.front.toLowerCase()).toContain('contención física o mecánica')
  })

  it('extracts Reverse QG cards from high-yield clinical prose patterns', () => {
    const md = `
# Agitación Psicomotora
## Anamnesis y evaluación
La combinación de **agitación + inatención + alteración de conciencia** obliga a sospechar delirium.

## Vía intravenosa
El **haloperidol intravenoso no constituye una vía rutinaria para la agitación** y puede asociarse a mayor riesgo de prolongación del QT y arritmias.

## Delirium
Las benzodiacepinas generalmente deben evitarse en delirium porque pueden empeorar la confusión, **excepto cuando el delirium está relacionado con abstinencia de alcohol o benzodiacepinas**.

## Screening toxicológico
Una **orina completa convencional no detecta metabolitos de cocaína**.
`
    const cards = extractCardsFromMarkdown('Agitación Psicomotora', md)
    expect(
      cards.some(
        (c) =>
          c.front.toLowerCase().includes('delirium') &&
          c.back.toLowerCase().includes('agitación + inatención'),
      ),
    ).toBe(true)
    expect(cards.some((c) => c.front.toLowerCase().includes('haloperidol intravenoso') && c.back.includes('QT'))).toBe(true)
    expect(cards.some((c) => c.front.toLowerCase().includes('benzodiacepinas') && c.back.includes('abstinencia'))).toBe(true)
    expect(cards.some((c) => c.front.toLowerCase().includes('orina completa') && c.back.toLowerCase().includes('cocaína'))).toBe(true)
    expect(cards.some((c) => c.front.includes('¿Qué destaca en:'))).toBe(false)
  })

  it('generates {{c1::cloze}} cards with context for high-yield prose without QG pattern', () => {
    const md = `
# Agitación Psicomotora
## Lorazepam y función hepática
Al no depender de manera importante del metabolismo oxidativo por CYP450, puede presentar ventajas frente a otras benzodiacepinas en enfermedad hepática. Sin embargo, las benzodiacepinas pueden **agravar la alteración neurológica en encefalopatía hepática**, por lo que lorazepam no debe considerarse automáticamente de elección.

## Adulto mayor
En adultos mayores debe existir un **alto índice de sospecha de delirium**, ya que infecciones como neumonía o infección urinaria pueden presentarse de forma atípica.
`
    const cards = extractCardsFromMarkdown('Agitación Psicomotora', md)
    const clozeCards = cards.filter((c) => isCloze(c.front))
    expect(clozeCards.length).toBeGreaterThanOrEqual(1)
    for (const card of clozeCards) {
      expect(card.back.trim().length).toBeGreaterThan(5)
    }
    expect(
      clozeCards.some((c) => c.front.includes('{{c1::agravar la alteración neurológica en encefalopatía hepática}}')) ||
        clozeCards.some((c) => c.front.includes('{{c1::alto índice de sospecha de delirium}}')),
    ).toBe(true)
  })

  it('filters low-yield filler prose and deduplicates prose already covered by a table', () => {
    const md = `
# Manejo de Agitación
## Fármacos
| Medicamento | Vía y dosis orientativa |
|---|---|
| **Olanzapina** | VO 5–10 mg |
| **Haloperidol** | IM 5 mg |

La olanzapina puede utilizarse por vía oral 5–10 mg en pacientes colaboradores.
Existen diversas situaciones cotidianas en las cuales las personas pueden conversar normalmente con el equipo durante la espera en sala.
En agitación severa, debe evitarse la administración simultánea de **olanzapina intramuscular y benzodiacepinas parenterales**, debido al riesgo de sedación excesiva y depresión cardiorrespiratoria.
`
    const cards = extractCardsFromMarkdown('Manejo de Agitación', md)
    expect(cards.some((c) => c.back.includes('VO 5–10 mg'))).toBe(true)
    expect(cards.some((c) => c.front.includes('sala') || c.back.includes('espera en sala'))).toBe(false)
    const olanzapinaVoClozes = cards.filter(
      (c) => !c.front.includes('Olanzapina (') && c.front.toLowerCase().includes('olanzapina') && c.front.includes('5–10 mg'),
    )
    expect(olanzapinaVoClozes).toHaveLength(0)
    expect(cards.some((c) => c.front.toLowerCase().includes('olanzapina') && c.back.toLowerCase().includes('depresión cardiorrespiratoria'))).toBe(true)
  })

  it('estimates flashcards based on medical word count rules', () => {
    // Texto vacío
    expect(estimateFlashcardsFromWords('').estimatedCards).toBe(0)
    
    // Texto corto (< 30 palabras)
    expect(estimateFlashcardsFromWords('Paciente con fiebre.').estimatedCards).toBe(0)
    
    // Artículo estándar de ~180 palabras (debe estimar ~3 flashcards)
    const midText = 'Esta es una palabra clínica médica importante para diagnosticar pacientes. '.repeat(18)
    const midEstimate = estimateFlashcardsFromWords(midText)
    expect(midEstimate.wordCount).toBeGreaterThan(150)
    expect(midEstimate.estimatedCards).toBeGreaterThanOrEqual(3)
    
    // Guía extensa de ~1200 palabras (debe estimar ~20 flashcards)
    const longText = 'Fármaco tratamiento diagnóstico clínica signo síntoma dosis patología. '.repeat(150)
    const longEstimate = estimateFlashcardsFromWords(longText)
    expect(longEstimate.estimatedCards).toBeGreaterThanOrEqual(15)
  })

  it('extractStructuredAtomsAndProse devuelve átomos deterministas y prosa sin activar fallback ##', () => {
    const md = `
# Shock
## Tratamiento
| Fármaco | Dosis |
|---|---|
| Noradrenalina | 0.05 mcg/kg/min |

## Concepto general
La perfusión tisular depende de la presión arterial media y el gasto cardíaco en el paciente crítico.
`
    const parsed = extractStructuredAtomsAndProse('Shock', md)
    expect(parsed.structuralCards).toHaveLength(1)
    expect(parsed.structuralCards[0].front).toContain('Noradrenalina')
    expect(parsed.structuralCards.some((c) => c.front.includes('¿Qué destaca en:'))).toBe(false)
    expect(parsed.tableDedupTexts).toContain('Noradrenalina 0.05 mcg/kg/min')
    expect(parsed.proseInputs).toHaveLength(1)
    expect(parsed.proseInputs[0].sectionTitle).toBe('Concepto general')
  })
})

import { cleanAndTruncateMarkdownForAi } from './ai/cloudAiClient'

describe('cleanAndTruncateMarkdownForAi', () => {
  it('strips heavy base64 images to conserve prompt tokens', () => {
    const hugeBase64 = 'data:image/png;base64,' + 'A'.repeat(5000)
    const md = `# Caso Clínico\n\n![Radiografía](${hugeBase64})\n\nPaciente con disnea.`
    const cleaned = cleanAndTruncateMarkdownForAi(md, 1000)
    expect(cleaned).not.toContain('data:image/png;base64')
    expect(cleaned).toContain('![Radiografía]([imagen])')
    expect(cleaned).toContain('Paciente con disnea.')
  })

  it('truncates excessively long text to stay within context window limits', () => {
    const longText = 'Línea de información médica importante.\n'.repeat(500)
    const cleaned = cleanAndTruncateMarkdownForAi(longText, 500)
    expect(cleaned.length).toBeLessThan(700)
    expect(cleaned).toContain('[...contenido restante omitido para optimizar contexto...]')
  })

  it('preserves short text unmodified', () => {
    const shortMd = '# Diagnóstico\nPaciente normotenso.'
    expect(cleanAndTruncateMarkdownForAi(shortMd, 5000)).toBe(shortMd)
  })
})
