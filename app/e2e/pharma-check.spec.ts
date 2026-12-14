import { expect, test, type Page } from '@playwright/test'

async function onboardCleanSession(page: Page): Promise<void> {
  await page.goto('/')
  await page.evaluate(async () => {
    localStorage.clear()
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('cuaderno-medico')
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  })
  await page.reload()

  const loginScreen = page.getByTestId('login-screen')
  if (await loginScreen.isVisible({ timeout: 3000 }).catch(() => false)) {
    await page.getByTestId('setup-pin-input').fill('1234')
    await page.getByTestId('setup-pin-confirm-input').fill('1234')
    await page.getByTestId('setup-pin-submit-btn').click()
  }

  await expect(page.getByTestId('header-pharma-btn')).toBeVisible({ timeout: 15000 })
  await page.waitForLoadState('networkidle')
}

test.describe('Revisión farmacoterapéutica (PharmaCheckModal E2E)', () => {
  test('pega lista con combinación, evalúa offline alertas críticas e informativas colapsadas y quita componente individual', async ({
    page,
  }) => {
    await onboardCleanSession(page)

    await page.getByTestId('header-pharma-btn').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('pharma-report-empty')).toBeVisible()

    // Garantizar ejecución 100% offline una vez cargados los chunks de React.lazy en dev
    await page.waitForLoadState('networkidle')
    const modalRequests: string[] = []
    page.on('request', (req) => modalRequests.push(req.url()))
    await page.context().setOffline(true)

    // Modo pegar lista con combinación fija (Truvada), sinónimo (Norvir), dosis y potenciación VIH
    await dialog.getByTestId('pharma-toggle-paste').click()
    await expect(dialog.getByTestId('pharma-toggle-paste')).toHaveAttribute('aria-pressed', 'true')

    const pasteBox = dialog.getByTestId('pharma-paste-textarea')
    await pasteBox.fill('Truvada 200/300 mg\nNorvir\nSimvastatina 20 mg\nDarunavir')
    await expect(dialog.getByTestId('pharma-paste-preview')).toContainText(
      '5 resueltos · 0 ambiguos · 0 no reconocidos',
    )

    await dialog.getByTestId('pharma-paste-confirm').click()

    // Chips resueltos incluyendo los dos principios activos diferenciados de Truvada
    const resolvedList = dialog.getByTestId('pharma-resolved-list')
    await expect(resolvedList).toContainText('Emtricitabina (Truvada 200/300 mg)')
    await expect(resolvedList).toContainText('Tenofovir disoproxil (Truvada 200/300 mg)')
    await expect(resolvedList).toContainText('Norvir')
    await expect(resolvedList).toContainText('Simvastatina')
    await expect(resolvedList).toContainText('Darunavir')

    // Seleccionar VIH / TARV para activar auditoría de indicaciones (Simvastatina queda como info colapsada)
    await dialog
      .getByTestId('pharma-condition-chips')
      .getByRole('button', { name: 'VIH / TARV', exact: true })
      .click()

    // Alerta crítica DDI Simvastatina + Ritonavir con fármacos involucrados en DCI
    const criticalSection = dialog.getByTestId('pharma-alerts-critical')
    await expect(criticalSection).toBeVisible()
    await expect(criticalSection).toContainText('Fármacos: Ritonavir, Simvastatina')

    // Alertas informativas (indication_gap de Simvastatina sin dislipidemia) colapsadas por defecto
    const infoSection = dialog.getByTestId('pharma-alerts-info')
    await expect(infoSection).toBeVisible()
    const infoToggle = infoSection.getByRole('button', { name: /Ver \d+ más/i })
    await expect(infoToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(infoSection.locator('ul')).toHaveCount(0)

    await infoToggle.click()
    await expect(infoSection.getByRole('button', { name: /Ocultar/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await expect(infoSection.locator('ul')).toBeVisible()

    // Quitar solo Emtricitabina de la combinación mantiene Tenofovir disoproxil en el esquema
    await dialog
      .getByRole('button', { name: 'Quitar Emtricitabina (Truvada 200/300 mg)' })
      .click()
    await expect(resolvedList).not.toContainText('Emtricitabina (Truvada 200/300 mg)')
    await expect(resolvedList).toContainText('Tenofovir disoproxil')
    expect(modalRequests).toEqual([])
  })

  test('desambigua manualmente entradas ambiguas y corrige errores tipográficos sin adivinar', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    const medInput = dialog.getByTestId('pharma-medication-input')

    // "tenofovir" es ambiguo entre TDF y TAF; nunca se resuelve automáticamente
    await medInput.fill('tenofovir')
    await medInput.press('Enter')
    const ambiguousList = dialog.getByTestId('pharma-ambiguous-list')
    await expect(ambiguousList).toBeVisible()
    await expect(ambiguousList).toContainText('tenofovir')

    // Entrada con typo va a no resueltos (reporte aún vacío al no haber fármacos resueltos)
    await medInput.fill('metfomina')
    await medInput.press('Enter')
    const unresolvedList = dialog.getByTestId('pharma-unresolved-list')
    await expect(unresolvedList).toBeVisible()
    await expect(dialog.getByTestId('pharma-report-empty')).toBeVisible()

    // Desambiguar eligiendo Tenofovir disoproxil -> aparece el reporte con metfomina en cobertura
    await ambiguousList.getByRole('button', { name: 'Tenofovir disoproxil', exact: true }).click()
    await expect(dialog.getByTestId('pharma-ambiguous-list')).toHaveCount(0)
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText('Tenofovir disoproxil')
    await expect(dialog.getByTestId('pharma-coverage')).toContainText('metfomina')

    // Corregir typo metfomina -> metformina: se resuelve y desaparece de cobertura no reconocida
    await dialog.getByLabel('Corregir metfomina').fill('metformina')
    await unresolvedList.getByRole('button', { name: 'Corregir' }).click()
    await expect(dialog.getByTestId('pharma-unresolved-list')).toHaveCount(0)
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText(/Metformina/i)
    await expect(dialog.getByTestId('pharma-coverage')).not.toContainText('metfomina')
  })

  test('reporta reglas no cubiertas por falta de eGFR y actualiza alertas al ingresar eGFR', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    const medInput = dialog.getByTestId('pharma-medication-input')

    // Autocompletado para Ibuprofeno
    await medInput.fill('ibup')
    const suggestions = dialog.getByTestId('pharma-suggestions')
    await expect(suggestions).toBeVisible()
    await suggestions.getByRole('button', { name: /^Ibuprofeno\b/i }).click()
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText('Ibuprofeno')

    // Activar condición ERC sin ingresar eGFR
    const ckdChip = dialog
      .getByTestId('pharma-condition-chips')
      .getByRole('button', { name: 'Enfermedad renal crónica', exact: true })
    await ckdChip.click()
    await expect(ckdChip).toHaveAttribute('aria-pressed', 'true')

    const coverage = dialog.getByTestId('pharma-coverage')
    await expect(coverage).toContainText('Sin eGFR:')

    // Ingresar eGFR = 30 mL/min: desaparece el recuadro de cobertura pendiente y aparece alerta alta STOPP con DCI
    await dialog.getByTestId('pharma-egfr-input').fill('30')
    await expect(coverage).toHaveCount(0)
    const highSection = dialog.getByTestId('pharma-alerts-high')
    await expect(highSection).toBeVisible()
    await expect(highSection).toContainText('Fármacos: Ibuprofeno')
  })

  test('abre desde CommandPalette (Ctrl+K), limpia sesión completa en hijos y descarta estado al cerrar', async ({
    page,
  }) => {
    await onboardCleanSession(page)

    // Abrir vía paleta de comandos (Ctrl+K)
    await page.keyboard.press('Control+k')
    const paletteDialog = page.getByRole('dialog', { name: 'Paleta de comandos' })
    await expect(paletteDialog).toBeVisible()
    await paletteDialog.getByText('Revisar interacciones de fármacos').click()

    const modal = page.getByRole('dialog')
    await expect(modal).toBeVisible()
    await expect(modal.getByRole('heading', { name: 'Revisión farmacoterapéutica' })).toBeVisible()

    // Cargar estado en picker, perfil clínico y modo pegar lista
    await modal.getByTestId('pharma-medication-input').fill('Simvastatina')
    await modal.getByTestId('pharma-medication-input').press('Enter')
    await expect(modal.getByTestId('pharma-resolved-list')).toContainText('Simvastatina')

    const ckdChip = modal
      .getByTestId('pharma-condition-chips')
      .getByRole('button', { name: 'Enfermedad renal crónica', exact: true })
    await ckdChip.click()
    await expect(ckdChip).toHaveAttribute('aria-pressed', 'true')

    await modal.getByTestId('pharma-toggle-paste').click()
    await modal.getByTestId('pharma-paste-textarea').fill('borrador pendiente')

    // Limpiar sesión debe reiniciar esquema, perfil Y estado interno de picker/reporte
    await modal.getByRole('button', { name: /Limpiar sesión/i }).click()
    await expect(modal.getByTestId('pharma-report-empty')).toBeVisible()
    await expect(modal.getByTestId('pharma-resolved-list')).toHaveCount(0)
    await expect(ckdChip).toHaveAttribute('aria-pressed', 'false')
    await expect(modal.getByTestId('pharma-toggle-paste')).toHaveAttribute('aria-pressed', 'false')
    await expect(modal.getByTestId('pharma-medication-input')).toHaveValue('')

    // Agregar fármaco, cerrar el modal y reabrir: debe iniciar vacío
    await modal.getByTestId('pharma-medication-input').fill('Simvastatina')
    await modal.getByTestId('pharma-medication-input').press('Enter')
    await expect(modal.getByTestId('pharma-resolved-list')).toContainText('Simvastatina')

    await modal.getByRole('button', { name: 'Cerrar' }).click()
    await expect(modal).toBeHidden()

    await page.getByTestId('header-pharma-btn').click()
    const reopenedModal = page.getByRole('dialog')
    await expect(
      reopenedModal.getByRole('heading', { name: 'Revisión farmacoterapéutica' }),
    ).toBeVisible()
    await expect(reopenedModal.getByTestId('pharma-report-empty')).toBeVisible()
    await expect(reopenedModal.getByTestId('pharma-resolved-list')).toHaveCount(0)
  })

  test('evalúa Core Pack v2 (Warfarina + Cotrimoxazol) y reactividad tri-estado de embarazo', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    const medInput = dialog.getByTestId('pharma-medication-input')
    await medInput.fill('Warfarina')
    await medInput.press('Enter')
    await medInput.fill('Cotrimoxazol')
    await medInput.press('Enter')

    const highSection = dialog.getByTestId('pharma-alerts-high')
    await expect(highSection).toBeVisible()
    await expect(highSection).toContainText('Fármacos: Warfarina, Trimetoprim / Sulfametoxazol')

    // Tri-estado por defecto ('') advierte explícitamente que falta descartar embarazo
    const pregnantSelect = dialog.getByTestId('pharma-pregnant-select')
    await expect(pregnantSelect).toHaveValue('')
    await expect(dialog.getByTestId('pharma-coverage')).toContainText('Sin embarazo:')

    // Al seleccionar 'yes' se dispara la alerta crítica teratogénica y desaparece Sin embarazo
    await pregnantSelect.selectOption('yes')
    const criticalSection = dialog.getByTestId('pharma-alerts-critical')
    await expect(criticalSection).toBeVisible()
    await expect(criticalSection).toContainText(
      'Antagonista de vitamina K (Warfarina/Acenocumarol) durante el embarazo',
    )
    await expect(criticalSection).toContainText('Fármacos: Warfarina')
    await expect(dialog.getByTestId('pharma-coverage')).toHaveCount(0)

    // Al descartar ('no') desaparece la alerta crítica de embarazo sin dejar pendiente
    await pregnantSelect.selectOption('no')
    await expect(dialog.getByTestId('pharma-alerts-critical')).toHaveCount(0)
    await expect(dialog.getByTestId('pharma-coverage')).toHaveCount(0)
  })

  test('asiste errores tipográficos con sugerencias difusas y soporta navegación por teclado', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    const medInput = dialog.getByTestId('pharma-medication-input')

    await medInput.fill('metfomina')
    await medInput.press('Enter')
    const unresolved = dialog.getByTestId('pharma-unresolved-list')
    await expect(unresolved).toContainText('Quizás quisiste decir:')
    await unresolved.getByRole('button', { name: 'Metformina', exact: true }).click()

    await expect(dialog.getByTestId('pharma-unresolved-list')).toHaveCount(0)
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText(/Metformina/i)

    // Navegación con ArrowDown + Enter en el autocompletado
    await medInput.fill('ibup')
    await expect(dialog.getByTestId('pharma-suggestions')).toBeVisible()
    await medInput.press('ArrowDown')
    await medInput.press('Enter')
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText('Ibuprofeno')
  })

  test('resuelve marcas ISP Chile integradas offline, busca online vía proxy CIMA simulado y abre visor de monografía', async ({
    page,
  }) => {
    await page.route(/\/api\/pharma\/cima\/medicamentos(\?|$)/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ resultados: [{ nregistro: '77123' }] }),
      })
    })
    await page.route(/\/api\/pharma\/cima\/medicamento(\?|$)/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          nregistro: '77123',
          nombre: 'FARMACOXTEST 10 mg',
          vtm: { nombre: 'FARMACOXTEST' },
          atcs: [{ codigo: 'A10BK99' }],
          secciones: [{ titulo: 'Indicaciones terapéuticas' }],
        }),
      })
    })
    await page.route('https://rxnav.nlm.nih.gov/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ idGroup: {} }),
      })
    })
    await page.route('https://api.fda.gov/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ results: [] }),
      })
    })

    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()
    const dialog = page.getByRole('dialog')

    // 1. La opción manual de importar CSV ya no existe y marcas ISP integradas resuelven offline
    await expect(dialog.getByTestId('pharma-import-csv-btn')).toHaveCount(0)
    await expect(dialog.getByTestId('pharma-csv-input')).toHaveCount(0)

    await dialog.getByTestId('pharma-medication-input').fill('Plenica')
    await dialog.getByTestId('pharma-medication-input').press('Enter')
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText('Plenica')

    await dialog.getByTestId('pharma-medication-input').fill('Bivir')
    await dialog.getByTestId('pharma-medication-input').press('Enter')
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText('Lamivudina')
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText('Zidovudina')

    // 2. Búsqueda online explícita sobre fármaco externo no catalogado + persistencia Dexie + visor de monografía
    await dialog.getByTestId('pharma-medication-input').fill('farmacoxtest99')
    await dialog.getByTestId('pharma-medication-input').press('Enter')
    await expect(dialog.getByLabel('Corregir farmacoxtest99')).toHaveValue('farmacoxtest99')

    await dialog.getByTestId('pharma-lookup-0').click()
    await expect(dialog.getByTestId('pharma-unresolved-list')).toHaveCount(0)
    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText(/Farmacoxtest/i)
    await expect(dialog.getByTestId('pharma-cache-badge')).toContainText('1 fármacos')

    // Cerrar y reabrir para confirmar persistencia en IndexedDB (Dexie v7)
    await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await expect(dialog).toBeHidden()
    await page.getByTestId('header-pharma-btn').click()

    const reopened = page.getByRole('dialog')
    await expect(reopened.getByTestId('pharma-cache-badge')).toContainText('1 fármacos')
    await reopened.getByTestId('pharma-medication-input').fill('farmacoxtest99')
    await reopened.getByTestId('pharma-medication-input').press('Enter')
    await expect(reopened.getByTestId('pharma-resolved-list')).toContainText(/Farmacoxtest/i)

    await reopened.getByRole('button', { name: /Ver ficha de/i }).click()
    const monograph = reopened.getByTestId('pharma-monograph-panel')
    await expect(monograph).toBeVisible()
    await expect(monograph).toContainText('CIMA AEMPS')
    await expect(monograph).toContainText('A10BK99')

    await reopened.getByTestId('pharma-clear-cache-btn').click()
    await expect(reopened.getByTestId('pharma-cache-badge')).toHaveCount(0)
  })

  test('evalúa Core Pack v3 offline con Acebron (Acenocumarol) + Celecoxib y embarazo sin llamadas de red', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await page.waitForLoadState('networkidle')

    const modalRequests: string[] = []
    page.on('request', (req) => modalRequests.push(req.url()))
    await page.context().setOffline(true)

    const medInput = dialog.getByTestId('pharma-medication-input')
    await medInput.fill('Acebron')
    await medInput.press('Enter')
    await medInput.fill('Celecoxib')
    await medInput.press('Enter')

    const resolvedList = dialog.getByTestId('pharma-resolved-list')
    await expect(resolvedList).toContainText('Acebron')
    await expect(resolvedList).toContainText('Celecoxib')

    const highSection = dialog.getByTestId('pharma-alerts-high')
    await expect(highSection).toBeVisible()
    await expect(highSection).toContainText('Fármacos: Acenocumarol, Celecoxib')

    await dialog.getByTestId('pharma-pregnant-select').selectOption('yes')
    const criticalSection = dialog.getByTestId('pharma-alerts-critical')
    await expect(criticalSection).toBeVisible()
    await expect(criticalSection).toContainText(
      'Antagonista de vitamina K (Warfarina/Acenocumarol) durante el embarazo',
    )
    await expect(criticalSection).toContainText('Fármacos: Acenocumarol')
    expect(modalRequests).toEqual([])
  })

  test('muestra badge ATC sobre fármaco ISP-only (Bicalutamida), enriquece chip vía CIMA, persiste en Dexie v7 y limpia caché', async ({
    page,
  }) => {
    await page.route(/\/api\/pharma\/cima\/medicamentos(\?|$)/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ resultados: [{ nregistro: '62345' }] }),
      })
    })
    await page.route(/\/api\/pharma\/cima\/medicamento(\?|$)/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          nregistro: '62345',
          nombre: 'CASODEX 50 mg COMPRIMIDOS RECUBIERTOS CON PELICULA',
          vtm: { nombre: 'BICALUTAMIDA' },
          atcs: [{ codigo: 'L02BB03' }],
          secciones: [{ titulo: 'Indicaciones terapéuticas' }, { titulo: 'Contraindicaciones' }],
        }),
      })
    })
    await page.route('https://rxnav.nlm.nih.gov/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ idGroup: {} }),
      })
    })
    await page.route('https://api.fda.gov/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ results: [] }),
      })
    })

    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()
    const dialog = page.getByRole('dialog')

    await dialog.getByTestId('pharma-medication-input').fill('Bicalutamida')
    await dialog.getByTestId('pharma-medication-input').press('Enter')

    await expect(dialog.getByTestId('pharma-resolved-list')).toContainText('Bicalutamida')
    await expect(dialog.getByTestId('pharma-chip-tier-bicalutamida')).toHaveText('ATC')

    const chipLookupBtn = dialog.getByTestId('pharma-chip-lookup-bicalutamida')
    await expect(chipLookupBtn).toBeVisible()
    await chipLookupBtn.click()

    await expect(dialog.getByTestId('pharma-chip-lookup-bicalutamida')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Ver ficha de Bicalutamida' })).toBeVisible()
    await expect(dialog.getByTestId('pharma-cache-badge')).toContainText('1 fármacos')

    await dialog.getByRole('button', { name: 'Ver ficha de Bicalutamida' }).click()
    const monograph = dialog.getByTestId('pharma-monograph-panel')
    await expect(monograph).toBeVisible()
    await expect(monograph).toContainText('CIMA AEMPS')
    await expect(monograph).toContainText('L02BB03')

    // Cerrar y reabrir para confirmar persistencia en IndexedDB (Dexie v7)
    await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await expect(dialog).toBeHidden()
    await page.getByTestId('header-pharma-btn').click()

    const reopened = page.getByRole('dialog')
    await expect(reopened.getByTestId('pharma-cache-badge')).toContainText('1 fármacos')
    await reopened.getByTestId('pharma-medication-input').fill('Bicalutamida')
    await reopened.getByTestId('pharma-medication-input').press('Enter')
    await expect(reopened.getByRole('button', { name: 'Ver ficha de Bicalutamida' })).toBeVisible()

    await reopened.getByTestId('pharma-clear-cache-btn').click()
    await expect(reopened.getByTestId('pharma-cache-badge')).toHaveCount(0)
    await expect(reopened.getByTestId('pharma-chip-lookup-bicalutamida')).toBeVisible()

    // Verificar que fármacos del catálogo extendido siguen resolviendo tras limpiar la caché Dexie
    await reopened.getByTestId('pharma-medication-input').fill('Rivaroxaban')
    await reopened.getByTestId('pharma-medication-input').press('Enter')
    await expect(reopened.getByTestId('pharma-resolved-list')).toContainText('Rivaroxaban')
    await expect(reopened.getByTestId('pharma-chip-tier-rivaroxaban')).toHaveText('ATC')
  })

  test('carga catálogo extendido diferido offline (Rivaroxaban + Dabigatran), muestra badges ATC, tarjeta de desprescripción y alerta crítica de doble anticoagulación', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('pharma-catalog-loading')).toHaveCount(0)
    await page.waitForLoadState('networkidle')

    const modalRequests: string[] = []
    page.on('request', (req) => modalRequests.push(req.url()))
    await page.context().setOffline(true)

    const medInput = dialog.getByTestId('pharma-medication-input')
    await medInput.fill('Rivaroxaban')
    await medInput.press('Enter')
    await medInput.fill('Dabigatran')
    await medInput.press('Enter')

    await dialog
      .getByTestId('pharma-condition-chips')
      .getByRole('button', { name: 'Fibrilación auricular / anticoagulación', exact: true })
      .click()

    const resolvedList = dialog.getByTestId('pharma-resolved-list')
    await expect(resolvedList).toContainText('Rivaroxaban')
    await expect(resolvedList).toContainText('Dabigatran')
    await expect(dialog.getByTestId('pharma-chip-tier-rivaroxaban')).toHaveText('ATC')
    await expect(dialog.getByTestId('pharma-chip-tier-dabigatran-etexilato')).toHaveText('ATC')

    const deprescribingCard = dialog.getByTestId('pharma-deprescribing-summary')
    await expect(deprescribingCard).toBeVisible()
    await expect(deprescribingCard).toContainText('1 duplicidad')

    const criticalSection = dialog.getByTestId('pharma-alerts-critical')
    await expect(criticalSection).toBeVisible()
    await expect(criticalSection).toContainText('Rivaroxaban')
    await expect(criticalSection).toContainText('Dabigatran etexilato')
    await expect(criticalSection).toContainText('Doble inhibición directa de la cascada de coagulación')
    expect(modalRequests).toEqual([])
  })

  test('captura y eval\u00faa v\u00eda, dosis, frecuencia, pauta SOS/PRN, indicaci\u00f3n vinculada y techos renales/hep\u00e1ticos', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()

    const medInput = dialog.getByTestId('pharma-medication-input')

    // 1. Entrada cruda con dosis, frecuencia y marca SOS/PRN
    await medInput.fill('Paracetamol 1 g c/8h SOS')
    await medInput.press('Enter')

    await expect(dialog.getByTestId('pharma-chip-meta-paracetamol')).toContainText(
      '1 g \u00b7 c/8h \u00b7 SOS',
    )

    // 2. Activar condici\u00f3n Dolor y vincularla en el editor posol\u00f3gico inline
    await dialog
      .getByTestId('pharma-condition-chips')
      .getByRole('button', { name: 'Dolor agudo / inflamaci\u00f3n', exact: true })
      .click()

    await dialog.getByTestId('pharma-chip-posology-paracetamol').click()
    await expect(dialog.getByTestId('pharma-posology-editor-paracetamol')).toBeVisible()
    await dialog.getByTestId('pharma-med-condition-paracetamol').selectOption('pain')
    await expect(dialog.getByTestId('pharma-chip-meta-paracetamol')).toContainText(
      'Dolor agudo / inflamaci\u00f3n',
    )

    // 3. Seleccionar Child-Pugh B: paracetamol 3 g/d\u00eda dispara techo hep\u00e1tico > 2.000 mg/d\u00eda
    await dialog.locator('select').last().selectOption('B')
    const highSection = dialog.getByTestId('pharma-alerts-high')
    await expect(highSection).toBeVisible()
    await expect(highSection).toContainText('Paracetamol > 2.000 mg/d\u00eda en hepatopat\u00eda Child-Pugh B/C')

    // Reducir a 500 mg c/8h (1.500 mg/d\u00eda): desaparece alerta alta de exceso de techo
    await dialog.getByTestId('pharma-med-dose-paracetamol').fill('500 mg')
    await expect(dialog.getByTestId('pharma-alerts-high')).toHaveCount(0)

    // 4. Agregar Diclofenaco y cambiar su v\u00eda a t\u00f3pica: excluye alerta STOPP renal por falta de eGFR
    await medInput.fill('Diclofenaco')
    await medInput.press('Enter')
    await expect(dialog.getByTestId('pharma-focus-flag-eGfr')).toBeVisible()

    await dialog.getByTestId('pharma-chip-posology-diclofenaco').click()
    await dialog.getByTestId('pharma-med-route-diclofenaco').selectOption('topical')
    await expect(dialog.getByTestId('pharma-chip-meta-diclofenaco')).toContainText('T\u00f3pica')
    await expect(dialog.getByTestId('pharma-focus-flag-eGfr')).toHaveCount(0)
  })

  test('detecta Triple Whammy y carga FRIDs offline, simula y aplica retiro sin perder chips reales, y evita falsa duplicidad SABA+LABA', async ({
    page,
  }) => {
    await onboardCleanSession(page)
    await page.getByTestId('header-pharma-btn').click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('pharma-catalog-loading')).toHaveCount(0)
    await page.waitForLoadState('networkidle')

    const modalRequests: string[] = []
    page.on('request', (req) => modalRequests.push(req.url()))
    await page.context().setOffline(true)

    const medInput = dialog.getByTestId('pharma-medication-input')
    for (const drugName of ['Enalapril', 'Furosemida', 'Ibuprofeno', 'Diazepam']) {
      await medInput.fill(drugName)
      await medInput.press('Enter')
    }

    const resolvedList = dialog.getByTestId('pharma-resolved-list')
    await expect(resolvedList).toContainText('Enalapril')
    await expect(resolvedList).toContainText('Furosemida')
    await expect(resolvedList).toContainText('Ibuprofeno')
    await expect(resolvedList).toContainText('Diazepam')

    // Alerta crítica Triple Whammy, pill Caídas/FRIDs y tarjeta de desprescripción con candidatos
    const criticalSection = dialog.getByTestId('pharma-alerts-critical')
    await expect(criticalSection).toBeVisible()
    await expect(criticalSection).toContainText('Triple Whammy')

    const report = dialog.getByTestId('pharma-report')
    await expect(report).toContainText('Caídas/FRIDs')

    const deprescribingCard = dialog.getByTestId('pharma-deprescribing-summary')
    await expect(deprescribingCard).toBeVisible()
    await expect(
      deprescribingCard.locator('[data-testid^="pharma-simulate-toggle-"]').first(),
    ).toBeVisible()

    // Simular retiro de Ibuprofeno: aparece banner sin eliminar chip real del paciente
    const ibuprofenToggle = deprescribingCard.getByTestId('pharma-simulate-toggle-ibuprofeno')
    await expect(ibuprofenToggle).toBeVisible()
    await ibuprofenToggle.click()

    const simulationBanner = dialog.getByTestId('pharma-simulation-banner')
    await expect(simulationBanner).toBeVisible()
    await expect(simulationBanner).toContainText('Ibuprofeno')
    await expect(simulationBanner).toContainText('Críticas/Altas:')
    await expect(resolvedList).toContainText('Ibuprofeno')
    await expect(criticalSection).toContainText('Triple Whammy')

    // Aplicar simulación: se retira Ibuprofeno del esquema real y desaparece Triple Whammy
    await simulationBanner.getByTestId('pharma-apply-simulation').click()
    await expect(simulationBanner).toHaveCount(0)
    await expect(resolvedList).not.toContainText('Ibuprofeno')
    await expect(dialog.getByTestId('pharma-alerts-critical')).toHaveCount(0)

    // Limpiar sesión en el mismo modal offline y validar separación SABA (Salbutamol) + LABA (Salmeterol)
    await dialog.getByRole('button', { name: /Limpiar sesión/i }).click()
    await expect(dialog.getByTestId('pharma-report-empty')).toBeVisible()

    await medInput.fill('Salbutamol')
    await medInput.press('Enter')
    await medInput.fill('Salmeterol')
    await medInput.press('Enter')

    await expect(resolvedList).toContainText('Salbutamol')
    await expect(resolvedList).toContainText('Salmeterol')
    await expect(report).toBeVisible()
    await expect(report).not.toContainText('Duplicidad:')
    await expect(report).not.toContainText('Duplicidad terapéutica')
    expect(modalRequests).toEqual([])
  })
})
