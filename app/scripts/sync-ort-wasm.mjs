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
  }
}
