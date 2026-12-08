import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createCoreCatalogIndex } from '../../domain/pharma'
import type { RawMedicationInput } from '../../domain/pharma'
import {
  PharmaCheckModal,
  chooseAmbiguousInput,
  editUnresolvedInput,
  removeResolvedInput,
} from './PharmaCheckModal'

const catalogIndex = createCoreCatalogIndex()

describe('PharmaCheckModal Component Contract', () => {
  it('exporta PharmaCheckModal como componente funcional de React', () => {
    expect(typeof PharmaCheckModal).toBe('function')
  })

  it('no renderiza nada cuando isOpen es false', () => {
    const html = renderToStaticMarkup(
      createElement(PharmaCheckModal, { isOpen: false, onClose: () => {} }),
    )
    expect(html).toBe('')
  })

  it('renderiza el estado vacío con las secciones de captura y resultado cuando isOpen es true', () => {
    const html = renderToStaticMarkup(
      createElement(PharmaCheckModal, { isOpen: true, onClose: () => {} }),
    )

    expect(html).toContain('Esquema de medicación')
    expect(html).toContain('data-testid="pharma-report-empty"')
    expect(html).toContain('data-testid="pharma-medication-input"')
    expect(html).toContain('VIH / TARV')
  })
})

describe('removeResolvedInput', () => {
  it('remueve un solo principio activo de una combinación a dosis fija manteniendo los restantes', () => {
    const prev: RawMedicationInput[] = ['Ritonavir', 'Truvada', 'Simvastatina']
    const next = removeResolvedInput(prev, 'Truvada', 'emtricitabina', catalogIndex)

    expect(next).toEqual(['Ritonavir', 'tenofovir-disoproxil', 'Simvastatina'])
    expect(prev).toEqual(['Ritonavir', 'Truvada', 'Simvastatina'])
  })

  it('remueve individualmente duplicados de marca y genérico sin eliminar ambos', () => {
    const prev: RawMedicationInput[] = ['Lipitor', 'Atorvastatina']
    const next = removeResolvedInput(prev, 'Lipitor', 'atorvastatina', catalogIndex)

    expect(next).toEqual(['Atorvastatina'])
  })

  it('soporta entradas RawMedicationInput en formato objeto y respaldo por drugId', () => {
    const prev: RawMedicationInput[] = [
      { query: 'Lipitor', doseText: '20 mg' },
      { query: 'Simvastatina', doseText: '40 mg' },
    ]

    const afterExact = removeResolvedInput(prev, 'Lipitor', 'atorvastatina', catalogIndex)
    expect(afterExact).toEqual([{ query: 'Simvastatina', doseText: '40 mg' }])

    const afterFallback = removeResolvedInput(
      prev,
      'consulta-no-literal',
      'simvastatina',
      catalogIndex,
    )
    expect(afterFallback).toEqual([{ query: 'Lipitor', doseText: '20 mg' }])
  })

  it('devuelve el arreglo sin cambios si no encuentra coincidencia', () => {
    const prev: RawMedicationInput[] = ['Atorvastatina']
    const next = removeResolvedInput(prev, 'Inexistente', 'no-existe', catalogIndex)

    expect(next).toEqual(['Atorvastatina'])
  })
})

describe('chooseAmbiguousInput', () => {
  it('reemplaza la consulta ambigua por el drugId elegido cuando no está resuelto aún', () => {
    const prev: RawMedicationInput[] = ['Ritonavir', 'statina']
    const next = chooseAmbiguousInput(prev, ['ritonavir'], 'statina', 'simvastatina')

    expect(next).toEqual(['Ritonavir', 'simvastatina'])
  })

  it('descarta la entrada ambigua sin duplicar si el drugId ya está en alreadyResolvedDrugIds', () => {
    const prev: RawMedicationInput[] = ['Lipitor', 'statina']
    const next = chooseAmbiguousInput(prev, ['atorvastatina'], 'statina', 'atorvastatina')

    expect(next).toEqual(['Lipitor'])
  })

  it('no duplica si el drugId ya existe en las entradas restantes ni falla con objetos', () => {
    const prev: RawMedicationInput[] = [
      { query: 'atorvastatina', doseText: '20 mg' },
      { query: 'statina', doseText: '20 mg' },
    ]
    const next = chooseAmbiguousInput(prev, [], 'statina', 'atorvastatina')

    expect(next).toEqual([{ query: 'atorvastatina', doseText: '20 mg' }])
  })
})

describe('editUnresolvedInput', () => {
  it('ignora ediciones vacías o de solo espacios', () => {
    const prev: RawMedicationInput[] = ['Atorvastatina', 'desconocido']

    expect(editUnresolvedInput(prev, 'desconocido', '')).toEqual(prev)
    expect(editUnresolvedInput(prev, 'desconocido', '   ')).toEqual(prev)
  })

  it('reemplaza en su posición la primera entrada coincidente preservando el orden', () => {
    const prev: RawMedicationInput[] = ['Ritonavir', 'desconocido', 'Simvastatina', 'desconocido']
    const next = editUnresolvedInput(prev, 'desconocido', '  Atorvastatina  ')

    expect(next).toEqual(['Ritonavir', 'Atorvastatina', 'Simvastatina', 'desconocido'])
  })

  it('preserva los metadatos cuando la entrada es un objeto RawMedicationInput', () => {
    const prev: RawMedicationInput[] = [{ query: 'desconocido', doseText: '20 mg', isPrn: true }]
    const next = editUnresolvedInput(prev, 'desconocido', 'Losartán')

    expect(next).toEqual([{ query: 'Losartán', doseText: '20 mg', isPrn: true }])
  })

  it('mantiene el arreglo intacto si originalQuery no coincide con ninguna entrada', () => {
    const prev: RawMedicationInput[] = ['Atorvastatina']
    const next = editUnresolvedInput(prev, 'otro', 'Simvastatina')

    expect(next).toEqual(['Atorvastatina'])
  })
})
