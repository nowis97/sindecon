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
    await suggestions.getByRole('button', { name: /Ibuprofeno/i }).click()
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
})
