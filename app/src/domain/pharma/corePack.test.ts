import { describe, expect, it } from 'vitest'
import { mergeCatalogWithIngested, createCatalogIndex } from './catalog'
import { CORE_PHARMA_CATALOG, createCoreCatalogIndex } from './corePack'
import { evaluatePatientRegimen } from './engine'
import { ACUTE_INTERNAL_DRUGS } from './packs/acuteInternal'
import { CHRONIC_MENTAL_DRUGS } from './packs/chronicMental'
import { EXTENDED_PHARMA_DRUGS } from './packs/extendedCatalog'
import { HIV_INFECTIOUS_DRUGS } from './packs/hivInfectious'
import { PSYCHIATRY_GERIATRICS_DRUGS } from './packs/psychiatryGeriatrics'
import { resolveMedications } from './resolver'
import type { DrugEntry } from './types'

describe('CORE_PHARMA_CATALOG', () => {
  it('contains valid unique drug IDs, combination references, and source citations on every rule', () => {
    const ids = CORE_PHARMA_CATALOG.drugs.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(CORE_PHARMA_CATALOG.drugs.length).toBeGreaterThanOrEqual(20)

    const idSet = new Set(ids)
    for (const combo of CORE_PHARMA_CATALOG.combinations) {
      expect(combo.componentDrugIds.length).toBeGreaterThanOrEqual(2)
      for (const componentId of combo.componentDrugIds) {
        expect(idSet.has(componentId)).toBe(true)
      }
    }

    for (const rule of CORE_PHARMA_CATALOG.pairRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }
    for (const rule of CORE_PHARMA_CATALOG.conditionRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }
    for (const rule of CORE_PHARMA_CATALOG.startRules) {
      expect(rule.source.trim().length).toBeGreaterThan(0)
    }

    // Verify duplication groups and exceptions
    const groupIds = CORE_PHARMA_CATALOG.duplicationGroups.map((g) => g.id)
    expect(groupIds).toEqual(
      expect.arrayContaining([
        'nsaid-systemic',
        'acei',
        'arb',
        'ppi',
        'statins',
        'ssri',
        'sulfonylureas',
        'systemic-corticosteroids',
        'vkas',
        'beta-blockers',
        'non-dhp-ccb',
        'benzodiazepines',
        'antipsychotics',
        'gabapentinoids',
        'anticoagulants',
        'opioids',
        'incretins',
        'dhp-ccb',
        'muscle-relaxants',
        'saba-inhaled',
        'laba-inhaled',
        'lama-inhaled',
      ]),
    )
    expect(CORE_PHARMA_CATALOG.version).toBe('3.0.0-core')
    expect(CORE_PHARMA_CATALOG.drugs.length).toBeGreaterThanOrEqual(65)
    expect(CORE_PHARMA_CATALOG.combinations.length).toBeGreaterThanOrEqual(10)
    expect(CORE_PHARMA_CATALOG.duplicationExceptions.length).toBeGreaterThanOrEqual(4)
    expect(CORE_PHARMA_CATALOG.multiDrugRules?.length).toBe(5)
  })

  it('evaluates end-to-end HIV Biktarvy/Prezcobix + comorbidities scenarios cleanly', () => {
    const index = createCoreCatalogIndex()
    const resolved = resolveMedications(
      ['Prezcobix', 'Truvada', 'Simvastatina 20 mg', 'Fluticasona'],
      index,
    )

    expect(resolved.unresolved).toEqual([])
    expect(resolved.ambiguous).toEqual([])

    const report = evaluatePatientRegimen(
      {
        conditions: ['hiv', 'dyslipidemia', 'asthma'],
        clinicalFlags: { ageYears: 52, eGfr: 78 },
        medications: resolved.resolved.map((r) => r.medication),
      },
      index,
    )

    // Darunavir + Cobicistat es potenciación PK intencional, no debe generar falsa alerta DDI entre sí
    expect(report.alerts.some((a) => a.id === 'pk-boost-drv-cobi')).toBe(false)
    // Truvada (TDF/FTC) no debe generar falsa duplicidad ATC en VIH gracias a duplicationExceptions
    expect(report.polypharmacySummary.duplicateAtcGroups).toEqual([])

    // Cobicistat + Simvastatina y + Fluticasona deben alertar como critical/high
    expect(
      report.alerts.some(
        (a) =>
          (a.severity === 'critical' || a.severity === 'high') &&
          a.involvedDrugIds.includes('simvastatina'),
      ),
    ).toBe(true)
    expect(
      report.alerts.some(
        (a) =>
          (a.severity === 'critical' || a.severity === 'high') &&
          a.involvedDrugIds.includes('fluticasona'),
      ),
    ).toBe(true)
  })

  it('evaluates renal and pregnancy condition rules and START omission rules correctly', () => {
    const index = createCoreCatalogIndex()

    // 1. Metformin with eGFR < 30 triggers renal-metformin-egfr-lt30
    const reportRenal = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: { eGfr: 25 },
        medications: [{ drugId: 'metformina' }],
      },
      index,
    )
    expect(reportRenal.alerts.some((a) => a.id === 'renal-metformin-egfr-lt30')).toBe(true)

    // 2. TDF with eGFR <= 59 triggers hiv-tdf-ckd-warning
    const reportTdf = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: { eGfr: 45 },
        medications: [{ drugId: 'tenofovir-disoproxil' }],
      },
      index,
    )
    expect(reportTdf.alerts.some((a) => a.id === 'hiv-tdf-ckd-warning')).toBe(true)

    // 3. Efavirenz in pregnancy triggers pregnancy-efavirenz-check
    const reportPreg = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: { pregnant: true },
        medications: [{ drugId: 'efavirenz' }],
      },
      index,
    )
    expect(reportPreg.alerts.some((a) => a.id === 'pregnancy-efavirenz-check')).toBe(true)

    // 4. HIV without ART triggers start-hiv-art-coverage omission alert
    const reportStart = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: {},
        medications: [],
      },
      index,
    )
    expect(reportStart.indicationAudit.missingStartTherapies.some((m) => m.ruleId === 'start-hiv-art-coverage')).toBe(true)
  })

  it('satisfies START HIV/T2DM rules via ATC prefixes, suppresses T2DM START in CKD stage 5, and resolves slashed combo strengths', () => {
    const ingestedDrugs: DrugEntry[] = [
      {
        id: 'raltegravir',
        inn: 'Raltegravir',
        atcCodes: ['J05AJ01'],
        synonyms: ['Isentress'],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: false },
        provenance: { source: 'rxclass' },
      },
      {
        id: 'empagliflozina',
        inn: 'Empagliflozina',
        atcCodes: ['A10BK03'],
        synonyms: ['Jardiance'],
        cypRoles: [],
        acbScore: 0,
        indications: [],
        coverage: { hasStructuredIndications: false, hasCypProfile: false },
        provenance: { source: 'rxclass' },
      },
    ]
    const mergedIndex = createCatalogIndex(mergeCatalogWithIngested(CORE_PHARMA_CATALOG, ingestedDrugs))

    // Online-ingested J05A ARV satisfies start-hiv-art-coverage
    const hivWithIngestedArv = evaluatePatientRegimen(
      {
        conditions: ['hiv'],
        clinicalFlags: {},
        medications: [{ drugId: 'raltegravir' }],
      },
      mergedIndex,
    )
    expect(
      hivWithIngestedArv.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-hiv-art-coverage',
      ),
    ).toBe(false)

    // T2DM without antidiabetic triggers start-t2dm-firstline with info severity
    const t2dmMissing = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: {},
        medications: [],
      },
      mergedIndex,
    )
    const t2dmAlert = t2dmMissing.alerts.find((a) => a.id === 'start-t2dm-firstline')
    expect(t2dmAlert?.severity).toBe('info')

    // ckd_stage5 suppresses start-t2dm-firstline
    const t2dmCkd5 = evaluatePatientRegimen(
      {
        conditions: ['t2dm', 'ckd_stage5'],
        clinicalFlags: { eGfr: 10 },
        medications: [],
      },
      mergedIndex,
    )
    expect(
      t2dmCkd5.indicationAudit.missingStartTherapies.some((m) => m.ruleId === 'start-t2dm-firstline'),
    ).toBe(false)

    // Non-metformin A10 drug satisfies start-t2dm-firstline
    const t2dmWithSglt2 = evaluatePatientRegimen(
      {
        conditions: ['t2dm'],
        clinicalFlags: {},
        medications: [{ drugId: 'empagliflozina' }],
      },
      mergedIndex,
    )
    expect(
      t2dmWithSglt2.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-t2dm-firstline',
      ),
    ).toBe(false)

    // Slashed combo strength resolves Truvada 200/300 mg to Emtricitabina + Tenofovir disoproxil
    const truvadaResolved = resolveMedications(['Truvada 200/300 mg'], mergedIndex)
    expect(truvadaResolved.unresolved).toEqual([])
    expect(truvadaResolved.resolved.map((r) => r.medication.drugId)).toEqual([
      'emtricitabina',
      'tenofovir-disoproxil',
    ])
  })

  it('keeps Core Pack v2/v4 referentially consistent (unique rule ids, valid drugId targets, matching ATC prefixes)', () => {
    const drugIds = new Set(CORE_PHARMA_CATALOG.drugs.map((d) => d.id))
    const mergedWithExtended = mergeCatalogWithIngested(CORE_PHARMA_CATALOG, EXTENDED_PHARMA_DRUGS)
    const allAtc = mergedWithExtended.drugs.flatMap((d) => d.atcCodes.map((c) => c.toUpperCase()))

    const ruleIds = [
      ...CORE_PHARMA_CATALOG.pairRules.map((r) => r.id),
      ...CORE_PHARMA_CATALOG.conditionRules.map((r) => r.id),
      ...CORE_PHARMA_CATALOG.startRules.map((r) => r.id),
      ...(CORE_PHARMA_CATALOG.multiDrugRules ?? []).map((r) => r.id),
    ]
    expect(new Set(ruleIds).size).toBe(ruleIds.length)

    const targets = [
      ...CORE_PHARMA_CATALOG.pairRules.flatMap((r) => [r.targetA, r.targetB]),
      ...CORE_PHARMA_CATALOG.conditionRules.flatMap((r) =>
        r.excludeTarget ? [r.target, r.excludeTarget] : [r.target],
      ),
      ...CORE_PHARMA_CATALOG.startRules.flatMap((r) => r.expectedAnyOf),
      ...(CORE_PHARMA_CATALOG.multiDrugRules ?? []).flatMap((r) =>
        r.requiredTargets.flatMap((slot) => [
          ...(slot.anyOfTargets ?? [slot.target]),
          ...(slot.excludeTarget ? [slot.excludeTarget] : []),
        ]),
      ),
    ]
    for (const target of targets) {
      if ('drugId' in target) {
        expect(drugIds.has(target.drugId)).toBe(true)
      } else if (target.atcPrefix !== '') {
        expect(allAtc.some((code) => code.startsWith(target.atcPrefix.toUpperCase()))).toBe(true)
      }
    }
  })

  it('evaluates Core Pack v2 acute, antimicrobial, and chronic clinical rules accurately', () => {
    const index = createCoreCatalogIndex()
    const run = (
      queries: string[],
      conditions: string[],
      clinicalFlags: Parameters<typeof evaluatePatientRegimen>[0]['clinicalFlags'] = {},
    ) => {
      const resolution = resolveMedications(queries, index)
      expect(resolution.unresolved).toEqual([])
      expect(resolution.ambiguous).toEqual([])
      return evaluatePatientRegimen(
        {
          conditions,
          clinicalFlags,
          medications: resolution.resolved.map((r) => r.medication),
        },
        index,
      )
    }

    // 1. Warfarina + cotrimoxazol: interacción mayor (CYP2C9 / INR)
    const warfarinCotri = run(['Warfarina', 'Cotrimoxazol'], ['atrial_fibrillation'])
    const warfarinAlert = warfarinCotri.alerts.find((a) => a.id === 'ddi-warfarin-cotrimoxazole')
    expect(warfarinAlert?.severity).toBe('high')
    expect(warfarinAlert?.involvedDrugIds.sort()).toEqual(['trimetoprim-sulfametoxazol', 'warfarina'])

    // 2. Evotaz (atazanavir + cobicistat) es potenciación intencional, pero cobicistat + simvastatina es crítico
    const evotazSimva = run(['Evotaz', 'Simvastatina'], ['hiv', 'dyslipidemia'])
    expect(
      evotazSimva.alerts.some((a) => a.id === 'cyp-inh-CYP3A4-atazanavir::cobicistat'),
    ).toBe(false)
    expect(evotazSimva.polypharmacySummary.duplicateAtcGroups).toEqual([])
    expect(
      evotazSimva.alerts.find((a) => a.id === 'ddi-simvastatin-cobicistat')?.severity,
    ).toBe('critical')

    // 3. Nitrofurantoína con eGFR < 30
    const nitro = run(['Nitrofurantoína'], ['uti'], { eGfr: 25 })
    expect(nitro.alerts.some((a) => a.id === 'renal-nitrofurantoin-egfr-lt30')).toBe(true)

    // 4. Valproato en embarazo es crítico
    const valproate = run(['Valproato'], ['epilepsy'], { pregnant: true })
    expect(
      valproate.alerts.find((a) => a.id === 'pregnancy-valproate-teratogenic')?.severity,
    ).toBe('critical')

    // 5. Dolutegravir + cationes polivalentes (hierro oral)
    const dtgIron = run(['Dolutegravir', 'Fierro oral'], ['hiv'])
    expect(dtgIron.alerts.some((a) => a.id === 'ddi-dolutegravir-cations')).toBe(true)

    // 6. Tramadol + ISRS (sertralina)
    const tramadolSsri = run(['Tramadol', 'Sertralina'], ['pain', 'depression'])
    expect(tramadolSsri.alerts.some((a) => a.id === 'ddi-tramadol-ssri')).toBe(true)

    // 7. Amiodarona + levofloxacino: riesgo aditivo QT
    const qt = run(['Amiodarona', 'Levofloxacino'], ['atrial_fibrillation', 'respiratory_infection'], {
      qtcMs: 490,
    })
    expect(qt.alerts.some((a) => a.id === 'qt-prolongation-risk')).toBe(true)

    // 8. AAS + clopidogrel en SCA no genera falsa duplicidad ATC (doble antiagregación)
    const dapt = run(['AAS', 'Clopidogrel'], ['acs'])
    expect(dapt.polypharmacySummary.duplicateAtcGroups).toEqual([])

    // 9. Fibrilación auricular sin anticoagulación dispara omisión START
    const afOmission = run(['Digoxina'], ['atrial_fibrillation'])
    expect(
      afOmission.indicationAudit.missingStartTherapies.some(
        (m) => m.ruleId === 'start-af-anticoagulation',
      ),
    ).toBe(true)
  })

  it('includes built-in ISP Chile registry drugs and brands while keeping Core Pack provenance intact', () => {
    const index = createCoreCatalogIndex()
    expect(CORE_PHARMA_CATALOG.drugs.length).toBeGreaterThanOrEqual(275)
    expect(CORE_PHARMA_CATALOG.combinations.length).toBeGreaterThanOrEqual(40)

    const atorvastatina = index.drugsById.get('atorvastatina')
    expect(atorvastatina?.provenance.source).toBe('core')
    expect(atorvastatina?.cypRoles.length).toBeGreaterThan(0)

    const resolved = resolveMedications(['Plenica', 'Bivir', 'Olmepress D'], index)
    expect(resolved.unresolved).toEqual([])
    expect(resolved.ambiguous).toEqual([])
    expect(resolved.resolved.map((r) => r.medication.drugId)).toEqual(
      expect.arrayContaining([
        'pregabalina',
        'lamivudina',
        'zidovudina',
        'olmesartan',
        'hidroclorotiazida',
      ]),
    )
  })

  it('expone los 24 fármacos curados de psiquiatría, geriatría y neurología con ATC y perfiles clínicos', () => {
    expect(PSYCHIATRY_GERIATRICS_DRUGS.length).toBe(24)
    expect(new Set(PSYCHIATRY_GERIATRICS_DRUGS.map((d) => d.id)).size).toBe(24)
    for (const drug of PSYCHIATRY_GERIATRICS_DRUGS) {
      expect(drug.atcCodes.length).toBeGreaterThan(0)
      expect(drug.indications.length).toBeGreaterThan(0)
      expect(drug.provenance.source).toBe('core')
      expect(drug.coverage.hasCypProfile).toBe(true)
      expect(drug.coverage.hasStructuredIndications).toBe(true)
    }
  })

  it('amplía acuteInternal (25) y hivInfectious (8) con anticoagulantes, ARA-II, BB, BCC, AINEs y antimicrobianos clave en Chile', () => {
    const expectedAcuteIds = [
      'acenocumarol',
      'valsartan',
      'candesartan',
      'irbesartan',
      'olmesartan',
      'telmisartan',
      'carvedilol',
      'bisoprolol',
      'propranolol',
      'diltiazem',
      'verapamilo',
      'nifedipino',
      'ezetimiba',
      'indapamida',
      'celecoxib',
      'etoricoxib',
      'meloxicam',
      'ketoprofeno',
      'metamizol',
      'codeina',
      'esomeprazol',
      'lansoprazol',
      'domperidona',
      'ondansetron',
      'metoclopramida',
    ] as const
    const expectedHivIds = [
      'voriconazol',
      'ketoconazol',
      'moxifloxacino',
      'doxiciclina',
      'cloxacilina',
      'ceftriaxona',
      'meropenem',
      'vancomicina',
    ] as const

    const acuteById = new Map(ACUTE_INTERNAL_DRUGS.map((d) => [d.id, d]))
    const hivById = new Map(HIV_INFECTIOUS_DRUGS.map((d) => [d.id, d]))

    for (const id of expectedAcuteIds) {
      const drug = acuteById.get(id)
      expect(drug).toBeDefined()
      expect(drug?.atcCodes.length).toBeGreaterThan(0)
      expect(drug?.indications.length).toBeGreaterThan(0)
      expect(drug?.provenance.source).toBe('core')
      expect(drug?.coverage.hasCypProfile).toBe(true)
      expect(drug?.coverage.hasStructuredIndications).toBe(true)
    }

    for (const id of expectedHivIds) {
      const drug = hivById.get(id)
      expect(drug).toBeDefined()
      expect(drug?.atcCodes.length).toBeGreaterThan(0)
      expect(drug?.indications.length).toBeGreaterThan(0)
      expect(drug?.provenance.source).toBe('core')
      expect(drug?.coverage.hasCypProfile).toBe(true)
      expect(drug?.coverage.hasStructuredIndications).toBe(true)
    }

    const allCuratedIds = [
      ...ACUTE_INTERNAL_DRUGS.map((d) => d.id),
      ...HIV_INFECTIOUS_DRUGS.map((d) => d.id),
      ...CHRONIC_MENTAL_DRUGS.map((d) => d.id),
      ...PSYCHIATRY_GERIATRICS_DRUGS.map((d) => d.id),
    ]
    expect(new Set(allCuratedIds).size).toBe(allCuratedIds.length)
  })

  it('ensambla Core Pack v3 con PSYCHIATRY_GERIATRICS_DRUGS, limpia variantes ISP y cubre códigos WHO ATC de 5.º nivel', () => {
    const index = createCoreCatalogIndex()

    expect(CORE_PHARMA_CATALOG.version).toBe('3.0.0-core')
    expect(CORE_PHARMA_CATALOG.drugs.length).toBeGreaterThanOrEqual(275)

    // Variantes duplicadas ISP eliminadas/fusionadas
    expect(index.drugsById.has('amitriptina')).toBe(false)
    expect(index.drugsById.has('trimebutino')).toBe(false)

    // Fármacos ISP-only con códigos WHO ATC de 5.º nivel verificados
    expect(index.drugsById.get('bicalutamida')?.atcCodes).toContain('L02BB03')
    expect(index.drugsById.get('imatinib')?.atcCodes).toContain('L01EA01')
    expect(index.drugsById.get('tamsulosina')?.atcCodes).toContain('G04CA02')
    expect(index.drugsById.get('amidotrizoato')?.atcCodes).toContain('V08AA01')
    expect(index.drugsById.get('ioversol')?.atcCodes).toContain('V08AB07')
    expect(index.drugsById.get('gadoversetamida')?.atcCodes).toContain('V08CA06')
    expect(index.drugsById.get('aminoacidos')?.atcCodes).toContain('B05BA01')
    expect(index.drugsById.get('trimebutina')?.atcCodes).toContain('A03AA05')

    // Resolución de variantes hacia entradas canónicas
    const variantResolution = resolveMedications(['Trimebutino', 'Amitriptina'], index)
    expect(variantResolution.unresolved).toEqual([])
    expect(variantResolution.ambiguous).toEqual([])
    expect(variantResolution.resolved.map((r) => r.medication.drugId)).toEqual([
      'trimebutina',
      'amitriptilina',
    ])
    expect(index.drugsById.get('amitriptilina')?.provenance.source).toBe('core')

    // PSYCHIATRY_GERIATRICS_DRUGS ensamblado en CORE_PHARMA_CATALOG con condiciones v3
    for (const drug of PSYCHIATRY_GERIATRICS_DRUGS) {
      const assembled = index.drugsById.get(drug.id)
      expect(assembled?.provenance.source).toBe('core')
      expect(assembled?.coverage.hasCypProfile).toBe(true)
      expect(assembled?.coverage.hasStructuredIndications).toBe(true)
    }
    for (const id of ['donepezilo', 'memantina', 'rivastigmina']) {
      expect(index.drugsById.get(id)?.indications.some((i) => i.conditionCode === 'dementia')).toBe(
        true,
      )
    }
    for (const id of ['alprazolam', 'diazepam', 'zolpidem', 'zopiclona']) {
      expect(index.drugsById.get(id)?.indications.some((i) => i.conditionCode === 'anxiety')).toBe(
        true,
      )
    }

    // Todos los códigos ATC siguen formato WHO ATC de 5.º nivel y solo los coadyuvantes sin ATC estándar quedan vacíos
    const allowedWithoutAtc = new Set([
      'benserazida',
      'cilastatina',
      'gestodeno',
      'l-alanina',
      'l-glutamina',
      'meglumina',
    ])
    for (const drug of CORE_PHARMA_CATALOG.drugs) {
      if (drug.atcCodes.length === 0) {
        expect(allowedWithoutAtc.has(drug.id)).toBe(true)
      } else {
        for (const code of drug.atcCodes) {
          expect(code).toMatch(/^[A-Z]\d{2}[A-Z]{2}\d{2}$/)
        }
      }
    }
  })

  it('evalúa escenarios chilenos Core Pack v3: acenocumarol, clozapina, QT, carvedilol+diltiazem y gabapentinoides', () => {
    const index = createCoreCatalogIndex()

    // 1. Acebron (Acenocumarol) + Celecoxib + embarazo -> B01AA cubre Acenocumarol en DDI y teratogenicidad
    const vka = resolveMedications(['Acebron', 'Celecoxib'], index)
    expect(vka.unresolved).toEqual([])
    const vkaReport = evaluatePatientRegimen(
      {
        conditions: ['atrial_fibrillation', 'pain'],
        clinicalFlags: { pregnant: true, eGfr: 45 },
        medications: vka.resolved.map((r) => r.medication),
      },
      index,
    )
    expect(vkaReport.alerts.some((a) => a.id === 'ddi-warfarin-nsaid')).toBe(true)
    expect(vkaReport.alerts.some((a) => a.id === 'pregnancy-warfarin-teratogenic')).toBe(true)
    expect(vkaReport.alerts.some((a) => a.id === 'stopp-nsaid-ckd')).toBe(true)

    // 2. Clozapina + Ciprofloxacino (inhibición CYP1A2 crítica)
    const clz = resolveMedications(['Clozapina', 'Ciprofloxacino'], index)
    const clzReport = evaluatePatientRegimen(
      { conditions: ['psychosis', 'uti'], clinicalFlags: {}, medications: clz.resolved.map((r) => r.medication) },
      index,
    )
    expect(clzReport.alerts.some((a) => a.id === 'ddi-clozapine-ciprofloxacin')).toBe(true)

    // 3. Carvedilol + Diltiazem (C07A + C08D)
    const bb = resolveMedications(['Carvedilol', 'Diltiazem'], index)
    const bbReport = evaluatePatientRegimen(
      { conditions: ['htn'], clinicalFlags: {}, medications: bb.resolved.map((r) => r.medication) },
      index,
    )
    expect(bbReport.alerts.some((a) => a.id === 'ddi-bb-non-dhp-ccb')).toBe(true)

    // 4. Escitalopram + Ondansetrón + QTc elevado -> riesgo aditivo QT
    const qt = resolveMedications(['Escitalopram', 'Ondansetrón'], index)
    const qtReport = evaluatePatientRegimen(
      { conditions: ['depression'], clinicalFlags: { qtcMs: 495 }, medications: qt.resolved.map((r) => r.medication) },
      index,
    )
    expect(qtReport.alerts.some((a) => a.id === 'qt-prolongation-risk')).toBe(true)

    // 5. Pregabalina (Plenica) + Gabapentina -> duplicidad N02BF; Valproato + Levetiracetam -> sin falsa duplicidad
    const gaba = resolveMedications(['Plenica', 'Gabapentina'], index)
    const gabaReport = evaluatePatientRegimen(
      { conditions: ['neuropathic_pain'], clinicalFlags: {}, medications: gaba.resolved.map((r) => r.medication) },
      index,
    )
    expect(gabaReport.polypharmacySummary.duplicateAtcGroups).toContain('Gabapentinoides')

    const aed = resolveMedications(['Valproato', 'Levetiracetam'], index)
    const aedReport = evaluatePatientRegimen(
      { conditions: ['epilepsy'], clinicalFlags: {}, medications: aed.resolved.map((r) => r.medication) },
      index,
    )
    expect(aedReport.polypharmacySummary.duplicateAtcGroups).toEqual([])
  })

  it('evalúa reglas clínicas v3 adicionales (IBP/clopidogrel, opioides, SNRI, voriconazol, domperidona, Beers y duplicidades v3)', () => {
    const index = createCoreCatalogIndex()
    const run = (
      queries: string[],
      conditions: string[],
      clinicalFlags: Parameters<typeof evaluatePatientRegimen>[0]['clinicalFlags'] = {},
    ) => {
      const res = resolveMedications(queries, index)
      expect(res.unresolved).toEqual([])
      expect(res.ambiguous).toEqual([])
      return evaluatePatientRegimen(
        { conditions, clinicalFlags, medications: res.resolved.map((r) => r.medication) },
        index,
      )
    }

    // B01AA cubre Acenocumarol en todas las reglas VKA
    const acenoMulti = run(['Acebron', 'Cotrimoxazol', 'Amiodarona', 'AAS', 'Fluconazol', 'Metronidazol'], ['atrial_fibrillation'])
    for (const ruleId of [
      'ddi-warfarin-cotrimoxazole',
      'ddi-warfarin-amiodarone',
      'ddi-warfarin-aspirin',
      'ddi-warfarin-azoles',
      'ddi-warfarin-metronidazole',
    ]) {
      expect(acenoMulti.alerts.some((a) => a.id === ruleId)).toBe(true)
    }

    // Clopidogrel + Esomeprazol
    expect(run(['Clopidogrel', 'Esomeprazol'], ['acs', 'gerd']).alerts.some((a) => a.id === 'ddi-clopidogrel-esomeprazole')).toBe(true)

    // Opioide + Benzodiacepina y Opioide + Gabapentinoide
    expect(run(['Tramadol', 'Alprazolam'], ['pain', 'anxiety']).alerts.some((a) => a.id === 'ddi-opioid-benzo')).toBe(true)
    expect(run(['Tramadol', 'Clonazepam'], ['pain', 'epilepsy']).alerts.some((a) => a.id === 'ddi-opioid-clonazepam')).toBe(true)
    expect(run(['Tramadol', 'Pregabalina'], ['pain', 'neuropathic_pain']).alerts.some((a) => a.id === 'ddi-opioid-gabapentinoid')).toBe(true)

    // Tramadol + Venlafaxina (SNRI) sin duplicar sobre ISRS
    expect(run(['Tramadol', 'Venlafaxina'], ['pain', 'depression']).alerts.some((a) => a.id === 'ddi-tramadol-snri')).toBe(true)
    const tramadolSsriAlerts = run(['Tramadol', 'Escitalopram'], ['pain', 'depression']).alerts.filter((a) =>
      a.id.startsWith('ddi-tramadol-'),
    )
    expect(tramadolSsriAlerts.map((a) => a.id)).toEqual(['ddi-tramadol-ssri'])

    // Voriconazol + sustratos CYP3A4 críticos (Tacrolimus L04AD y Simvastatina)
    const voriTac = run(['Voriconazol', 'Tacrolimús'], ['mycosis'])
    expect(voriTac.alerts.some((a) => a.id === 'ddi-voriconazole-cyp3a4-substrates')).toBe(true)
    expect(run(['Voriconazol', 'Simvastatina'], ['mycosis', 'dyslipidemia']).alerts.some((a) => a.id === 'ddi-voriconazole-simvastatin')).toBe(true)

    // Domperidona + Claritromicina (CYP3A4 + QT), Domperidona con QTc >= 470, Metoclopramida/Clonazepam/Z-drugs en >= 65
    const dompClari = run(['Domperidona', 'Claritromicina'], ['gerd', 'respiratory_infection'])
    expect(dompClari.alerts.find((a) => a.id === 'ddi-domperidone-cyp3a4-qt')?.severity).toBe('critical')
    expect(dompClari.alerts.some((a) => a.id.startsWith('cyp-inh-CYP3A4-'))).toBe(false)

    const elderlyGeri = run(['Domperidona', 'Metoclopramida', 'Clonazepam', 'Zolpidem'], ['gerd', 'anxiety'], {
      ageYears: 72,
      qtcMs: 475,
    })
    expect(elderlyGeri.alerts.some((a) => a.id === 'qt-domperidone-prolonged-qtc')).toBe(true)
    expect(elderlyGeri.alerts.some((a) => a.id === 'elderly-domperidone-cardiac-risk')).toBe(true)
    expect(elderlyGeri.alerts.some((a) => a.id === 'beers-metoclopramide-elderly')).toBe(true)
    expect(elderlyGeri.alerts.some((a) => a.id === 'beers-clonazepam-elderly')).toBe(true)
    expect(elderlyGeri.alerts.some((a) => a.id === 'beers-z-drugs-elderly')).toBe(true)

    // Duplicidades v3 (clonazepam+alprazolam, carvedilol+bisoprolol, diltiazem+verapamilo, acenocumarol+warfarina, risperidona+olanzapina)
    expect(run(['Clonazepam', 'Alprazolam'], ['anxiety']).polypharmacySummary.duplicateAtcGroups).toContain('Benzodiacepinas')
    expect(run(['Carvedilol', 'Bisoprolol'], ['hf']).polypharmacySummary.duplicateAtcGroups).toContain('Betabloqueadores')
    expect(run(['Diltiazem', 'Verapamilo'], ['htn']).polypharmacySummary.duplicateAtcGroups).toContain(
      'Bloqueadores de canales de calcio no dihidropiridínicos',
    )
    expect(run(['Acenocumarol', 'Warfarina'], ['atrial_fibrillation']).polypharmacySummary.duplicateAtcGroups).toContain(
      'Antagonistas de la Vitamina K (AVK)',
    )
    expect(run(['Risperidona', 'Olanzapina'], ['psychosis']).polypharmacySummary.duplicateAtcGroups).toContain('Antipsicóticos')

    // Combinaciones válidas sin falsa duplicidad: Escitalopram + Mirtazapina; Carvedilol + Amlodipino
    expect(run(['Escitalopram', 'Mirtazapina'], ['depression']).polypharmacySummary.duplicateAtcGroups).toEqual([])
    expect(run(['Carvedilol', 'Amlodipino'], ['htn']).polypharmacySummary.duplicateAtcGroups).toEqual([])
  })

  it('mantiene monographText undefined en Core sin ficha y corrige telmisartán PGP, codeína+N05CD, ácido zoledrónico y ansiedad en ISRS/clonazepam', () => {
    const index = createCoreCatalogIndex()

    // Ningún fármaco base fusionado con ISP debe arrastrar monographText vacío
    for (const drug of CORE_PHARMA_CATALOG.drugs) {
      expect(drug.monographText).toBeUndefined()
    }

    // Ácido Zoledrónico corrige INN manteniendo sinonimia con typo previo
    expect(index.drugsById.get('acido-zoledronico')?.inn).toBe('Ácido Zoledrónico')
    const zol = resolveMedications(['Ácido Zolendrónico'], index)
    expect(zol.resolved.map((r) => r.medication.drugId)).toEqual(['acido-zoledronico'])

    // Telmisartán sin falsos positivos de PGP con inhibidores PGP
    const telm = resolveMedications(['Telmisartán', 'Diltiazem'], index)
    const telmReport = evaluatePatientRegimen(
      { conditions: ['htn'], clinicalFlags: {}, medications: telm.resolved.map((r) => r.medication) },
      index,
    )
    expect(telmReport.alerts.some((a) => a.id.startsWith('cyp-inh-PGP'))).toBe(false)

    // Codeína + benzodiacepina hipnótica N05CD (Midazolam)
    const codMid = resolveMedications(['Codeína', 'Midazolam'], index)
    const codMidReport = evaluatePatientRegimen(
      { conditions: ['pain', 'sedation'], clinicalFlags: {}, medications: codMid.resolved.map((r) => r.medication) },
      index,
    )
    expect(codMidReport.alerts.some((a) => a.id === 'ddi-codeine-bzd-hypnotic')).toBe(true)

    // Ansiedad cubierta en escitalopram, citalopram, paroxetina, venlafaxina, sertralina y clonazepam
    const anxietyDrugs = ['Escitalopram', 'Citalopram', 'Paroxetina', 'Venlafaxina', 'Sertralina', 'Clonazepam']
    for (const name of anxietyDrugs) {
      const res = resolveMedications([name], index)
      const rep = evaluatePatientRegimen(
        { conditions: ['anxiety'], clinicalFlags: {}, medications: res.resolved.map((r) => r.medication) },
        index,
      )
      expect(rep.alerts.some((a) => a.category === 'indication_gap')).toBe(false)
    }

    // Reglas v4 aplicables directo en Core + ISP: metotrexato, ciclobenzaprina, BCC DHP, y exclusión N05AN para Litio
    const mtxCotri = resolveMedications(['Metotrexato', 'Cotrimoxazol'], index)
    const mtxReport = evaluatePatientRegimen(
      { conditions: ['uti'], clinicalFlags: {}, medications: mtxCotri.resolved.map((r) => r.medication) },
      index,
    )
    expect(mtxReport.alerts.some((a) => a.id === 'ddi-methotrexate-cotrimoxazole')).toBe(true)

    const cicloElderly = resolveMedications(['Ciclobenzaprina'], index)
    const cicloReport = evaluatePatientRegimen(
      { conditions: ['pain'], clinicalFlags: { ageYears: 72 }, medications: cicloElderly.resolved.map((r) => r.medication) },
      index,
    )
    expect(cicloReport.alerts.some((a) => a.id === 'beers-muscle-relaxants-elderly')).toBe(true)

    const dhpDup = resolveMedications(['Amlodipino', 'Nifedipino'], index)
    const dhpReport = evaluatePatientRegimen(
      { conditions: ['htn'], clinicalFlags: {}, medications: dhpDup.resolved.map((r) => r.medication) },
      index,
    )
    expect(dhpReport.polypharmacySummary.duplicateAtcGroups).toContain(
      'Bloqueadores de canales de calcio DHP',
    )

    const lithiumIngested: DrugEntry = {
      id: 'litio',
      inn: 'Litio',
      atcCodes: ['N05AN01'],
      synonyms: ['Lithium'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'rxclass' },
    }
    const withLithiumIndex = createCatalogIndex(
      mergeCatalogWithIngested(CORE_PHARMA_CATALOG, [lithiumIngested]),
    )
    const lithiumOlanzReport = evaluatePatientRegimen(
      {
        conditions: ['psychosis'],
        clinicalFlags: { ageYears: 70 },
        medications: [{ drugId: 'litio' }, { drugId: 'olanzapina' }],
      },
      withLithiumIndex,
    )
    expect(lithiumOlanzReport.polypharmacySummary.duplicateAtcGroups).not.toContain('Antipsicóticos')
    const antipsychoticAlerts = lithiumOlanzReport.alerts.filter((a) =>
      a.id.startsWith('beers-antipsychotics-elderly'),
    )
    expect(antipsychoticAlerts).toHaveLength(1)
    expect(antipsychoticAlerts[0]?.involvedDrugIds).toEqual(['olanzapina'])
  })
})
