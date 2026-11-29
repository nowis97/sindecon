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
