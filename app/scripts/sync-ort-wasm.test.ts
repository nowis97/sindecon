import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { syncOrtWasm } from './sync-ort-wasm.mjs'

describe('syncOrtWasm', () => {
  it('copia solo variantes estándar y .jspi. (.wasm y .mjs), ignorando .asyncify., .jsep. y .map', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ort-sync-'))
    try {
      const src = path.join(tmp, 'src')
      const dst = path.join(tmp, 'dst')
      fs.mkdirSync(src)
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.wasm'), 'wasm-bin')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.mjs'), 'mjs-bin')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.jspi.wasm'), 'jspi-wasm-bin')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.jspi.mjs'), 'jspi-mjs-bin')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.asyncify.wasm'), 'too-big')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.asyncify.mjs'), 'too-big')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.jsep.wasm'), 'too-big')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.jsep.mjs'), 'too-big')
      fs.writeFileSync(path.join(src, 'ort.min.js.map'), 'ignored')

      const copied = syncOrtWasm(src, dst)
      expect(copied.sort()).toEqual([
        'ort-wasm-simd-threaded.jspi.mjs',
        'ort-wasm-simd-threaded.jspi.wasm',
        'ort-wasm-simd-threaded.mjs',
        'ort-wasm-simd-threaded.wasm',
      ])
      expect(fs.readdirSync(dst).sort()).toEqual([
        'ort-wasm-simd-threaded.jspi.mjs',
        'ort-wasm-simd-threaded.jspi.wasm',
        'ort-wasm-simd-threaded.mjs',
        'ort-wasm-simd-threaded.wasm',
      ])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('elimina binarios ort-wasm* obsoletos previamente copiados en targetDir', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ort-prune-'))
    try {
      const src = path.join(tmp, 'src')
      const dst = path.join(tmp, 'dst')
      fs.mkdirSync(src)
      fs.mkdirSync(dst)
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.wasm'), 'wasm-bin')
      fs.writeFileSync(path.join(src, 'ort-wasm-simd-threaded.mjs'), 'mjs-bin')
      fs.writeFileSync(path.join(dst, 'ort-wasm-simd-threaded.asyncify.wasm'), 'stale')
      fs.writeFileSync(path.join(dst, 'ort-wasm-simd-threaded.jsep.mjs'), 'stale')

      syncOrtWasm(src, dst)
      expect(fs.readdirSync(dst).sort()).toEqual([
        'ort-wasm-simd-threaded.mjs',
        'ort-wasm-simd-threaded.wasm',
      ])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('retorna [] sin fallar si sourceDir no existe', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ort-missing-'))
    try {
      const copied = syncOrtWasm(path.join(tmp, 'does-not-exist'), path.join(tmp, 'dst'))
      expect(copied).toEqual([])
      expect(fs.existsSync(path.join(tmp, 'dst'))).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
