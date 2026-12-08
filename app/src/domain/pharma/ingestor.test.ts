import { describe, expect, it } from 'vitest'
import { createCatalogIndex, mergeCatalogWithIngested } from './catalog'
import { CORE_PHARMA_CATALOG } from './corePack'
import {
  createInMemoryCatalogStore,
  createOnlineIngestor,
  parseIspChileCsv,
} from './ingestor'
import type { HttpFetcher } from './types'

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

describe('OnlineIngestor', () => {
  it('fetches RxNorm/RxClass ATC codes and CIMA AEMPS Spanish monograph via proxy and stores offline copy', async () => {
    const requestedUrls: string[] = []
    const mockFetcher: HttpFetcher = async (url) => {
      requestedUrls.push(url)
      if (url.includes('rxnav.nlm.nih.gov/REST/rxcui.json')) {
        return jsonResponse({ idGroup: { rxnormId: ['5640'] } })
      }
      if (url.includes('rxnav.nlm.nih.gov/REST/rxclass/class/byRxcui.json')) {
        return jsonResponse({
          rxclassDrugInfoList: {
            rxclassDrugInfo: [
              {
                rxclassMinConceptItem: {
                  classId: 'M01AE01',
                  className: 'Ibuprofen',
                  classType: 'ATC5',
                },
              },
            ],
          },
        })
      }
      if (url.includes('https://proxy.example/cima/medicamentos')) {
        return jsonResponse({
          resultados: [{ nregistro: '67939', nombre: 'IBUPROFENO CINFA 600 MG' }],
        })
      }
      if (url.includes('https://proxy.example/cima/medicamento?nregistro=67939')) {
        return jsonResponse({
          nregistro: '67939',
          nombre: 'IBUPROFENO CINFA 600 MG',
          vtm: { id: 1025, nombre: 'ibuprofeno' },
          principiosActivos: [{ codigo: 1152, nombre: 'IBUPROFENO', cantidad: '600', unidad: 'MG' }],
          atcs: [{ codigo: 'M01AE01', nivel: 5, nombre: 'Ibuprofeno' }],
          secciones: [
            { seccion: 1, titulo: '1. Qué es IBUPROFENO y para qué se utiliza' },
            { seccion: 2, titulo: '2. Qué necesita saber antes de empezar a tomar IBUPROFENO' },
          ],
        })
      }
      return jsonResponse({}, 404)
    }

    const store = createInMemoryCatalogStore()
    const ingestor = createOnlineIngestor({
      fetcher: mockFetcher,
      cimaProxyBaseUrl: 'https://proxy.example/cima',
    })

    const result = await ingestor.ingestDrug('ibuprofeno', store)

    expect(result.status).toBe('ok')
    expect(result.drugEntry?.atcCodes).toContain('M01AE01')
    expect(result.drugEntry?.provenance.source).toBe('cima')
    expect(result.drugEntry?.monographText?.indications).toContain('Qué es IBUPROFENO')
    expect(requestedUrls.some((u) => u.startsWith('https://proxy.example/cima'))).toBe(true)

    const saved = await store.load()
    expect(saved).toHaveLength(1)

    // Fusión segura: nunca pisa el Core Pack
    const merged = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, saved)
    const index = createCatalogIndex(merged)
    expect(index.drugsById.get('ibuprofeno')?.provenance.source).toBe('core')
    expect(index.drugsById.get('ibuprofeno')?.coverage.hasCypProfile).toBe(true)
  })

  it('falls back to openFDA when CIMA returns no results and degrades gracefully on network errors or 429', async () => {
    const mockFallbackFetcher: HttpFetcher = async (url) => {
      if (url.includes('rxnav.nlm.nih.gov')) {
        return jsonResponse({}, 429)
      }
      if (url.includes('cima.aemps.es')) {
        return jsonResponse({ resultados: [] })
      }
      if (url.includes('api.fda.gov/drug/label.json')) {
        return jsonResponse({
          results: [
            {
              indications_and_usage: ['Indicated for acute bacterial infections.'],
              contraindications: ['Known hypersensitivity.'],
              drug_interactions: ['May prolong QTc interval with class IA/III agents.'],
            },
          ],
        })
      }
      return jsonResponse({}, 404)
    }

    const store = createInMemoryCatalogStore()
    const ingestor = createOnlineIngestor({ fetcher: mockFallbackFetcher })
    const res = await ingestor.ingestDrug('azitromicina', store)

    expect(res.status).toBe('partial')
    expect(res.drugEntry?.id).toBe('azitromicina')
    expect(res.drugEntry?.provenance.source).toBe('openfda')
    expect(res.drugEntry?.monographText?.indications).toContain('acute bacterial infections')
    expect(res.warnings.length).toBeGreaterThan(0)

    const failingIngestor = createOnlineIngestor({
      fetcher: async () => {
        throw new Error('Network offline')
      },
    })
    const offlineRes = await failingIngestor.ingestDrug('azitromicina', store)
    expect(offlineRes.status).toBe('offline_or_error')
    expect(offlineRes.warnings.length).toBeGreaterThan(0)
  })

  it('parses ISP Chile CSV records into single-ingredient synonyms and CombinationProducts', () => {
    const csv = [
      'registro;producto;principio_activo',
      'F-1234/20;Tapsin Periodo;Ibuprofeno',
      'F-9999/21;Losartan Compuesto;Losartan + Hidroclorotiazida',
      'F-0000/22;Incompleto;',
    ].join('\n')

    const parsed = parseIspChileCsv(csv)
    expect(parsed.skippedRows).toBe(1)
    expect(parsed.drugs.map((d) => d.id)).toContain('ibuprofeno')
    expect(parsed.drugs.find((d) => d.id === 'ibuprofeno')?.synonyms).toContain('Tapsin Periodo')
    expect(parsed.combinations).toHaveLength(1)
    expect(parsed.combinations[0].componentDrugIds).toEqual(['losartan', 'hidroclorotiazida'])
  })

  it('returns not_found when all sources return empty without errors and supports rxclass-only partial ingest', async () => {
    const emptyIngestor = createOnlineIngestor({
      fetcher: async () => jsonResponse({}),
    })
    const store = createInMemoryCatalogStore()
    const notFound = await emptyIngestor.ingestDrug('inexistente', store)
    expect(notFound.status).toBe('not_found')
    expect(notFound.warnings).toEqual([])
    expect(await store.load()).toHaveLength(0)

    const rxOnlyIngestor = createOnlineIngestor({
      fetcher: async (url) => {
        if (url.includes('approximateTerm.json')) {
          return jsonResponse({ approximateGroup: { candidate: [{ rxcui: '1234' }] } })
        }
        if (url.includes('byRxcui.json')) {
          return jsonResponse({
            rxclassDrugInfoList: {
              rxclassDrugInfo: [{ rxclassMinConceptItem: { classId: 'C09CA01', classType: 'ATC5' } }],
            },
          })
        }
        return jsonResponse({})
      },
    })
    const rxRes = await rxOnlyIngestor.ingestDrug('losartan', store)
    expect(rxRes.status).toBe('partial')
    expect(rxRes.drugEntry?.provenance.source).toBe('rxclass')
    expect(rxRes.drugEntry?.atcCodes).toEqual(['C09CA01'])
  })

  it('returns early with not_found on blank or whitespace query without calling fetcher', async () => {
    let called = false
    const ingestor = createOnlineIngestor({
      fetcher: async () => {
        called = true
        return jsonResponse({})
      },
    })
    const store = createInMemoryCatalogStore()

    const blankRes = await ingestor.ingestDrug('   ', store)
    expect(blankRes.status).toBe('not_found')
    expect(blankRes.warnings).toEqual(['Consulta farmacológica vacía.'])
    expect(called).toBe(false)
    expect(await store.load()).toHaveLength(0)
  })

  it('attributes provenance to openfda when CIMA returns INN only and openFDA provides the monograph', async () => {
    const ingestor = createOnlineIngestor({
      fetcher: async (url) => {
        if (url.includes('rxnav.nlm.nih.gov')) {
          return jsonResponse({})
        }
        if (url.includes('cima.aemps.es/cima/rest/medicamentos')) {
          return jsonResponse({
            resultados: [{ nregistro: '99999', nombre: 'DORAVIRINA TEST 100 MG' }],
          })
        }
        if (url.includes('cima.aemps.es/cima/rest/medicamento?nregistro=99999')) {
          return jsonResponse({
            nregistro: '99999',
            nombre: 'DORAVIRINA TEST 100 MG',
            vtm: { id: 9999, nombre: 'doravirina' },
            atcs: [],
            secciones: [],
          })
        }
        if (url.includes('api.fda.gov/drug/label.json')) {
          return jsonResponse({
            results: [
              {
                indications_and_usage: ['Indicated for the treatment of HIV-1 infection.'],
              },
            ],
          })
        }
        return jsonResponse({}, 404)
      },
    })
    const store = createInMemoryCatalogStore()
    const res = await ingestor.ingestDrug('doravirina', store)

    expect(res.drugEntry?.monographText?.indications).toContain('HIV-1 infection')
    expect(res.drugEntry?.provenance.source).toBe('openfda')
    expect(res.drugEntry?.provenance.referenceUrl).toContain('https://api.fda.gov/drug/label.json')
  })

  it('skips invalid <2-component ISP Chile CSV rows and deduplicates combination products by id', () => {
    const csv = [
      'registro;producto;principio_activo',
      'F-1001/22;Invalido Mas;+',
      'F-1002/22;Invalido Barra;/',
      'F-1003/22;Losartan Duplicado;Losartan + Losartan',
      'F-2001/22;Losartan Compuesto;Losartan + Hidroclorotiazida',
      'F-2002/22;Losartán Compuesto;Losartan / Hidroclorotiazida',
    ].join('\n')

    const parsed = parseIspChileCsv(csv)
    expect(parsed.skippedRows).toBe(3)
    expect(parsed.combinations).toHaveLength(1)
    expect(parsed.combinations[0].id).toBe('losartan-compuesto')
    expect(parsed.combinations[0].componentDrugIds).toEqual(['losartan', 'hidroclorotiazida'])
    expect(parsed.combinations[0].synonyms).toEqual(['Losartan Compuesto', 'Losartán Compuesto'])
  })

  it('exposes the public pharma domain facade from index.ts', async () => {
    const facade = await import('./index')
    const index = facade.createCoreCatalogIndex()
    const resolution = facade.resolveMedications(['Ibuprofeno 600 mg'], index)
    expect(resolution.resolved).toHaveLength(1)
    const report = facade.evaluatePatientRegimen(
      { medications: resolution.resolved.map((r) => r.medication), conditions: [], clinicalFlags: {} },
      index,
    )
    expect(report.polypharmacySummary.activeIngredientCount).toBe(1)
    expect(typeof facade.createOnlineIngestor).toBe('function')
    expect(typeof facade.parseIspChileCsv).toBe('function')
    expect(typeof facade.createInMemoryCatalogStore).toBe('function')
  })
})
