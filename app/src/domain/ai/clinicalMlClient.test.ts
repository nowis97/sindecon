import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createWorkerClinicalMlBackend,
  disposeClinicalMlWorker,
  hasClinicalMlModelsCached,
  hasZeroShotModelCached,
  clearClinicalMlCache,
  EMBEDDING_MODEL_ID,
  ZERO_SHOT_MODEL_ID,
} from './clinicalMlClient'
import {
  alignNerEntitiesToSentence,
  type ClinicalMlProgress,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
} from './clinicalMlTypes'

class FakeWorker {
  onmessage: ((ev: MessageEvent<WorkerResponseMessage>) => void) | null = null
  onerror: ((ev: ErrorEvent) => void) | null = null
  posted: WorkerRequestMessage[] = []
  terminated = false
  autoRespond = true

  postMessage(msg: WorkerRequestMessage) {
    this.posted.push(msg)
    if (!this.autoRespond) return
    queueMicrotask(() => {
      if (msg.type === 'EMBED_BATCH') {
        this.emitProgress({
          stage: 'inferring',
          model: 'embeddings',
          text: 'Calculando embeddings…',
          progress: 0.5,
        })
        this.emitMessage({
          id: msg.id,
          ok: true,
          type: 'EMBED_BATCH',
          vectors: msg.texts.map(() => [1, 0, 0]),
        })
      } else if (msg.type === 'NER_BATCH') {
        this.emitMessage({
          id: msg.id,
          ok: true,
          type: 'NER_BATCH',
          entities: msg.sentences.map(() => [
            { word: 'haloperidol', entity_group: 'CHEM', score: 0.98, start: 3, end: 14 },
          ]),
        })
      } else if (msg.type === 'DISPOSE') {
        this.emitMessage({ id: msg.id, ok: true, type: 'DISPOSE' })
      }
    })
  }

  emitMessage(data: WorkerResponseMessage) {
    this.onmessage?.({ data } as MessageEvent<WorkerResponseMessage>)
  }

  emitProgress(progress: ClinicalMlProgress) {
    this.emitMessage({ id: -1, type: 'PROGRESS', progress })
  }

  emitError(message: string) {
    this.onerror?.({ message } as ErrorEvent)
  }

  terminate() {
    this.terminated = true
  }
}

describe('alignNerEntitiesToSentence', () => {
  it('preserva offsets finitos válidos sin reescribirlos', () => {
    const sentence = 'El haloperidol IV prolonga QT.'
    const aligned = alignNerEntitiesToSentence(sentence, [
      { word: 'haloperidol', entity_group: 'CHEM', score: 0.99, start: 3, end: 14 },
    ])
    expect(aligned).toEqual([
      { word: 'haloperidol', entity_group: 'CHEM', score: 0.99, start: 3, end: 14 },
    ])
  })

  it('resuelve offsets repetidos de izquierda a derecha de forma monotónica', () => {
    const sentence = 'Iniciar haloperidol IV; evitar haloperidol oral.'
    const aligned = alignNerEntitiesToSentence(sentence, [
      { word: 'haloperidol', entity_group: 'CHEM', score: 0.95 },
      { word: 'haloperidol', entity: 'CHEM', score: 0.92 },
    ])

    expect(aligned).toEqual([
      { word: 'haloperidol', entity_group: 'CHEM', score: 0.95, start: 8, end: 19 },
      { word: 'haloperidol', entity_group: 'CHEM', score: 0.92, start: 31, end: 42 },
    ])
  })

  it('resuelve offsets con trim, fallback case-insensitive, fallback global y omite entidades sin coincidencia o vacías', () => {
    const sentence = 'Iniciar Haloperidol IV en QT largo.'
    const aligned = alignNerEntitiesToSentence(sentence, [
      { word: ' haloperidol ', entity_group: 'CHEM', score: 0.95 },
      { word: '   ', entity_group: 'CHEM', score: 0.5 },
      { word: 'QT largo', entity_group: 'DISO', score: 0.91 },
      { word: 'Iniciar', entity: 'PROC', score: 0.85 },
      { word: 'inexistente', score: 0.5 },
      { word: 'IV', entity_group: 'ROUTE', score: 0.88, start: 1.5, end: 2.5 },
    ])

    expect(aligned).toEqual([
      { word: 'Haloperidol', entity_group: 'CHEM', score: 0.95, start: 8, end: 19 },
      { word: 'QT largo', entity_group: 'DISO', score: 0.91, start: 26, end: 34 },
      { word: 'Iniciar', entity_group: 'PROC', score: 0.85, start: 0, end: 7 },
      { word: 'IV', entity_group: 'ROUTE', score: 0.88, start: 20, end: 22 },
    ])
  })
})

describe('clinicalMlClient', () => {
  beforeEach(async () => {
    await disposeClinicalMlWorker()
    vi.restoreAllMocks()
  })

  afterEach(async () => {
    await disposeClinicalMlWorker()
    vi.unstubAllGlobals()
  })

  it('envía EMBED_BATCH y NER_BATCH al worker con los modelos configurados y reenvía progreso', async () => {
    const fakeWorker = new FakeWorker()
    const progressEvents: ClinicalMlProgress[] = []
    const backend = createWorkerClinicalMlBackend({
      nerModelId: 'nowis97/roberta-es-clinical-trials-ner-onnx',
      onProgress: (p) => progressEvents.push(p),
      workerFactory: () => fakeWorker as unknown as Worker,
    })

    const vecs = await backend.embed(['Agitación'], 'passage: ')
    const ents = await backend.ner(['El haloperidol IV prolonga QT.'])

    expect(vecs).toEqual([[1, 0, 0]])
    expect(ents[0][0].entity_group).toBe('CHEM')
    expect(progressEvents).toEqual([
      {
        stage: 'inferring',
        model: 'embeddings',
        text: 'Calculando embeddings…',
        progress: 0.5,
      },
    ])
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

  it('resuelve múltiples RPC concurrentes por id aunque respondan fuera de orden', async () => {
    const fakeWorker = new FakeWorker()
    fakeWorker.autoRespond = false
    const backend = createWorkerClinicalMlBackend({
      workerFactory: () => fakeWorker as unknown as Worker,
    })

    const p1 = backend.embed(['uno'], 'query: ')
    const p2 = backend.ner(['Dos mg de morfina.'])

    expect(fakeWorker.posted).toHaveLength(2)
    const [req1, req2] = fakeWorker.posted

    fakeWorker.emitMessage({
      id: req2.id,
      ok: true,
      type: 'NER_BATCH',
      entities: [[{ word: 'morfina', entity_group: 'CHEM', score: 0.97, start: 11, end: 18 }]],
    })
    fakeWorker.emitMessage({
      id: req1.id,
      ok: true,
      type: 'EMBED_BATCH',
      vectors: [[0.5, 0.5]],
    })

    expect(await p1).toEqual([[0.5, 0.5]])
    expect(await p2).toEqual([
      [{ word: 'morfina', entity_group: 'CHEM', score: 0.97, start: 11, end: 18 }],
    ])
  })

  it('rechaza peticiones en vuelo al invocar disposeClinicalMlWorker() y permite recrear worker', async () => {
    const worker1 = new FakeWorker()
    worker1.autoRespond = false
    const worker2 = new FakeWorker()
    let calls = 0

    const backend = createWorkerClinicalMlBackend({
      workerFactory: () => (++calls === 1 ? worker1 : worker2) as unknown as Worker,
    })

    const inFlight = backend.embed(['Agitación'], 'passage: ')
    await disposeClinicalMlWorker()

    await expect(inFlight).rejects.toThrow('Ejecución ML cancelada.')
    expect(worker1.terminated).toBe(true)

    const nextResult = await backend.embed(['Delirium'], 'query: ')
    expect(nextResult).toEqual([[1, 0, 0]])
    expect(calls).toBe(2)
  })

  it('rechaza peticiones pendientes y limpia sharedWorker ante worker.onerror', async () => {
    const worker1 = new FakeWorker()
    worker1.autoRespond = false
    const worker2 = new FakeWorker()
    let calls = 0

    const backend = createWorkerClinicalMlBackend({
      workerFactory: () => (++calls === 1 ? worker1 : worker2) as unknown as Worker,
    })

    const inFlight = backend.ner(['El paciente presenta fiebre.'])
    worker1.emitError('Worker crashed')

    await expect(inFlight).rejects.toThrow('Worker crashed')
    expect(worker1.terminated).toBe(true)

    const recovered = await backend.ner(['Control'])
    expect(recovered[0][0].word).toBe('haloperidol')
    expect(calls).toBe(2)
  })

  it('detecta y limpia modelos cacheados en Cache API', async () => {
    const deleted: string[] = []
    const fakeKeys = [
      'https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/onnx/model_quantized.onnx',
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

  it('no confunde repositorios con prefijo similar en Cache API', async () => {
    const fakeKeys = [
      'https://huggingface.co/nowis97/roberta-es-clinical-trials-ner-onnx-v2/resolve/main/onnx/model_int8.onnx',
    ]
    const fakeCache = {
      keys: async () => fakeKeys.map((url) => new Request(url)),
      delete: async () => true,
    }
    vi.stubGlobal('caches', {
      open: async () => fakeCache,
      has: async () => true,
    })

    expect(await hasClinicalMlModelsCached('nowis97/roberta-es-clinical-trials-ner-onnx')).toBe(false)
  })

  it('retorna false cuando Cache API no existe o no tiene modelos ONNX', async () => {
    vi.stubGlobal('caches', undefined)
    expect(await hasClinicalMlModelsCached()).toBe(false)

    vi.stubGlobal('caches', {
      has: async () => false,
      open: async () => {
        throw new Error('should not open')
      },
    })
    expect(await hasClinicalMlModelsCached()).toBe(false)
  })
})

describe('clinicalMl.worker', () => {
  afterEach(() => {
    vi.doUnmock('@huggingface/transformers')
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  async function loadWorkerHarness(options: {
    hasWebGpu?: boolean
    hasSuspending?: boolean
    pipelineImpl: (
      task: string,
      modelId: string,
      opts: {
        device: 'webgpu' | 'wasm'
        dtype: 'int8' | 'q8'
        progress_callback?: (ev: { status: string; progress?: number }) => void
      },
    ) => Promise<unknown>
  }) {
    vi.resetModules()

    const posted: WorkerResponseMessage[] = []
    const workerSelf: {
      onmessage: ((ev: MessageEvent<WorkerRequestMessage>) => void) | null
      postMessage: (msg: WorkerResponseMessage) => void
    } = {
      onmessage: null,
      postMessage: (msg) => posted.push(msg),
    }

    const mockEnv = {
      allowLocalModels: true,
      useBrowserCache: false,
      backends: {
        onnx: {
          wasm: {
            wasmPaths: undefined as unknown,
          },
        },
      },
    }

    const observedWasmPaths: unknown[] = []
    const pipelineMock = vi.fn(
      async (
        task: string,
        modelId: string,
        opts: {
          device: 'webgpu' | 'wasm'
          dtype: 'int8' | 'q8'
          progress_callback?: (ev: { status: string; progress?: number }) => void
        },
      ) => {
        observedWasmPaths.push(mockEnv.backends.onnx.wasm.wasmPaths)
        return options.pipelineImpl(task, modelId, opts)
      },
    )

    vi.stubGlobal('self', workerSelf)
    vi.stubGlobal('navigator', {
      gpu: options.hasWebGpu ? { requestAdapter: async () => ({}) } : undefined,
    })
    const originalWebAssembly = globalThis.WebAssembly
    vi.stubGlobal(
      'WebAssembly',
      new Proxy(originalWebAssembly, {
        get(target, prop) {
          if (prop === 'Suspending') {
            return options.hasSuspending ? function Suspending() {} : undefined
          }
          return Reflect.get(target, prop, target)
        },
      }),
    )

    vi.doMock('@huggingface/transformers', () => ({
      env: mockEnv,
      pipeline: pipelineMock,
    }))

    await import('../../workers/clinicalMl.worker')

    const dispatch = async (msg: WorkerRequestMessage) => {
      const prevCount = posted.length
      workerSelf.onmessage?.({ data: msg } as MessageEvent<WorkerRequestMessage>)
      await vi.waitFor(() => {
        const hasTerminal = posted
          .slice(prevCount)
          .some((item) => item.id === msg.id)
        if (!hasTerminal) throw new Error('waiting for worker response')
      })
      return posted.slice(prevCount)
    }

    return { dispatch, pipelineMock, observedWasmPaths, mockEnv, workerSelf }
  }

  it('usa JSPI wasmPaths en WebGPU+Suspending, cae a WASM universal si falla y valida tensores planos', async () => {
    const { dispatch, pipelineMock, observedWasmPaths } = await loadWorkerHarness({
      hasWebGpu: true,
      hasSuspending: true,
      pipelineImpl: async (_task, _modelId, opts) => {
        if (opts.device === 'webgpu') {
          throw new Error('WebGPU adapter init failed')
        }
        opts.progress_callback?.({ status: 'progress', progress: 150 })
        opts.progress_callback?.({ status: 'ready' })
        const pipe = async () => ({
          tolist: () => [0.25, 0.75],
        })
        return Object.assign(pipe, { dispose: vi.fn(async () => {}) })
      },
    })

    const messages = await dispatch({
      id: 10,
      type: 'EMBED_BATCH',
      texts: ['Agitación'],
      prefix: 'query: ',
      modelId: EMBEDDING_MODEL_ID,
    })

    expect(pipelineMock).toHaveBeenNthCalledWith(
      1,
      'feature-extraction',
      EMBEDDING_MODEL_ID,
      expect.objectContaining({ device: 'webgpu', dtype: 'q8' }),
    )
    expect(pipelineMock).toHaveBeenNthCalledWith(
      2,
      'feature-extraction',
      EMBEDDING_MODEL_ID,
      expect.objectContaining({ device: 'wasm', dtype: 'q8' }),
    )
    expect(observedWasmPaths).toEqual([
      {
        mjs: '/ort/ort-wasm-simd-threaded.jspi.mjs',
        wasm: '/ort/ort-wasm-simd-threaded.jspi.wasm',
      },
      {
        mjs: '/ort/ort-wasm-simd-threaded.mjs',
        wasm: '/ort/ort-wasm-simd-threaded.wasm',
      },
    ])

    const progressMsgs = messages.filter((m) => m.id === -1 && 'type' in m && m.type === 'PROGRESS')
    expect(progressMsgs[0]).toMatchObject({
      type: 'PROGRESS',
      progress: { stage: 'downloading', model: 'embeddings', progress: 1 },
    })

    expect(messages[messages.length - 1]).toEqual({
      id: 10,
      ok: true,
      type: 'EMBED_BATCH',
      vectors: [[0.25, 0.75]],
    })
  })

  it('usa WASM sin WebGPU aunque falte Suspending, intenta int8->q8 en NER y alinea entidades', async () => {
    const { dispatch, pipelineMock, observedWasmPaths } = await loadWorkerHarness({
      hasWebGpu: true,
      hasSuspending: false,
      pipelineImpl: async (_task, _modelId, opts) => {
        if (opts.dtype === 'int8') {
          const err = new Error('Could not locate file: model_int8.onnx')
          err.name = 'ModelFileNotFoundError'
          throw err
        }
        const pipe = async () => [
          { word: ' haloperidol ', entity_group: 'CHEM', score: 0.96 },
        ]
        return Object.assign(pipe, { dispose: vi.fn(async () => {}) })
      },
    })

    const messages = await dispatch({
      id: 11,
      type: 'NER_BATCH',
      sentences: ['Administrar Haloperidol 5 mg.'],
      modelId: 'custom/ner-quantized-only',
    })

    expect(pipelineMock).toHaveBeenNthCalledWith(
      1,
      'token-classification',
      'custom/ner-quantized-only',
      expect.objectContaining({ device: 'wasm', dtype: 'int8' }),
    )
    expect(pipelineMock).toHaveBeenNthCalledWith(
      2,
      'token-classification',
      'custom/ner-quantized-only',
      expect.objectContaining({ device: 'wasm', dtype: 'q8' }),
    )
    expect(observedWasmPaths[0]).toEqual({
      mjs: '/ort/ort-wasm-simd-threaded.mjs',
      wasm: '/ort/ort-wasm-simd-threaded.wasm',
    })
    expect(messages[messages.length - 1]).toEqual({
      id: 11,
      ok: true,
      type: 'NER_BATCH',
      entities: [
        [{ word: 'Haloperidol', entity_group: 'CHEM', score: 0.96, start: 12, end: 23 }],
      ],
    })
  })

  it('invoca dispose() al cambiar de modelo y en DISPOSE, y resiste fallos de dispose()/mensajes inválidos', async () => {
    const embedDispose = vi.fn(async () => {
      throw new Error('WebGPU device already lost')
    })
    const nerDispose = vi.fn(async () => {})
    const tensorDispose = vi.fn()

    const { dispatch, workerSelf } = await loadWorkerHarness({
      hasWebGpu: false,
      hasSuspending: false,
      pipelineImpl: async (task) => {
        if (task === 'feature-extraction') {
          const pipe = async () => ({
            tolist: () => [[0.1, 0.9]],
            dispose: tensorDispose,
          })
          return Object.assign(pipe, { dispose: embedDispose })
        }
        const pipe = async () => [{ word: 'haloperidol', entity_group: 'CHEM', score: 0.98 }]
        return Object.assign(pipe, { dispose: nerDispose })
      },
    })

    const embedMsgs = await dispatch({
      id: 20,
      type: 'EMBED_BATCH',
      texts: ['Agitación'],
      prefix: 'query: ',
      modelId: EMBEDDING_MODEL_ID,
    })
    expect(embedMsgs[embedMsgs.length - 1]).toEqual({
      id: 20,
      ok: true,
      type: 'EMBED_BATCH',
      vectors: [[0.1, 0.9]],
    })
    expect(tensorDispose).toHaveBeenCalledTimes(1)

    const nerMsgs = await dispatch({
      id: 21,
      type: 'NER_BATCH',
      sentences: ['Administrar haloperidol IV.'],
      modelId: 'nowis97/roberta-es-clinical-trials-ner-onnx',
    })
    expect(embedDispose).toHaveBeenCalledTimes(1)
    expect(nerMsgs[nerMsgs.length - 1]).toEqual({
      id: 21,
      ok: true,
      type: 'NER_BATCH',
      entities: [
        [{ word: 'haloperidol', entity_group: 'CHEM', score: 0.98, start: 12, end: 23 }],
      ],
    })

    // Mensaje malformado no debe envenenar messageQueue
    workerSelf.onmessage?.({ data: null } as unknown as MessageEvent<WorkerRequestMessage>)

    const disposeMsgs = await dispatch({ id: 22, type: 'DISPOSE' })
    expect(nerDispose).toHaveBeenCalledTimes(1)
    expect(disposeMsgs[disposeMsgs.length - 1]).toEqual({
      id: 22,
      ok: true,
      type: 'DISPOSE',
    })
  })

  it('ejecuta ZERO_SHOT_BATCH en lotes de 4 con fallback int8->q8 y normaliza respuesta única o arreglo', async () => {
    const pipeCalls: Array<{ input: unknown; labels: unknown; options: unknown }> = []
    const { dispatch, pipelineMock } = await loadWorkerHarness({
      hasWebGpu: false,
      hasSuspending: false,
      pipelineImpl: async (_task, _modelId, opts) => {
        if (opts.dtype === 'int8') {
          const err = new Error('Could not locate file: model_int8.onnx')
          err.name = 'ModelFileNotFoundError'
          throw err
        }
        const pipe = async (input: unknown, labels: unknown, options: unknown) => {
          pipeCalls.push({ input, labels, options })
          const chunk = input as string[]
          if (chunk.length === 1) {
            return { sequence: chunk[0], labels: ['Fármacos', 'Motivo'], scores: [0.91, 0.09] }
          }
          return chunk.map((seq) => ({
            sequence: seq,
            labels: ['Motivo', 'Fármacos'],
            scores: [0.8, 0.2],
          }))
        }
        return Object.assign(pipe, { dispose: vi.fn(async () => {}) })
      },
    })

    const emptyMsgs = await dispatch({
      id: 30,
      type: 'ZERO_SHOT_BATCH',
      texts: [],
      candidateLabels: ['Motivo'],
      modelId: ZERO_SHOT_MODEL_ID,
    })
    expect(emptyMsgs[emptyMsgs.length - 1]).toEqual({
      id: 30,
      ok: true,
      type: 'ZERO_SHOT_BATCH',
      results: [],
    })
    expect(pipelineMock).not.toHaveBeenCalled()

    const msgs = await dispatch({
      id: 31,
      type: 'ZERO_SHOT_BATCH',
      texts: ['uno', 'dos', 'tres', 'cuatro', 'cinco'],
      candidateLabels: ['Motivo', 'Fármacos'],
      hypothesisTemplate: 'Esta frase clínica corresponde a {}.',
      multiLabel: true,
      modelId: ZERO_SHOT_MODEL_ID,
    })

    expect(pipelineMock).toHaveBeenNthCalledWith(
      1,
      'zero-shot-classification',
      ZERO_SHOT_MODEL_ID,
      expect.objectContaining({ device: 'wasm', dtype: 'int8' }),
    )
    expect(pipelineMock).toHaveBeenNthCalledWith(
      2,
      'zero-shot-classification',
      ZERO_SHOT_MODEL_ID,
      expect.objectContaining({ device: 'wasm', dtype: 'q8' }),
    )
    expect(pipeCalls).toEqual([
      {
        input: ['uno', 'dos', 'tres', 'cuatro'],
        labels: ['Motivo', 'Fármacos'],
        options: {
          multi_label: true,
          hypothesis_template: 'Esta frase clínica corresponde a {}.',
        },
      },
      {
        input: ['cinco'],
        labels: ['Motivo', 'Fármacos'],
        options: {
          multi_label: true,
          hypothesis_template: 'Esta frase clínica corresponde a {}.',
        },
      },
    ])

    const progressMsgs = msgs.filter((m) => m.id === -1 && 'type' in m && m.type === 'PROGRESS')
    expect(progressMsgs.some((m) => 'progress' in m && m.progress.model === 'zero_shot' && m.progress.stage === 'inferring')).toBe(true)
    expect(progressMsgs.some((m) => 'progress' in m && m.progress.model === 'zero_shot' && m.progress.stage === 'complete')).toBe(true)

    expect(msgs[msgs.length - 1]).toEqual({
      id: 31,
      ok: true,
      type: 'ZERO_SHOT_BATCH',
      results: [
        { sequence: 'uno', labels: ['Motivo', 'Fármacos'], scores: [0.8, 0.2] },
        { sequence: 'dos', labels: ['Motivo', 'Fármacos'], scores: [0.8, 0.2] },
        { sequence: 'tres', labels: ['Motivo', 'Fármacos'], scores: [0.8, 0.2] },
        { sequence: 'cuatro', labels: ['Motivo', 'Fármacos'], scores: [0.8, 0.2] },
        { sequence: 'cinco', labels: ['Fármacos', 'Motivo'], scores: [0.91, 0.09] },
      ],
    })
  })

  it('libera y descarta el pipeline activo cuando falla la inferencia para recrearlo en el siguiente intento', async () => {
    const failedDispose = vi.fn(async () => {})
    let createCount = 0

    const { dispatch, pipelineMock } = await loadWorkerHarness({
      hasWebGpu: false,
      hasSuspending: false,
      pipelineImpl: async () => {
        createCount += 1
        if (createCount === 1) {
          const brokenPipe = async () => {
            throw new Error('WebGPU device lost')
          }
          return Object.assign(brokenPipe, { dispose: failedDispose })
        }
        const okPipe = async () => ({
          tolist: () => [[0.3, 0.7]],
        })
        return Object.assign(okPipe, { dispose: vi.fn(async () => {}) })
      },
    })

    const failMsgs = await dispatch({
      id: 40,
      type: 'EMBED_BATCH',
      texts: ['Tos'],
      prefix: 'query: ',
      modelId: EMBEDDING_MODEL_ID,
    })
    expect(failMsgs[failMsgs.length - 1]).toEqual({
      id: 40,
      ok: false,
      error: 'WebGPU device lost',
    })
    expect(failedDispose).toHaveBeenCalledTimes(1)

    const retryMsgs = await dispatch({
      id: 41,
      type: 'EMBED_BATCH',
      texts: ['Tos'],
      prefix: 'query: ',
      modelId: EMBEDDING_MODEL_ID,
    })
    expect(pipelineMock).toHaveBeenCalledTimes(2)
    expect(retryMsgs[retryMsgs.length - 1]).toEqual({
      id: 41,
      ok: true,
      type: 'EMBED_BATCH',
      vectors: [[0.3, 0.7]],
    })
  })
})

describe('clinicalMlClient zero-shot support', () => {
  afterEach(async () => {
    await disposeClinicalMlWorker()
    vi.unstubAllGlobals()
  })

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
    expect(sentPayload).toMatchObject({
      type: 'ZERO_SHOT_BATCH',
      modelId: ZERO_SHOT_MODEL_ID,
      hypothesisTemplate: 'Esta frase clínica corresponde a {}.',
      multiLabel: false,
    })
    await disposeClinicalMlWorker()
  })

  it('cubre ZERO_SHOT_MODEL_ID en hasZeroShotModelCached, hasClinicalMlModelsCached y clearClinicalMlCache', async () => {
    const deleted: string[] = []
    const zeroShotOnnxUrl = `https://huggingface.co/${ZERO_SHOT_MODEL_ID}/resolve/main/onnx/model_quantized.onnx`
    const zeroShotConfigUrl = `https://huggingface.co/${ZERO_SHOT_MODEL_ID}/resolve/main/config.json`
    const embedUrl = `https://huggingface.co/${EMBEDDING_MODEL_ID}/resolve/main/onnx/model_quantized.onnx`
    const unrelatedUrl = 'https://huggingface.co/otro/modelo/resolve/main/onnx/model.onnx'

    let currentKeys = [zeroShotConfigUrl, unrelatedUrl]
    const fakeCache = {
      keys: async () => currentKeys.map((url) => new Request(url)),
      delete: async (req: Request) => {
        deleted.push(req.url)
        return true
      },
    }
    vi.stubGlobal('caches', {
      has: async () => true,
      open: async () => fakeCache,
    })

    expect(await hasZeroShotModelCached()).toBe(false)
    expect(await hasClinicalMlModelsCached('nowis97/roberta-es-clinical-trials-ner-onnx')).toBe(false)

    currentKeys = [zeroShotOnnxUrl, zeroShotConfigUrl, unrelatedUrl]
    expect(await hasZeroShotModelCached()).toBe(true)
    expect(await hasClinicalMlModelsCached('nowis97/roberta-es-clinical-trials-ner-onnx')).toBe(true)

    currentKeys = [zeroShotOnnxUrl, zeroShotConfigUrl, embedUrl, unrelatedUrl]
    await clearClinicalMlCache('nowis97/roberta-es-clinical-trials-ner-onnx')
    expect(deleted).toEqual([zeroShotOnnxUrl, zeroShotConfigUrl, embedUrl])

    vi.stubGlobal('caches', undefined)
    expect(await hasZeroShotModelCached()).toBe(false)
  })
})
