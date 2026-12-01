export interface RasterizeOptions {
  mockRasterize?: (
    svg: string,
    scale: number
  ) => Promise<{ buffer: ArrayBuffer; width: number; height: number }>
}

let mermaidRenderQueue: Promise<void> = Promise.resolve()

/** Cola secuencial compartida para evitar colisiones internas en el DOM global de Mermaid. */
export function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidRenderQueue.then(task, task)
  mermaidRenderQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

async function getMermaidForPngExport() {
  const m = await import('mermaid')
  const mermaid = m.default || m
  // Desactivar htmlLabels evita <foreignObject>, que contamina el Canvas (SecurityError) al exportar a PNG
  mermaid.initialize?.({
    startOnLoad: false,
    theme: 'neutral',
    fontFamily: 'Inter, sans-serif',
    securityLevel: 'loose',
    htmlLabels: false,
    flowchart: { htmlLabels: false, useMaxWidth: false },
    class: { htmlLabels: false },
    sequence: { useMaxWidth: false },
    state: { useMaxWidth: false },
  })
  return mermaid
}

function extractLinesFromForeignObject(fo: Element): string[] {
  const rawHtml = fo.innerHTML || ''
  const withBreaks = rawHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")

  return withBreaks
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
}

/**
 * Limpia el SVG generado por Mermaid para rasterización segura en Canvas:
 * - Convierte cualquier <foreignObject> residual a <text>/<tspan> SVG nativo (evita Canvas tainted).
 * - Fija dimensiones numéricas explícitas desde viewBox para no depender de width="100%".
 */
export function sanitizeMermaidSvgForRaster(svgString: string): string {
  if (!svgString || !svgString.trim()) return svgString

  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') {
    return svgString.replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
  }

  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(svgString, 'image/svg+xml')
    const svgEl = doc.documentElement
    if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
      return svgString.replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    }

    if (!svgEl.getAttribute('xmlns')) {
      svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    }

    const viewBoxAttr = svgEl.getAttribute('viewBox')
    if (viewBoxAttr) {
      const parts = viewBoxAttr
        .trim()
        .split(/[\s,]+/)
        .map((n) => Number(n))
      if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
        svgEl.setAttribute('width', String(Math.ceil(parts[2])))
        svgEl.setAttribute('height', String(Math.ceil(parts[3])))
      }
    }

    const styleAttr = svgEl.getAttribute('style')
    if (styleAttr) {
      const cleanedStyle = styleAttr.replace(/max-width\s*:[^;]+;?/gi, '').trim()
      if (cleanedStyle) svgEl.setAttribute('style', cleanedStyle)
      else svgEl.removeAttribute('style')
    }

    const SVG_NS = 'http://www.w3.org/2000/svg'
    const foreignObjects = Array.from(svgEl.getElementsByTagName('foreignObject'))
    for (const fo of foreignObjects) {
      const lines = extractLinesFromForeignObject(fo)
      const parent = fo.parentNode
      if (!parent) continue

      if (lines.length > 0) {
        const x = Number(fo.getAttribute('x') || '0')
        const y = Number(fo.getAttribute('y') || '0')
        const w = Number(fo.getAttribute('width') || '120')
        const h = Number(fo.getAttribute('height') || '32')

        const textEl = doc.createElementNS(SVG_NS, 'text')
        const centerX = Number.isFinite(x + w / 2) ? x + w / 2 : 0
        const fontSize = 12
        const lineHeight = 14
        const totalTextHeight = lines.length * lineHeight
        const startY =
          (Number.isFinite(y + h / 2) ? y + h / 2 : 0) - totalTextHeight / 2 + fontSize * 0.85

        textEl.setAttribute('x', String(centerX))
        textEl.setAttribute('y', String(startY))
        textEl.setAttribute('text-anchor', 'middle')
        textEl.setAttribute('font-family', 'Inter, Arial, sans-serif')
        textEl.setAttribute('font-size', String(fontSize))
        textEl.setAttribute('fill', '#1E293B')

        lines.forEach((line, idx) => {
          const tspan = doc.createElementNS(SVG_NS, 'tspan')
          tspan.setAttribute('x', String(centerX))
          tspan.setAttribute('dy', idx === 0 ? '0' : String(lineHeight))
          tspan.textContent = line
          textEl.appendChild(tspan)
        })

        parent.replaceChild(textEl, fo)
      } else {
        parent.removeChild(fo)
      }
    }

    return new XMLSerializer().serializeToString(svgEl)
  } catch {
    return svgString.replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
  }
}

export async function renderMermaidToPngBuffer(
  mermaidCode: string,
  scale: number = 2.5,
  options?: RasterizeOptions
): Promise<{ buffer: ArrayBuffer; width: number; height: number } | null> {
  return enqueueMermaidRender(async () => {
    let mermaid: Awaited<ReturnType<typeof getMermaidForPngExport>> | null = null
    try {
      mermaid = await getMermaidForPngExport()
      const id = `mermaid-gdocs-${Date.now()}-${Math.floor(Math.random() * 10000)}`
      const { svg } = await mermaid.render(id, mermaidCode)
      const cleanSvg = sanitizeMermaidSvgForRaster(svg)

      if (options?.mockRasterize) {
        return await options.mockRasterize(cleanSvg, scale)
      }

      return await rasterizeSvgToPngInBrowser(cleanSvg, scale)
    } catch (error) {
      console.warn('Advertencia clínica: Error al renderizar diagrama Mermaid para Docs/PDF:', error)
      return null
    } finally {
      // Restaurar configuración interactiva para no afectar diagramas posteriores en Vista Lector
      mermaid?.initialize?.({
        startOnLoad: false,
        theme: 'default',
        securityLevel: 'loose',
        htmlLabels: true,
        flowchart: { htmlLabels: true, useMaxWidth: true },
        class: { htmlLabels: true },
        sequence: { useMaxWidth: true },
        state: { useMaxWidth: true },
      })
    }
  })
}

function rasterizeSvgToPngInBrowser(
  svgString: string,
  scale: number
): Promise<{ buffer: ArrayBuffer; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgString)}`
    const img = new Image()

    img.onload = () => {
      try {
        const baseWidth = Math.max(img.naturalWidth || 600, 1)
        const baseHeight = Math.max(img.naturalHeight || 300, 1)
        const targetWidth = Math.round(baseWidth * scale)
        const targetHeight = Math.round(baseHeight * scale)

        const canvas = document.createElement('canvas')
        canvas.width = targetWidth
        canvas.height = targetHeight

        const ctx = canvas.getContext('2d')
        if (!ctx) {
          return reject(new Error('No se pudo obtener el contexto 2D del Canvas'))
        }

        // Fondo blanco para legibilidad en Google Docs y PDF
        ctx.fillStyle = '#FFFFFF'
        ctx.fillRect(0, 0, targetWidth, targetHeight)
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight)

        canvas.toBlob(
          async (blobResult) => {
            if (!blobResult) {
              return reject(new Error('Fallo al convertir Canvas a Blob PNG'))
            }
            const buffer = await blobResult.arrayBuffer()
            resolve({
              buffer,
              width: targetWidth,
              height: targetHeight,
            })
          },
          'image/png',
          0.95
        )
      } catch (e) {
        reject(e)
      }
    }

    img.onerror = () => {
      reject(new Error('Fallo al cargar imagen SVG en el navegador para rasterización'))
    }

    img.src = svgDataUrl
  })
}
