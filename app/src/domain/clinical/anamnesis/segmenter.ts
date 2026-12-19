export const MAX_ANAMNESIS_CHARS = 12_000
export const MAX_ANAMNESIS_SEGMENTS = 200

const DOT_TOKEN = '\u0000'
const ABBREVIATIONS_RE =
  /(?:\b(?:dr|dra|sr|sra|ej|aprox|m[aá]x|m[ií]n|hrs|hr|etc|vs)|(?:\b|\d)(?:mg|kg|cm|mm))\./gi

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
