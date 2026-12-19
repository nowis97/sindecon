import { DEFAULT_CLINICAL_NER_MODEL } from '../../db/flashcards'
import type {
  ClinicalMlBackend,
  ClinicalMlProgress,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from './clinicalMlTypes'

export const EMBEDDING_MODEL_ID = 'Xenova/multilingual-e5-small'
export const ZERO_SHOT_MODEL_ID = 'Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7'
const TRANSFORMERS_CACHE_NAME = 'transformers-cache'

function matchesModelUrl(url: string, modelId: string): boolean {
  const normalized = modelId.trim().replace(/^\/+|\/+$/g, '')
  if (!normalized) return false
  return url.includes(`/${normalized}/`) || url.endsWith(`/${normalized}`)
}

interface PendingRequest {
  resolve: (value: WorkerResponseMessage & { ok: true }) => void
  reject: (reason?: unknown) => void
  onProgress?: (progress: ClinicalMlProgress) => void
}

let sharedWorker: Worker | null = null
let nextRequestId = 1
const pendingRequests = new Map<number, PendingRequest>()

function defaultWorkerFactory(): Worker {
  return new Worker(new URL('../../workers/clinicalMl.worker.ts', import.meta.url), { type: 'module' })
}

function rejectAllPending(error: Error): void {
  const entries = Array.from(pendingRequests.values())
  pendingRequests.clear()
  for (const pending of entries) {
    pending.reject(error)
  }
}

function getOrCreateWorker(makeWorker: () => Worker): Worker {
  if (sharedWorker) return sharedWorker
  const worker = makeWorker()

  worker.onmessage = (ev: MessageEvent<WorkerResponseMessage>) => {
    const data = ev.data
    if (!data) return
    if ('type' in data && data.type === 'PROGRESS') {
      const notified = new Set<(progress: ClinicalMlProgress) => void>()
      for (const pending of pendingRequests.values()) {
        if (pending.onProgress && !notified.has(pending.onProgress)) {
          notified.add(pending.onProgress)
          pending.onProgress(data.progress)
        }
      }
      return
    }

    const pending = pendingRequests.get(data.id)
    if (!pending) return
    pendingRequests.delete(data.id)
    if (data.ok) {
      pending.resolve(data)
    } else {
      pending.reject(new Error(data.error))
    }
  }

  worker.onerror = (err: ErrorEvent) => {
    const message = err?.message || 'Fallo en el Web Worker ML'
    if (sharedWorker === worker) {
      sharedWorker = null
    }
    try {
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
    } catch {
      // noop
    }
    rejectAllPending(new Error(message))
  }

  sharedWorker = worker
  return worker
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
    const worker = getOrCreateWorker(makeWorker)
    const id = nextRequestId++

    return new Promise<T>((resolve, reject) => {
      pendingRequests.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        onProgress: options?.onProgress,
      })
      try {
        worker.postMessage(buildPayload(id))
      } catch (err) {
        pendingRequests.delete(id)
        reject(err instanceof Error ? err : new Error('No se pudo enviar mensaje al Web Worker ML'))
      }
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
      return res.entities
    },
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
  }
}

export async function disposeClinicalMlWorker(): Promise<void> {
  const worker = sharedWorker
  sharedWorker = null
  rejectAllPending(new Error('Ejecución ML cancelada.'))
  if (!worker) return
  try {
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
  } catch {
    // noop
  }
}

export async function hasClinicalMlModelsCached(
  nerModelId = DEFAULT_CLINICAL_NER_MODEL,
): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  const targetNer = nerModelId.trim() || DEFAULT_CLINICAL_NER_MODEL
  try {
    if (!(await caches.has(TRANSFORMERS_CACHE_NAME))) return false
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const keys = await cache.keys()
    const isOnnxFile = (url: string) => /\.onnx(?:[?#]|$)/i.test(url)
    const hasEmbed = keys.some((req) => matchesModelUrl(req.url, EMBEDDING_MODEL_ID) && isOnnxFile(req.url))
    const hasNer = keys.some((req) => matchesModelUrl(req.url, targetNer) && isOnnxFile(req.url))
    const hasZeroShot = keys.some(
      (req) => matchesModelUrl(req.url, ZERO_SHOT_MODEL_ID) && isOnnxFile(req.url),
    )
    return hasEmbed || hasNer || hasZeroShot
  } catch {
    return false
  }
}

export async function hasEmbeddingModelCached(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    if (!(await caches.has(TRANSFORMERS_CACHE_NAME))) return false
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const keys = await cache.keys()
    return keys.some(
      (req) => matchesModelUrl(req.url, EMBEDDING_MODEL_ID) && /\.onnx(?:[?#]|$)/i.test(req.url),
    )
  } catch {
    return false
  }
}

export async function hasZeroShotModelCached(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    if (!(await caches.has(TRANSFORMERS_CACHE_NAME))) return false
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const keys = await cache.keys()
    return keys.some(
      (req) => matchesModelUrl(req.url, ZERO_SHOT_MODEL_ID) && /\.onnx(?:[?#]|$)/i.test(req.url),
    )
  } catch {
    return false
  }
}

export async function clearClinicalMlCache(
  nerModelId = DEFAULT_CLINICAL_NER_MODEL,
): Promise<void> {
  await disposeClinicalMlWorker()
  if (typeof caches === 'undefined') return
  const targetNer = nerModelId.trim() || DEFAULT_CLINICAL_NER_MODEL
  try {
    if (!(await caches.has(TRANSFORMERS_CACHE_NAME))) return
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME)
    const keys = await cache.keys()
    await Promise.all(
      keys
        .filter(
          (req) =>
            matchesModelUrl(req.url, EMBEDDING_MODEL_ID) ||
            matchesModelUrl(req.url, targetNer) ||
            matchesModelUrl(req.url, ZERO_SHOT_MODEL_ID),
        )
        .map((req) => cache.delete(req)),
    )
  } catch {
    // Silenciar errores de almacenamiento restringido
  }
}
