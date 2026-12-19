import { env, pipeline, type ProgressInfo } from '@huggingface/transformers'
import {
  alignNerEntitiesToSentence,
  type ClinicalNerEntity,
  type RawNerEntity,
  type ZeroShotResult,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
} from '../domain/ai/clinicalMlTypes'

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequestMessage>) => void) | null
  postMessage: (msg: WorkerResponseMessage) => void
}

env.allowLocalModels = false
env.useBrowserCache = true

function configureOrtWasmPaths(device: 'webgpu' | 'wasm'): void {
  const wasm = env.backends?.onnx?.wasm
  if (!wasm) return
  wasm.wasmPaths =
    device === 'webgpu'
      ? {
          mjs: '/ort/ort-wasm-simd-threaded.jspi.mjs',
          wasm: '/ort/ort-wasm-simd-threaded.jspi.wasm',
        }
      : {
          mjs: '/ort/ort-wasm-simd-threaded.mjs',
          wasm: '/ort/ort-wasm-simd-threaded.wasm',
        }
}

configureOrtWasmPaths('wasm')

type ActiveKind = 'embeddings' | 'ner' | 'zero_shot' | null

interface DisposablePipeline {
  (input: unknown, ...args: unknown[]): Promise<unknown>
  dispose?: () => Promise<void>
}

let activeKind: ActiveKind = null
let activeModelId: string | null = null
let activePipeline: DisposablePipeline | null = null
let messageQueue: Promise<void> = Promise.resolve()

async function resolveDevice(): Promise<'webgpu' | 'wasm'> {
  try {
    const hasJspi =
      typeof WebAssembly !== 'undefined' &&
      typeof (WebAssembly as { Suspending?: unknown }).Suspending === 'function'
    if (!hasJspi) return 'wasm'

    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown | null> } }).gpu
    if (gpu && (await gpu.requestAdapter())) return 'webgpu'
  } catch {
    // Fallback automático a WASM
  }
  return 'wasm'
}

function postProgress(
  model: 'embeddings' | 'ner' | 'zero_shot',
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
  try {
    if (activePipeline?.dispose) {
      await activePipeline.dispose()
    }
  } catch {
    // Ignorar errores de dispose (p. ej. dispositivo WebGPU ya perdido) para no bloquear el siguiente modelo
  } finally {
    activePipeline = null
    activeKind = null
    activeModelId = null
  }
}

function isMissingModelFileError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return (
    err.name === 'ModelFileNotFoundError' ||
    /\b404\b|not found|entry not found|could not locate file/i.test(err.message)
  )
}

async function loadPipelineWithFallback(
  kind: 'embeddings' | 'ner' | 'zero_shot',
  modelId: string,
): Promise<DisposablePipeline> {
  if (activeKind === kind && activeModelId === modelId && activePipeline) {
    return activePipeline
  }
  await releasePipeline()

  const task =
    kind === 'embeddings'
      ? 'feature-extraction'
      : kind === 'ner'
        ? 'token-classification'
        : 'zero-shot-classification'
  const label =
    kind === 'embeddings'
      ? 'embeddings (e5-small)'
      : kind === 'ner'
        ? 'NER clínico'
        : 'Zero-Shot NLI (mDeBERTa-v3)'
  const preferredDevice = await resolveDevice()
  const devices: ReadonlyArray<'webgpu' | 'wasm'> =
    preferredDevice === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm']
  const dtypes: ReadonlyArray<'int8' | 'q8'> = kind === 'embeddings' ? ['q8'] : ['int8', 'q8']

  const create = async (device: 'webgpu' | 'wasm', dtype: 'int8' | 'q8') => {
    configureOrtWasmPaths(device)
    return (await pipeline(task, modelId, {
      device,
      dtype,
      progress_callback: (ev: ProgressInfo) => {
        if (ev.status === 'progress' && typeof ev.progress === 'number' && Number.isFinite(ev.progress)) {
          const clamped = Math.max(0, Math.min(1, ev.progress / 100))
          postProgress(kind, 'downloading', `Descargando ${label}…`, clamped)
        } else if (ev.status === 'ready') {
          postProgress(kind, 'loading', `Inicializando ${label}…`, 1)
        }
      },
    })) as unknown as DisposablePipeline
  }

  let lastError: unknown = null
  for (const dtype of dtypes) {
    for (const device of devices) {
      try {
        activePipeline = await create(device, dtype)
        activeKind = kind
        activeModelId = modelId
        return activePipeline
      } catch (err) {
        lastError = err
        if (isMissingModelFileError(err)) {
          break
        }
      }
    }
  }

  const detail = lastError instanceof Error ? ` (${lastError.message})` : ''
  throw new Error(`No se pudo cargar el modelo ${label}${detail}.`)
}

async function handleMessage(event: MessageEvent<WorkerRequestMessage>): Promise<void> {
  const msg = event?.data
  if (!msg || typeof msg.id !== 'number') return
  try {
    if (msg.type === 'DISPOSE') {
      await releasePipeline()
      workerScope.postMessage({ id: msg.id, ok: true, type: 'DISPOSE' })
      return
    }

    if (msg.type === 'EMBED_BATCH') {
      if (msg.texts.length === 0) {
        workerScope.postMessage({ id: msg.id, ok: true, type: 'EMBED_BATCH', vectors: [] })
        return
      }
      const pipe = await loadPipelineWithFallback('embeddings', msg.modelId)
      postProgress('embeddings', 'inferring', `Calculando embeddings (${msg.texts.length} textos)…`, 0.5)
      const vectors: number[][] = []
      const batchSize = 16
      for (let i = 0; i < msg.texts.length; i += batchSize) {
        const chunk = msg.texts.slice(i, i + batchSize).map((t) => `${msg.prefix}${t}`)
        const tensor = (await pipe(chunk, { pooling: 'mean', normalize: true })) as {
          tolist?: () => unknown
          dispose?: () => void
        }
        try {
          const rows = tensor.tolist ? tensor.tolist() : []
          if (Array.isArray(rows) && rows.length > 0) {
            if (Array.isArray(rows[0])) {
              vectors.push(...(rows as number[][]))
            } else if (typeof rows[0] === 'number') {
              vectors.push(rows as number[])
            }
          }
        } finally {
          tensor.dispose?.()
        }
      }
      postProgress('embeddings', 'complete', 'Embeddings calculados.', 1)
      workerScope.postMessage({ id: msg.id, ok: true, type: 'EMBED_BATCH', vectors })
      return
    }

    if (msg.type === 'NER_BATCH') {
      if (msg.sentences.length === 0) {
        workerScope.postMessage({ id: msg.id, ok: true, type: 'NER_BATCH', entities: [] })
        return
      }
      const pipe = await loadPipelineWithFallback('ner', msg.modelId)
      postProgress('ner', 'inferring', `Detectando entidades clínicas (${msg.sentences.length} oraciones)…`, 0.5)
      const entities: ClinicalNerEntity[][] = []
      for (const sent of msg.sentences) {
        const res = (await pipe(sent, { aggregation_strategy: 'simple' })) as RawNerEntity[]
        entities.push(alignNerEntitiesToSentence(sent, Array.isArray(res) ? res : []))
      }
      postProgress('ner', 'complete', 'Entidades clínicas detectadas.', 1)
      workerScope.postMessage({ id: msg.id, ok: true, type: 'NER_BATCH', entities })
      return
    }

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
  } catch (err) {
    await releasePipeline()
    const message = err instanceof Error ? err.message : 'Error ejecutando modelo ONNX local.'
    workerScope.postMessage({ id: msg.id, ok: false, error: message })
  }
}

workerScope.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
  messageQueue = messageQueue.then(() => handleMessage(event)).catch(() => {})
}
