import { describe, expect, it } from 'vitest'
import { createCoreCatalogIndex } from './corePack'
import {
  formatDoseAmountMg,
  formatMedicationAnnotation,
  getRouteShortLabel,
  isNonSystemicRoute,
  parseMedicationDosage,
  parseMedicationLineMetadata,
} from './dosage'
import { resolveMedications } from './resolver'

describe('parseMedicationLineMetadata', () => {
  it('extracts dose, frequency, route, and PRN/SOS flags from raw prescription lines', () => {
    expect(parseMedicationLineMetadata('Paracetamol 1 g c/8h SOS')).toEqual({
      cleanQuery: 'paracetamol',
      doseText: '1 g',
      frequency: 'c/8h',
      isPrn: true,
    })

    expect(parseMedicationLineMetadata('Diclofenaco gel tópico')).toEqual({
      cleanQuery: 'diclofenaco',
      route: 'topical',
    })

    expect(parseMedicationLineMetadata('Losartán 50 mg oral cada 24 horas')).toEqual({
      cleanQuery: 'losartan',
      doseText: '50 mg',
      frequency: 'cada 24 horas',
      route: 'oral',
    })

    expect(parseMedicationLineMetadata('   ')).toEqual({ cleanQuery: '' })
  })
})

describe('parseMedicationDosage', () => {
  it('computes single dose, doses per day, and total daily mg across units and schedules', () => {
    expect(parseMedicationDosage({ doseText: '1 g', frequency: 'c/8h' })).toEqual({
      singleDoseMg: 1000,
      dosesPerDay: 3,
      dailyDoseMg: 3000,
    })

    expect(parseMedicationDosage({ doseText: '500 mg', frequency: 'qid' })).toEqual({
      singleDoseMg: 500,
      dosesPerDay: 4,
      dailyDoseMg: 2000,
    })

    expect(parseMedicationDosage({ doseText: '2,5 mg', frequency: 'bid' })).toEqual({
      singleDoseMg: 2.5,
      dosesPerDay: 2,
      dailyDoseMg: 5,
    })

    expect(parseMedicationDosage({ doseText: '500 mcg', frequency: 'al día' })).toEqual({
      singleDoseMg: 0.5,
      dosesPerDay: 1,
      dailyDoseMg: 0.5,
    })

    expect(parseMedicationDosage({ doseText: '4000 mg/día' })).toEqual({
      singleDoseMg: null,
      dosesPerDay: 1,
      dailyDoseMg: 4000,
    })
  })

  it('never infers single-ingredient mg from slash combination strengths or incomplete frequency', () => {
    expect(parseMedicationDosage({ doseText: '200/300 mg', frequency: 'al día' })).toEqual({
      singleDoseMg: null,
      dosesPerDay: null,
      dailyDoseMg: null,
    })

    expect(parseMedicationDosage({ doseText: '500 mg' })).toEqual({
      singleDoseMg: 500,
      dosesPerDay: null,
      dailyDoseMg: null,
    })

    expect(parseMedicationDosage({})).toEqual({
      singleDoseMg: null,
      dosesPerDay: null,
      dailyDoseMg: null,
    })
  })
})

describe('route & annotation helpers', () => {
  it('distinguishes non-systemic local routes from systemic routes', () => {
    expect(isNonSystemicRoute('topical')).toBe(true)
    expect(isNonSystemicRoute('ophthalmic')).toBe(true)
    expect(isNonSystemicRoute('otic')).toBe(true)
    expect(isNonSystemicRoute('oral')).toBe(false)
    expect(isNonSystemicRoute('inhaled')).toBe(false)
    expect(isNonSystemicRoute('iv')).toBe(false)
    expect(isNonSystemicRoute(undefined)).toBe(false)
  })

  it('formats short route labels, mg amounts, and compact clinical annotations', () => {
    expect(getRouteShortLabel('topical')).toBe('Tópica')
    expect(getRouteShortLabel('iv')).toBe('IV')
    expect(getRouteShortLabel('custom_route')).toBe('custom_route')
    expect(formatDoseAmountMg(2500)).toContain('mg')

    expect(
      formatMedicationAnnotation({
        doseText: '500 mg',
        frequency: 'c/8h',
        route: 'oral',
        isPrn: true,
      }),
    ).toBe('500 mg · c/8h · Oral · SOS')
  })

  it('populates resolved PatientMedicationInput metadata automatically from raw text lines', () => {
    const index = createCoreCatalogIndex()
    const result = resolveMedications(['Paracetamol 1 g c/8h SOS', 'Diclofenaco tópico'], index)

    expect(result.unresolved).toEqual([])
    expect(result.resolved[0]?.medication).toMatchObject({
      drugId: 'paracetamol',
      doseText: '1 g',
      frequency: 'c/8h',
      isPrn: true,
    })
    expect(result.resolved[1]?.medication).toMatchObject({
      drugId: 'diclofenaco',
      route: 'topical',
    })
  })
})
