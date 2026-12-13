import { describe, expect, it } from 'vitest'
import { createCatalogIndex } from './catalog'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import {
  evaluateSedativeFallBurden,
  evaluateSerotonergicBurden,
  resolveEffectiveAcbScore,
  resolveSedativeFallWeight,
  resolveWithdrawalProfile,
} from './polypharmacy'
import type { DrugEntry } from './types'

function makeExtendedStub(id: string, inn: string, atcCodes: string[]): DrugEntry {
  return {
    id,
    inn,
    atcCodes,
    synonyms: [],
    cypRoles: [],
    acbScore: 0,
    indications: [],
    coverage: { hasStructuredIndications: false, hasCypProfile: false },
    provenance: { source: 'external_pack' },
  }
}

describe('polypharmacy profiles & cumulative burdens', () => {
  it('infiere puntaje ACB efectivo por clase WHO ATC para fármacos del catálogo extendido', () => {
    const extIndex = createCatalogIndex({
      version: 'test-ext',
      drugs: [...EXTENDED_PHARMA_DRUGS],
      combinations: [],
      pairRules: [],
      conditionRules: [],
      startRules: [],
      duplicationGroups: [],
      duplicationExceptions: [],
    })

    const hydroxyzine =
      extIndex.drugsById.get('hidroxizina') ??
      makeExtendedStub('hidroxizina', 'Hidroxizina', ['N05BB01'])
    expect(resolveEffectiveAcbScore(hydroxyzine)).toEqual({ score: 3, inferredFromAtc: true })

    const mirabegron = makeExtendedStub('mirabegron', 'Mirabegrón', ['G04BD12'])
    expect(resolveEffectiveAcbScore(mirabegron)).toEqual({ score: 0, inferredFromAtc: false })

    const coreHigher = {
      ...makeExtendedStub('clozapina', 'Clozapina', ['N05AH02']),
      acbScore: 3 as const,
    }
    expect(resolveEffectiveAcbScore(coreHigher)).toEqual({ score: 3, inferredFromAtc: false })
  })

  it('calcula carga sedante / riesgo de caídas FRIDs según edad, condiciones y umbral', () => {
    const zolpidem = makeExtendedStub('zolpidem', 'Zolpidem', ['N05CF02'])
    const tramadol = makeExtendedStub('tramadol', 'Tramadol', ['N02AX02'])
    const litio = makeExtendedStub('litio', 'Litio', ['N05AN01'])
    const multiAtcBzd = makeExtendedStub('clonazepam-multi', 'Clonazepam', ['N05BA01', 'N03AE01'])

    expect(resolveSedativeFallWeight(litio)).toBe(0)
    expect(resolveSedativeFallWeight(multiAtcBzd)).toBe(2)

    const younger = evaluateSedativeFallBurden([zolpidem, tramadol], 45, new Set())
    expect(younger.score).toBe(3)
    expect(younger.alert?.category).toBe('fall_risk_burden')
    expect(younger.alert?.severity).toBe('high')

    const moderateYounger = evaluateSedativeFallBurden([zolpidem], 45, new Set())
    expect(moderateYounger.score).toBe(2)
    expect(moderateYounger.alert?.severity).toBe('moderate')

    const bzdWithDementia = evaluateSedativeFallBurden([zolpidem], 55, new Set(['dementia']))
    expect(bzdWithDementia.alert?.severity).toBe('high')

    const bzdOnly = evaluateSedativeFallBurden([zolpidem], 74, new Set())
    expect(bzdOnly.score).toBe(2)
    expect(bzdOnly.alert?.severity).toBe('high')

    const low = evaluateSedativeFallBurden([tramadol], 74, new Set())
    expect(low.score).toBe(1)
    expect(low.alert).toBeNull()
  })

  it('evalúa carga serotoninérgica acumulada, distingue IMAO / 3+ agentes y respeta pares ya emitidos', () => {
    const sertralina = makeExtendedStub('sertralina', 'Sertralina', ['N06AB06'])
    const tramadol = makeExtendedStub('tramadol', 'Tramadol', ['N02AX02'])
    const trazodona = makeExtendedStub('trazodona', 'Trazodona', ['N06AX05'])
    const linezolid = makeExtendedStub('linezolid', 'Linezolid', ['J01XX08'])
    const ondansetron = makeExtendedStub('ondansetron', 'Ondansetrón', ['A04AA01'])

    const dual = evaluateSerotonergicBurden([sertralina, tramadol])
    expect(dual.count).toBe(2)
    expect(dual.alert?.category).toBe('serotonergic_burden')
    expect(dual.alert?.severity).toBe('high')

    const suppressedPair = evaluateSerotonergicBurden(
      [sertralina, tramadol],
      new Set(['sertralina::tramadol']),
    )
    expect(suppressedPair.count).toBe(2)
    expect(suppressedPair.alert).toBeNull()

    const triple = evaluateSerotonergicBurden(
      [sertralina, tramadol, trazodona],
      new Set(['sertralina::tramadol']),
    )
    expect(triple.count).toBe(3)
    expect(triple.alert?.severity).toBe('critical')

    const maoi = evaluateSerotonergicBurden([sertralina, linezolid])
    expect(maoi.alert?.severity).toBe('critical')

    const lowAdjuncts = evaluateSerotonergicBurden([tramadol, ondansetron])
    expect(lowAdjuncts.count).toBe(2)
    expect(lowAdjuncts.alert).toBeNull()
  })

  it('entrega perfil de descenso gradual (tapering) para BZD/IBP/ISRS y retiro directo para estatinas', () => {
    const diazepam = makeExtendedStub('diazepam', 'Diazepam', ['N05BA01'])
    const omeprazol = makeExtendedStub('omeprazol', 'Omeprazol', ['A02BC01'])
    const sertralina = makeExtendedStub('sertralina', 'Sertralina', ['N06AB06'])
    const atorvastatina = makeExtendedStub('atorvastatina', 'Atorvastatina', ['C10AA05'])
    const litio = makeExtendedStub('litio', 'Litio', ['N05AN01'])

    const bzd = resolveWithdrawalProfile(diazepam)
    expect(bzd.mode).toBe('taper')
    expect(bzd.taperingNote).toMatch(/25 %|gradual/i)

    expect(resolveWithdrawalProfile(omeprazol).mode).toBe('taper')
    expect(resolveWithdrawalProfile(sertralina).mode).toBe('taper')
    expect(resolveWithdrawalProfile(atorvastatina).mode).toBe('direct')
    expect(resolveWithdrawalProfile(litio).mode).toBe('direct')
  })
})
