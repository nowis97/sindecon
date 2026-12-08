/** Normaliza un vector numérico a norma euclidiana unitaria. */
export function normalizeVector(v: number[]): number[] {
  if (v.length === 0) return []
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) return new Array<number>(v.length).fill(0)
  }
  const norm = Math.hypot(...v)
  if (norm === 0 || !Number.isFinite(norm)) return new Array<number>(v.length).fill(0)
  return v.map((val) => val / norm)
}

/** Producto punto seguro entre dos vectores densos. */
export function dotProduct(a: number[], b: number[]): number {
  let sum = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) sum += a[i] * b[i]
  return sum
}

/** Similitud coseno en [-1, 1] tolerante a vectores sin normalizar o vacíos. */
export function cosineSimilarityDense(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0
  const na = normalizeVector(a)
  const nb = normalizeVector(b)
  return dotProduct(na, nb)
}
