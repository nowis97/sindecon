import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  CORE_PHARMA_CATALOG,
  createCatalogIndex,
  createCoreCatalogIndex,
  mergeCatalogWithIngested,
  resolveMedications,
} from '../../domain/pharma'
import type {
  DeprescribingCandidate,
  DeprescribingSimulation,
  DrugEntry,
  EvaluationReport,
  RawMedicationInput,
  ResolutionResult,
  UncoveredRule,
} from '../../domain/pharma'
import { DrugMonographPanel } from './DrugMonographPanel'
import {
  PharmaCheckModal,
  applySimulatedDrops,
  chooseAmbiguousInput,
  editUnresolvedInput,
  removeResolvedInput,
  updateResolvedInputMetadata,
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
    expect(html).toContain('aria-labelledby="pharma-check-modal-title"')
    expect(html).toContain('data-testid="pharma-pregnant-select"')
    expect(html).toContain('data-testid="pharma-breastfeeding-select"')
    expect(html).not.toContain('pharma-pregnant-checkbox')
    expect(html).not.toContain('Importar CSV ISP')
    expect(html).not.toContain('pharma-csv-input')
    expect(html).toContain('Copiar resumen')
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

describe('applySimulatedDrops', () => {
  it('elimina fármacos simulados separando combinaciones a dosis fija y limpiando duplicados', () => {
    const prev: RawMedicationInput[] = ['Truvada', 'Lipitor', 'Atorvastatina', 'Simvastatina']
    const resolution = resolveMedications(prev, catalogIndex)

    const next = applySimulatedDrops(
      prev,
      ['emtricitabina', 'atorvastatina'],
      resolution.resolved,
      catalogIndex,
    )

    expect(next).toEqual(['tenofovir-disoproxil', 'Simvastatina'])
  })
})

describe('chooseAmbiguousInput', () => {
  it('reemplaza la consulta ambigua por el drugId elegido cuando no está resuelto aún', () => {
    const prev: RawMedicationInput[] = ['Ritonavir', 'statina']
    const next = chooseAmbiguousInput(prev, ['ritonavir'], 'statina', 'simvastatina')

    expect(next).toEqual(['Ritonavir', 'simvastatina'])
  })

  it('preserva los metadatos si la entrada ambigua era un objeto RawMedicationInput', () => {
    const prev: RawMedicationInput[] = [{ query: 'statina', doseText: '20 mg', isPrn: false }]
    const next = chooseAmbiguousInput(prev, [], 'statina', 'simvastatina')

    expect(next).toEqual([{ query: 'simvastatina', doseText: '20 mg', isPrn: false }])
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

describe('updateResolvedInputMetadata', () => {
  it('promueve una entrada string a objeto con dosis, frecuencia, vía, SOS y condición vinculada', () => {
    const prev: RawMedicationInput[] = ['Paracetamol 1 g c/8h SOS']
    const next = updateResolvedInputMetadata(
      prev,
      'Paracetamol 1 g c/8h SOS',
      'paracetamol',
      { route: 'oral', linkedConditionCode: 'pain' },
      catalogIndex,
    )

    expect(next).toEqual([
      {
        query: 'Paracetamol 1 g c/8h SOS',
        route: 'oral',
        linkedConditionCode: 'pain',
      },
    ])

    const resolved = resolveMedications(next, catalogIndex).resolved[0]?.medication
    expect(resolved).toMatchObject({
      drugId: 'paracetamol',
      doseText: '1 g',
      frequency: 'c/8h',
      route: 'oral',
      isPrn: true,
      linkedConditionCode: 'pain',
    })
  })

  it('divide una combinación a dosis fija al modificar la posología de uno de sus principios activos', () => {
    const prev: RawMedicationInput[] = ['Truvada']
    const next = updateResolvedInputMetadata(
      prev,
      'Truvada',
      'tenofovir-disoproxil',
      { doseText: '300 mg', frequency: 'al día', linkedConditionCode: 'hiv' },
      catalogIndex,
    )

    expect(next).toEqual([
      { query: 'emtricitabina' },
      {
        query: 'tenofovir-disoproxil',
        doseText: '300 mg',
        frequency: 'al día',
        linkedConditionCode: 'hiv',
      },
    ])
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
        scheduledIngredientCount: 3,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 0,
        sedativeFallScore: 0,
        serotonergicCount: 0,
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
        onFocusMissingFlag: () => {},
      }),
    )

    expect(html).toContain('Fármacos: Ritonavir, Simvastatina')
    expect(html).toContain('data-testid="pharma-focus-flag-eGfr"')
    expect(html).toContain('AINE en enfermedad renal crónica (Ibuprofeno, Diclofenaco)')
    expect(html.match(/AINE en enfermedad renal crónica/g)).toHaveLength(1)
    expect(html).toContain('Informativas (1)')
    expect(html).toContain('Ver 1 más')
    expect(html).not.toContain('Considerar terapia preventiva')
    expect(html).toContain('data-testid="pharma-coverage"')
    expect(html).toContain('Tenofovir disoproxil: Perfil CYP incompleto')
    expect(html).toContain('Tenofovir disoproxil (sin diagnóstico que coincida)')
    expect(html).not.toContain('tenofovir-disoproxil')
    expect(html).not.toContain('data-testid="pharma-deprescribing-summary"')
  })

  it('renderiza pharma-deprescribing-summary cuando existen oportunidades de desprescripción y lo omite en esquema limpio', () => {
    const deprescribingReport: EvaluationReport = {
      alerts: [
        {
          id: 'exact-dup-simvastatina',
          category: 'exact_duplication',
          severity: 'high',
          title: 'Duplicidad exacta',
          involvedDrugIds: ['simvastatina'],
          clinicalRisk: 'Doble exposición.',
          recommendedAction: 'Dejar un solo registro.',
          source: 'core',
        },
        {
          id: 'beers-amitriptilina',
          category: 'polypharmacy_criteria',
          severity: 'high',
          title: 'Criterio Beers: anticolinérgico en adulto mayor',
          involvedDrugIds: ['amitriptilina'],
          clinicalRisk: 'Riesgo de caídas y delirium.',
          recommendedAction: 'Considerar alternativa.',
          source: 'Beers 2023',
        },
      ],
      polypharmacySummary: {
        activeIngredientCount: 5,
        scheduledIngredientCount: 5,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: true,
        isHyperPolypharmacy: false,
        acbTotalScore: 3,
        sedativeFallScore: 0,
        serotonergicCount: 0,
        duplicateAtcGroups: ['Estatinas'],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [],
      },
      coverageWarnings: [],
    }

    const htmlWithOpportunities = renderToStaticMarkup(
      createElement(PharmaReportPanel, {
        catalogIndex,
        report: deprescribingReport,
        uncoveredRules: [],
        unresolvedQueries: [],
      }),
    )

    expect(htmlWithOpportunities).toContain('data-testid="pharma-deprescribing-summary"')
    expect(htmlWithOpportunities).toContain('2 duplicidades')
    expect(htmlWithOpportunities).toContain('1 criterio Beers/STOPP')
    expect(htmlWithOpportunities).toContain('ACB 3')
    expect(htmlWithOpportunities).toContain('Polifarmacia')

    const cleanReport: EvaluationReport = {
      alerts: [],
      polypharmacySummary: {
        activeIngredientCount: 2,
        scheduledIngredientCount: 2,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 1,
        sedativeFallScore: 0,
        serotonergicCount: 0,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [],
      },
      coverageWarnings: [],
    }

    const htmlClean = renderToStaticMarkup(
      createElement(PharmaReportPanel, {
        catalogIndex,
        report: cleanReport,
        uncoveredRules: [],
        unresolvedQueries: [],
      }),
    )

    expect(htmlClean).not.toContain('data-testid="pharma-deprescribing-summary"')
  })

  it('renderiza desglose pautados · SOS y pills Caídas/FRIDs y Serotonina cuando superan umbral', () => {
    const burdenReport: EvaluationReport = {
      alerts: [
        {
          id: 'serotonergic-cumulative-burden',
          category: 'serotonergic_burden',
          severity: 'high',
          title: 'Carga serotoninérgica acumulada',
          involvedDrugIds: ['fluoxetina', 'tramadol'],
          clinicalRisk: 'Riesgo de toxicidad serotoninérgica.',
          recommendedAction: 'Evaluar alternativa analgésica no serotoninérgica.',
          source: 'core',
        },
      ],
      polypharmacySummary: {
        activeIngredientCount: 3,
        scheduledIngredientCount: 2,
        prnOnlyIngredientCount: 1,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 1,
        sedativeFallScore: 3,
        serotonergicCount: 2,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [],
      },
      coverageWarnings: [],
    }

    const html = renderToStaticMarkup(
      createElement(PharmaReportPanel, {
        catalogIndex,
        report: burdenReport,
        uncoveredRules: [],
        unresolvedQueries: [],
      }),
    )

    expect(html).toContain('3 principios activos (2 pautados · 1 SOS)')
    expect(html).toContain('Caídas/FRIDs 3')
    expect(html).toContain('Serotonina 2')
    expect(html).toContain('data-testid="pharma-deprescribing-summary"')
  })

  it('renderiza Top 3 candidatos dentro de pharma-deprescribing-summary con badge de descenso y toggles de simulación', () => {
    const baseReport: EvaluationReport = {
      alerts: [
        {
          id: 'beers-diazepam',
          category: 'polypharmacy_criteria',
          severity: 'high',
          title: 'Benzodiazepina en adulto mayor',
          involvedDrugIds: ['diazepam'],
          clinicalRisk: 'Riesgo de caídas y sedación prolongada.',
          recommendedAction: 'Considerar descenso gradual.',
          source: 'Beers 2023',
        },
      ],
      polypharmacySummary: {
        activeIngredientCount: 5,
        scheduledIngredientCount: 5,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: true,
        isHyperPolypharmacy: false,
        acbTotalScore: 2,
        sedativeFallScore: 2,
        serotonergicCount: 0,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [],
      },
      coverageWarnings: [],
    }

    const candidates: DeprescribingCandidate[] = [
      {
        drugId: 'diazepam',
        inn: 'Diazepam',
        score: 48,
        reasons: ['Elimina alerta alta: Benzodiazepina en adulto mayor'],
        deltas: {
          totalAlerts: -2,
          criticalHighAlerts: -1,
          acbScore: -1,
          sedativeFallScore: -2,
          serotonergicCount: 0,
          duplicateCount: 0,
          activeIngredients: -1,
        },
        guardsStartOmission: false,
        withdrawal: {
          mode: 'taper',
          taperingNote: 'Reducir 25 % cada 1–2 semanas.',
          monitoringNote: 'Vigilar ansiedad de rebote o insomnio.',
        },
      },
      {
        drugId: 'ibuprofeno',
        inn: 'Ibuprofeno',
        score: 30,
        reasons: ['Sin indicación documentada en el perfil'],
        deltas: {
          totalAlerts: -1,
          criticalHighAlerts: -1,
          acbScore: 0,
          sedativeFallScore: 0,
          serotonergicCount: 0,
          duplicateCount: 0,
          activeIngredients: -1,
        },
        guardsStartOmission: false,
        withdrawal: { mode: 'direct' },
      },
      {
        drugId: 'enalapril',
        inn: 'Enalapril',
        score: 10,
        reasons: ['Esencial para condición documentada (activaría omisión START)'],
        deltas: {
          totalAlerts: 0,
          criticalHighAlerts: 0,
          acbScore: 0,
          sedativeFallScore: 0,
          serotonergicCount: 0,
          duplicateCount: 0,
          activeIngredients: -1,
        },
        guardsStartOmission: true,
        withdrawal: { mode: 'direct' },
      },
    ]

    const html = renderToStaticMarkup(
      createElement(PharmaReportPanel, {
        catalogIndex,
        report: baseReport,
        uncoveredRules: [],
        unresolvedQueries: [],
        deprescribingCandidates: candidates,
        simulatedDropDrugIds: ['diazepam'],
        onToggleSimulateDrop: () => {},
      }),
    )

    expect(html).toContain('data-testid="pharma-deprescribing-summary"')
    expect(html).toContain('Diazepam')
    expect(html).toContain('Descenso gradual')
    expect(html).toContain('Ibuprofeno')
    expect(html).toContain('Retiro directo')
    expect(html).toContain('Enalapril')
    expect(html).toContain('Protege START')
    expect(html).toContain('data-testid="pharma-simulate-toggle-diazepam"')
    expect(html).toContain('En simulación')
    expect(html).toContain('data-testid="pharma-simulate-toggle-ibuprofeno"')
    expect(html).toContain('Simular retiro')
  })

  it('renderiza pharma-simulation-banner con métricas Antes → Después, nota de tapering, advertencia START y botones de acción', () => {
    const baseReport: EvaluationReport = {
      alerts: [
        {
          id: 'beers-diazepam',
          category: 'polypharmacy_criteria',
          severity: 'high',
          title: 'Benzodiazepina en adulto mayor',
          involvedDrugIds: ['diazepam'],
          clinicalRisk: 'Riesgo de caídas.',
          recommendedAction: 'Descenso gradual.',
          source: 'Beers 2023',
        },
        {
          id: 'fall-risk-cumulative-burden',
          category: 'fall_risk_burden',
          severity: 'high',
          title: 'Carga sedante / riesgo de caídas elevada',
          involvedDrugIds: ['diazepam'],
          clinicalRisk: 'Riesgo de caídas.',
          recommendedAction: 'Reducir FRIDs.',
          source: 'core',
        },
      ],
      polypharmacySummary: {
        activeIngredientCount: 4,
        scheduledIngredientCount: 4,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 3,
        sedativeFallScore: 4,
        serotonergicCount: 0,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [],
      },
      coverageWarnings: [],
    }

    const simulatedReport: EvaluationReport = {
      alerts: [],
      polypharmacySummary: {
        activeIngredientCount: 3,
        scheduledIngredientCount: 3,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 2,
        sedativeFallScore: 2,
        serotonergicCount: 0,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [
          {
            ruleId: 'start-hf-acei',
            conditionCode: 'heart_failure',
            title: 'IECA/ARA-II en insuficiencia cardíaca',
            rationale: 'Reduce mortalidad en IC con FEVI reducida.',
          },
        ],
      },
      coverageWarnings: [],
    }

    const simulation: DeprescribingSimulation = {
      excludedDrugIds: ['diazepam'],
      baseReport,
      simulatedReport,
      resolvedAlerts: baseReport.alerts,
      newlyTriggeredStartRules: simulatedReport.indicationAudit.missingStartTherapies,
      newlyTriggeredAlerts: [],
      deltas: {
        totalAlerts: -2,
        criticalHighAlerts: -2,
        acbScore: -1,
        sedativeFallScore: -2,
        serotonergicCount: 0,
        duplicateCount: 0,
        activeIngredients: -1,
      },
    }

    const html = renderToStaticMarkup(
      createElement(PharmaReportPanel, {
        catalogIndex,
        report: baseReport,
        uncoveredRules: [],
        unresolvedQueries: [],
        simulatedDropDrugIds: ['diazepam'],
        simulation,
        onToggleSimulateDrop: () => {},
        onResetSimulation: () => {},
        onApplySimulation: () => {},
        onCopyDeprescribingPlan: () => {},
      }),
    )

    expect(html).toContain('data-testid="pharma-simulation-banner"')
    expect(html).toContain('Alertas: 2 → 0')
    expect(html).toContain('Críticas/Altas: 2 → 0')
    expect(html).toContain('ACB: 3 → 2')
    expect(html).toContain('Caídas/FRIDs: 4 → 2')
    expect(html).toContain('Descenso gradual')
    expect(html).toContain('START')
    expect(html).toContain('IECA/ARA-II en insuficiencia cardíaca')
    expect(html).toContain('data-testid="pharma-copy-deprescribing-plan"')
    expect(html).toContain('data-testid="pharma-apply-simulation"')
    expect(html).toContain('data-testid="pharma-reset-simulation"')
  })

  it('renderiza pharma-deprescribing-summary con candidatos y toggle incluso cuando hasOpportunities es false (p. ej. Triple Whammy con <5 fármacos)', () => {
    const tripleWhammyReport: EvaluationReport = {
      alerts: [
        {
          id: 'cascade-triple-whammy',
          category: 'ddi',
          severity: 'critical',
          title: 'Triple Whammy: IECA/ARA-II + Diurético + AINE',
          involvedDrugIds: ['enalapril', 'furosemida', 'ibuprofeno'],
          clinicalRisk: 'Riesgo elevado de lesión renal aguda.',
          recommendedAction: 'Suspender AINE y considerar alternativa analgésica.',
          source: 'core',
        },
      ],
      polypharmacySummary: {
        activeIngredientCount: 3,
        scheduledIngredientCount: 3,
        prnOnlyIngredientCount: 0,
        isPolypharmacy: false,
        isHyperPolypharmacy: false,
        acbTotalScore: 1,
        sedativeFallScore: 0,
        serotonergicCount: 0,
        duplicateAtcGroups: [],
      },
      indicationAudit: {
        coveredDrugs: [],
        drugsWithoutDocumentedIndication: [],
        missingStartTherapies: [],
      },
      coverageWarnings: [],
    }

    const candidates: DeprescribingCandidate[] = [
      {
        drugId: 'ibuprofeno',
        inn: 'Ibuprofeno',
        score: 62,
        reasons: ['Elimina alerta crítica: Triple Whammy: IECA/ARA-II + Diurético + AINE'],
        deltas: {
          totalAlerts: -1,
          criticalHighAlerts: -1,
          acbScore: 0,
          sedativeFallScore: 0,
          serotonergicCount: 0,
          duplicateCount: 0,
          activeIngredients: -1,
        },
        guardsStartOmission: false,
        withdrawal: { mode: 'direct' },
      },
    ]

    const html = renderToStaticMarkup(
      createElement(PharmaReportPanel, {
        catalogIndex,
        report: tripleWhammyReport,
        uncoveredRules: [],
        unresolvedQueries: [],
        deprescribingCandidates: candidates,
        onToggleSimulateDrop: () => {},
      }),
    )

    expect(html).toContain('data-testid="pharma-deprescribing-summary"')
    expect(html).toContain('Opciones priorizadas según alertas activas o auditoría de indicaciones.')
    expect(html).toContain('Ibuprofeno')
    expect(html).toContain('Retiro directo')
    expect(html).toContain('data-testid="pharma-simulate-toggle-ibuprofeno"')
  })
})

describe('PharmaMedicationPicker Contract', () => {
  it('renderiza INN y metadatos de posología/vía en chip resuelto cuando matchedBy es id, más secciones de ambiguos y no reconocidos', () => {
    const resolution: ResolutionResult = {
      resolved: [
        {
          medication: {
            drugId: 'tenofovir-disoproxil',
            sourceLabel: 'tenofovir-disoproxil',
            doseText: '300 mg',
            frequency: 'al día',
            route: 'oral',
            linkedConditionCode: 'hiv',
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
      unresolved: ['metfomina'],
    }

    const html = renderToStaticMarkup(
      createElement(PharmaMedicationPicker, {
        catalogIndex,
        resolution,
        activeConditionOptions: [{ code: 'hiv', label: 'VIH / TARV' }],
        onAddQueries: () => {},
        onChooseAmbiguous: () => {},
        onDiscardAmbiguous: () => {},
        onEditUnresolved: () => {},
        onRemoveResolved: () => {},
        onUpdateResolvedMetadata: () => {},
        onLookupOnline: () => {},
      }),
    )

    expect(html).toContain('Tenofovir disoproxil')
    expect(html).toContain('data-testid="pharma-chip-meta-tenofovir-disoproxil"')
    expect(html).toContain('300 mg · al día · Oral · VIH / TARV')
    expect(html).toContain('data-testid="pharma-chip-posology-tenofovir-disoproxil"')
    expect(html).toContain('Quitar Tenofovir disoproxil')
    expect(html).toContain('data-testid="pharma-ambiguous-list"')
    expect(html).toContain('Tenofovir alafenamida')
    expect(html).toContain('data-testid="pharma-unresolved-list"')
    expect(html).toContain('metfomina')
    expect(html).toContain('Quizás quisiste decir:')
    expect(html).toContain('Metformina')
    expect(html).toContain('Buscar online')
  })

  it('renderiza badge ATC/ISP y botón Buscar ficha en chips resueltos sin monografía, omitiéndolo en fichas enriquecidas con monografía o referenceUrl', () => {
    const nameOnlyDrug: DrugEntry = {
      id: 'farmaco-sin-atc',
      inn: 'Fármaco Nominal',
      atcCodes: [],
      synonyms: [],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'isp_cens' },
    }
    const enrichedWithMonograph: DrugEntry = {
      id: 'simvastatina',
      inn: 'Simvastatina',
      atcCodes: ['C10AA01'],
      synonyms: [],
      cypRoles: [{ enzyme: 'CYP3A4', role: 'sensitive_substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'dyslipidemia', label: 'Dislipidemia', firstLine: true }],
      monographText: { indications: 'Hipercolesterolemia primaria.' },
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'cima' },
    }
    const enrichedWithReferenceUrl: DrugEntry = {
      id: 'losartan',
      inn: 'Losartán',
      atcCodes: ['C09CA01'],
      synonyms: [],
      cypRoles: [{ enzyme: 'CYP2C9', role: 'substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'htn', label: 'Hipertensión arterial', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: {
        source: 'cima',
        referenceUrl: 'https://cima.aemps.es/cima/publico/detalle.html?nregistro=99999',
      },
    }
    const index = createCatalogIndex(
      mergeCatalogWithIngested(CORE_PHARMA_CATALOG, [
        nameOnlyDrug,
        enrichedWithMonograph,
        enrichedWithReferenceUrl,
      ]),
    )
    const resolution = resolveMedications(
      ['Bicalutamida', 'Atorvastatina', 'Fármaco Nominal', 'Simvastatina', 'Losartán'],
      index,
    )

    const html = renderToStaticMarkup(
      createElement(PharmaMedicationPicker, {
        catalogIndex: index,
        resolution,
        onAddQueries: () => {},
        onChooseAmbiguous: () => {},
        onDiscardAmbiguous: () => {},
        onEditUnresolved: () => {},
        onRemoveResolved: () => {},
        onSelectMonograph: () => {},
        onLookupOnline: () => {},
      }),
    )

    expect(html).toContain('data-testid="pharma-chip-lookup-bicalutamida"')
    expect(html).toContain('Buscar ficha de Bicalutamida')
    expect(html).toContain('data-testid="pharma-chip-tier-bicalutamida"')
    expect(html).toContain('>ATC</span>')

    expect(html).toContain('data-testid="pharma-chip-tier-farmaco-sin-atc"')
    expect(html).toContain('>ISP</span>')
    expect(html).toContain('data-testid="pharma-chip-lookup-farmaco-sin-atc"')
    expect(html).toContain('Buscar ficha de Fármaco Nominal')

    expect(html).not.toContain('data-testid="pharma-chip-tier-atorvastatina"')
    expect(html).toContain('data-testid="pharma-chip-lookup-atorvastatina"')
    expect(html).not.toContain('Ver ficha de Atorvastatina')

    expect(html).not.toContain('data-testid="pharma-chip-lookup-simvastatina"')
    expect(html).toContain('Ver ficha de Simvastatina')
    expect(html).not.toContain('data-testid="pharma-chip-lookup-losartan"')
    expect(html).toContain('Ver ficha de Losartán')
  })

  it('renderiza badge EXT para external_pack sin ATC, ISP para isp_cens sin ATC, pills Core/ATC en sugerencias e indicador de carga', () => {
    const extNominalDrug: DrugEntry = {
      id: 'zqvnom-ext',
      inn: 'Zqvnom Ext',
      atcCodes: [],
      synonyms: [],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'external_pack' },
    }
    const extAtcDrug: DrugEntry = {
      id: 'zqvatc-ext',
      inn: 'Zqvatc Ext',
      atcCodes: ['N05CF02'],
      synonyms: [],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'external_pack' },
    }
    const ispNominalDrug: DrugEntry = {
      id: 'zqvisp-nominal',
      inn: 'Zqvisp Nominal',
      atcCodes: [],
      synonyms: [],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'isp_cens' },
    }
    const coreMatchDrug: DrugEntry = {
      id: 'zqvcore-drug',
      inn: 'Zqvcore Drug',
      atcCodes: ['N02CC03'],
      synonyms: [],
      cypRoles: [{ enzyme: 'CYP1A2', role: 'substrate' }],
      acbScore: 0,
      indications: [{ conditionCode: 'migraine', label: 'Migraña', firstLine: true }],
      coverage: { hasStructuredIndications: true, hasCypProfile: true },
      provenance: { source: 'core' },
    }

    const index = createCatalogIndex(
      mergeCatalogWithIngested(CORE_PHARMA_CATALOG, [
        extNominalDrug,
        extAtcDrug,
        ispNominalDrug,
        coreMatchDrug,
      ]),
    )
    const resolution = resolveMedications(['Zqvnom Ext', 'Zqvisp Nominal'], index)

    const htmlWithLookup = renderToStaticMarkup(
      createElement(PharmaMedicationPicker, {
        catalogIndex: index,
        resolution,
        initialQuery: 'zqv',
        isLoadingCatalog: true,
        onAddQueries: () => {},
        onChooseAmbiguous: () => {},
        onDiscardAmbiguous: () => {},
        onEditUnresolved: () => {},
        onRemoveResolved: () => {},
        onLookupOnline: () => {},
      }),
    )

    expect(htmlWithLookup).toContain('data-testid="pharma-chip-tier-zqvnom-ext"')
    expect(htmlWithLookup).toContain('>EXT</span>')
    expect(htmlWithLookup).toContain('Solo catálogo extendido; usa Buscar ficha para enriquecer')
    expect(htmlWithLookup).toContain('data-testid="pharma-chip-tier-zqvisp-nominal"')
    expect(htmlWithLookup).toContain('>ISP</span>')
    expect(htmlWithLookup).toContain('Solo catálogo nominal ISP; usa Buscar ficha para enriquecer')

    expect(htmlWithLookup).toContain('data-testid="pharma-suggestions"')
    expect(htmlWithLookup).toContain('data-testid="pharma-suggestion-tier-zqvcore-drug"')
    expect(htmlWithLookup).toContain('>Core</span>')
    expect(htmlWithLookup).toContain('data-testid="pharma-suggestion-tier-zqvatc-ext"')
    expect(htmlWithLookup).toContain('>ATC</span>')
    expect(htmlWithLookup).not.toContain('data-testid="pharma-suggestion-tier-zqvnom-ext"')
    expect(htmlWithLookup).not.toContain('data-testid="pharma-suggestion-tier-zqvisp-nominal"')

    expect(htmlWithLookup).toContain('Cargando catálogo extendido…')

    const htmlWithoutLookup = renderToStaticMarkup(
      createElement(PharmaMedicationPicker, {
        catalogIndex: index,
        resolution,
        isLoadingCatalog: false,
        onAddQueries: () => {},
        onChooseAmbiguous: () => {},
        onDiscardAmbiguous: () => {},
        onEditUnresolved: () => {},
        onRemoveResolved: () => {},
      }),
    )

    expect(htmlWithoutLookup).toContain('title="Solo catálogo extendido"')
    expect(htmlWithoutLookup).not.toContain('Cargando catálogo extendido…')
  })
})

describe('DrugMonographPanel Contract', () => {
  it('renderiza procedencia, secciones clínicas, enlace oficial seguro y botón de cierre', () => {
    const drug: DrugEntry = {
      id: 'pregabalina',
      inn: 'Pregabalina',
      atcCodes: ['N02BF02'],
      synonyms: ['Lyrica'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      monographText: {
        indications: 'Dolor neuropático periférico y central.',
        contraindications: 'Hipersensibilidad al principio activo.',
        interactions: 'Efectos aditivos con depresores del SNC.',
      },
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: {
        source: 'cima',
        referenceUrl: 'https://cima.aemps.es/cima/publico/detalle.html?nregistro=80259',
      },
    }

    const html = renderToStaticMarkup(
      createElement(DrugMonographPanel, { drug, onClose: () => {} }),
    )

    expect(html).toContain('data-testid="pharma-monograph-panel"')
    expect(html).toContain('Pregabalina')
    expect(html).toContain('CIMA AEMPS')
    expect(html).toContain('Dolor neuropático periférico')
    expect(html).toContain('Hipersensibilidad al principio activo')
    expect(html).toContain('https://cima.aemps.es/cima/publico/detalle.html?nregistro=80259')
    expect(html).toContain('Cerrar ficha')
  })
})
