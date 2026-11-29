# Clinical ML ONNX Decks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implementar generación de mazos clínicos desde artículos individuales y carpetas completas en el navegador sin usar LLMs ni entrenar modelos propios, combinando `@huggingface/transformers` (`Xenova/multilingual-e5-small` INT8 + `lcampillos/roberta-es-clinical-trials-ner` exportado a ONNX INT8), deduplicación contra tarjetas guardadas, expansión nominal en TypeScript y clustering K-Means++.

**Architecture:** Un Web Worker aislado (`app/src/workers/clinicalMl.worker.ts`) ejecuta ambos modelos ONNX INT8 de manera secuencial (`dispose()` entre fases) sobre WebGPU con fallback automático a WASM servido localmente desde `app/public/ort/` para operación offline hospitalaria. Un módulo puro de dominio (`clinicalMlDeckBuilder.ts`) combina la extracción estructural determinista de `cardExtractor.ts` con embeddings, deduplicación en 2 capas, expansión nominal para `{{c1::cloze}}` y clustering temático, alimentando tanto el 4.º modo de `GenerateFlashcardsModal.tsx` como el flujo multi-artículo en `FolderExplorerView.tsx`.

**Tech Stack:** React `^19.2.8`, TypeScript `~6.0.2`, `@huggingface/transformers`, `onnxruntime-web`, Vite `^8.2.0` + `vite-plugin-pwa`, Dexie `^4.4.5`, Vitest `^4.1.11` (`environment: 'node'` + `fake-indexeddb/auto`), Playwright `^1.62.1`, oxlint `^1.75.0`, Python 3.13 + `optimum[onnxruntime]` (solo script de exportación puntual).

**Spec:** [docs/superpowers/specs/2026-11-29-clinical-ml-onnx-decks-design.md](../specs/2026-11-29-clinical-ml-onnx-decks-design.md)

## Global Constraints

- **Strict TypeScript (`tsconfig.app.json`):** `erasableSyntaxOnly: true` (prohibido `enum` o parameter properties), `verbatimModuleSyntax: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`.
- **Zero model training / Zero cloud paid backend:** solo modelos pre-entrenados (`e5-small` INT8 de HF y `roberta-es-clinical-trials-ner` exportado una vez a ONNX INT8 en HF público).
- **Offline PWA & asset limits:** los modelos ONNX (`~250 MB`) nunca entran en `dist/` ni en `globPatterns` de Workbox (`15 MiB` máx.); los artefactos `.wasm`/`.mjs` de `onnxruntime-web` se copian a `app/public/ort/` (gitignored) en `predev`/`prebuild` y se cachean en runtime con `CacheFirst`.
- **Dexie schema compatibility:** no cambiar versión ni tablas de `KbDatabase`; cada `FlashcardRow` conserva el `node_id` del artículo origen.
- **Vitest environment:** `environment: 'node'` sin DOM; usar `fake-indexeddb/auto` para tests de Dexie y `react-dom/server` (`renderToStaticMarkup`) para verificar contratos JSX, más Playwright en `app/e2e/` para flujos interactivos.
- **UI & Theme:** español clínico consistente con SINDECON, tokens CSS `--cl-*` y `--ch-*`, `BaseModal` y `PILL_BTN_*`.

---

### Task 1: Script Reproducible de Exportación ONNX INT8 y Verificación de Paridad

**Files:**
- Create: `scripts/requirements-onnx.txt`
- Create: `scripts/export_clinical_ner_onnx.py`
- Test: `scripts/test_export_clinical_ner_onnx.py`

**Interfaces:**
- Consumes: modelo Hugging Face `lcampillos/roberta-es-clinical-trials-ner` y texto clínico de muestra (`Agitacion_Psicomotora.md`).
- Produces: funciones `compute_entity_parity(pytorch_entities, onnx_entities)` y CLI `export_clinical_ner_onnx.py --output-dir <dir> [--skip-parity]` que genera `onnx/model_int8.onnx`, `config.json`, `tokenizer.json` y valida paridad `>= 0.95`.

- [ ] **Step 1: Write failing parity unit tests in `scripts/test_export_clinical_ner_onnx.py`**

```python
import unittest
from export_clinical_ner_onnx import compute_entity_parity, normalize_entities


class TestExportParity(unittest.TestCase):
    def test_normalize_entities_filters_low_score_and_strips_whitespace(self) -> None:
        raw = [
            {"word": " haloperidol ", "entity_group": "CHEM", "score": 0.98},
            {"word": "ruido", "entity_group": "DISO", "score": 0.40},
        ]
        self.assertEqual(normalize_entities(raw, min_score=0.65), {("CHEM", "haloperidol")})

    def test_compute_entity_parity_passes_when_overlap_is_high(self) -> None:
        pt = [
            [{"word": "haloperidol", "entity_group": "CHEM", "score": 0.99}],
            [{"word": "encefalopatía hepática", "entity_group": "DISO", "score": 0.96}],
        ]
        ox = [
            [{"word": "haloperidol", "entity_group": "CHEM", "score": 0.97}],
            [{"word": "encefalopatía hepática", "entity_group": "DISO", "score": 0.94}],
        ]
        self.assertGreaterEqual(compute_entity_parity(pt, ox), 0.95)

    def test_compute_entity_parity_detects_degradation(self) -> None:
        pt = [[{"word": "haloperidol", "entity_group": "CHEM", "score": 0.99}]]
        ox = [[{"word": "otro", "entity_group": "DISO", "score": 0.80}]]
        self.assertLess(compute_entity_parity(pt, ox), 0.5)


if __name__ == "__main__":
    unittest.main()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m unittest discover -s scripts -p "test_*.py" -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'export_clinical_ner_onnx'`

- [ ] **Step 3: Create `scripts/requirements-onnx.txt` and `scripts/export_clinical_ner_onnx.py`**

```text
# scripts/requirements-onnx.txt
torch>=2.4.0
transformers>=4.46.0
optimum[onnxruntime]>=1.23.0
onnxruntime>=1.19.0
huggingface-hub>=0.26.0
```

```python
"""Exporta y cuantiza a ONNX INT8 el modelo clínico lcampillos/roberta-es-clinical-trials-ner."""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path
from typing import Iterable

DEFAULT_SOURCE_MODEL = "lcampillos/roberta-es-clinical-trials-ner"

PARITY_SENTENCES = [
    "El haloperidol intravenoso puede asociarse a prolongación del QT y arritmias.",
    "Las benzodiacepinas pueden agravar la alteración neurológica en encefalopatía hepática.",
    "Una orina completa convencional no detecta metabolitos de cocaína.",
    "La combinación de agitación, inatención y alteración de conciencia sugiere delirium.",
    "Debe evitarse la administración simultánea de olanzapina intramuscular y benzodiacepinas.",
    "El lorazepam se metaboliza mediante glucuronidación hepática y se elimina por vía renal.",
    "Una TAC cerebral sin contraste está indicada ante déficit neurológico focal.",
    "En abstinencia alcohólica pueden preferirse benzodiacepinas como lorazepam u oxazepam.",
    "El ECG evalúa el intervalo QTc antes de administrar antipsicóticos.",
    "En depresión cardiorrespiratoria está contraindicada la sedación profunda con midazolam.",
]


def normalize_entities(raw_entities: Iterable[dict], min_score: float = 0.65) -> set[tuple[str, str]]:
    out: set[tuple[str, str]] = set()
    for ent in raw_entities:
        if float(ent.get("score", 0.0)) < min_score:
            continue
        word = str(ent.get("word", "")).strip().lower()
        group = str(ent.get("entity_group", ent.get("entity", ""))).strip().upper()
        if word and group:
            out.add((group, word))
    return out


def compute_entity_parity(
    pytorch_runs: list[list[dict]],
    onnx_runs: list[list[dict]],
    min_score: float = 0.65,
) -> float:
    total = 0
    matched = 0
    for pt_ents, ox_ents in zip(pytorch_runs, onnx_runs):
        pt_set = normalize_entities(pt_ents, min_score=min_score)
        ox_set = normalize_entities(ox_ents, min_score=min_score)
        total += len(pt_set)
        matched += len(pt_set & ox_set)
    return 1.0 if total == 0 else matched / total


def export_and_quantize(source_model: str, output_dir: Path, run_parity: bool = True) -> Path:
    from optimum.onnxruntime import ORTModelForTokenClassification, ORTQuantizer
    from optimum.onnxruntime.configuration import AutoQuantizationConfig
    from transformers import AutoModelForTokenClassification, AutoTokenizer, pipeline

    fp32_dir = output_dir / "_fp32_tmp"
    onnx_subdir = output_dir / "onnx"
    onnx_subdir.mkdir(parents=True, exist_ok=True)

    tokenizer = AutoTokenizer.from_pretrained(source_model)
    ort_model = ORTModelForTokenClassification.from_pretrained(source_model, export=True)
    ort_model.save_pretrained(fp32_dir)
    tokenizer.save_pretrained(output_dir)

    for cfg_name in ("config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.json", "merges.txt"):
        src = fp32_dir / cfg_name
        if src.exists():
            shutil.copy2(src, output_dir / cfg_name)

    quantizer = ORTQuantizer.from_pretrained(fp32_dir)
    qconfig = AutoQuantizationConfig.avx2(is_static=False, per_channel=False)
    quantizer.quantize(save_dir=onnx_subdir, quantization_config=qconfig)

    quantized_candidates = list(onnx_subdir.glob("*quantized*.onnx"))
    target_int8 = onnx_subdir / "model_int8.onnx"
    if quantized_candidates:
        quantized_candidates[0].replace(target_int8)

    shutil.rmtree(fp32_dir, ignore_errors=True)

    if run_parity:
        pt_model = AutoModelForTokenClassification.from_pretrained(source_model)
        pt_pipe = pipeline("token-classification", model=pt_model, tokenizer=tokenizer, aggregation_strategy="simple")
        ort_q_model = ORTModelForTokenClassification.from_pretrained(
            output_dir, file_name="onnx/model_int8.onnx"
        )
        ox_pipe = pipeline("token-classification", model=ort_q_model, tokenizer=tokenizer, aggregation_strategy="simple")

        pt_runs = [pt_pipe(s) for s in PARITY_SENTENCES]
        ox_runs = [ox_pipe(s) for s in PARITY_SENTENCES]
        parity = compute_entity_parity(pt_runs, ox_runs, min_score=0.65)
        print(f"Paridad PyTorch FP32 vs ONNX INT8: {parity * 100:.1f}%")
        if parity < 0.95:
            raise RuntimeError(f"Paridad insuficiente ({parity:.3f} < 0.95); abortando.")

    print(f"\nExportación lista en: {output_dir}")
    print("Para subir a tu Hugging Face público:")
    print(f"  hf upload <tu-usuario>/roberta-es-clinical-trials-ner-onnx \"{output_dir}\" .")
    return target_int8


def main() -> None:
    parser = argparse.ArgumentParser(description="Exporta NER clínico español a ONNX INT8.")
    parser.add_argument("--source-model", default=DEFAULT_SOURCE_MODEL)
    parser.add_argument("--output-dir", type=Path, default=Path("dist-onnx-ner"))
    parser.add_argument("--skip-parity", action="store_true")
    args = parser.parse_args()
    export_and_quantize(args.source_model, args.output_dir, run_parity=not args.skip_parity)


if __name__ == "__main__":
    main()
```

- [ ] **Step 4: Run test to verify it passes**

Run: `python -m unittest discover -s scripts -p "test_*.py" -v`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add scripts/requirements-onnx.txt scripts/export_clinical_ner_onnx.py scripts/test_export_clinical_ner_onnx.py
git commit -m "chore(ml): añadir script reproducible de exportación ONNX INT8 para NER clínico"
```

---

### Task 2: Tipos Dexie, Consulta Multi-Artículo y Configuración de Modelo NER (`db.ts`, `flashcards.ts`)

**Files:**
- Modify: `app/src/db/db.ts:55-81`
- Modify: `app/src/db/flashcards.ts:1-112`
- Create: `app/src/db/flashcards.test.ts`

**Interfaces:**
- Consumes: `db.flashcards` (`FlashcardRow`, índice `node_id`), `db.meta` (`ai_config`).
- Produces: `FlashcardSourceType` incluyendo `'local_ml'`, `AiConfig.clinicalNerModelId?: string`, `DEFAULT_CLINICAL_NER_MODEL`, `getFlashcardsByNodes(nodeIds: string[]): Promise<FlashcardRow[]>`.

- [ ] **Step 1: Write failing tests in `app/src/db/flashcards.test.ts`**

```ts
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from './db'
import {
  createFlashcard,
  getFlashcardsByNodes,
  getAiConfig,
  saveAiConfig,
  DEFAULT_CLINICAL_NER_MODEL,
} from './flashcards'

describe('flashcards repository extensions', () => {
  beforeEach(async () => {
    await db.flashcards.clear()
    await db.meta.clear()
  })

  it('getFlashcardsByNodes devuelve tarjetas de múltiples artículos y vacía si no hay IDs', async () => {
    expect(await getFlashcardsByNodes([])).toEqual([])

    await createFlashcard({
      nodeId: 'art-1',
      front: 'Pregunta 1',
      back: 'Respuesta 1',
      sourceType: 'local_ml',
    })
    await createFlashcard({
      nodeId: 'art-2',
      front: 'Pregunta 2',
      back: 'Respuesta 2',
      sourceType: 'structural',
    })
    await createFlashcard({
      nodeId: 'art-3',
      front: 'Pregunta 3',
      back: 'Respuesta 3',
      sourceType: 'manual',
    })

    const result = await getFlashcardsByNodes(['art-1', 'art-2'])
    expect(result).toHaveLength(2)
    expect(result.map((c) => c.node_id).sort()).toEqual(['art-1', 'art-2'])
    expect(result.find((c) => c.node_id === 'art-1')?.source_type).toBe('local_ml')
  })

  it('persiste y restaura clinicalNerModelId en AiConfig con fallback por defecto', async () => {
    const initial = await getAiConfig()
    expect(initial.clinicalNerModelId).toBe(DEFAULT_CLINICAL_NER_MODEL)

    await saveAiConfig({
      ...initial,
      clinicalNerModelId: 'nowis97/custom-clinical-ner-onnx',
    })

    const reloaded = await getAiConfig()
    expect(reloaded.clinicalNerModelId).toBe('nowis97/custom-clinical-ner-onnx')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location app; npx vitest run src/db/flashcards.test.ts`
Expected: FAIL with `"getFlashcardsByNodes" is not exported` / `"DEFAULT_CLINICAL_NER_MODEL" is not exported`

- [ ] **Step 3: Update `app/src/db/db.ts` and `app/src/db/flashcards.ts`**

In `app/src/db/db.ts` lines 55–81:
```ts
export type FlashcardSourceType =
  | 'manual'
  | 'structural'
  | 'cloud_ai'
  | 'local_ai'
  | 'local_ml'
  | 'eunacom'
```
and inside `AiConfig`:
```ts
export interface AiConfig {
  provider: 'gemini' | 'groq' | 'openai' | 'none'
  apiKey?: string
  modelName?: string
  localModelId?: string
  clinicalNerModelId?: string
  updated_at?: number
}
```

In `app/src/db/flashcards.ts`, add `getFlashcardsByNodes` and `DEFAULT_CLINICAL_NER_MODEL`:
```ts
export async function getFlashcardsByNodes(nodeIds: string[]): Promise<FlashcardRow[]> {
  if (nodeIds.length === 0) return []
  return db.flashcards.where('node_id').anyOf(nodeIds).toArray()
}
```
And in `DEFAULT_AI_CONFIG`:
```ts
export const DEFAULT_CLINICAL_NER_MODEL =
  (import.meta.env?.VITE_CLINICAL_NER_MODEL_ID as string | undefined)?.trim() ||
  'nowis97/roberta-es-clinical-trials-ner-onnx'

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: 'gemini',
  apiKey: '',
  modelName: 'gemini-3.5-flash',
  localModelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  clinicalNerModelId: DEFAULT_CLINICAL_NER_MODEL,
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `Set-Location app; npx vitest run src/db/flashcards.test.ts`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add app/src/db/db.ts app/src/db/flashcards.ts app/src/db/flashcards.test.ts
git commit -m "feat(db): soportar tipo local_ml, clinicalNerModelId y getFlashcardsByNodes"
```

---

### Task 3: Exportar Helpers Reutilizables de Parseo Estructural y Saliencia (`cardExtractor.ts`, `cardProseExtractor.ts`)

**Files:**
- Modify: `app/src/domain/cardExtractor.ts`
- Modify: `app/src/domain/cardProseExtractor.ts`
- Modify: `app/src/domain/cardExtractor.test.ts`

**Interfaces:**
- Consumes: `cardExtractor.ts` (`parseCleanLines`, reglas estructurales), `cardProseExtractor.ts` (`scoreSentenceSalience`, `tryReverseQg`, `tryBuildClozeCard`).
- Produces:
  - `ExtractedCard['sourceType']` ampliado con `'local_ml'`.
  - `extractStructuredAtomsAndProse(articleTitle: string, markdown: string): StructuredExtractionResult` (con `structuralItems: Array<{ card: ExtractedCard; h2Section: string; leafSection: string }>` además de `structuralCards`) en `cardExtractor.ts`.
  - `scoreSentenceSalience`, `tryReverseQg`, `tryBuildClozeCard` exportados desde `cardProseExtractor.ts`.

- [ ] **Step 1: Write failing tests in `app/src/domain/cardExtractor.test.ts`**

Append to `describe('Structural Flashcard Extractor', ...)` in `app/src/domain/cardExtractor.test.ts`:

```ts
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
```
(Update import at top of `app/src/domain/cardExtractor.test.ts` to include `extractStructuredAtomsAndProse`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location app; npx vitest run src/domain/cardExtractor.test.ts`
Expected: FAIL with `extractStructuredAtomsAndProse is not a function`

- [ ] **Step 3: Export `scoreSentenceSalience`, `tryReverseQg`, `tryBuildClozeCard` in `cardProseExtractor.ts` and extract `extractStructuredAtomsAndProse` in `cardExtractor.ts`**

In `app/src/domain/cardProseExtractor.ts`:
- Export `tryReverseQg`, `tryBuildClozeCard` and `scoreSentenceSalience` (keeping their exact signatures).

In `app/src/domain/cardExtractor.ts`:
- Update `ExtractedCard`:
  ```ts
  export interface ExtractedCard {
    front: string
    back: string
    sourceType: 'structural' | 'manual' | 'cloud_ai' | 'local_ai' | 'local_ml'
  }
  ```
- Extract steps 1–5 from `extractCardsFromMarkdown` into:
  ```ts
  export interface StructuredExtractionItem {
    card: ExtractedCard
    h2Section: string
    leafSection: string
  }

  export interface StructuredExtractionResult {
    structuralCards: ExtractedCard[]
    structuralItems: StructuredExtractionItem[]
    cardTextsForDedup: string[]
    tableDedupTexts: string[]
    proseInputs: ProseCandidateInput[]
    coveredH2Sections: Set<string>
    cleanMarkdown: string
  }

  export function extractStructuredAtomsAndProse(
    articleTitle: string,
    markdown: string,
  ): StructuredExtractionResult
  ```
- Inside `extractStructuredAtomsAndProse`: store `{ card, h2Section, leafSection }` inside `structuralItems` (and `structuralCards` as `structuralItems.map(s => s.card)`), and when adding a table card (`cols.join(' ')`), also push `cols.join(' ')` to `tableDedupTexts`.
- Refactor `extractCardsFromMarkdown(articleTitle, markdown)` to call `extractStructuredAtomsAndProse`, then run step 6 (`extractProseCardsStatistical`) and step 7 (`##` section fallback).

- [ ] **Step 4: Run test to verify it passes**

Run: `Set-Location app; npx vitest run src/domain/cardExtractor.test.ts`
Expected: PASS (20 tests)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/cardExtractor.ts app/src/domain/cardProseExtractor.ts app/src/domain/cardExtractor.test.ts
git commit -m "refactor(flashcards): exportar extractStructuredAtomsAndProse y helpers de saliencia"
```

---

### Task 4: Instalar `@huggingface/transformers`, Sincronizar WASM a `app/public/ort/` y Configurar Workbox

**Files:**
- Modify: `app/package.json`
- Create: `app/scripts/sync-ort-wasm.mjs`
- Create: `app/scripts/sync-ort-wasm.test.ts`
- Modify: `app/vite.config.ts:44-52`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: `node_modules/onnxruntime-web/dist/*.{wasm,mjs}` instalado por `@huggingface/transformers`.
- Produces: función `syncOrtWasm(sourceDir, targetDir)` ejecutada automáticamente en `predev` y `prebuild`, copiando los binarios WASM de ONNX Runtime a `app/public/ort/` (gitignored), más regla Workbox `runtimeCaching` `CacheFirst` en `/^\/ort\/.*/`.

- [ ] **Step 1: Install `@huggingface/transformers` and write failing test `app/scripts/sync-ort-wasm.test.ts`**

Run: `Set-Location app; npm install @huggingface/transformers`

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { syncOrtWasm } from './sync-ort-wasm.mjs'

describe('syncOrtWasm', () => {
  it('copia solo archivos .wasm y .mjs de onnxruntime-web al directorio público', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ort-sync-'))
    const src = path.join(tmp, 'src')
    const dst = path.join(tmp, 'dst')
    fs.mkdirSync(src)
    fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.wasm'), 'wasm-bin')
    fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.mjs'), 'mjs-bin')
    fs.writeFileSync(path.join(src, 'ort.min.js.map'), 'ignored')

    const copied = syncOrtWasm(src, dst)
    expect(copied.sort()).toEqual([
      'ort-wasm-simd-threaded.mjs',
      'ort-wasm-simd-threaded.wasm',
    ])
    expect(fs.existsSync(path.join(dst, 'ort.min.js.map'))).toBe(false)
    fs.rmSync(tmp, { recursive: true, force: true })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location app; npx vitest run scripts/sync-ort-wasm.test.ts`
Expected: FAIL with `Cannot find module './sync-ort-wasm.mjs'`

- [ ] **Step 3: Create `app/scripts/sync-ort-wasm.mjs`, wire `package.json`, update `.gitignore` and `app/vite.config.ts`**

```js
// app/scripts/sync-ort-wasm.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ORT_RUNTIME_RE = /^ort-wasm.*\.(?:wasm|mjs)$/

export function syncOrtWasm(sourceDir, targetDir) {
  if (!fs.existsSync(sourceDir)) {
    return []
  }
  fs.mkdirSync(targetDir, { recursive: true })
  const entries = fs.readdirSync(sourceDir).filter((name) => ORT_RUNTIME_RE.test(name))
  for (const name of entries) {
    fs.copyFileSync(path.join(sourceDir, name), path.join(targetDir, name))
  }
  return entries
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const candidateDist = [
    path.join(appRoot, 'node_modules', 'onnxruntime-web', 'dist'),
    path.join(appRoot, 'node_modules', '@huggingface', 'transformers', 'node_modules', 'onnxruntime-web', 'dist'),
  ].find((dir) => fs.existsSync(dir))
  if (candidateDist) {
    syncOrtWasm(candidateDist, path.join(appRoot, 'public', 'ort'))
  }
}
```

In `app/package.json` `"scripts"`:
```json
    "predev": "node scripts/sync-ort-wasm.mjs",
    "dev": "vite",
    "prebuild": "node scripts/sync-ort-wasm.mjs",
    "build": "tsc -b && vite build",
```

In root `.gitignore`, append:
```gitignore
app/public/ort/
```

In `app/vite.config.ts` inside `workbox`:
```ts
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        maximumFileSizeToCacheInBytes: 15 * 1024 * 1024,
        navigateFallbackDenylist: [/^\/api\//, /^\/privacy\.html$/, /^\/ort\//],
        runtimeCaching: [
          {
            urlPattern: /^\/ort\/.*/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'ort-wasm-runtime',
              expiration: {
                maxEntries: 12,
                maxAgeSeconds: 60 * 60 * 24 * 90,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
```

- [ ] **Step 4: Run test, sync script, and build to verify**

Run: `Set-Location app; npx vitest run scripts/sync-ort-wasm.test.ts; npm run build`
Expected: PASS (1 test) and `vite build` exits 0 with `app/public/ort/*.wasm` populated and excluded from precache bloat.

- [ ] **Step 5: Commit**

```bash
git add .gitignore app/package.json app/package-lock.json app/vite.config.ts app/scripts/sync-ort-wasm.mjs app/scripts/sync-ort-wasm.test.ts
git commit -m "chore(pwa): integrar Transformers.js y cacheo offline de binarios ORT WASM"
```

---

### Task 5: Contratos RPC, Web Worker Secuencial y Cliente Single-Flight (`clinicalMlTypes.ts`, `clinicalMl.worker.ts`, `clinicalMlClient.ts`)

**Files:**
- Create: `app/src/domain/ai/clinicalMlTypes.ts`
- Create: `app/src/workers/clinicalMl.worker.ts`
- Create: `app/src/domain/ai/clinicalMlClient.ts`
- Create: `app/src/domain/ai/clinicalMlClient.test.ts`

**Interfaces:**
- Consumes: `@huggingface/transformers`, `DEFAULT_CLINICAL_NER_MODEL` (`../../db/flashcards`).
- Produces:
  - `ClinicalNerEntity`, `ClinicalMlProgress`, `ClinicalMlBackend` (`embed(texts, prefix) => Promise<number[][]>`, `ner(sentences) => Promise<ClinicalNerEntity[][]>`).
  - `createWorkerClinicalMlBackend(options: { nerModelId?: string; onProgress?: (p: ClinicalMlProgress) => void }): ClinicalMlBackend`
  - `disposeClinicalMlWorker(): Promise<void>`
  - `hasClinicalMlModelsCached(nerModelId?: string): Promise<boolean>`
  - `clearClinicalMlCache(nerModelId?: string): Promise<void>`

- [ ] **Step 1: Create `app/src/domain/ai/clinicalMlTypes.ts` and write failing tests in `app/src/domain/ai/clinicalMlClient.test.ts`**

```ts
// app/src/domain/ai/clinicalMlTypes.ts
export interface ClinicalNerEntity {
  word: string
  entity_group: string
  score: number
  start: number
  end: number
}

export interface ClinicalMlProgress {
  stage: 'downloading' | 'loading' | 'inferring' | 'complete' | 'error'
  model: 'embeddings' | 'ner'
  text: string
  progress: number
}

export interface ClinicalMlBackend {
  embed(texts: string[], prefix: 'query: ' | 'passage: '): Promise<number[][]>
  ner(sentences: string[]): Promise<ClinicalNerEntity[][]>
}

export type WorkerRequestMessage =
  | {
      id: number
      type: 'EMBED_BATCH'
      texts: string[]
      prefix: 'query: ' | 'passage: '
      modelId: string
    }
  | {
      id: number
      type: 'NER_BATCH'
      sentences: string[]
      modelId: string
    }
  | {
      id: number
      type: 'DISPOSE'
    }

export type WorkerResponseMessage =
  | { id: number; ok: true; type: 'EMBED_BATCH'; vectors: number[][] }
  | { id: number; ok: true; type: 'NER_BATCH'; entities: ClinicalNerEntity[][] }
  | { id: number; ok: true; type: 'DISPOSE' }
  | { id: number; ok: false; error: string }
  | { id: -1; type: 'PROGRESS'; progress: ClinicalMlProgress }
```

```ts
// app/src/domain/ai/clinicalMlClient.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  createWorkerClinicalMlBackend,
  hasClinicalMlModelsCached,
  clearClinicalMlCache,
  EMBEDDING_MODEL_ID,
} from './clinicalMlClient'
import type { WorkerRequestMessage, WorkerResponseMessage } from './clinicalMlTypes'

class FakeWorker {
  onmessage: ((ev: MessageEvent<WorkerResponseMessage>) => void) | null = null
  onerror: ((ev: ErrorEvent) => void) | null = null
  posted: WorkerRequestMessage[] = []
  terminated = false

  postMessage(msg: WorkerRequestMessage) {
    this.posted.push(msg)
    queueMicrotask(() => {
      if (msg.type === 'EMBED_BATCH') {
        this.onmessage?.({
          data: {
            id: msg.id,
            ok: true,
            type: 'EMBED_BATCH',
            vectors: msg.texts.map(() => [1, 0, 0]),
          },
        } as MessageEvent<WorkerResponseMessage>)
      } else if (msg.type === 'NER_BATCH') {
        this.onmessage?.({
          data: {
            id: msg.id,
            ok: true,
            type: 'NER_BATCH',
            entities: msg.sentences.map(() => [
              { word: 'haloperidol', entity_group: 'CHEM', score: 0.98, start: 3, end: 14 },
            ]),
          },
        } as MessageEvent<WorkerResponseMessage>)
      } else if (msg.type === 'DISPOSE') {
        this.onmessage?.({
          data: { id: msg.id, ok: true, type: 'DISPOSE' },
        } as MessageEvent<WorkerResponseMessage>)
      }
    })
  }

  terminate() {
    this.terminated = true
  }
}

describe('clinicalMlClient', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('envía EMBED_BATCH y NER_BATCH al worker con los modelos configurados', async () => {
    const fakeWorker = new FakeWorker()
    const backend = createWorkerClinicalMlBackend({
      nerModelId: 'nowis97/roberta-es-clinical-trials-ner-onnx',
      workerFactory: () => fakeWorker as unknown as Worker,
    })

    const vecs = await backend.embed(['Agitación'], 'passage: ')
    const ents = await backend.ner(['El haloperidol IV prolonga QT.'])

    expect(vecs).toEqual([[1, 0, 0]])
    expect(ents[0][0].entity_group).toBe('CHEM')
    expect(fakeWorker.posted[0]).toMatchObject({
      type: 'EMBED_BATCH',
      modelId: EMBEDDING_MODEL_ID,
      prefix: 'passage: ',
    })
    expect(fakeWorker.posted[1]).toMatchObject({
      type: 'NER_BATCH',
      modelId: 'nowis97/roberta-es-clinical-trials-ner-onnx',
    })
  })

  it('detecta y limpia modelos cacheados en Cache API', async () => {
    const deleted: string[] = []
    const fakeKeys = [
      'https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/onnx/model_int8.onnx',
      'https://huggingface.co/nowis97/roberta-es-clinical-trials-ner-onnx/resolve/main/onnx/model_int8.onnx',
    ]
    const fakeCache = {
      keys: async () => fakeKeys.map((url) => new Request(url)),
      delete: async (req: Request) => {
        deleted.push(req.url)
        return true
      },
    }
    vi.stubGlobal('caches', {
      open: async () => fakeCache,
      has: async () => true,
    })

    expect(await hasClinicalMlModelsCached('nowis97/roberta-es-clinical-trials-ner-onnx')).toBe(true)
    await clearClinicalMlCache('nowis97/roberta-es-clinical-trials-ner-onnx')
    expect(deleted).toHaveLength(2)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location app; npx vitest run src/domain/ai/clinicalMlClient.test.ts`
Expected: FAIL with `Cannot find module './clinicalMlClient'`

- [ ] **Step 3: Implement `app/src/workers/clinicalMl.worker.ts` and `app/src/domain/ai/clinicalMlClient.ts`**

```ts
// app/src/workers/clinicalMl.worker.ts
import { env, pipeline } from '@huggingface/transformers'
import type {
  ClinicalNerEntity,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from '../domain/ai/clinicalMlTypes'

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequestMessage>) => void | Promise<void>) | null
  postMessage: (msg: WorkerResponseMessage) => void
}

env.allowLocalModels = false
env.useBrowserCache = true
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.wasmPaths = '/ort/'
}

type ActiveKind = 'embeddings' | 'ner' | null
interface DisposablePipeline {
  (input: unknown, options?: unknown): Promise<unknown>
  dispose?: () => Promise<void>
}

let activeKind: ActiveKind = null
let activeModelId: string | null = null
let activePipeline: DisposablePipeline | null = null

async function resolveDevice(): Promise<'webgpu' | 'wasm'> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown | null> } }).gpu
    if (gpu && (await gpu.requestAdapter())) return 'webgpu'
  } catch {
    // Fallback automático a WASM
  }
  return 'wasm'
}

function postProgress(
  model: 'embeddings' | 'ner',
  stage: 'downloading' | 'loading' | 'inferring' | 'complete',
  text: string,
  progress: number,
) {
  const msg: WorkerResponseMessage = {
    id: -1,
    type: 'PROGRESS',
    progress: { model, stage, text, progress },
  }
  workerScope.postMessage(msg)
}

async function releasePipeline(): Promise<void> {
  if (activePipeline?.dispose) {
    await activePipeline.dispose()
  }
  activePipeline = null
  activeKind = null
  activeModelId = null
}

async function loadPipelineWithFallback(
  kind: 'embeddings' | 'ner',
  modelId: string,
): Promise<DisposablePipeline> {
  if (activeKind === kind && activeModelId === modelId && activePipeline) {
    return activePipeline
  }
  await releasePipeline()

  const task = kind === 'embeddings' ? 'feature-extraction' : 'token-classification'
  const label = kind === 'embeddings' ? 'embeddings (e5-small)' : 'NER clínico'
  const preferredDevice = await resolveDevice()

  const create = async (device: 'webgpu' | 'wasm') =>
    (await pipeline(task, modelId, {
      device,
      dtype: 'q8',
      progress_callback: (ev: { status?: string; progress?: number }) => {
        if (ev.status === 'progress' && typeof ev.progress === 'number') {
          postProgress(kind, 'downloading', `Descargando ${label}…`, ev.progress / 100)
        } else if (ev.status === 'ready') {
          postProgress(kind, 'loading', `Inicializando ${label}…`, 1)
        }
      },
    })) as unknown as DisposablePipeline

  try {
    activePipeline = await create(preferredDevice)
  } catch {
    if (preferredDevice === 'webgpu') {
      activePipeline = await create('wasm')
    } else {
      throw new Error(`No se pudo cargar el modelo ${label}.`)
    }
  }
  activeKind = kind
  activeModelId = modelId
  return activePipeline
}

workerScope.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
  const msg = event.data
  try {
    if (msg.type === 'DISPOSE') {
      await releasePipeline()
      workerScope.postMessage({ id: msg.id, ok: true, type: 'DISPOSE' } satisfies WorkerResponseMessage)
      return
    }

    if (msg.type === 'EMBED_BATCH') {
      if (msg.texts.length === 0) {
        workerScope.postMessage({ id: msg.id, ok: true, type: 'EMBED_BATCH', vectors: [] } satisfies WorkerResponseMessage)
        return
      }
      const pipe = await loadPipelineWithFallback('embeddings', msg.modelId)
      postProgress('embeddings', 'inferring', `Calculando embeddings (${msg.texts.length} textos)…`, 0.5)
      const vectors: number[][] = []
      const batchSize = 16
      for (let i = 0; i < msg.texts.length; i += batchSize) {
        const chunk = msg.texts.slice(i, i + batchSize).map((t) => `${msg.prefix}${t}`)
        const tensor = (await pipe(chunk, { pooling: 'mean', normalize: true })) as {
          tolist?: () => number[][]
        }
        const rows = tensor.tolist ? tensor.tolist() : []
        vectors.push(...rows)
      }
      workerScope.postMessage({ id: msg.id, ok: true, type: 'EMBED_BATCH', vectors } satisfies WorkerResponseMessage)
      return
    }

    if (msg.type === 'NER_BATCH') {
      if (msg.sentences.length === 0) {
        workerScope.postMessage({ id: msg.id, ok: true, type: 'NER_BATCH', entities: [] } satisfies WorkerResponseMessage)
        return
      }
      const pipe = await loadPipelineWithFallback('ner', msg.modelId)
      postProgress('ner', 'inferring', `Detectando entidades clínicas (${msg.sentences.length} oraciones)…`, 0.5)
      const entities: ClinicalNerEntity[][] = []
      for (const sent of msg.sentences) {
        const res = (await pipe(sent, { aggregation_strategy: 'simple' })) as ClinicalNerEntity[]
        entities.push(Array.isArray(res) ? res : [])
      }
      workerScope.postMessage({ id: msg.id, ok: true, type: 'NER_BATCH', entities } satisfies WorkerResponseMessage)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error ejecutando modelo ONNX local.'
    workerScope.postMessage({ id: msg.id, ok: false, error: message } satisfies WorkerResponseMessage)
  }
}
```

```ts
// app/src/domain/ai/clinicalMlClient.ts
import { DEFAULT_CLINICAL_NER_MODEL } from '../../db/flashcards'
import type {
  ClinicalMlBackend,
  ClinicalMlProgress,
  ClinicalNerEntity,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from './clinicalMlTypes'

export const EMBEDDING_MODEL_ID = 'Xenova/multilingual-e5-small'
const TRANSFORMERS_CACHE_NAME = 'transformers-cache'

let sharedWorker: Worker | null = null
let nextRequestId = 1

function defaultWorkerFactory(): Worker {
  return new Worker(new URL('../../workers/clinicalMl.worker.ts', import.meta.url), { type: 'module' })
}

export function createWorkerClinicalMlBackend(options?: {
  nerModelId?: string
  onProgress?: (progress: ClinicalMlProgress) => void
  workerFactory?: () => Worker
}): ClinicalMlBackend {
  const nerModelId = options?.nerModelId?.trim() || DEFAULT_CLINICAL_NER_MODEL
  const makeWorker = options?.workerFactory || defaultWorkerFactory

  const sendRpc = <T extends WorkerResponseMessage & { ok: true }>(
    buildPayload: (id: number) => WorkerRequestMessage,
  ): Promise<T> => {
    const worker = sharedWorker || (sharedWorker = makeWorker())
    const id = nextRequestId++

    return new Promise<T>((resolve, reject) => {
      const prevHandler = worker.onmessage
      const prevErr = worker.onerror

      const cleanup = () => {
        worker.onmessage = prevHandler
        worker.onerror = prevErr
      }

      worker.onmessage = (ev: MessageEvent<WorkerResponseMessage>) => {
        const data = ev.data
        if (data.id === -1 && data.type === 'PROGRESS') {
          options?.onProgress?.(data.progress)
          return
        }
        if (data.id !== id) {
          prevHandler?.call(worker, ev)
          return
        }
        cleanup()
        if (data.ok) {
          resolve(data as T)
        } else {
          reject(new Error(data.error))
        }
      }

      worker.onerror = (err: ErrorEvent) => {
        cleanup()
        reject(new Error(err.message || 'Fallo en el Web Worker ML'))
      }

      worker.postMessage(buildPayload(id))
    })
  }

  return {
    async embed(texts, prefix) {
      const res = await sendRpc<Extract<WorkerResponseMessage, { type: 'EMBED_BATCH'; ok: true }>>(
        (id) => ({ id, type: 'EMBED_BATCH', texts, prefix, modelId: EMBEDDING_MODEL_ID }),
      )
      return res.vectors
    },
    async ner(sentences) {
      const res = await sendRpc<Extract<WorkerResponseMessage, { type: 'NER_BATCH'; ok: true }>>(
        (id) => ({ id, type: 'NER_BATCH', sentences, modelId: nerModelId }),
      )
      return res.entities as ClinicalNerEntity[][]
    },
  }
}

export async function disposeClinicalMlWorker(): Promise<void> {
  if (!sharedWorker) return
  try {
    sharedWorker.terminate()
  } finally {
    sharedWorker = null
  }
}

export async function hasClinicalMlModelsCached(
  nerModelId = DEFAULT_CLINICAL_NER_MODEL,
): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    if (!(await caches.has(TRANSFORMERS_CACHE_NAME))) return false
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const keys = await cache.keys()
    const hasEmbed = keys.some((req) => req.url.includes(EMBEDDING_MODEL_ID) && req.url.includes('.onnx'))
    const hasNer = keys.some((req) => req.url.includes(nerModelId) && req.url.includes('.onnx'))
    return hasEmbed || hasNer
  } catch {
    return false
  }
}

export async function clearClinicalMlCache(
  nerModelId = DEFAULT_CLINICAL_NER_MODEL,
): Promise<void> {
  await disposeClinicalMlWorker()
  if (typeof caches === 'undefined') return
  try {
    if (!(await caches.has(TRANSFORMERS_CACHE_NAME))) return
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const keys = await cache.keys()
    await Promise.all(
      keys
        .filter((req) => req.url.includes(EMBEDDING_MODEL_ID) || req.url.includes(nerModelId))
        .map((req) => cache.delete(req)),
    )
  } catch {
    // Silenciar errores de almacenamiento restringido
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `Set-Location app; npx vitest run src/domain/ai/clinicalMlClient.test.ts`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/ai/clinicalMlTypes.ts app/src/workers/clinicalMl.worker.ts app/src/domain/ai/clinicalMlClient.ts app/src/domain/ai/clinicalMlClient.test.ts
git commit -m "feat(ml): añadir Web Worker ONNX secuencial y cliente bridge"
```

---

### Task 6: Pipeline de Armado de Mazos (`clinicalMlDeckBuilder.ts`)

**Files:**
- Create: `app/src/domain/clinicalMlDeckBuilder.ts`
- Create: `app/src/domain/clinicalMlDeckBuilder.test.ts`

**Interfaces:**
- Consumes: `extractStructuredAtomsAndProse`, `estimateFlashcardsFromWords` (`./cardExtractor`), `scoreSentenceSalience`, `tryReverseQg`, `tryBuildClozeCard`, `stripMarkdownBold` (`./cardProseExtractor`), `ClinicalMlBackend` (`./ai/clinicalMlTypes`).
- Produces:
  - `expandSpanishClinicalSpan(sentence: string, entity: ClinicalNerEntity): { start: number; end: number; text: string }`
  - `clusterEmbeddingsKMeans(vectors: number[][], k: number): number[]`
  - `buildClinicalMlDeck(params: BuildClinicalMlDeckParams): Promise<BuildClinicalMlDeckResult>`

- [ ] **Step 1: Write failing tests in `app/src/domain/clinicalMlDeckBuilder.test.ts`**

```ts
import { describe, it, expect } from 'vitest'
import {
  expandSpanishClinicalSpan,
  clusterEmbeddingsKMeans,
  buildClinicalMlDeck,
} from './clinicalMlDeckBuilder'
import type { ClinicalMlBackend } from './ai/clinicalMlTypes'
import { isCloze } from './cloze'

function unitVec(a: number, b: number, c = 0): number[] {
  const n = Math.hypot(a, b, c) || 1
  return [a / n, b / n, c / n]
}

describe('clinicalMlDeckBuilder', () => {
  it('expandSpanishClinicalSpan absorbe adjetivo clínico y complemento corto sin cruzar comas', () => {
    const s1 = 'El haloperidol intravenoso no es de rutina.'
    const idx1 = s1.indexOf('haloperidol')
    expect(
      expandSpanishClinicalSpan(s1, {
        word: 'haloperidol',
        entity_group: 'CHEM',
        score: 0.99,
        start: idx1,
        end: idx1 + 'haloperidol'.length,
      }).text,
    ).toBe('haloperidol intravenoso')

    const s2 = 'Una orina completa no detecta metabolitos de cocaína, ni anfetaminas.'
    const idx2 = s2.indexOf('metabolitos')
    expect(
      expandSpanishClinicalSpan(s2, {
        word: 'metabolitos',
        entity_group: 'CHEM',
        score: 0.95,
        start: idx2,
        end: idx2 + 'metabolitos'.length,
      }).text,
    ).toBe('metabolitos de cocaína')
  })

  it('clusterEmbeddingsKMeans agrupa vectores ortogonales en clústeres separados', () => {
    const vecs = [
      unitVec(1, 0, 0),
      unitVec(0.95, 0.05, 0),
      unitVec(0, 1, 0),
      unitVec(0.05, 0.95, 0),
      unitVec(0, 0, 1),
      unitVec(0.05, 0, 0.95),
    ]
    const labels = clusterEmbeddingsKMeans(vecs, 3)
    expect(labels[0]).toBe(labels[1])
    expect(labels[2]).toBe(labels[3])
    expect(labels[4]).toBe(labels[5])
    expect(new Set(labels).size).toBe(3)
  })

  it('deduplica contra tarjetas ya guardadas y genera cloze NER en texto plano sin negritas', async () => {
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map((t) => {
          const l = t.toLowerCase()
          if (l.includes('tac cerebral')) return unitVec(1, 0, 0)
          if (l.includes('encefalopatía hepática')) return unitVec(0, 1, 0)
          if (l.includes('haloperidol')) return unitVec(0, 0, 1)
          return unitVec(0.5, 0.5, 0)
        })
      },
      async ner(sentences) {
        return sentences.map((s) => {
          const idx = s.indexOf('encefalopatía')
          if (idx >= 0) {
            return [{ word: 'encefalopatía', entity_group: 'DISO', score: 0.97, start: idx, end: idx + 13 }]
          }
          const h = s.indexOf('haloperidol')
          if (h >= 0) {
            return [{ word: 'haloperidol', entity_group: 'CHEM', score: 0.99, start: h, end: h + 11 }]
          }
          return []
        })
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Agitación',
          bodyMd: [
            '# Agitación',
            '## Neuroimagen',
            'La TAC cerebral sin contraste está indicada ante déficit focal.',
            '',
            '## Farmacología',
            'Las benzodiacepinas pueden agravar el cuadro clínico en encefalopatía hepática grave.',
            'El haloperidol intravenoso debe evitarse por riesgo de arritmias graves.',
          ].join('\n'),
        },
      ],
      existingCards: [
        {
          id: 'c-old',
          node_id: 'n1',
          front: '¿Cuándo pedir TAC cerebral sin contraste?',
          back: 'Déficit focal.',
        },
      ],
      backend,
    })

    expect(res.skippedDuplicates.some((d) => d.reason === 'already_in_deck')).toBe(true)
    const cloze = res.candidates.find((c) => isCloze(c.front))
    expect(cloze).toBeDefined()
    expect(cloze!.front).toContain('{{c1::encefalopatía hepática}}')
    expect(cloze!.nodeId).toBe('n1')
    expect(cloze!.sourceType).toBe('local_ml')
  })

  it('degrada con elegancia si el modelo NER falla manteniendo tarjetas y orden multi-artículo', async () => {
    const backend: ClinicalMlBackend = {
      async embed(texts) {
        return texts.map((_, i) => unitVec(Math.cos(i), Math.sin(i), 0))
      },
      async ner() {
        throw new Error('Fallo descargando NER')
      },
    }

    const res = await buildClinicalMlDeck({
      articles: [
        {
          nodeId: 'n1',
          articleTitle: 'Delirium',
          bodyMd: '# Delirium\n## Criterios\nLa combinación de **agitación + inatención** obliga a sospechar delirium.',
        },
        {
          nodeId: 'n2',
          articleTitle: 'Sepsis',
          bodyMd: '# Sepsis\n## Manejo\nEn adultos mayores existe un **alto índice de sospecha de sepsis** ante confusión aguda.',
        },
      ],
      existingCards: [],
      backend,
    })

    expect(res.warnings.length).toBeGreaterThan(0)
    expect(res.candidates.length).toBe(2)
    expect(res.candidates.map((c) => c.nodeId).sort()).toEqual(['n1', 'n2'])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location app; npx vitest run src/domain/clinicalMlDeckBuilder.test.ts`
Expected: FAIL with `Cannot find module './clinicalMlDeckBuilder'`

- [ ] **Step 3: Implement `app/src/domain/clinicalMlDeckBuilder.ts`**

```ts
import {
  extractStructuredAtomsAndProse,
  estimateFlashcardsFromWords,
  type ExtractedCard,
} from './cardExtractor'
import {
  scoreSentenceSalience,
  stripMarkdownBold,
  tryBuildClozeCard,
  tryReverseQg,
  type ProseCandidateInput,
} from './cardProseExtractor'
import type { ClinicalMlBackend, ClinicalNerEntity } from './ai/clinicalMlTypes'

export interface FolderDeckArticleInput {
  nodeId: string
  articleTitle: string
  bodyMd: string
}

export interface ExistingDeckCardRef {
  id: string
  node_id: string
  front: string
  back: string
}

export interface ClinicalMlDeckCandidate extends ExtractedCard {
  nodeId: string
  articleTitle: string
  sectionTitle: string
  clusterId?: number
  clusterLabel?: string
  score: number
}

export interface SkippedDuplicateCandidate {
  nodeId: string
  articleTitle: string
  front: string
  back: string
  reason: 'already_in_deck' | 'covered_by_table' | 'duplicate_across_articles'
}

export interface BuildClinicalMlDeckParams {
  articles: FolderDeckArticleInput[]
  existingCards: ExistingDeckCardRef[]
  backend: ClinicalMlBackend
  maxTotalCards?: number
}

export interface BuildClinicalMlDeckResult {
  candidates: ClinicalMlDeckCandidate[]
  skippedDuplicates: SkippedDuplicateCandidate[]
  warnings: string[]
}

const STOP_VERBS_RE =
  /^(?:es|son|fue|eran|puede|pueden|debe|deben|tiene|tienen|presenta|causa|produce|indica|evita|asocia|constituye|detecta|metaboliza|requiere|obliga|empeora|agravar?)\b/i

const SHORT_PREP_RE = /^(?:de|del|en|sin|con|por|para)$/i
const UNIT_RE = /^(?:mg|mcg|g|ml|min|minutos|horas|h|ui|meq|%|mmhg|qtc?)$/i

function dot(a: number[], b: number[]): number {
  let sum = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) sum += a[i] * b[i]
  return sum
}

/**
 * Expande una entidad NER en español hacia modificadores clínicos inmediatos a la derecha
 * sin cruzar signos de puntuación ni verbos conjugados.
 */
export function expandSpanishClinicalSpan(
  sentence: string,
  entity: ClinicalNerEntity,
): { start: number; end: number; text: string } {
  const safeStart = Math.max(0, entity.start)
  const safeEnd = Math.min(sentence.length, entity.end)
  const tail = sentence.slice(safeEnd)
  const boundaryMatch = tail.match(/[.,;:!?()[\]]/)
  const boundedTail = boundaryMatch && boundaryMatch.index !== undefined ? tail.slice(0, boundaryMatch.index) : tail

  const tokenMatches = [...boundedTail.matchAll(/(\s+)([^\s.,;:!?()]+)/g)]
  let endOffset = safeEnd
  let absorbed = 0
  let inPrep = false

  for (const m of tokenMatches) {
    if (absorbed >= 4) break
    const word = m[2]
    const low = word.toLowerCase()
    if (STOP_VERBS_RE.test(low)) break

    if (SHORT_PREP_RE.test(low) && !inPrep && absorbed <= 2) {
      inPrep = true
      endOffset += m[0].length
      absorbed += 1
      continue
    }

    if (/^(?:y|o|e|u|ni|que|como|cuando|donde|pero|aunque)$/i.test(low)) break

    const looksLikeModifier =
      inPrep ||
      UNIT_RE.test(low) ||
      /^\d/.test(low) ||
      /(?:oso|osa|ico|ica|al|ar|ente|nte|ado|ada|ido|ida|tivo|tiva|geno|gena)$/i.test(low) ||
      low.length >= 4

    if (!looksLikeModifier) break
    endOffset += m[0].length
    absorbed += 1
    inPrep = false
  }

  return {
    start: safeStart,
    end: endOffset,
    text: sentence.slice(safeStart, endOffset).trim(),
  }
}

/**
 * Agrupación K-Means++ por similitud coseno para ordenar mazos multi-artículo.
 */
export function clusterEmbeddingsKMeans(vectors: number[][], k: number, maxIters = 15): number[] {
  const n = vectors.length
  if (n === 0) return []
  const clusters = Math.max(1, Math.min(k, n))
  if (clusters === 1) return new Array<number>(n).fill(0)

  const centroids: number[][] = [vectors[0]]
  while (centroids.length < clusters) {
    let bestIdx = 0
    let bestDist = -1
    for (let i = 0; i < n; i++) {
      let maxSim = -1
      for (const c of centroids) {
        const sim = dot(vectors[i], c)
        if (sim > maxSim) maxSim = sim
      }
      const dist = 1 - maxSim
      if (dist > bestDist) {
        bestDist = dist
        bestIdx = i
      }
    }
    centroids.push(vectors[bestIdx])
  }

  const labels = new Array<number>(n).fill(0)
  for (let iter = 0; iter < maxIters; iter++) {
    let changed = false
    for (let i = 0; i < n; i++) {
      let bestC = 0
      let bestSim = -Infinity
      for (let c = 0; c < clusters; c++) {
        const sim = dot(vectors[i], centroids[c])
        if (sim > bestSim) {
          bestSim = sim
          bestC = c
        }
      }
      if (labels[i] !== bestC) {
        labels[i] = bestC
        changed = true
      }
    }
    if (!changed && iter > 0) break

    const dim = vectors[0].length
    for (let c = 0; c < clusters; c++) {
      const sum = new Array<number>(dim).fill(0)
      let count = 0
      for (let i = 0; i < n; i++) {
        if (labels[i] !== c) continue
        count++
        for (let d = 0; d < dim; d++) sum[d] += vectors[i][d]
      }
      if (count > 0) {
        const norm = Math.hypot(...sum) || 1
        centroids[c] = sum.map((v) => v / norm)
      }
    }
  }

  return labels
}

function buildClozeFromEntities(
  plainSentence: string,
  prevPlain: string | undefined,
  sectionTitle: string,
  entities: ClinicalNerEntity[],
): { front: string; back: string } | null {
  const valid = entities
    .filter((e) => e.score >= 0.65 && ['CHEM', 'DISO', 'PROC', 'ANAT'].includes(e.entity_group))
    .map((e) => {
      const exp = expandSpanishClinicalSpan(plainSentence, e)
      const bonus = exp.text.includes(' ') ? 0.15 : 0
      return { exp, weight: e.score + bonus }
    })
    .filter((x) => x.exp.text.length >= 4 && x.exp.text.length <= 75)

  if (valid.length === 0) return null
  valid.sort((a, b) => b.weight - a.weight)
  const chosen = valid[0].exp
  const prefixCtx = prevPlain && /^(?:sin embargo|no obstante|por lo tanto)\b/i.test(plainSentence)
    ? `${prevPlain.trim()} `
    : ''
  const clozeSent =
    plainSentence.slice(0, chosen.start) +
    `{{c1::${chosen.text}}}` +
    plainSentence.slice(chosen.end)

  return {
    front: `${prefixCtx}${clozeSent}`.trim(),
    back: `**${chosen.text}**\n\n*${sectionTitle}:* ${prefixCtx}${plainSentence}`,
  }
}

export async function buildClinicalMlDeck(
  params: BuildClinicalMlDeckParams,
): Promise<BuildClinicalMlDeckResult> {
  const { articles, existingCards, backend, maxTotalCards = 60 } = params
  const warnings: string[] = []
  const skippedDuplicates: SkippedDuplicateCandidate[] = []

  interface TaggedProse extends ProseCandidateInput {
    nodeId: string
    budgetForArticle: number
  }

  const structuralCandidates: Array<ClinicalMlDeckCandidate & { plainForEmbed: string }> = []
  const tableEmbedTexts: Array<{ nodeId: string; text: string }> = []
  const allProse: TaggedProse[] = []

  for (const art of articles) {
    const parsed = extractStructuredAtomsAndProse(art.articleTitle, art.bodyMd)
    const budget = Math.max(6, estimateFlashcardsFromWords(parsed.cleanMarkdown).estimatedCards)
    for (const item of parsed.structuralItems) {
      structuralCandidates.push({
        ...item.card,
        sourceType: 'local_ml',
        nodeId: art.nodeId,
        articleTitle: art.articleTitle,
        sectionTitle: item.leafSection || item.h2Section || art.articleTitle,
        score: 1.0,
        plainForEmbed: `${item.card.front} ${item.card.back}`,
      })
    }
    for (const tText of parsed.tableDedupTexts) {
      tableEmbedTexts.push({ nodeId: art.nodeId, text: tText })
    }
    for (const p of parsed.proseInputs) {
      allProse.push({ ...p, nodeId: art.nodeId, budgetForArticle: budget })
    }
  }

  const existingTexts = existingCards.map((c) => `${c.front} ${c.back}`)
  const existingVecs = existingTexts.length > 0 ? await backend.embed(existingTexts, 'passage: ') : []
  const tableVecs =
    tableEmbedTexts.length > 0
      ? await backend.embed(tableEmbedTexts.map((t) => t.text), 'passage: ')
      : []

  const acceptedCandidates: Array<ClinicalMlDeckCandidate & { emb?: number[] }> = []

  if (structuralCandidates.length > 0) {
    const structVecs = await backend.embed(
      structuralCandidates.map((s) => s.plainForEmbed),
      'passage: ',
    )
    for (let i = 0; i < structuralCandidates.length; i++) {
      const cand = structuralCandidates[i]
      const vec = structVecs[i]
      const dupExisting = existingCards.some(
        (ex, idx) => ex.node_id === cand.nodeId && dot(vec, existingVecs[idx]) >= 0.9,
      )
      if (dupExisting) {
        skippedDuplicates.push({
          nodeId: cand.nodeId,
          articleTitle: cand.articleTitle,
          front: cand.front,
          back: cand.back,
          reason: 'already_in_deck',
        })
        continue
      }
      acceptedCandidates.push({
        front: cand.front,
        back: cand.back,
        sourceType: 'local_ml',
        nodeId: cand.nodeId,
        articleTitle: cand.articleTitle,
        sectionTitle: cand.sectionTitle,
        score: cand.score,
        emb: vec,
      })
    }
  }

  if (allProse.length > 0) {
    const proseVecs = await backend.embed(
      allProse.map((p) => stripMarkdownBold(p.rawSentence)),
      'passage: ',
    )
    const sectionKeys = Array.from(new Set(allProse.map((p) => `${p.articleTitle} — ${p.sectionTitle}`)))
    const sectionVecList = await backend.embed(sectionKeys, 'query: ')
    const sectionVecMap = new Map(sectionKeys.map((k, idx) => [k, sectionVecList[idx]]))

    // Centralidad intra-artículo y score híbrido
    const scored = allProse.map((p, idx) => {
      const vec = proseVecs[idx]
      let centSum = 0
      let centCount = 0
      for (let j = 0; j < allProse.length; j++) {
        if (j !== idx && allProse[j].nodeId === p.nodeId) {
          centSum += Math.max(0, dot(vec, proseVecs[j]))
          centCount++
        }
      }
      const centrality = centCount > 0 ? centSum / centCount : 1
      const secVec = sectionVecMap.get(`${p.articleTitle} — ${p.sectionTitle}`)
      const secSim = secVec ? Math.max(0, dot(vec, secVec)) : 0
      const baseSalience = scoreSentenceSalience(p.rawSentence, centrality)
      return { prose: p, vec, score: 0.35 * secSim + baseSalience }
    })

    scored.sort((a, b) => b.score - a.score)

    const usedPerArticle = new Map<string, number>()
    const proseSurviving: typeof scored = []

    for (const item of scored) {
      if (item.score < 0.42) continue
      const currentCount = usedPerArticle.get(item.prose.nodeId) ?? 0
      if (currentCount >= item.prose.budgetForArticle) continue
      if (acceptedCandidates.length + proseSurviving.length >= maxTotalCards) break

      const dupExisting = existingCards.some(
        (ex, idx) => ex.node_id === item.prose.nodeId && dot(item.vec, existingVecs[idx]) >= 0.9,
      )
      if (dupExisting) {
        skippedDuplicates.push({
          nodeId: item.prose.nodeId,
          articleTitle: item.prose.articleTitle,
          front: stripMarkdownBold(item.prose.rawSentence),
          back: item.prose.sectionTitle,
          reason: 'already_in_deck',
        })
        continue
      }

      const dupTable = tableEmbedTexts.some(
        (tb, idx) => tb.nodeId === item.prose.nodeId && dot(item.vec, tableVecs[idx]) >= 0.88,
      )
      if (dupTable) {
        skippedDuplicates.push({
          nodeId: item.prose.nodeId,
          articleTitle: item.prose.articleTitle,
          front: stripMarkdownBold(item.prose.rawSentence),
          back: item.prose.sectionTitle,
          reason: 'covered_by_table',
        })
        continue
      }

      const dupAccepted = proseSurviving.some((prev) => dot(item.vec, prev.vec) >= 0.92)
      if (dupAccepted) {
        skippedDuplicates.push({
          nodeId: item.prose.nodeId,
          articleTitle: item.prose.articleTitle,
          front: stripMarkdownBold(item.prose.rawSentence),
          back: item.prose.sectionTitle,
          reason: 'duplicate_across_articles',
        })
        continue
      }

      proseSurviving.push(item)
      usedPerArticle.set(item.prose.nodeId, currentCount + 1)
    }

    // Identificar oraciones que requieren NER (ni Reverse QG ni negrita explícita)
    const pendingNerIndices: number[] = []
    const builtContent = new Array<{ front: string; back: string } | null>(proseSurviving.length).fill(null)

    for (let i = 0; i < proseSurviving.length; i++) {
      const p = proseSurviving[i].prose
      const plain = stripMarkdownBold(p.rawSentence)
      const qg = tryReverseQg(plain, p.articleTitle, p.sectionTitle)
      if (qg) {
        builtContent[i] = qg
        continue
      }
      if (/\*\*[^*]{4,85}\*\*/.test(p.rawSentence)) {
        const boldCloze = tryBuildClozeCard(p.rawSentence, p.prevPlainSentence, p.sectionTitle)
        if (boldCloze) {
          builtContent[i] = boldCloze
          continue
        }
      }
      pendingNerIndices.push(i)
    }

    let nerEntitiesByPendingIdx: ClinicalNerEntity[][] = []
    if (pendingNerIndices.length > 0) {
      try {
        nerEntitiesByPendingIdx = await backend.ner(
          pendingNerIndices.map((idx) => stripMarkdownBold(proseSurviving[idx].prose.rawSentence)),
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'No se pudo cargar el modelo NER clínico.'
        warnings.push(`NER clínico no disponible (${msg}); usando extracción por reglas y negritas.`)
      }
    }

    pendingNerIndices.forEach((origIdx, nerPos) => {
      const p = proseSurviving[origIdx].prose
      const plain = stripMarkdownBold(p.rawSentence)
      const ents = nerEntitiesByPendingIdx[nerPos] ?? []
      builtContent[origIdx] =
        buildClozeFromEntities(plain, p.prevPlainSentence, p.sectionTitle, ents) ??
        tryBuildClozeCard(p.rawSentence, p.prevPlainSentence, p.sectionTitle)
    })

    proseSurviving.forEach((item, idx) => {
      const content = builtContent[idx]
      if (!content) return
      acceptedCandidates.push({
        front: content.front,
        back: content.back,
        sourceType: 'local_ml',
        nodeId: item.prose.nodeId,
        articleTitle: item.prose.articleTitle,
        sectionTitle: item.prose.sectionTitle,
        score: item.score,
        emb: item.vec,
      })
    })
  }

  // Clustering temático cuando es un mazo de carpeta multi-artículo
  if (articles.length > 1 && acceptedCandidates.length >= 6) {
    const vecs = acceptedCandidates.map((c) => c.emb!).filter(Boolean)
    if (vecs.length === acceptedCandidates.length) {
      const k = Math.min(6, Math.max(2, Math.round(Math.sqrt(acceptedCandidates.length / 4))))
      const clusterIds = clusterEmbeddingsKMeans(vecs, k)

      const countsByCluster = new Map<number, Map<string, number>>()
      clusterIds.forEach((cid, i) => {
        const label = acceptedCandidates[i].articleTitle || acceptedCandidates[i].sectionTitle
        const map = countsByCluster.get(cid) ?? new Map<string, number>()
        map.set(label, (map.get(label) ?? 0) + 1)
        countsByCluster.set(cid, map)
      })

      const labelForCluster = new Map<number, string>()
      for (const [cid, freqMap] of countsByCluster) {
        const top = [...freqMap.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || `Bloque ${cid + 1}`
        labelForCluster.set(cid, top)
      }

      acceptedCandidates.forEach((c, i) => {
        c.clusterId = clusterIds[i]
        c.clusterLabel = labelForCluster.get(clusterIds[i])
      })
      acceptedCandidates.sort((a, b) => (a.clusterId ?? 0) - (b.clusterId ?? 0) || b.score - a.score)
    }
  }

  return {
    candidates: acceptedCandidates.map(({ emb: _emb, ...rest }) => rest),
    skippedDuplicates,
    warnings,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `Set-Location app; npx vitest run src/domain/clinicalMlDeckBuilder.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add app/src/domain/clinicalMlDeckBuilder.ts app/src/domain/clinicalMlDeckBuilder.test.ts
git commit -m "feat(ml): implementar pipeline puro clinicalMlDeckBuilder con dedup y clustering"
```

---

### Task 7: Integración UI en `FlashcardLivePreview.tsx` y `GenerateFlashcardsModal.tsx`

**Files:**
- Modify: `app/src/components/flashcards/FlashcardLivePreview.tsx:14-58`
- Modify: `app/src/components/flashcards/GenerateFlashcardsModal.tsx`
- Create: `app/src/components/flashcards/GenerateFlashcardsModal.test.ts`

**Interfaces:**
- Consumes: `buildClinicalMlDeck` (`../../domain/clinicalMlDeckBuilder`), `createWorkerClinicalMlBackend` / `disposeClinicalMlWorker` (`../../domain/ai/clinicalMlClient`), `getFlashcardsByNodes` (`../../db/flashcards`).
- Produces: soporte de `'local_ml'` en `FlashcardLivePreview`, 4.º modo `"ML Clínico (ONNX)"` en `GenerateFlashcardsModal`, prop opcional `folderDeckContext?: { folderTitle: string; articles: FolderDeckArticleInput[] }`, vista por clústeres, bloque colapsable de omitidas por duplicado y guardado batch por `card.nodeId`.

- [ ] **Step 1: Write failing JSX contract tests in `app/src/components/flashcards/GenerateFlashcardsModal.test.ts`**

```ts
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { FlashcardLivePreview } from './FlashcardLivePreview'
import { GenerateFlashcardsModal } from './GenerateFlashcardsModal'

describe('FlashcardLivePreview & GenerateFlashcardsModal (ML Clínico ONNX)', () => {
  it('FlashcardLivePreview renderiza badge ML Clínico para sourceType=local_ml', () => {
    const html = renderToStaticMarkup(
      React.createElement(FlashcardLivePreview, {
        front: 'El {{c1::haloperidol intravenoso}} prolonga el QT.',
        back: '**haloperidol intravenoso**',
        sourceType: 'local_ml',
      }),
    )
    expect(html).toContain('ML Clínico')
  })

  it('GenerateFlashcardsModal muestra 4 modos en artículo y solo 2 en modo carpeta', () => {
    const articleHtml = renderToStaticMarkup(
      React.createElement(GenerateFlashcardsModal, {
        isOpen: true,
        onClose: () => {},
        nodeId: 'n1',
        articleTitle: 'Agitación',
        bodyMd: '# Agitación\nContenido clínico de prueba suficiente.',
      }),
    )
    expect(articleHtml).toContain('Extractor Rápido')
    expect(articleHtml).toContain('ML Clínico (ONNX)')
    expect(articleHtml).toContain('IA Local (WebGPU)')
    expect(articleHtml).toContain('IA Cloud')

    const folderHtml = renderToStaticMarkup(
      React.createElement(GenerateFlashcardsModal, {
        isOpen: true,
        onClose: () => {},
        nodeId: 'folder-1',
        articleTitle: 'Psiquiatría',
        bodyMd: '',
        folderDeckContext: {
          folderTitle: 'Psiquiatría',
          articles: [
            { nodeId: 'n1', articleTitle: 'Agitación', bodyMd: '# Agitación\nTexto.' },
            { nodeId: 'n2', articleTitle: 'Delirium', bodyMd: '# Delirium\nTexto.' },
          ],
        },
      }),
    )
    expect(folderHtml).toContain('ML Clínico (ONNX)')
    expect(folderHtml).toContain('Extractor Rápido')
    expect(folderHtml).toContain('2 artículos')
    expect(folderHtml).not.toContain('IA Cloud')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location app; npx vitest run src/components/flashcards/GenerateFlashcardsModal.test.ts`
Expected: FAIL (`ML Clínico` and `ML Clínico (ONNX)` not found in rendered HTML)

- [ ] **Step 3: Update `FlashcardLivePreview.tsx` and `GenerateFlashcardsModal.tsx`**

In `app/src/components/flashcards/FlashcardLivePreview.tsx`:
- Update `sourceType` union to include `'local_ml'` (or import `FlashcardSourceType` from `../../db/db`).
- In `getSourceBadge()` switch, add:
  ```tsx
      case 'local_ml':
        return { icon: <BrainCircuit className="h-3 w-3" />, label: 'ML Clínico' }
  ```

In `app/src/components/flashcards/GenerateFlashcardsModal.tsx`:
- Update `GeneratorMode = 'structural' | 'local_ml' | 'local_ai' | 'cloud_ai'`.
- Add `folderDeckContext?: { folderTitle: string; articles: FolderDeckArticleInput[] }` to `GenerateFlashcardsModalProps`.
- Add explicit `data-testid` attributes: `ml-mode-tab` on the `ML Clínico (ONNX)` selector button, `generate-trigger-btn` on the primary generate button, and `save-deck-btn` on the save button.
- Store `candidates` with `{ ...ExtractedCard, nodeId: string, articleTitle?: string, clusterLabel?: string, selected: boolean }` and `skippedDuplicates: SkippedDuplicateCandidate[]`.
- Keep `'local_ml'` and `'structural'` available in folder mode (`isFolderMode = Boolean(folderDeckContext?.articles.length)`). In `local_ml`, build `existingCards = await getFlashcardsByNodes(targetArticles.map(a => a.nodeId))`, instantiate `createWorkerClinicalMlBackend({ nerModelId: aiConfig?.clinicalNerModelId, onProgress: ... })`, call `buildClinicalMlDeck`, display progress (`downloading` / `loading` / `inferring`), show partial warnings if any, show collapsible skipped duplicates section, and group candidates by `clusterLabel` when present.
- On `handleSaveToDeck`, map each selected candidate using `c.nodeId` (`node_id: c.nodeId`) and call `upsertFlashcards(rows)`.
- On modal close/unmount during ML run, call `void disposeClinicalMlWorker()` if aborted and mark cancelled via ref so stale results do not overwrite state.
- On offline/load error in `'local_ml'`, show action button **"Usar Extractor Rápido (0 MB)"**.

- [ ] **Step 4: Run test to verify it passes**

Run: `Set-Location app; npx vitest run src/components/flashcards/GenerateFlashcardsModal.test.ts`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add app/src/components/flashcards/FlashcardLivePreview.tsx app/src/components/flashcards/GenerateFlashcardsModal.tsx app/src/components/flashcards/GenerateFlashcardsModal.test.ts
git commit -m "feat(ui): añadir modo ML Clínico ONNX y generación por carpeta en GenerateFlashcardsModal"
```

---

### Task 8: Botón de Carpeta (`FolderExplorerView.tsx`), Orquestación (`App.tsx`) y Ajustes de Caché (`AiSettingsModal.tsx`)

**Files:**
- Modify: `app/src/components/tree/FolderExplorerView.tsx`
- Modify: `app/src/App.tsx`
- Modify: `app/src/components/settings/AiSettingsModal.tsx`
- Create: `app/src/components/settings/AiSettingsModal.test.ts`

**Interfaces:**
- Consumes: `collectDescendantIds` (`../../domain/tree`), `matchPdfBlock` (`./components/reader/ArticleReader`), `hasClinicalMlModelsCached` / `clearClinicalMlCache` (`../../domain/ai/clinicalMlClient`), `FolderDeckArticleInput` (`./components/flashcards/GenerateFlashcardsModal`).
- Produces: `FolderExplorerViewProps.onGenerateFolderDeck?: (folderId: string, selectedIds?: string[]) => void`, wiring en `App.tsx` que abre `GenerateFlashcardsModal` en modo carpeta, y panel de caché/modelo ONNX en `AiSettingsModal.tsx`.

- [ ] **Step 1: Write failing test in `app/src/components/settings/AiSettingsModal.test.ts`**

```ts
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { AiSettingsModal } from './AiSettingsModal'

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
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `Set-Location app; npx vitest run src/components/settings/AiSettingsModal.test.ts`
Expected: FAIL (`ML Clínico Local (ONNX)` not found in HTML)

- [ ] **Step 3: Implement folder deck trigger in `FolderExplorerView.tsx`, wiring in `App.tsx`, and ONNX section in `AiSettingsModal.tsx`**

1. In `app/src/components/tree/FolderExplorerView.tsx`:
   - Add `onGenerateFolderDeck?: (folderId: string, selectedIds?: string[]) => void` to `FolderExplorerViewProps`.
   - Add `handleOpenFolderDeck = (preferSelected = true)` mirroring `handleOpenBulkPdf`.
   - Render **"Crear mazo"** (`data-testid="folder-deck-btn"`) alongside `onBulkExportPdf` in the batch selection bar (around line 1842) and in the bottom dock (around line 2258).
2. In `app/src/App.tsx`:
   - Add state `folderDeckContext: { folderTitle: string; articles: FolderDeckArticleInput[] } | null`.
   - Implement `handleOpenFolderDeck(folderId: string, selectedIds?: string[])`:
     - Collect target article IDs (`selectedIds` if non-empty, else `collectDescendantIds(nodes, folderId)` filtered to `kind === 'article'` and `system !== 'templates'`).
     - Load `db.articles.where('node_id').anyOf(targetIds).toArray()`, exclude pure PDF-only notes (`matchPdfBlock(body_md)` or empty `body_md.trim()`), show toast if empty, else open `GenerateFlashcardsModal` with `folderDeckContext`.
   - Pass `onGenerateFolderDeck` to `FolderExplorerView` and `folderDeckContext` to `GenerateFlashcardsModal` (clearing `folderDeckContext` on close).
3. In `app/src/components/settings/AiSettingsModal.tsx`:
   - Track `onnxCached` via `hasClinicalMlModelsCached(loaded.clinicalNerModelId)`.
   - Render compact card **"ML Clínico Local (ONNX)"** displaying `Xenova/multilingual-e5-small` + configured `clinicalNerModelId`, cache status (`Listo offline` / `Sin descargar`), **"Limpiar caché ML"** button (`clearClinicalMlCache`), and collapsible input for custom Hugging Face NER repo ID saved via `saveAiConfig`.

- [ ] **Step 4: Run tests to verify pass**

Run: `Set-Location app; npx vitest run src/components/settings/AiSettingsModal.test.ts`
Expected: PASS (1 test)

- [ ] **Step 5: Commit**

```bash
git add app/src/components/tree/FolderExplorerView.tsx app/src/App.tsx app/src/components/settings/AiSettingsModal.tsx app/src/components/settings/AiSettingsModal.test.ts
git commit -m "feat(folders,settings): conectar generador de mazo por carpeta y gestión de caché ONNX"
```

---

### Task 9: Suite E2E Playwright y Verificación Integral (`e2e/clinical-ml-decks.spec.ts`)

**Files:**
- Create: `app/e2e/clinical-ml-decks.spec.ts`

**Interfaces:**
- Consumes: flujo completo en navegador (`FolderExplorerView`, `GenerateFlashcardsModal`, `StudyModal`, Dexie IndexedDB) interceptando llamadas a Hugging Face / mockeando Worker en `page.addInitScript`.
- Produces: prueba E2E de extremo a extremo validando modo artículo `ML Clínico (ONNX)`, supresión de duplicado existente, creación de mazo por carpeta multi-artículo y estudio posterior de `{{c1::...}}`.

- [ ] **Step 1: Write Playwright E2E spec `app/e2e/clinical-ml-decks.spec.ts`**

```ts
import { test, expect, type Page } from '@playwright/test'

async function onboardWithPin4(page: Page) {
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

  await expect(page.getByTestId('login-screen')).toBeVisible()
  await page.getByTestId('setup-pin-input').fill('1234')
  await page.getByTestId('setup-pin-confirm-input').fill('1234')
  await page.getByTestId('setup-pin-submit-btn').click()

  await expect(page.getByTestId('header-security-btn')).toBeVisible({ timeout: 10000 })
}

test.describe('Mazos ML Clínico ONNX (Artículo y Carpeta)', () => {
  test('genera mazo de carpeta con deduplicación y cloze NER sin LLM', async ({ page }) => {
    // Mock de Worker ML antes de cargar la SPA para evitar descarga real de ~250 MB en CI
    await page.addInitScript(() => {
      const OriginalWorker = window.Worker
      class MockMlWorker {
        onmessage: ((ev: MessageEvent) => void) | null = null
        onerror: ((ev: ErrorEvent) => void) | null = null
        postMessage(msg: { id: number; type: string; texts?: string[]; sentences?: string[] }) {
          queueMicrotask(() => {
            if (msg.type === 'EMBED_BATCH') {
              const vectors = (msg.texts ?? []).map((t) =>
                t.toLowerCase().includes('haloperidol') ? [1, 0, 0] : [0, 1, 0],
              )
              this.onmessage?.({ data: { id: msg.id, ok: true, type: 'EMBED_BATCH', vectors } } as MessageEvent)
            } else if (msg.type === 'NER_BATCH') {
              const entities = (msg.sentences ?? []).map((s) => {
                const idx = s.indexOf('haloperidol')
                return idx >= 0
                  ? [{ word: 'haloperidol', entity_group: 'CHEM', score: 0.99, start: idx, end: idx + 11 }]
                  : []
              })
              this.onmessage?.({ data: { id: msg.id, ok: true, type: 'NER_BATCH', entities } } as MessageEvent)
            } else if (msg.type === 'DISPOSE') {
              this.onmessage?.({ data: { id: msg.id, ok: true, type: 'DISPOSE' } } as MessageEvent)
            }
          })
        }
        terminate() {}
      }
      window.Worker = new Proxy(OriginalWorker, {
        construct(target, args, newTarget) {
          const url = String(args[0] ?? '')
          if (url.includes('clinicalMl')) {
            return new MockMlWorker() as unknown as Worker
          }
          return Reflect.construct(target, args, newTarget)
        },
      })
    })

    await onboardWithPin4(page)

    // Sembrar carpeta con 2 artículos Markdown en IndexedDB para prueba determinista de carpeta
    await page.evaluate(async () => {
      const dbReq = indexedDB.open('cuaderno-medico')
      await new Promise<void>((resolve, reject) => {
        dbReq.onerror = () => reject(dbReq.error)
        dbReq.onsuccess = () => {
          const db = dbReq.result
          const tx = db.transaction(['nodes', 'articles'], 'readwrite')
          const now = Date.now()
          tx.objectStore('nodes').put({
            id: 'folder-ml-test',
            parent_id: null,
            kind: 'folder',
            title: 'Psiquiatría ML',
            order: 99,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('nodes').put({
            id: 'art-ml-1',
            parent_id: 'folder-ml-test',
            kind: 'article',
            title: 'Agitación',
            order: 0,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('nodes').put({
            id: 'art-ml-2',
            parent_id: 'folder-ml-test',
            kind: 'article',
            title: 'Delirium',
            order: 1,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('articles').put({
            node_id: 'art-ml-1',
            body_md: '# Agitación\n## Fármacos\nEl haloperidol intravenoso puede asociarse a prolongación del QT y arritmias graves.',
            tags: [],
          })
          tx.objectStore('articles').put({
            node_id: 'art-ml-2',
            body_md: '# Delirium\n## Criterios\nLa combinación de agitación + inatención + alteración de conciencia obliga a sospechar delirium.',
            tags: [],
          })
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
        }
      })
    })

    await page.reload()
    await page.getByTestId('pin-unlock-input').fill('1234').catch(async () => {
      // Si el PIN desbloquea al enviar o con Enter según LoginView
      await page.keyboard.press('Enter')
    })

    const folderRow = page.locator('.tree-row', { hasText: 'Psiquiatría ML' })
    await expect(folderRow).toBeVisible({ timeout: 10000 })
    await folderRow.click()

    await page.getByTestId('folder-deck-btn').first().click()
    await page.getByTestId('ml-mode-tab').click()
    await page.getByTestId('generate-trigger-btn').click()

    await expect(page.getByText('{{c1::haloperidol intravenoso}}')).toBeVisible({ timeout: 10000 })
    await page.getByTestId('save-deck-btn').click()

    const savedCount = await page.evaluate(async () => {
      const dbReq = indexedDB.open('cuaderno-medico')
      return await new Promise<number>((resolve, reject) => {
        dbReq.onerror = () => reject(dbReq.error)
        dbReq.onsuccess = () => {
          const tx = dbReq.result.transaction(['flashcards'], 'readonly')
          const req = tx.objectStore('flashcards').getAll()
          req.onsuccess = () => {
            const rows = req.result as Array<{ node_id: string }>
            resolve(rows.filter((r) => r.node_id === 'art-ml-1' || r.node_id === 'art-ml-2').length)
          }
          req.onerror = () => reject(req.error)
        }
      })
    })
    expect(savedCount).toBeGreaterThanOrEqual(2)
  })
})
```

- [ ] **Step 2: Run targeted Playwright test + full verification gate**

Run:
1. `Set-Location app; npx playwright test e2e/clinical-ml-decks.spec.ts`
2. `Set-Location app; npm run test`
3. `Set-Location app; npx oxlint src/domain/clinicalMlDeckBuilder.ts src/domain/clinicalMlDeckBuilder.test.ts src/domain/ai/clinicalMlTypes.ts src/workers/clinicalMl.worker.ts src/domain/ai/clinicalMlClient.ts src/domain/ai/clinicalMlClient.test.ts src/domain/cardExtractor.ts src/domain/cardProseExtractor.ts src/db/db.ts src/db/flashcards.ts src/components/flashcards/FlashcardLivePreview.tsx src/components/flashcards/GenerateFlashcardsModal.tsx src/components/tree/FolderExplorerView.tsx src/components/settings/AiSettingsModal.tsx src/App.tsx`
4. `Set-Location app; npm run build`

Expected: All unit tests pass, E2E test passes, 0 lint errors/warnings on touched files, and `vite build` succeeds cleanly.

- [ ] **Step 3: Commit**

```bash
git add app/e2e/clinical-ml-decks.spec.ts
git commit -m "test(e2e): validar flujo de mazos ML Clínico ONNX por artículo y carpeta"
```
