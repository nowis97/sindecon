import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createCoreCatalogIndex } from '../../domain/pharma'
import type { EvaluationReport, RawMedicationInput, ResolutionResult, UncoveredRule } from '../../domain/pharma'
import {
  PharmaCheckModal,
  chooseAmbiguousInput,
  editUnresolvedInput,
  removeResolvedInput,
} from './PharmaCheckModal'
import { PharmaMedicationPicker } from './PharmaMedicationPicker'
import { PharmaReportPanel } from './PharmaReportPanel'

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

describe('PharmaReportPanel Contract', () => {
  it('muestra INN de fármacos implicados, reglas descubiertas deduplicadas, alertas info colapsadas y etiquetas INN en cobertura/auditoría', () => {
    const report: EvaluationReport = {
      alerts: [
        {
          id: 'ddi-ritonavir-simvastatina',
          category: 'ddi',
          severity: 'critical',
          title: 'Contraindicación por inhibición potente CYP3A4',
          involvedDrugIds: ['ritonavir', 'simvastatina'],
          mechanism: 'Inhibición CYP3A4',
          clinicalRisk: 'Riesgo grave de rabdomiólisis.',
          recommendedAction: 'Suspender simvastatina.',
          source: 'core',
        },
        {
          id: 'info-start-statin',
          category: 'omission_start',
          severity: 'info',
          title: 'Considerar terapia preventiva',
          involvedDrugIds: ['tenofovir-disoproxil'],
          clinicalRisk: 'Riesgo cardiovascular residual.',
          recommendedAction: 'Evaluar estatinas compatibles.',
          source: 'core',
        },
      ],
      polypharmacySummary: {
        activeIngredientCount: 3,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 0,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [
          { drugId: 'tenofovir-disoproxil', reason: 'no_matching_condition' },
        ],
        missingStartTherapies: [],
      },
      coverageWarnings: [
        { drugId: 'tenofovir-disoproxil', message: 'Perfil CYP incompleto' },
      ],
    }

    const uncoveredRules: UncoveredRule[] = [
      {
        ruleId: 'stopp-nsaid-ckd',
        title: 'AINE en enfermedad renal crónica',
        missingFlag: 'eGfr',
        affectedDrugIds: ['ibuprofeno'],
        severity: 'high',
      },
      {
        ruleId: 'stopp-nsaid-ckd',
        title: 'AINE en enfermedad renal crónica',
        missingFlag: 'eGfr',
        affectedDrugIds: ['diclofenaco'],
        severity: 'high',
      },
    ]

    const html = renderToStaticMarkup(
      createElement(PharmaReportPanel, {
        catalogIndex,
        report,
        uncoveredRules,
        unresolvedQueries: [],
      }),
    )

    expect(html).toContain('Fármacos: Ritonavir, Simvastatina')
    expect(html).toContain('AINE en enfermedad renal crónica (Ibuprofeno, Diclofenaco)')
    expect(html.match(/AINE en enfermedad renal crónica/g)).toHaveLength(1)
    expect(html).toContain('Informativas (1)')
    expect(html).toContain('Ver 1 más')
    expect(html).not.toContain('Considerar terapia preventiva')
    expect(html).toContain('Tenofovir disoproxil: Perfil CYP incompleto')
    expect(html).toContain('Tenofovir disoproxil (sin diagnóstico que coincida)')
    expect(html).not.toContain('tenofovir-disoproxil')
  })
})

describe('PharmaMedicationPicker Contract', () => {
  it('renderiza INN en chip resuelto cuando matchedBy es id, más secciones de ambiguos y no reconocidos', () => {
    const resolution: ResolutionResult = {
      resolved: [
        {
          medication: {
            drugId: 'tenofovir-disoproxil',
            sourceLabel: 'tenofovir-disoproxil',
          },
          matchedBy: 'id',
          rawQuery: 'tenofovir-disoproxil',
        },
      ],
      ambiguous: [
        {
          query: 'tenofovir',
          candidateDrugIds: ['tenofovir-disoproxil', 'tenofovir-alafenamida'],
        },
      ],
      unresolved: ['farmaco-desconocido'],
    }

    const html = renderToStaticMarkup(
      createElement(PharmaMedicationPicker, {
        catalogIndex,
        resolution,
        onAddQueries: () => {},
        onChooseAmbiguous: () => {},
        onDiscardAmbiguous: () => {},
        onEditUnresolved: () => {},
        onRemoveResolved: () => {},
      }),
    )

    expect(html).toContain('<span>Tenofovir disoproxil</span>')
    expect(html).toContain('Quitar Tenofovir disoproxil')
    expect(html).toContain('data-testid="pharma-ambiguous-list"')
    expect(html).toContain('Tenofovir alafenamida')
    expect(html).toContain('data-testid="pharma-unresolved-list"')
    expect(html).toContain('farmaco-desconocido')
  })
})
