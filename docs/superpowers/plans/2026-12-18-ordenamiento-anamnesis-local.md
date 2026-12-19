# Ordenamiento Local de Anamnesis Desordenada (IA/ML 100% Offline) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir ordenar localmente en el navegador el relato desordenado (`anamnesis_raw_text`) hacia las secciones de la plantilla (`sections_snapshot.anamnesis_sections`) usando 4 motores offline tras un contrato único (`rules`, `e5_small`, `zero_shot_nli` con `mDeBERTa-v3`, y `webllm` con `Qwen 2.5`), con modal de revisión previa (`Añadir / Reemplazar / Omitir` + bloque *"Sin clasificar"*).

**Architecture:** Pipeline puro en `app/src/domain/clinical/anamnesis/` reutilizando `clinicalMl.worker.ts` (ONNX WASM/WebGPU), `vectorMath.ts` (`cosineSimilarityDense`), `webLlmClient.ts` (`getOrInitLocalEngine`, `checkWebGPUSupport`) y `BaseModal`. La UI (`AnamnesisOrderModal`) nunca modifica ni borra `anamnesis_raw_text` y aplica propuestas mediante `applyAnamnesisProposal` + `updateDraft` de `ClinicalEncounterView` (respetando autoguardado `400 ms` y `saveChainRef`).

**Tech Stack:** React 19, TypeScript 6, Tailwind CSS v4, `@huggingface/transformers` v4.3.2 (ONNX), `@mlc-ai/web-llm` v0.2.84 (WebGPU), Lucide React, Vitest 4, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-ordenamiento-anamnesis-local-design.md`

## Global Constraints

- Cero dependencias npm nuevas; cero salida de texto del paciente a internet o APIs externas.
- Solo clasifica hacia `anamnesis_sections` (no modifica signos vitales ni examen físico segmentario).
- `ZERO_SHOT_MODEL_ID = 'Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7'` almacenado en `transformers-cache`, descargado solo bajo demanda.
- `classifyZeroShot?` en `ClinicalMlBackend` es opcional para mantener compatibilidad con mocks/tests existentes.
- `anamnesis_raw_text` jamás se modifica ni limpia al aplicar una propuesta.
- Todo renderizado React es declarativo (sin `dangerouslySetInnerHTML`); textos de UI y errores en español; tokens `--cl-*` / `--ch-*` y `BaseModal` / `PILL_BTN_*`.
- `MAX_ANAMNESIS_CHARS = 12_000`, `MAX_ANAMNESIS_SEGMENTS = 200`.
- Umbrales exportados: `E5_MIN_SCORE = 0.78`, `E5_MIN_MARGIN = 0.03`, `ZERO_SHOT_MIN_SCORE = 0.35`, `ZERO_SHOT_MIN_MARGIN = 0.08`, `ZERO_SHOT_HYPOTHESIS_TEMPLATE = 'Esta frase clínica corresponde a {}.'`.
- Secciones sin texto propuesto inician con modo `'skip'` en el modal (evita borrar contenido previo accidentalmente).
- No tocar las notas menores diferidas de `v1.14.0` en este plan (se harán en una tarea posterior).

---

### Task 1: Contrato base, `segmenter.ts` y `applyProposal.ts`

**Files:**
- Create: `app/src/domain/clinical/anamnesis/types.ts`
- Create: `app/src/domain/clinical/anamnesis/segmenter.ts`
- Create: `app/src/domain/clinical/anamnesis/applyProposal.ts`
- Test: `app/src/domain/clinical/anamnesis/segmenter.test.ts`
- Test: `app/src/domain/clinical/anamnesis/applyProposal.test.ts`

**Interfaces:**
- Consumes: `AnamnesisSectionDef`, `EncounterType` from `../types`.
- Produces:
  - `AnamnesisEngineId = 'rules' | 'e5_small' | 'zero_shot_nli' | 'webllm'`
  - `AnamnesisApplyMode = 'add' | 'replace' | 'skip'`
  - `AnamnesisSegment`, `AnamnesisOrderingResult`, `AnamnesisSectionProposal`
  - `MAX_ANAMNESIS_CHARS = 12_000`, `MAX_ANAMNESIS_SEGMENTS = 200`
  - `segmentClinicalAnamnesis(rawText: string, options?: { enforceLimits?: boolean }): { segments: string[]; warnings: string[] }`
  - `applyAnamnesisProposal(currentData: Record<string, string>, sections: readonly AnamnesisSectionDef[], proposals: readonly AnamnesisSectionProposal[]): Record<string, string>`

- [ ] **Step 1: Write failing tests**

Create `app/src/domain/clinical/anamnesis/segmenter.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { MAX_ANAMNESIS_SEGMENTS, segmentClinicalAnamnesis } from './segmenter'

describe('segmentClinicalAnamnesis', () => {
  it('devuelve vacío para texto blanco o solo puntuación', () => {
    expect(segmentClinicalAnamnesis('   \n ... ; - ').segments).toEqual([])
  })

  it('divide por saltos de línea, punto seguido y punto y coma protegiendo abreviaciones y decimales', () => {
    const raw = [
      '- Paciente refiere fiebre 38.5 °C desde ayer. Consulta por tos.',
      'Toma losartán 50 mg. cada día; p.ej. en ayunas.',
      'Fue visto por Dr. Pérez aprox. 1.2 hrs. antes.',
    ].join('\r\n')

    const { segments, warnings } = segmentClinicalAnamnesis(raw)
    expect(warnings).toEqual([])
    expect(segments).toEqual([
      'Paciente refiere fiebre 38.5 °C desde ayer.',
      'Consulta por tos.',
      'Toma losartán 50 mg. cada día',
      'p.ej. en ayunas.',
      'Fue visto por Dr. Pérez aprox. 1.2 hrs. antes.',
    ])
  })

  it('genera advertencia y trunca cuando enforceLimits está activo y supera MAX_ANAMNESIS_SEGMENTS', () => {
    const raw = Array.from({ length: MAX_ANAMNESIS_SEGMENTS + 10 }, (_, i) => `Frase ${i + 1}`).join('\n')
    const limited = segmentClinicalAnamnesis(raw, { enforceLimits: true })
    expect(limited.segments).toHaveLength(MAX_ANAMNESIS_SEGMENTS)
    expect(limited.warnings.length).toBeGreaterThan(0)

    const full = segmentClinicalAnamnesis(raw, { enforceLimits: false })
    expect(full.segments).toHaveLength(MAX_ANAMNESIS_SEGMENTS + 10)
    expect(full.warnings.length).toBeGreaterThan(0)
  })
})
```

Create `app/src/domain/clinical/anamnesis/applyProposal.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { applyAnamnesisProposal } from './applyProposal'

const sections = [
  { id: 's1', key: 'motivo', label: 'Motivo' },
  { id: 's2', key: 'ap', label: 'Anamnesis próxima' },
  { id: 's3', key: 'farm', label: 'Fármacos' },
]

describe('applyAnamnesisProposal', () => {
  it('aplica add, replace y skip sin mutar el mapa original ni tocar claves ajenas', () => {
    const current = { motivo: 'Fiebre', ap: 'Viejo', farm: 'Losartán', extra: 'Conservar' }
    const next = applyAnamnesisProposal(current, sections, [
      { sectionKey: 'motivo', text: '  Tos seca  ', mode: 'add' },
      { sectionKey: 'ap', text: '  Inicio hace 2 días.  ', mode: 'replace' },
      { sectionKey: 'farm', text: 'Ignorar', mode: 'skip' },
      { sectionKey: 'desconocida', text: 'Ignorar', mode: 'replace' },
    ])

    expect(next).toEqual({
      motivo: 'Fiebre\nTos seca',
      ap: 'Inicio hace 2 días.',
      farm: 'Losartán',
      extra: 'Conservar',
    })
    expect(current.motivo).toBe('Fiebre')
  })

  it('en modo add sobre campo vacío no deja salto de línea inicial, y texto vacío conserva previo', () => {
    const next = applyAnamnesisProposal({ motivo: '   ', ap: 'Previo' }, sections, [
      { sectionKey: 'motivo', text: 'Cefalea', mode: 'add' },
      { sectionKey: 'ap', text: '   ', mode: 'add' },
    ])
    expect(next.motivo).toBe('Cefalea')
    expect(next.ap).toBe('Previo')
  })
})
```

- [ ] **Step 2: Run tests to verify failure**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/segmenter.test.ts src/domain/clinical/anamnesis/applyProposal.test.ts`  
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `types.ts`, `segmenter.ts`, and `applyProposal.ts`**

Create `app/src/domain/clinical/anamnesis/types.ts`:
```ts
export type AnamnesisEngineId = 'rules' | 'e5_small' | 'zero_shot_nli' | 'webllm'

export type AnamnesisApplyMode = 'add' | 'replace' | 'skip'

export interface AnamnesisSegment {
  id: string
  text: string
  sectionKey: string | null
  confidence: number
  source: AnamnesisEngineId
}

export interface AnamnesisOrderingResult {
  engine: AnamnesisEngineId
  segments: AnamnesisSegment[]
  warnings: string[]
  draftBySection?: Record<string, string>
}

export interface AnamnesisSectionProposal {
  sectionKey: string
  text: string
  mode: AnamnesisApplyMode
}
```

Create `app/src/domain/clinical/anamnesis/segmenter.ts`:
```ts
export const MAX_ANAMNESIS_CHARS = 12_000
export const MAX_ANAMNESIS_SEGMENTS = 200

const DOT_TOKEN = '\u0000'
const ABBREVIATIONS_RE =
  /\b(dr|dra|sr|sra|p\.ej|ej|aprox|m[aá]x|m[ií]n|hrs|hr|mg|kg|cm|mm|etc|vs)\./gi

function protectDots(input: string): string {
  return input
    .replace(/p\.ej\./gi, `p${DOT_TOKEN}ej${DOT_TOKEN}`)
    .replace(ABBREVIATIONS_RE, (m) => m.slice(0, -1) + DOT_TOKEN)
    .replace(/(\d)\.(\d)/g, `$1${DOT_TOKEN}$2`)
}

function restoreDots(input: string): string {
  return input.replaceAll(DOT_TOKEN, '.')
}

function cleanSegment(raw: string): string {
  const cleaned = restoreDots(raw)
    .replace(/^[\s\-*•]+/, '')
    .trim()
  if (!cleaned || /^[\p{P}\s]+$/u.test(cleaned)) return ''
  return cleaned
}

export function segmentClinicalAnamnesis(
  rawText: string,
  options?: { enforceLimits?: boolean },
): { segments: string[]; warnings: string[] } {
  const enforceLimits = options?.enforceLimits !== false
  const warnings: string[] = []
  let normalized = rawText.replace(/\r\n/g, '\n').trim()
  if (!normalized) return { segments: [], warnings }

  if (normalized.length > MAX_ANAMNESIS_CHARS) {
    warnings.push(
      `El relato supera ${MAX_ANAMNESIS_CHARS} caracteres. ${
        enforceLimits
          ? 'Se analizará solo el primer tramo; revisa el resto manualmente.'
          : 'El análisis puede tardar más de lo habitual.'
      }`,
    )
    if (enforceLimits) {
      normalized = normalized.slice(0, MAX_ANAMNESIS_CHARS)
    }
  }

  const protectedText = protectDots(normalized)
  const rawParts = protectedText.split(/\n+|;+|(?<=[.!?])\s+/)
  const segments: string[] = []
  for (const part of rawParts) {
    const cleaned = cleanSegment(part)
    if (cleaned) segments.push(cleaned)
  }

  if (segments.length > MAX_ANAMNESIS_SEGMENTS) {
    warnings.push(
      `El relato tiene ${segments.length} fragmentos (límite recomendado: ${MAX_ANAMNESIS_SEGMENTS}). ${
        enforceLimits
          ? 'Se procesarán los primeros 200 fragmentos; revisa el resto manualmente.'
          : 'Se procesaron todos en modo rápido.'
      }`,
    )
    if (enforceLimits) {
      return { segments: segments.slice(0, MAX_ANAMNESIS_SEGMENTS), warnings }
    }
  }

  return { segments, warnings }
}
```

Create `app/src/domain/clinical/anamnesis/applyProposal.ts`:
```ts
import type { AnamnesisSectionDef } from '../types'
import type { AnamnesisSectionProposal } from './types'

export function applyAnamnesisProposal(
  currentData: Record<string, string>,
  sections: readonly AnamnesisSectionDef[],
  proposals: readonly AnamnesisSectionProposal[],
): Record<string, string> {
  const validKeys = new Set(sections.map((s) => s.key))
  const next: Record<string, string> = { ...currentData }

  for (const proposal of proposals) {
    if (!validKeys.has(proposal.sectionKey)) continue
    if (proposal.mode === 'skip') continue

    const incoming = proposal.text.trim()
    if (proposal.mode === 'replace') {
      next[proposal.sectionKey] = incoming
      continue
    }

    // mode === 'add'
    if (!incoming) continue
    const existing = (next[proposal.sectionKey] ?? '').trim()
    next[proposal.sectionKey] = existing ? `${existing}\n${incoming}` : incoming
  }

  return next
}
```

- [ ] **Step 4: Run tests to verify pass**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/segmenter.test.ts src/domain/clinical/anamnesis/applyProposal.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinical/anamnesis/types.ts app/src/domain/clinical/anamnesis/segmenter.ts app/src/domain/clinical/anamnesis/applyProposal.ts app/src/domain/clinical/anamnesis/segmenter.test.ts app/src/domain/clinical/anamnesis/applyProposal.test.ts
git commit -m "feat(anamnesis): add core ordering contract, clinical segmenter, and proposal applier"
```

---

### Task 2: Motor de reglas léxicas en español (`rulesEngine.ts`)

**Files:**
- Create: `app/src/domain/clinical/anamnesis/rulesEngine.ts`
- Test: `app/src/domain/clinical/anamnesis/rulesEngine.test.ts`

**Interfaces:**
- Consumes: `AnamnesisSectionDef`, `EncounterType`, `SYSTEM_CLINICAL_TEMPLATES`.
- Produces:
  - `CATEGORY_KEYWORDS: Record<CanonicalClinicalCategory, string[]>`
  - `buildSectionCanonicalHints(section: AnamnesisSectionDef): string[]` (reused by `e5SmallEngine.ts` for prototype enrichment!)
  - `orderAnamnesisWithRules(segments: readonly string[], sections: readonly AnamnesisSectionDef[], encounterType: EncounterType): AnamnesisOrderingResult`

- [ ] **Step 1: Write failing tests in `rulesEngine.test.ts`**

Create `app/src/domain/clinical/anamnesis/rulesEngine.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { SYSTEM_CLINICAL_TEMPLATES } from '../presets'
import { orderAnamnesisWithRules } from './rulesEngine'

describe('orderAnamnesisWithRules', () => {
  it('clasifica relato desordenado de Atención Aguda y deja ambiguo sin clasificar', () => {
    const acute = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'acute')!
    const res = orderAnamnesisWithRules(
      [
        'Alérgica a penicilina y toma losartán 50 mg.',
        'Consulta por dolor abdominal.',
        'Comenzó hace 2 días y empeora al comer.',
        'Operada de vesícula en 2018.',
        'Niega fiebre y disuria.',
        'Vino acompañada de su vecina.',
      ],
      acute.anamnesis_sections,
      'acute',
    )

    expect(res.engine).toBe('rules')
    const map = new Map(res.segments.map((s) => [s.text, s.sectionKey]))
    expect(map.get('Alérgica a penicilina y toma losartán 50 mg.')).toBe('farmacos_alergias')
    expect(map.get('Consulta por dolor abdominal.')).toBe('motivo_consulta')
    expect(map.get('Comenzó hace 2 días y empeora al comer.')).toBe('anamnesis_proxima')
    expect(map.get('Operada de vesícula en 2018.')).toBe('antecedentes')
    expect(map.get('Niega fiebre y disuria.')).toBe('revision_sistemas')
    expect(map.get('Vino acompañada de su vecina.')).toBeNull()
  })

  it('clasifica relato obstétrico (Embarazo) y secciones personalizadas por palabras del label', () => {
    const preg = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!
    const res = orderAnamnesisWithRules(
      ['G2P1A0, cesárea previa en 2021.', 'FUR 10 marzo, EG 28 semanas.', 'Toma ácido fólico y hierro.'],
      preg.anamnesis_sections,
      'pregnancy',
    )
    const map = new Map(res.segments.map((s) => [s.text, s.sectionKey]))
    expect(map.get('G2P1A0, cesárea previa en 2021.')).toBe('formula_obstetrica')
    expect(map.get('FUR 10 marzo, EG 28 semanas.')).toBe('motivo_eg')
    expect(map.get('Toma ácido fólico y hierro.')).toBe('farmacos_suplementos')

    const custom = orderAnamnesisWithRules(
      ['Presenta síntomas de inmunizaciones al día.'],
      [
        { id: 'c1', key: 'motivo', label: 'Motivo' },
        { id: 'c2', key: 'vacunas', label: 'Inmunizaciones y vacunas' },
      ],
      'chronic',
    )
    expect(custom.segments[0].sectionKey).toBe('vacunas')
  })
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/rulesEngine.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `rulesEngine.ts`**

Create `app/src/domain/clinical/anamnesis/rulesEngine.ts`:
```ts
import type { AnamnesisSectionDef, EncounterType } from '../types'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export type CanonicalClinicalCategory =
  | 'motivo'
  | 'anamnesis_proxima'
  | 'antecedentes'
  | 'farmacos_alergias'
  | 'embarazo_eg'
  | 'embarazo_formula'
  | 'embarazo_alarma'
  | 'contexto_habitos'
  | 'revision_sistemas'
  | 'adherencia_control'

export const CATEGORY_KEYWORDS: Record<CanonicalClinicalCategory, string[]> = {
  motivo: ['consulta por', 'viene por', 'acude por', 'motivo', 'control por'],
  anamnesis_proxima: [
    'hace ',
    'desde ayer',
    'desde hace',
    'comenzo',
    'empezo',
    'inicia',
    'inicio',
    'dolor',
    'fiebre',
    'disnea',
    'evolucion',
    'eva',
    'empeora',
    'alivia',
    'se acompana',
    'tos',
    'vomito',
    'diarrea',
    'cefalea',
  ],
  antecedentes: [
    'antecedente',
    'hta',
    'hipertens',
    'dm2',
    'diabetes',
    'dislipidem',
    'hipotiroid',
    'operad',
    'cirug',
    'hospitaliz',
    'familia',
    'padre',
    'madre',
    'hermano',
    'epoc',
    'asma',
    'erc',
  ],
  farmacos_alergias: [
    'toma ',
    'usa ',
    'recib',
    'alergi',
    'ram',
    'intoleranc',
    'suplement',
    'acido folico',
    'hierro',
    'calcio',
    'losartan',
    'metformina',
    'paracetamol',
    'enalapril',
    'insulina',
    'omeprazol',
    'ibuprofeno',
    'amoxicilina',
    'mg',
  ],
  embarazo_eg: ['fur', 'fpp', 'edad gestacional', 'semanas', 'eg ', 'ecograf'],
  embarazo_formula: ['formula obstetrica', 'gesta', 'parto', 'cesarea', 'aborto', 'g1p', 'g2p', 'g3p', 'g4p', 'g5p'],
  embarazo_alarma: [
    'metrorragia',
    'perdida de liquido',
    'movimientos fetales',
    'dinamica uterina',
    'contracc',
    'fosfeno',
    'epigastralg',
    'lcf',
  ],
  contexto_habitos: [
    'fuma',
    'tabaco',
    'alcohol',
    'droga',
    'viaje',
    'contacto',
    'trabajo',
    'vive ',
    'actividad fisica',
    'dieta',
    'sueno',
  ],
  revision_sistemas: [
    'niega',
    'sin otros',
    'interrogatorio',
    'revision por sistemas',
    'deposicion',
    'diuresis',
    'nicturia',
  ],
  adherencia_control: [
    'adherenc',
    'olvida dosis',
    'automonitoreo',
    'glicemia capilar',
    'mapa',
    'pa domiciliaria',
    'efectos adversos',
  ],
}

const SECTION_CATEGORY_MATCHERS: Record<CanonicalClinicalCategory, RegExp> = {
  motivo: /motivo|consulta|control/,
  anamnesis_proxima: /proxima|evolucion|actual|sintoma/,
  antecedentes: /antecedent|morbido|quirurg|familia|complicac/,
  farmacos_alergias: /farmaco|medicam|alergi|suplement/,
  embarazo_eg: /edad_gestacional|motivo_eg|\beg\b|fur/,
  embarazo_formula: /formula|obstetric.*previa|historia_previa/,
  embarazo_alarma: /sintomas_obstetricos|alarma|obstetric/,
  contexto_habitos: /contexto|exposic|habito|frcv|psicosoc/,
  revision_sistemas: /revision|sistema|rps/,
  adherencia_control: /adherenc|automonitoreo|ram/,
}

const STOPWORDS = new Set([
  'para', 'como', 'con', 'sin', 'por', 'las', 'los', 'del', 'una', 'uno', 'que', 'mas', 'sus',
])

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchKeyword(normText: string, kw: string): boolean {
  const cleanKw = kw.trim()
  if (!cleanKw) return false
  if (cleanKw.length <= 3 && !kw.endsWith(' ')) {
    return new RegExp(`\\b${escapeRegExp(cleanKw)}\\b`).test(normText)
  }
  return normText.includes(cleanKw)
}

function detectCategories(normText: string): Array<{ cat: CanonicalClinicalCategory; score: number }> {
  const results: Array<{ cat: CanonicalClinicalCategory; score: number }> = []
  for (const [cat, keywords] of Object.entries(CATEGORY_KEYWORDS) as Array<
    [CanonicalClinicalCategory, string[]]
  >) {
    let score = 0
    for (const kw of keywords) {
      if (matchKeyword(normText, kw)) {
        score += kw.includes(' ') ? 2 : 1.5
      }
    }
    if (score > 0) results.push({ cat, score })
  }
  return results
}

function mapCategoryToSections(
  cat: CanonicalClinicalCategory,
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
): AnamnesisSectionDef[] {
  const re = SECTION_CATEGORY_MATCHERS[cat]
  const matches = sections.filter((s) => re.test(normalize(`${s.key} ${s.label} ${s.hint ?? ''}`)))
  if (matches.length === 0) return []
  if (cat === 'motivo') {
    const exact = matches.find((s) => /motivo/.test(normalize(`${s.key} ${s.label}`)))
    return exact ? [exact] : matches
  }
  if (cat === 'embarazo_formula' || cat === 'embarazo_eg' || cat === 'embarazo_alarma') {
    if (encounterType !== 'pregnancy') return []
  }
  if (cat === 'adherencia_control') {
    const exact = matches.find((s) => /adherenc|automonitoreo/.test(normalize(`${s.key} ${s.label}`)))
    return exact ? [exact] : matches
  }
  return matches
}

export function buildSectionCanonicalHints(section: AnamnesisSectionDef): string[] {
  const norm = normalize(`${section.key} ${section.label} ${section.hint ?? ''}`)
  const hints: string[] = []
  for (const [cat, re] of Object.entries(SECTION_CATEGORY_MATCHERS) as Array<
    [CanonicalClinicalCategory, RegExp]
  >) {
    if (re.test(norm)) {
      hints.push(...CATEGORY_KEYWORDS[cat].map((k) => k.trim()))
    }
  }
  return Array.from(new Set(hints))
}

function labelOverlapScore(normText: string, section: AnamnesisSectionDef): number {
  const words = normalize(`${section.label} ${section.hint ?? ''}`)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w))
  let score = 0
  for (const w of new Set(words)) {
    if (normText.includes(w)) score += 1
  }
  return score
}

export function orderAnamnesisWithRules(
  segments: readonly string[],
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
): AnamnesisOrderingResult {
  const output: AnamnesisSegment[] = []

  for (let i = 0; i < segments.length; i++) {
    const text = segments[i].trim()
    if (!text) continue
    const normText = normalize(text)
    const scores = new Map<string, number>()

    // 1. Señal por categorías canónicas
    const cats = detectCategories(normText)
    for (const { cat, score } of cats) {
      const targets = mapCategoryToSections(cat, sections, encounterType)
      if (targets.length === 0) continue
      const bonus = targets.length === 1 ? 0.5 : 0
      for (const sec of targets) {
        scores.set(sec.key, (scores.get(sec.key) ?? 0) + score + bonus)
      }
    }

    // 2. Prioridad a negaciones explícitas ("niega ...") hacia RPS si existe
    if (/^niega\b|\bsin otros\b/.test(normText)) {
      const rps = sections.find((s) => /revision|sistema|rps/.test(normalize(`${s.key} ${s.label}`)))
      if (rps) scores.set(rps.key, (scores.get(rps.key) ?? 0) + 4)
    }

    // 3. Prioridad a fórmula obstétrica / EG en embarazo
    if (encounterType === 'pregnancy') {
      if (/\bg\d+p\d+|cesarea|parto|aborto/.test(normText)) {
        const fo = sections.find((s) => /formula|previa/.test(normalize(`${s.key} ${s.label}`)))
        if (fo) scores.set(fo.key, (scores.get(fo.key) ?? 0) + 3)
      }
      if (/\bfur\b|\bfpp\b|\beg\b|\d+\s*semanas/.test(normText)) {
        const eg = sections.find((s) => /_eg|edad gestacional|motivo.*eg/.test(normalize(`${s.key} ${s.label}`)))
        if (eg) scores.set(eg.key, (scores.get(eg.key) ?? 0) + 3)
      }
    }

    // 4. Solapamiento directo con palabras del label/hint (soporta secciones personalizadas)
    for (const sec of sections) {
      const overlap = labelOverlapScore(normText, sec)
      if (overlap > 0) {
        scores.set(sec.key, (scores.get(sec.key) ?? 0) + overlap)
      }
    }

    // Determinar ganador único
    const ranked = Array.from(scores.entries()).sort((a, b) => b[1] - a[1])
    if (ranked.length === 0 || ranked[0][1] <= 0) {
      output.push({ id: `seg-${i}`, text, sectionKey: null, confidence: 0, source: 'rules' })
      continue
    }
    const [topKey, topScore] = ranked[0]
    const secondScore = ranked[1]?.[1] ?? 0
    if (ranked.length > 1 && Math.abs(topScore - secondScore) < 0.01) {
      output.push({ id: `seg-${i}`, text, sectionKey: null, confidence: 0, source: 'rules' })
      continue
    }
    const confidence = Math.min(0.95, 0.45 + topScore * 0.1)
    output.push({ id: `seg-${i}`, text, sectionKey: topKey, confidence, source: 'rules' })
  }

  return { engine: 'rules', segments: output, warnings: [] }
}
```

- [ ] **Step 4: Run test to verify pass**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/rulesEngine.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinical/anamnesis/rulesEngine.ts app/src/domain/clinical/anamnesis/rulesEngine.test.ts
git commit -m "feat(anamnesis): add Spanish clinical rules engine"
```

---

### Task 3: Motor ML extractivo `e5-small` (`e5SmallEngine.ts`)

**Files:**
- Create: `app/src/domain/clinical/anamnesis/e5SmallEngine.ts`
- Test: `app/src/domain/clinical/anamnesis/e5SmallEngine.test.ts`

**Interfaces:**
- Consumes: `cosineSimilarityDense` from `../../ai/vectorMath`, `buildSectionCanonicalHints` & `orderAnamnesisWithRules` from `./rulesEngine`.
- Produces:
  - `E5_MIN_SCORE = 0.78`, `E5_MIN_MARGIN = 0.03`
  - `orderAnamnesisWithE5Small(segments: readonly string[], sections: readonly AnamnesisSectionDef[], encounterType: EncounterType, embed: (texts: string[], prefix: 'query: ' | 'passage: ') => Promise<number[][]>): Promise<AnamnesisOrderingResult>`

- [ ] **Step 1: Write failing test**

Create `app/src/domain/clinical/anamnesis/e5SmallEngine.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { orderAnamnesisWithE5Small } from './e5SmallEngine'

const sections = [
  { id: 's1', key: 'motivo_consulta', label: 'Motivo de consulta' },
  { id: 's2', key: 'farmacos_alergias', label: 'Fármacos y alergias' },
  { id: 's3', key: 'antecedentes', label: 'Antecedentes' },
]

describe('orderAnamnesisWithE5Small', () => {
  it('asigna por similitud coseno, desempata con reglas y envía baja confianza a Sin clasificar', async () => {
    const fakeEmbed = async (texts: string[], prefix: 'query: ' | 'passage: ') => {
      if (prefix === 'passage: ') {
        return [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ]
      }
      return texts.map((t) => {
        if (t.includes('alta confianza')) return [0.95, 0.1, 0.1]
        if (t.includes('alergia')) return [0.85, 0.84, 0.1] // empate: desempata rules -> farmacos_alergias
        return [0.2, 0.2, 0.2] // baja similitud -> null
      })
    }

    const res = await orderAnamnesisWithE5Small(
      ['Dolor alta confianza', 'Tiene alergia a penicilina', 'Texto raro'],
      sections,
      'acute',
      fakeEmbed,
    )

    expect(res.engine).toBe('e5_small')
    expect(res.segments[0].sectionKey).toBe('motivo_consulta')
    expect(res.segments[1].sectionKey).toBe('farmacos_alergias')
    expect(res.segments[2].sectionKey).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/e5SmallEngine.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `e5SmallEngine.ts`**

Create `app/src/domain/clinical/anamnesis/e5SmallEngine.ts`:
```ts
import { cosineSimilarityDense } from '../../ai/vectorMath'
import type { AnamnesisSectionDef, EncounterType } from '../types'
import { buildSectionCanonicalHints, orderAnamnesisWithRules } from './rulesEngine'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export const E5_MIN_SCORE = 0.78
export const E5_MIN_MARGIN = 0.03

export type EmbedFn = (
  texts: string[],
  prefix: 'query: ' | 'passage: ',
) => Promise<number[][]>

export async function orderAnamnesisWithE5Small(
  segments: readonly string[],
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
  embed: EmbedFn,
): Promise<AnamnesisOrderingResult> {
  if (segments.length === 0 || sections.length === 0) {
    return { engine: 'e5_small', segments: [], warnings: [] }
  }

  const prototypes = sections.map((sec) => {
    const hints = buildSectionCanonicalHints(sec).slice(0, 10).join(', ')
    return [sec.label, sec.hint ?? '', hints].filter(Boolean).join('. ')
  })

  const [protoVectors, segVectors] = await Promise.all([
    embed(prototypes, 'passage: '),
    embed([...segments], 'query: '),
  ])

  const rulesFallback = orderAnamnesisWithRules(segments, sections, encounterType)
  const output: AnamnesisSegment[] = []

  for (let i = 0; i < segments.length; i++) {
    const text = segments[i]
    const vec = segVectors[i] ?? []
    const ranked = sections
      .map((sec, idx) => ({
        key: sec.key,
        score: cosineSimilarityDense(vec, protoVectors[idx] ?? []),
      }))
      .sort((a, b) => b.score - a.score)

    const best = ranked[0]
    const second = ranked[1]
    if (!best || best.score < E5_MIN_SCORE) {
      output.push({
        id: `seg-${i}`,
        text,
        sectionKey: null,
        confidence: best ? Math.max(0, best.score) : 0,
        source: 'e5_small',
      })
      continue
    }

    const margin = second ? best.score - second.score : 1
    if (margin >= E5_MIN_MARGIN) {
      output.push({
        id: `seg-${i}`,
        text,
        sectionKey: best.key,
        confidence: best.score,
        source: 'e5_small',
      })
      continue
    }

    // Desempate transparente con rulesEngine únicamente entre candidatas empatadas
    const rulePick = rulesFallback.segments[i]?.sectionKey ?? null
    const tiedKeys = new Set(
      ranked.filter((r) => best.score - r.score < E5_MIN_MARGIN).map((r) => r.key),
    )
    output.push({
      id: `seg-${i}`,
      text,
      sectionKey: rulePick && tiedKeys.has(rulePick) ? rulePick : null,
      confidence: best.score,
      source: 'e5_small',
    })
  }

  return { engine: 'e5_small', segments: output, warnings: [] }
}
```

- [ ] **Step 4: Run test to verify pass**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/e5SmallEngine.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinical/anamnesis/e5SmallEngine.ts app/src/domain/clinical/anamnesis/e5SmallEngine.test.ts
git commit -m "feat(anamnesis): add e5-small extractive classifier with rules tie-break"
```

---

### Task 4: Extensión `zero_shot` en Worker ML, Cliente y `AiSettingsModal`

**Files:**
- Modify: `app/src/domain/ai/clinicalMlTypes.ts`
- Modify: `app/src/workers/clinicalMl.worker.ts`
- Modify: `app/src/domain/ai/clinicalMlClient.ts`
- Modify: `app/src/components/settings/AiSettingsModal.tsx`
- Test: `app/src/domain/ai/clinicalMlClient.test.ts`

**Interfaces:**
- Produces:
  - `ZERO_SHOT_MODEL_ID = 'Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7'`
  - `ZeroShotResult = { sequence: string; labels: string[]; scores: number[] }`
  - `ClinicalMlProgress.model: 'embeddings' | 'ner' | 'zero_shot'`
  - `ClinicalMlBackend.classifyZeroShot?(texts: string[], candidateLabels: string[], options?: { hypothesisTemplate?: string; multiLabel?: boolean }): Promise<ZeroShotResult[]>`
  - `hasZeroShotModelCached(): Promise<boolean>`
  - `hasClinicalMlModelsCached` & `clearClinicalMlCache` now also cover `ZERO_SHOT_MODEL_ID`.

- [ ] **Step 1: Add failing tests in `app/src/domain/ai/clinicalMlClient.test.ts`**

Append to `app/src/domain/ai/clinicalMlClient.test.ts`:
```ts
describe('clinicalMlClient zero-shot support', () => {
  it('envía ZERO_SHOT_BATCH con ZERO_SHOT_MODEL_ID y devuelve resultados', async () => {
    let sentPayload: unknown = null
    const fakeWorker = {
      onmessage: null as ((ev: MessageEvent) => void) | null,
      onerror: null as ((ev: ErrorEvent) => void) | null,
      postMessage(payload: { id: number; type: string }) {
        sentPayload = payload
        queueMicrotask(() => {
          fakeWorker.onmessage?.({
            data: {
              id: payload.id,
              ok: true,
              type: 'ZERO_SHOT_BATCH',
              results: [
                { sequence: 'Toma losartán', labels: ['Fármacos', 'Motivo'], scores: [0.92, 0.08] },
              ],
            },
          } as MessageEvent)
        })
      },
      terminate() {},
    } as unknown as Worker

    const backend = createWorkerClinicalMlBackend({ workerFactory: () => fakeWorker })
    const results = await backend.classifyZeroShot!(
      ['Toma losartán'],
      ['Fármacos', 'Motivo'],
      { hypothesisTemplate: 'Esta frase clínica corresponde a {}.', multiLabel: false },
    )

    expect(results[0].labels[0]).toBe('Fármacos')
    expect((sentPayload as { modelId?: string }).modelId).toBe(ZERO_SHOT_MODEL_ID)
    await disposeClinicalMlWorker()
  })
})
```
*(Import `ZERO_SHOT_MODEL_ID` from `./clinicalMlClient` at top of `clinicalMlClient.test.ts`.)*

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/domain/ai/clinicalMlClient.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement changes in `clinicalMlTypes.ts`, `clinicalMl.worker.ts`, `clinicalMlClient.ts`, and `AiSettingsModal.tsx`**

In `app/src/domain/ai/clinicalMlTypes.ts`:
- Add `export interface ZeroShotResult { sequence: string; labels: string[]; scores: number[] }`.
- Update `ClinicalMlProgress.model` to `'embeddings' | 'ner' | 'zero_shot'`.
- Add optional method to `ClinicalMlBackend`:
```ts
  classifyZeroShot?(
    texts: string[],
    candidateLabels: string[],
    options?: { hypothesisTemplate?: string; multiLabel?: boolean },
  ): Promise<ZeroShotResult[]>
```
- Add to `WorkerRequestMessage`:
```ts
  | {
      id: number
      type: 'ZERO_SHOT_BATCH'
      texts: string[]
      candidateLabels: string[]
      hypothesisTemplate?: string
      multiLabel?: boolean
      modelId: string
    }
```
- Add to `WorkerResponseMessage`:
```ts
  | { id: number; ok: true; type: 'ZERO_SHOT_BATCH'; results: ZeroShotResult[] }
```

In `app/src/workers/clinicalMl.worker.ts`:
- Import `type ZeroShotResult` from `../domain/ai/clinicalMlTypes`.
- Extend `ActiveKind = 'embeddings' | 'ner' | 'zero_shot' | null` and `postProgress` `model` param to `'embeddings' | 'ner' | 'zero_shot'`.
- In `loadPipelineWithFallback`:
  - `kind: 'embeddings' | 'ner' | 'zero_shot'`
  - `task = kind === 'embeddings' ? 'feature-extraction' : kind === 'ner' ? 'token-classification' : 'zero-shot-classification'`
  - `label = kind === 'embeddings' ? 'embeddings (e5-small)' : kind === 'ner' ? 'NER clínico' : 'Zero-Shot NLI (mDeBERTa-v3)'`
  - `dtypes = kind === 'embeddings' ? ['q8'] : ['int8', 'q8']`
- In `handleMessage`, add `ZERO_SHOT_BATCH` handler:
```ts
    if (msg.type === 'ZERO_SHOT_BATCH') {
      if (msg.texts.length === 0 || msg.candidateLabels.length === 0) {
        workerScope.postMessage({ id: msg.id, ok: true, type: 'ZERO_SHOT_BATCH', results: [] })
        return
      }
      const pipe = await loadPipelineWithFallback('zero_shot', msg.modelId)
      const results: ZeroShotResult[] = []
      const batchSize = 4
      for (let i = 0; i < msg.texts.length; i += batchSize) {
        const chunk = msg.texts.slice(i, i + batchSize)
        const progressRatio = msg.texts.length > 0 ? (i + 1) / msg.texts.length : 1
        postProgress(
          'zero_shot',
          'inferring',
          `Clasificando relato (${Math.min(i + batchSize, msg.texts.length)}/${msg.texts.length})…`,
          progressRatio,
        )
        const raw = await pipe(chunk, msg.candidateLabels, {
          multi_label: msg.multiLabel ?? false,
          ...(msg.hypothesisTemplate ? { hypothesis_template: msg.hypothesisTemplate } : {}),
        })
        const items = Array.isArray(raw) ? raw : [raw]
        for (const item of items) {
          const entry = item as Partial<ZeroShotResult>
          results.push({
            sequence: typeof entry.sequence === 'string' ? entry.sequence : '',
            labels: Array.isArray(entry.labels) ? entry.labels : [],
            scores: Array.isArray(entry.scores) ? entry.scores : [],
          })
        }
      }
      postProgress('zero_shot', 'complete', 'Clasificación Zero-Shot completada.', 1)
      workerScope.postMessage({ id: msg.id, ok: true, type: 'ZERO_SHOT_BATCH', results })
      return
    }
```
*(Note: update `DisposablePipeline` call signature in `clinicalMl.worker.ts` to `(input: unknown, ...args: unknown[]) => Promise<unknown>` so passing `candidateLabels` as second argument and `options` as third type-checks cleanly!)*

In `app/src/domain/ai/clinicalMlClient.ts`:
- Export `export const ZERO_SHOT_MODEL_ID = 'Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7'`.
- Import `type ZeroShotResult` from `./clinicalMlTypes`.
- Add `classifyZeroShot` method on the returned `ClinicalMlBackend` in `createWorkerClinicalMlBackend`:
```ts
    async classifyZeroShot(texts, candidateLabels, zeroShotOptions) {
      const res = await sendRpc<
        Extract<WorkerResponseMessage, { type: 'ZERO_SHOT_BATCH'; ok: true }>
      >((id) => ({
        id,
        type: 'ZERO_SHOT_BATCH',
        texts,
        candidateLabels,
        hypothesisTemplate: zeroShotOptions?.hypothesisTemplate,
        multiLabel: zeroShotOptions?.multiLabel,
        modelId: ZERO_SHOT_MODEL_ID,
      }))
      return res.results
    },
```
- Export `hasZeroShotModelCached()` matching `hasEmbeddingModelCached()` against `ZERO_SHOT_MODEL_ID`.
- Include `ZERO_SHOT_MODEL_ID` in `hasClinicalMlModelsCached` (`return hasEmbed || hasNer || hasZeroShot`) and `clearClinicalMlCache`.

In `app/src/components/settings/AiSettingsModal.tsx`:
- Update the ONNX description near line 621 to mention `e5-small, NER y mDeBERTa-v3 Zero-Shot` so the user knows `Limpiar caché ML` also frees `mDeBERTa-v3`.

- [ ] **Step 4: Run tests to verify pass**

Run in `app/`: `npx vitest run src/domain/ai/clinicalMlClient.test.ts src/components/settings/AiSettingsModal.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/ai/clinicalMlTypes.ts app/src/workers/clinicalMl.worker.ts app/src/domain/ai/clinicalMlClient.ts app/src/components/settings/AiSettingsModal.tsx app/src/domain/ai/clinicalMlClient.test.ts
git commit -m "feat(ml): add on-demand mDeBERTa-v3 zero-shot classification to worker and client"
```

---

### Task 5: Motor `zeroShotEngine.ts`

**Files:**
- Create: `app/src/domain/clinical/anamnesis/zeroShotEngine.ts`
- Test: `app/src/domain/clinical/anamnesis/zeroShotEngine.test.ts`

**Interfaces:**
- Consumes: `ZeroShotResult` from `../../ai/clinicalMlTypes`, `AnamnesisSectionDef` from `../types`.
- Produces:
  - `ZERO_SHOT_HYPOTHESIS_TEMPLATE = 'Esta frase clínica corresponde a {}.'`
  - `ZERO_SHOT_MIN_SCORE = 0.35`, `ZERO_SHOT_MIN_MARGIN = 0.08`
  - `buildUniqueZeroShotLabels(sections: readonly AnamnesisSectionDef[]): { labels: string[]; labelToKey: Map<string, string> }`
  - `orderAnamnesisWithZeroShot(segments: readonly string[], sections: readonly AnamnesisSectionDef[], classify: ZeroShotClassifyFn): Promise<AnamnesisOrderingResult>`

- [ ] **Step 1: Write failing test**

Create `app/src/domain/clinical/anamnesis/zeroShotEngine.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import {
  ZERO_SHOT_HYPOTHESIS_TEMPLATE,
  buildUniqueZeroShotLabels,
  orderAnamnesisWithZeroShot,
} from './zeroShotEngine'

describe('orderAnamnesisWithZeroShot', () => {
  it('desambigua labels duplicados y mapea de vuelta a section.key exacto', async () => {
    const sections = [
      { id: '1', key: 'sec_a', label: 'Antecedentes', hint: 'Mórbidos' },
      { id: '2', key: 'sec_b', label: 'Antecedentes', hint: 'Familiares' },
      { id: '3', key: 'sec_c', label: 'Fármacos' },
    ]
    const { labels, labelToKey } = buildUniqueZeroShotLabels(sections)
    expect(new Set(labels).size).toBe(3)
    expect(labelToKey.get(labels[0])).toBe('sec_a')
    expect(labelToKey.get(labels[1])).toBe('sec_b')

    let capturedTemplate = ''
    const res = await orderAnamnesisWithZeroShot(
      ['Padre con infarto.', 'Frase dudosa.'],
      sections,
      async (_texts, candidateLabels, opts) => {
        capturedTemplate = opts?.hypothesisTemplate ?? ''
        return [
          { sequence: 'Padre con infarto.', labels: [candidateLabels[1], candidateLabels[0], candidateLabels[2]], scores: [0.72, 0.18, 0.1] },
          { sequence: 'Frase dudosa.', labels: [candidateLabels[0], candidateLabels[1], candidateLabels[2]], scores: [0.38, 0.34, 0.28] },
        ]
      },
    )

    expect(capturedTemplate).toBe(ZERO_SHOT_HYPOTHESIS_TEMPLATE)
    expect(res.segments[0].sectionKey).toBe('sec_b')
    expect(res.segments[1].sectionKey).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/zeroShotEngine.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `zeroShotEngine.ts`**

Create `app/src/domain/clinical/anamnesis/zeroShotEngine.ts`:
```ts
import type { ZeroShotResult } from '../../ai/clinicalMlTypes'
import type { AnamnesisSectionDef } from '../types'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export const ZERO_SHOT_HYPOTHESIS_TEMPLATE = 'Esta frase clínica corresponde a {}.'
export const ZERO_SHOT_MIN_SCORE = 0.35
export const ZERO_SHOT_MIN_MARGIN = 0.08

export type ZeroShotClassifyFn = (
  texts: string[],
  candidateLabels: string[],
  options?: { hypothesisTemplate?: string; multiLabel?: boolean },
) => Promise<ZeroShotResult[]>

export function buildUniqueZeroShotLabels(sections: readonly AnamnesisSectionDef[]): {
  labels: string[]
  labelToKey: Map<string, string>
} {
  const counts = new Map<string, number>()
  for (const s of sections) {
    const norm = s.label.trim().toLowerCase()
    counts.set(norm, (counts.get(norm) ?? 0) + 1)
  }

  const used = new Set<string>()
  const labels: string[] = []
  const labelToKey = new Map<string, string>()

  sections.forEach((sec, idx) => {
    const base = sec.label.trim()
    const isDuplicate = (counts.get(base.toLowerCase()) ?? 0) > 1
    let candidate = isDuplicate && sec.hint?.trim() ? `${base} (${sec.hint.trim()})` : base
    if (used.has(candidate.toLowerCase())) {
      candidate = `${base} #${idx + 1}`
    }
    used.add(candidate.toLowerCase())
    labels.push(candidate)
    labelToKey.set(candidate, sec.key)
  })

  return { labels, labelToKey }
}

export async function orderAnamnesisWithZeroShot(
  segments: readonly string[],
  sections: readonly AnamnesisSectionDef[],
  classify: ZeroShotClassifyFn,
): Promise<AnamnesisOrderingResult> {
  if (segments.length === 0 || sections.length === 0) {
    return { engine: 'zero_shot_nli', segments: [], warnings: [] }
  }

  const { labels, labelToKey } = buildUniqueZeroShotLabels(sections)
  const rawResults = await classify([...segments], labels, {
    hypothesisTemplate: ZERO_SHOT_HYPOTHESIS_TEMPLATE,
    multiLabel: false,
  })

  const output: AnamnesisSegment[] = segments.map((text, i) => {
    const res = rawResults[i]
    const topLabel = res?.labels?.[0]
    const topScore = res?.scores?.[0] ?? 0
    const secondScore = res?.scores?.[1] ?? 0
    const key = topLabel ? (labelToKey.get(topLabel) ?? null) : null
    const marginOk = sections.length < 3 || topScore - secondScore >= ZERO_SHOT_MIN_MARGIN

    if (key && topScore >= ZERO_SHOT_MIN_SCORE && marginOk) {
      return {
        id: `seg-${i}`,
        text,
        sectionKey: key,
        confidence: topScore,
        source: 'zero_shot_nli',
      }
    }
    return {
      id: `seg-${i}`,
      text,
      sectionKey: null,
      confidence: Math.max(0, topScore),
      source: 'zero_shot_nli',
    }
  })

  return { engine: 'zero_shot_nli', segments: output, warnings: [] }
}
```

- [ ] **Step 4: Run test to verify pass**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/zeroShotEngine.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinical/anamnesis/zeroShotEngine.ts app/src/domain/clinical/anamnesis/zeroShotEngine.test.ts
git commit -m "feat(anamnesis): add mDeBERTa-v3 zero-shot classifier engine"
```

---

### Task 6: Motor `webLlmEngine.ts` (`Qwen 2.5` WebGPU)

**Files:**
- Create: `app/src/domain/clinical/anamnesis/webLlmEngine.ts`
- Test: `app/src/domain/clinical/anamnesis/webLlmEngine.test.ts`

**Interfaces:**
- Consumes: `AnamnesisSectionDef`, `EncounterType`, `segmentClinicalAnamnesis`.
- Produces:
  - `parseWebLlmAnamnesisJson(rawResponse: string, validKeys: ReadonlySet<string>): { draftBySection: Record<string, string>; unclassified: string[]; warnings: string[] }`
  - `orderAnamnesisWithWebLlm(rawText: string, sections: readonly AnamnesisSectionDef[], encounterType: EncounterType, runPrompt: (prompt: string, maxTokens: number) => Promise<string>): Promise<AnamnesisOrderingResult>`

- [ ] **Step 1: Write failing test**

Create `app/src/domain/clinical/anamnesis/webLlmEngine.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { orderAnamnesisWithWebLlm, parseWebLlmAnamnesisJson } from './webLlmEngine'

const sections = [
  { id: '1', key: 'motivo', label: 'Motivo de consulta' },
  { id: '2', key: 'farmacos', label: 'Fármacos' },
]

describe('webLlmEngine', () => {
  it('parsea JSON con fences markdown y manda claves desconocidas a unclassified', () => {
    const raw = 'Aquí tienes:\n```json\n{"motivo":"Cefalea","inventada":"Dato extra","unclassified":["Otro"]}\n```'
    const parsed = parseWebLlmAnamnesisJson(raw, new Set(['motivo', 'farmacos']))
    expect(parsed.draftBySection).toEqual({ motivo: 'Cefalea' })
    expect(parsed.unclassified).toEqual(['Otro', 'Dato extra'])
    expect(parsed.warnings.length).toBeGreaterThan(0)
  })

  it('si el modelo devuelve respuesta corrupta no pierde datos y avisa', async () => {
    const res = await orderAnamnesisWithWebLlm(
      'Dolor de cabeza desde ayer.',
      sections,
      'acute',
      async () => 'no soy json',
    )
    expect(res.engine).toBe('webllm')
    expect(res.warnings.length).toBeGreaterThan(0)
    expect(res.segments.some((s) => s.sectionKey === null && s.text.includes('Dolor de cabeza'))).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/webLlmEngine.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `webLlmEngine.ts`**

Create `app/src/domain/clinical/anamnesis/webLlmEngine.ts`:
```ts
import type { AnamnesisSectionDef, EncounterType } from '../types'
import { segmentClinicalAnamnesis } from './segmenter'
import type { AnamnesisOrderingResult, AnamnesisSegment } from './types'

export function parseWebLlmAnamnesisJson(
  rawResponse: string,
  validKeys: ReadonlySet<string>,
): {
  draftBySection: Record<string, string>
  unclassified: string[]
  warnings: string[]
} {
  const warnings: string[] = []
  const draftBySection: Record<string, string> = {}
  const unclassified: string[] = []

  const fenced = rawResponse.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : rawResponse.trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) {
    return {
      draftBySection,
      unclassified,
      warnings: ['La IA local no devolvió un JSON válido; se conservó el relato en "Sin clasificar".'],
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1))
  } catch {
    return {
      draftBySection,
      unclassified,
      warnings: ['No se pudo leer la respuesta JSON de la IA local; se conservó el relato en "Sin clasificar".'],
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      draftBySection,
      unclassified,
      warnings: ['Formato inesperado de respuesta de la IA local; se conservó el relato en "Sin clasificar".'],
    }
  }

  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (key === 'unclassified') {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string' && item.trim()) unclassified.push(item.trim())
        }
      } else if (typeof value === 'string' && value.trim()) {
        unclassified.push(value.trim())
      }
      continue
    }

    const strVal =
      typeof value === 'string'
        ? value.trim()
        : Array.isArray(value)
          ? value.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).join('\n')
          : ''
    if (!strVal) continue

    if (validKeys.has(key)) {
      draftBySection[key] = strVal
    } else {
      unclassified.push(strVal)
      warnings.push(`La IA local devolvió la clave desconocida "${key}"; su texto pasó a "Sin clasificar".`)
    }
  }

  return { draftBySection, unclassified, warnings }
}

function buildWebLlmPrompt(
  rawText: string,
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
): string {
  const keysList = sections
    .map((s) => `- "${s.key}": ${s.label}${s.hint ? ` (${s.hint})` : ''}`)
    .join('\n')

  return [
    `Eres un asistente médico local. Ordena el siguiente relato clínico (tipo: ${encounterType}) en las secciones exactas de la plantilla.`,
    'REGLAS ESTRICTAS:',
    '1. PROHIBIDO inventar síntomas, dosis, fechas, valores o antecedentes que no estén escritos en el relato.',
    '2. Si una frase mezcla temas distintos, puedes separarla en las secciones correspondientes sin alterar los hechos.',
    '3. Devuelve ÚNICAMENTE un objeto JSON válido con las claves exactas indicadas abajo más "unclassified" (array de strings).',
    'Claves permitidas:',
    keysList,
    '- "unclassified": array de frases que no encajan claramente.',
    '',
    'Relato original:',
    rawText,
  ].join('\n')
}

export async function orderAnamnesisWithWebLlm(
  rawText: string,
  sections: readonly AnamnesisSectionDef[],
  encounterType: EncounterType,
  runPrompt: (prompt: string, maxTokens: number) => Promise<string>,
): Promise<AnamnesisOrderingResult> {
  const validKeys = new Set(sections.map((s) => s.key))
  const maxTokens = Math.min(1200, Math.max(400, sections.length * 140))
  const prompt = buildWebLlmPrompt(rawText, sections, encounterType)
  const rawResponse = await runPrompt(prompt, maxTokens)
  const parsed = parseWebLlmAnamnesisJson(rawResponse, validKeys)

  const hasAnyContent =
    Object.keys(parsed.draftBySection).length > 0 || parsed.unclassified.length > 0

  if (!hasAnyContent) {
    const fallback = segmentClinicalAnamnesis(rawText)
    const segments: AnamnesisSegment[] = fallback.segments.map((text, i) => ({
      id: `seg-${i}`,
      text,
      sectionKey: null,
      confidence: 0,
      source: 'webllm',
    }))
    return {
      engine: 'webllm',
      segments,
      draftBySection: {},
      warnings: [...parsed.warnings, ...fallback.warnings],
    }
  }

  const segments: AnamnesisSegment[] = parsed.unclassified.map((text, i) => ({
    id: `uncls-${i}`,
    text,
    sectionKey: null,
    confidence: 0,
    source: 'webllm',
  }))

  return {
    engine: 'webllm',
    segments,
    draftBySection: parsed.draftBySection,
    warnings: parsed.warnings,
  }
}
```

- [ ] **Step 4: Run test to verify pass**

Run in `app/`: `npx vitest run src/domain/clinical/anamnesis/webLlmEngine.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinical/anamnesis/webLlmEngine.ts app/src/domain/clinical/anamnesis/webLlmEngine.test.ts
git commit -m "feat(anamnesis): add WebLLM strict-JSON ordering engine"
```

---

### Task 7: `AnamnesisOrderModal.tsx` e integración en `ClinicalEncounterView.tsx`

**Files:**
- Create: `app/src/components/clinical/AnamnesisOrderModal.tsx`
- Modify: `app/src/components/clinical/ClinicalEncounterView.tsx`
- Test: `app/src/components/clinical/AnamnesisOrderModal.test.ts`

**Interfaces:**
- Consumes: `BaseModal`, `PILL_BTN_PRIMARY`, `PILL_BTN_SECONDARY`, `CLINICAL_FIELD_CLASS`; los 4 motores (`rules`, `e5_small`, `zero_shot_nli`, `webllm`), `segmentClinicalAnamnesis`, `applyAnamnesisProposal`, `createWorkerClinicalMlBackend`, `disposeClinicalMlWorker`, `hasEmbeddingModelCached`, `hasZeroShotModelCached`, `checkWebGPUSupport`, `isLocalModelCached`, `getOrInitLocalEngine`, `DEFAULT_LOCAL_MODEL`, `getAiConfig`.
- Produces:
  - `AnamnesisOrderModal({ isOpen, rawText, sections, encounterType, currentData, onApply, onClose })`
  - Botón `data-testid="encounter-order-anamnesis-btn"` en `ClinicalEncounterView.tsx`.

- [ ] **Step 1: Write failing test in `AnamnesisOrderModal.test.ts`**

Create `app/src/components/clinical/AnamnesisOrderModal.test.ts`:
```ts
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SYSTEM_CLINICAL_TEMPLATES } from '../../domain/clinical/presets'
import { AnamnesisOrderModal } from './AnamnesisOrderModal'

describe('AnamnesisOrderModal', () => {
  it('renderiza los 4 motores locales y el aviso de privacidad 100% local', () => {
    const html = renderToStaticMarkup(
      createElement(AnamnesisOrderModal, {
        isOpen: true,
        rawText: 'Consulta por tos.',
        sections: SYSTEM_CLINICAL_TEMPLATES[0].anamnesis_sections,
        encounterType: 'acute',
        currentData: {},
        onApply: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('100% local')
    expect(html).toContain('data-testid="anamnesis-engine-rules"')
    expect(html).toContain('data-testid="anamnesis-engine-e5_small"')
    expect(html).toContain('data-testid="anamnesis-engine-zero_shot_nli"')
    expect(html).toContain('data-testid="anamnesis-engine-webllm"')
    expect(html).toContain('data-testid="anamnesis-analyze-btn"')
  })
})
```

- [ ] **Step 2: Run test to verify failure**

Run in `app/`: `npx vitest run src/components/clinical/AnamnesisOrderModal.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `AnamnesisOrderModal.tsx` and wire it in `ClinicalEncounterView.tsx`**

Implement `app/src/components/clinical/AnamnesisOrderModal.tsx`:
- Checks on open (`useEffect([isOpen])`): `hasEmbeddingModelCached()`, `hasZeroShotModelCached()`, `checkWebGPUSupport()`, `getAiConfig()` + `isLocalModelCached(localModelId)`. Defaults engine to `'e5_small'` if cached, else `'rules'`.
- Tracks `activeRunIdRef` to discard late callbacks after Cancel/Close.
- On `Analizar relato`:
  - `rules`: `segmentClinicalAnamnesis(rawText, { enforceLimits: false })` → `orderAnamnesisWithRules(...)`.
  - `e5_small`: `segmentClinicalAnamnesis(rawText)` → `createWorkerClinicalMlBackend({ onProgress })` → `orderAnamnesisWithE5Small(...)`.
  - `zero_shot_nli`: `segmentClinicalAnamnesis(rawText)` → `createWorkerClinicalMlBackend({ onProgress })` → `orderAnamnesisWithZeroShot(...)`.
  - `webllm`: `checkWebGPUSupport()` → `getOrInitLocalEngine(localModelId, onProgress)` → `orderAnamnesisWithWebLlm(...)` using `engine.chat.completions.create({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.1, max_tokens: maxTokens })`.
- On error: shows Spanish error message + **`Usar Reglas rápidas ahora`** button (one-click fallback without closing modal).
- On Cancel (while running): increments `activeRunIdRef.current`, calls `void disposeClinicalMlWorker()` for ONNX engines, resets `running = false` and `progress = null`.
- Preview state:
  - Per-section `modes: Record<string, AnamnesisApplyMode>` initialized when result arrives: `'skip'` if proposed text for that section is empty, `'add'` if `currentData[sec.key]?.trim()` is non-empty, else `'replace'`.
  - For extractive engines: renders each assigned `AnamnesisSegment` with `%` de confianza (for `e5_small`/`zero_shot_nli`) and a `<select aria-label="Mover fragmento">` to reassign between any section or `""` (*"Sin clasificar"*). Moving updates `modes[targetKey]` away from `'skip'` to `'add'`/`'replace'` if it was empty before!
  - Wrap the *"Sin clasificar"* block in `data-testid="anamnesis-unclassified-section"`.
  - For `webllm`: renders an editable `<textarea>` per section backed by `webLlmDrafts`, and moving a fragment from *"Sin clasificar"* appends it (`\n`-separated) into `webLlmDrafts[targetKey]` and removes it from `segments`.
- **`Aplicar a la anamnesis`** (`data-testid="anamnesis-apply-btn"`): builds `AnamnesisSectionProposal[]` and calls `onApply(proposals)` + `onClose()`.
- Renders `Close` safely (blocks closing only? No — closing cancels running ONNX worker cleanly!). Zero `dangerouslySetInnerHTML`.

In `app/src/components/clinical/ClinicalEncounterView.tsx`:
- Add `const [isOrderModalOpen, setIsOrderModalOpen] = useState(false)`.
- Replace the header row inside the `Notas rápidas / relato desordenado` box (`lines 343-346`) with a flex-between row containing label *"Notas rápidas / relato desordenado (100% local en tu navegador)"* and button `<button type="button" data-testid="encounter-order-anamnesis-btn" disabled={!draft.anamnesis_raw_text.trim()} onClick={() => setIsOrderModalOpen(true)} ...>Ordenar anamnesis</button>`.
- Mount `<AnamnesisOrderModal isOpen={isOrderModalOpen} rawText={draft.anamnesis_raw_text} sections={draft.sections_snapshot.anamnesis_sections} encounterType={draft.encounter_type} currentData={draft.anamnesis_sections_data} onApply={(proposals) => { updateDraft((prev) => ({ ...prev, anamnesis_sections_data: applyAnamnesisProposal(prev.anamnesis_sections_data, prev.sections_snapshot.anamnesis_sections, proposals) })); onNotify?.('Anamnesis ordenada aplicada. El relato original se conserva intacto.') }} onClose={() => setIsOrderModalOpen(false)} />`.

- [ ] **Step 4: Run tests and checks**

Run in `app/`:
```bash
npx vitest run src/components/clinical/AnamnesisOrderModal.test.ts src/components/clinical/ClinicalWorkstation.test.ts
npx tsc -b --noEmit
npm run lint
```
Expected: PASS, 0 errors.

- [ ] **Step 5: Commit**

```bash
git add app/src/components/clinical/AnamnesisOrderModal.tsx app/src/components/clinical/AnamnesisOrderModal.test.ts app/src/components/clinical/ClinicalEncounterView.tsx
git commit -m "feat(clinical): add local AnamnesisOrderModal and integrate in ClinicalEncounterView"
```

---

### Task 8: E2E Playwright (`anamnesis-order.spec.ts`) y verificación completa

**Files:**
- Create: `app/e2e/anamnesis-order.spec.ts`

- [ ] **Step 1: Write Playwright E2E spec**

Create `app/e2e/anamnesis-order.spec.ts`:
```ts
import { expect, test, type Page } from '@playwright/test'

async function onboardToAcuteEncounter(page: Page): Promise<void> {
  await page.goto('/')
  await page.evaluate(async () => {
    localStorage.clear()
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('cuaderno-medico')
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  })
  await page.reload()

  const loginScreen = page.getByTestId('login-screen')
  const needsOnboarding = await loginScreen
    .waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false)
  if (needsOnboarding) {
    await page.getByTestId('setup-pin-input').fill('1234')
    await page.getByTestId('setup-pin-confirm-input').fill('1234')
    await page.getByTestId('setup-pin-submit-btn').click()
  }

  await expect(page.getByTestId('mode-switch-work')).toBeVisible({ timeout: 15000 })
  await page.getByTestId('mode-switch-work').click()
  await page.getByTestId('tpl-use-sys-clin-tpl-acute').click()
  await expect(page.getByTestId('encounter-raw-anamnesis')).toBeVisible()
}

test('ordena relato desordenado con Reglas rápidas, mueve Sin clasificar y persiste tras recargar', async ({
  page,
}) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await onboardToAcuteEncounter(page)

  const rawText = [
    'Alérgica a penicilina y toma losartán 50 mg.',
    'Consulta por dolor abdominal.',
    'Comenzó hace 2 días y empeora al comer.',
    'Vino acompañada de su vecina.',
  ].join('\n')

  await page.getByTestId('encounter-alias-input').fill('Anamnesis E2E')
  await page.getByTestId('encounter-raw-anamnesis').fill(rawText)
  await page.getByTestId('encounter-order-anamnesis-btn').click()

  const modal = page.getByRole('dialog')
  await expect(modal).toBeVisible()
  await modal.getByTestId('anamnesis-engine-rules').click()
  await modal.getByTestId('anamnesis-analyze-btn').click()

  await expect(modal.getByTestId('anamnesis-unclassified-section')).toContainText(
    'Vino acompañada de su vecina.',
  )

  // Mover fragmento sin clasificar a contexto_exposiciones
  await modal
    .getByTestId('anamnesis-unclassified-section')
    .locator('select')
    .selectOption('contexto_exposiciones')

  await modal.getByTestId('anamnesis-apply-btn').click()
  await expect(modal).toBeHidden()

  // Verificar campos y conservación íntegra de anamnesis_raw_text
  await expect(page.getByTestId('encounter-anam-motivo_consulta')).toHaveValue(
    'Consulta por dolor abdominal.',
  )
  await expect(page.getByTestId('encounter-anam-farmacos_alergias')).toHaveValue(
    'Alérgica a penicilina y toma losartán 50 mg.',
  )
  await expect(page.getByTestId('encounter-anam-contexto_exposiciones')).toHaveValue(
    'Vino acompañada de su vecina.',
  )
  await expect(page.getByTestId('encounter-raw-anamnesis')).toHaveValue(rawText)
  await expect(page.getByTestId('encounter-save-status')).toHaveText('Guardado', { timeout: 5000 })

  await page.reload()
  await expect(page.getByText('Anamnesis E2E')).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: 'Continuar' }).click()
  await expect(page.getByTestId('encounter-anam-motivo_consulta')).toHaveValue(
    'Consulta por dolor abdominal.',
  )
  await expect(page.getByTestId('encounter-raw-anamnesis')).toHaveValue(rawText)
  expect(consoleErrors).toEqual([])
})
```

- [ ] **Step 2: Run full verification**

Run in `app/`:
```bash
npx tsc -b --noEmit
npm run lint
npm test
npm run build
npx playwright test e2e/anamnesis-order.spec.ts e2e/clinical-workstation.spec.ts
```
Expected: ALL pass, 0 errors.

- [ ] **Step 3: Commit**

```bash
git add app/e2e/anamnesis-order.spec.ts
git commit -m "test(e2e): verify local anamnesis ordering, unclassified move, and persistence"
```

---

## Self-Review Checklist (Completado)
- **Cobertura del spec:** Contrato único (Task 1), `segmenter` (Task 1), `applyProposal` (Task 1), `rulesEngine` (Task 2), `e5SmallEngine` (Task 3), Worker/Client `zero_shot` + `AiSettingsModal` (Task 4), `zeroShotEngine` (Task 5), `webLlmEngine` (Task 6), `AnamnesisOrderModal` + `ClinicalEncounterView` (Task 7), E2E + suite completa (Task 8).
- **Sin placeholders:** código y tests completos en todas las tareas (Task 7 detalla contratos exactos de UI y test completo; el implementador construye JSX reutilizando `BaseModal`/`PILL_BTN_*`).
- **Consistencia de tipos:** `AnamnesisEngineId`, `AnamnesisOrderingResult`, `AnamnesisSegment`, `AnamnesisSectionProposal`, `ZERO_SHOT_MODEL_ID`, `ZeroShotResult` coinciden en todas las tareas.
