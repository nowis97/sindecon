import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Solo las variantes necesarias que respetan el límite de 25 MiB de Cloudflare Workers Static Assets:
// - ort-wasm-simd-threaded.{mjs,wasm} (fallback universal SIMD WASM)
// - ort-wasm-simd-threaded.jspi.{mjs,wasm} (WebGPU + JSEP en navegadores Chromium JSPI)
const ORT_RUNTIME_RE = /^ort-wasm-simd-threaded(?:\.jspi)?\.(?:wasm|mjs)$/
const MAX_CF_ASSET_BYTES = 25 * 1024 * 1024

export function syncOrtWasm(sourceDir, targetDir) {
  if (!fs.existsSync(sourceDir)) {
    return []
  }

  const entries = fs.readdirSync(sourceDir).filter((name) => ORT_RUNTIME_RE.test(name))
  for (const name of entries) {
    const srcPath = path.join(sourceDir, name)
    const { size } = fs.statSync(srcPath)
    if (size > MAX_CF_ASSET_BYTES) {
      throw new Error(
        `[sync-ort-wasm] ${name} (${size} bytes) excede el límite de ${MAX_CF_ASSET_BYTES} bytes de Cloudflare Workers Static Assets.`,
      )
    }
  }

  fs.mkdirSync(targetDir, { recursive: true })
  for (const name of entries) {
    fs.copyFileSync(path.join(sourceDir, name), path.join(targetDir, name))
  }

  const expected = new Set(entries)
  for (const existing of fs.readdirSync(targetDir)) {
    if (existing.startsWith('ort-wasm') && !expected.has(existing)) {
      fs.unlinkSync(path.join(targetDir, existing))
    }
  }

  return entries
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const candidateDist = [
    path.join(appRoot, 'node_modules', 'onnxruntime-web', 'dist'),
    path.join(
      appRoot,
      'node_modules',
      '@huggingface',
      'transformers',
      'node_modules',
      'onnxruntime-web',
      'dist',
    ),
    path.join(appRoot, 'node_modules', '@huggingface', 'transformers', 'dist'),
  ].find(
    (dir) =>
      fs.existsSync(dir) && fs.readdirSync(dir).some((name) => ORT_RUNTIME_RE.test(name)),
  )
  if (candidateDist) {
    syncOrtWasm(candidateDist, path.join(appRoot, 'public', 'ort'))
  } else {
    console.warn(
      '[sync-ort-wasm] No se encontró un directorio dist de onnxruntime-web con binarios ORT WASM compatibles.',
    )
  }
}
