import { normalizePharmaText } from './catalog'
import type {
  CatalogStore,
  CombinationProduct,
  DrugEntry,
  HttpFetcher,
  IngestResult,
} from './types'

export interface OnlineIngestorOptions {
  fetcher?: HttpFetcher
  timeoutMs?: number
  cimaProxyBaseUrl?: string
}

export interface OnlineIngestor {
  fetchRxNormAndAtc: (
    drugQuery: string,
  ) => Promise<{ rxcui?: string; atcCodes: string[]; warning?: string }>
  fetchCimaAemps: (drugQuery: string) => Promise<{
    inn?: string
    atcCodes: string[]
    synonyms: string[]
    monographText?: DrugEntry['monographText']
    referenceUrl?: string
    warning?: string
  }>
  fetchOpenFdaLabel: (drugQuery: string) => Promise<{
    monographText?: DrugEntry['monographText']
    referenceUrl?: string
    warning?: string
  }>
  ingestDrug: (drugQuery: string, store: CatalogStore) => Promise<IngestResult>
}

function defaultFetcher(): HttpFetcher {
  return async (url, init) => {
    const res = await globalThis.fetch(url, init)
    return {
      ok: res.ok,
      status: res.status,
      json: () => res.json(),
    }
  }
}

async function fetchJsonWithTimeout(
  fetcher: HttpFetcher,
  url: string,
  timeoutMs: number,
): Promise<{ ok: true; data: unknown } | { ok: false; warning: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetcher(url, { signal: controller.signal })
    if (!res.ok) {
      return { ok: false, warning: `HTTP ${res.status} al consultar ${url}` }
    }
    const data = await res.json()
    return { ok: true, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, warning: `Fallo de red/timeout al consultar ${url}: ${message}` }
  } finally {
    clearTimeout(timer)
  }
}

function toDrugIdSlug(name: string): string {
  return normalizePharmaText(name).replace(/\s+/g, '-')
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null
}

function readStringArray(val: unknown): string[] {
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === 'string') : []
}

/**
 * Crea un adaptador asíncrono desacoplado para ingerir y cachear fichas desde APIs abiertas gratuitas.
 */
export function createOnlineIngestor(options: OnlineIngestorOptions = {}): OnlineIngestor {
  const fetcher = options.fetcher ?? defaultFetcher()
  const timeoutMs = options.timeoutMs ?? 8000
  const cimaBase = (options.cimaProxyBaseUrl ?? 'https://cima.aemps.es/cima/rest').replace(
    /\/+$/,
    '',
  )

  const fetchRxNormAndAtc: OnlineIngestor['fetchRxNormAndAtc'] = async (drugQuery) => {
    const encoded = encodeURIComponent(drugQuery.trim())
    const rxcuiRes = await fetchJsonWithTimeout(
      fetcher,
      `https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encoded}`,
      timeoutMs,
    )
    if (!rxcuiRes.ok) {
      return { atcCodes: [], warning: rxcuiRes.warning }
    }

    let rxcui: string | undefined
    if (isRecord(rxcuiRes.data) && isRecord(rxcuiRes.data.idGroup)) {
      const ids = readStringArray(rxcuiRes.data.idGroup.rxnormId)
      rxcui = ids[0]
    }

    if (!rxcui) {
      const approxRes = await fetchJsonWithTimeout(
        fetcher,
        `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encoded}&maxEntries=1`,
        timeoutMs,
      )
      if (approxRes.ok && isRecord(approxRes.data) && isRecord(approxRes.data.approximateGroup)) {
        const candidates = approxRes.data.approximateGroup.candidate
        if (Array.isArray(candidates) && isRecord(candidates[0]) && typeof candidates[0].rxcui === 'string') {
          rxcui = candidates[0].rxcui
        }
      }
    }

    if (!rxcui) {
      return { atcCodes: [] }
    }

    const classRes = await fetchJsonWithTimeout(
      fetcher,
      `https://rxnav.nlm.nih.gov/REST/rxclass/class/byRxcui.json?rxcui=${encodeURIComponent(rxcui)}&relaSource=ATC`,
      timeoutMs,
    )
    if (!classRes.ok) {
      return { rxcui, atcCodes: [], warning: classRes.warning }
    }

    const atcCodes: string[] = []
    if (isRecord(classRes.data) && isRecord(classRes.data.rxclassDrugInfoList)) {
      const list = classRes.data.rxclassDrugInfoList.rxclassDrugInfo
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!isRecord(item) || !isRecord(item.rxclassMinConceptItem)) continue
          const classId = item.rxclassMinConceptItem.classId
          const classType = item.rxclassMinConceptItem.classType
          if (typeof classId === 'string' && (classType === 'ATC5' || classId.length >= 5)) {
            if (!atcCodes.includes(classId.toUpperCase())) {
              atcCodes.push(classId.toUpperCase())
            }
          }
        }
      }
    }

    return { rxcui, atcCodes }
  }

  const fetchCimaAemps: OnlineIngestor['fetchCimaAemps'] = async (drugQuery) => {
    const encoded = encodeURIComponent(drugQuery.trim())
    const listRes = await fetchJsonWithTimeout(
      fetcher,
      `${cimaBase}/medicamentos?nombre=${encoded}`,
      timeoutMs,
    )
    if (!listRes.ok) {
      return { atcCodes: [], synonyms: [], warning: listRes.warning }
    }

    const resultados =
      isRecord(listRes.data) && Array.isArray(listRes.data.resultados)
        ? listRes.data.resultados
        : []
    const first = resultados[0]
    if (!isRecord(first) || typeof first.nregistro !== 'string') {
      return { atcCodes: [], synonyms: [] }
    }

    const detailUrl = `${cimaBase}/medicamento?nregistro=${encodeURIComponent(first.nregistro)}`
    const detailRes = await fetchJsonWithTimeout(fetcher, detailUrl, timeoutMs)
    if (!detailRes.ok || !isRecord(detailRes.data)) {
      return {
        atcCodes: [],
        synonyms: [],
        warning: detailRes.ok ? 'Respuesta inválida de CIMA' : detailRes.warning,
      }
    }

    const data = detailRes.data
    const atcCodes: string[] = []
    if (Array.isArray(data.atcs)) {
      for (const atc of data.atcs) {
        if (isRecord(atc) && typeof atc.codigo === 'string') {
          atcCodes.push(atc.codigo.toUpperCase())
        }
      }
    }

    const synonyms: string[] = []
    if (typeof data.nombre === 'string') {
      synonyms.push(data.nombre)
    }

    let inn: string | undefined
    if (isRecord(data.vtm) && typeof data.vtm.nombre === 'string') {
      inn = data.vtm.nombre
    } else if (
      Array.isArray(data.principiosActivos) &&
      isRecord(data.principiosActivos[0]) &&
      typeof data.principiosActivos[0].nombre === 'string'
    ) {
      inn = data.principiosActivos[0].nombre
    }

    let indicationsSummary: string | undefined
    if (Array.isArray(data.secciones)) {
      const titles = data.secciones
        .filter((s): s is Record<string, unknown> => isRecord(s) && typeof s.titulo === 'string')
        .map((s) => s.titulo as string)
      if (titles.length > 0) {
        indicationsSummary = titles.join(' | ')
      }
    }

    return {
      inn,
      atcCodes,
      synonyms,
      monographText: indicationsSummary ? { indications: indicationsSummary } : undefined,
      referenceUrl: `https://cima.aemps.es/cima/publico/detalle.html?nregistro=${encodeURIComponent(first.nregistro)}`,
    }
  }

  const fetchOpenFdaLabel: OnlineIngestor['fetchOpenFdaLabel'] = async (drugQuery) => {
    const clean = encodeURIComponent(`"${drugQuery.trim()}"`)
    const url = `https://api.fda.gov/drug/label.json?search=${clean}&limit=1`
    const res = await fetchJsonWithTimeout(fetcher, url, timeoutMs)
    if (!res.ok) {
      return { warning: res.warning }
    }
    if (!isRecord(res.data) || !Array.isArray(res.data.results) || !isRecord(res.data.results[0])) {
      return {}
    }

    const first = res.data.results[0]
    const indications = readStringArray(first.indications_and_usage)[0]
    const contraindications = readStringArray(first.contraindications)[0]
    const interactions = readStringArray(first.drug_interactions)[0]

    if (!indications && !contraindications && !interactions) {
      return {}
    }

    return {
      monographText: {
        indications,
        contraindications,
        interactions,
      },
      referenceUrl: url,
    }
  }

  const ingestDrug: OnlineIngestor['ingestDrug'] = async (drugQuery, store) => {
    if (!drugQuery.trim()) {
      return {
        status: 'not_found',
        warnings: ['Consulta farmacológica vacía.'],
      }
    }

    const warnings: string[] = []
    const [rxResult, cimaResult] = await Promise.all([
      fetchRxNormAndAtc(drugQuery),
      fetchCimaAemps(drugQuery),
    ])

    if (rxResult.warning) warnings.push(rxResult.warning)
    if (cimaResult.warning) warnings.push(cimaResult.warning)

    let openFdaResult: Awaited<ReturnType<typeof fetchOpenFdaLabel>> | undefined
    if (!cimaResult.monographText && cimaResult.atcCodes.length === 0) {
      openFdaResult = await fetchOpenFdaLabel(drugQuery)
      if (openFdaResult.warning) warnings.push(openFdaResult.warning)
    }

    const mergedAtc = Array.from(new Set([...rxResult.atcCodes, ...cimaResult.atcCodes]))
    const hasCimaData = Boolean(cimaResult.inn || cimaResult.monographText || cimaResult.atcCodes.length > 0)
    const hasOpenFdaData = Boolean(openFdaResult?.monographText)
    const hasRxData = mergedAtc.length > 0

    if (!hasCimaData && !hasOpenFdaData && !hasRxData) {
      const status = warnings.length > 0 ? 'offline_or_error' : 'not_found'
      return { status, warnings }
    }

    const displayInn = cimaResult.inn?.trim() || drugQuery.trim()
    const monographFromOpenFda = !cimaResult.monographText && hasOpenFdaData
    const source: DrugEntry['provenance']['source'] = monographFromOpenFda
      ? 'openfda'
      : hasCimaData
        ? 'cima'
        : hasOpenFdaData
          ? 'openfda'
          : 'rxclass'

    const entry: DrugEntry = {
      id: toDrugIdSlug(displayInn),
      inn: displayInn.charAt(0).toUpperCase() + displayInn.slice(1).toLowerCase(),
      atcCodes: mergedAtc,
      synonyms: Array.from(new Set([drugQuery.trim(), ...cimaResult.synonyms])),
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: cimaResult.monographText ?? openFdaResult?.monographText,
      coverage: {
        hasStructuredIndications: false,
        hasCypProfile: false,
      },
      provenance: {
        source,
        fetchedAt: new Date().toISOString(),
        referenceUrl: monographFromOpenFda
          ? openFdaResult?.referenceUrl
          : cimaResult.referenceUrl ?? openFdaResult?.referenceUrl,
      },
    }

    await store.saveDrugEntry(entry)

    return {
      status: warnings.length > 0 || !hasCimaData ? 'partial' : 'ok',
      drugEntry: entry,
      warnings,
    }
  }

  return {
    fetchRxNormAndAtc,
    fetchCimaAemps,
    fetchOpenFdaLabel,
    ingestDrug,
  }
}

export function createInMemoryCatalogStore(initialEntries: readonly DrugEntry[] = []): CatalogStore {
  const entries = new Map<string, DrugEntry>(initialEntries.map((e) => [e.id, e]))

  return {
    load: async () => Array.from(entries.values()),
    saveDrugEntry: async (entry) => {
      entries.set(entry.id, entry)
    },
  }
}

/**
 * Transforma listados CSV del ISP Chile (delimitados por `;` o `,`) en fármacos y combinaciones locales.
 */
export function parseIspChileCsv(csvText: string): {
  drugs: DrugEntry[]
  combinations: CombinationProduct[]
  skippedRows: number
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) {
    return { drugs: [], combinations: [], skippedRows: 0 }
  }

  const delimiter = lines[0].includes(';') ? ';' : ','
  const headers = lines[0].split(delimiter).map((h) => normalizePharmaText(h))
  const productIdx = headers.findIndex((h) => h.includes('producto') || h.includes('nombre'))
  const ingredientIdx = headers.findIndex((h) => h.includes('principio') || h.includes('activo'))

  if (productIdx === -1 || ingredientIdx === -1) {
    return { drugs: [], combinations: [], skippedRows: lines.length - 1 }
  }

  const drugMap = new Map<string, DrugEntry>()
  const comboMap = new Map<string, CombinationProduct>()
  let skippedRows = 0

  for (const line of lines.slice(1)) {
    const cols = line.split(delimiter).map((c) => c.trim())
    const product = cols[productIdx] ?? ''
    const rawIngredients = cols[ingredientIdx] ?? ''
    if (!product || !rawIngredients) {
      skippedRows += 1
      continue
    }

    const parts = rawIngredients
      .split(/[+/]/)
      .map((p) => p.trim())
      .filter(Boolean)

    if (parts.length === 1) {
      const id = toDrugIdSlug(parts[0])
      if (!id) {
        skippedRows += 1
        continue
      }
      const existing = drugMap.get(id)
      if (existing) {
        if (!existing.synonyms.includes(product)) existing.synonyms.push(product)
      } else {
        drugMap.set(id, {
          id,
          inn: parts[0],
          atcCodes: [],
          synonyms: [product],
          cypRoles: [],
          acbScore: 0,
          indications: [],
          coverage: { hasStructuredIndications: false, hasCypProfile: false },
          provenance: { source: 'isp_cens' },
        })
      }
      continue
    }

    const componentDrugIds = Array.from(new Set(parts.map((p) => toDrugIdSlug(p)).filter(Boolean)))
    const comboId = toDrugIdSlug(product)
    if (componentDrugIds.length < 2 || !comboId) {
      skippedRows += 1
      continue
    }

    const existingCombo = comboMap.get(comboId)
    if (existingCombo) {
      if (!existingCombo.synonyms.includes(product)) {
        existingCombo.synonyms.push(product)
      }
    } else {
      comboMap.set(comboId, {
        id: comboId,
        displayName: product,
        synonyms: [product],
        componentDrugIds,
        provenance: { source: 'isp_cens' },
      })
    }
  }

  return {
    drugs: Array.from(drugMap.values()),
    combinations: Array.from(comboMap.values()),
    skippedRows,
  }
}
