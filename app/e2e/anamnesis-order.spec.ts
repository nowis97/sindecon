import { expect, test, type Page } from '@playwright/test'

async function onboardToAcuteEncounter(page: Page): Promise<void> {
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
  const needsOnboarding = await loginScreen
    .waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false)
  if (needsOnboarding) {
    await page.getByTestId('setup-pin-input').fill('1234')
    await page.getByTestId('setup-pin-confirm-input').fill('1234')
    await page.getByTestId('setup-pin-submit-btn').click()
  }

  await expect(page.getByTestId('mode-switch-work')).toBeVisible({ timeout: 15000 })
  await page.getByTestId('mode-switch-work').click()
  await page.getByTestId('tpl-use-sys-clin-tpl-acute').click()
  await expect(page.getByTestId('encounter-raw-anamnesis')).toBeVisible()
}

test('ordena relato desordenado con Reglas rápidas, mueve Sin clasificar y persiste tras recargar', async ({
  page,
}) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await onboardToAcuteEncounter(page)

  const rawText = [
    'Alérgica a penicilina y toma losartán 50 mg.',
    'Consulta por dolor abdominal.',
    'Comenzó hace 2 días y empeora al comer.',
    'Vino acompañada de su vecina.',
  ].join('\n')

  await page.getByTestId('encounter-alias-input').fill('Anamnesis E2E')
  await page.getByTestId('encounter-raw-anamnesis').fill(rawText)
  await page.getByTestId('encounter-order-anamnesis-btn').click()

  const modal = page.getByRole('dialog')
  await expect(modal).toBeVisible()
  await modal.getByTestId('anamnesis-engine-rules').click()
  await modal.getByTestId('anamnesis-analyze-btn').click()

  await expect(modal.getByTestId('anamnesis-unclassified-section')).toContainText(
    'Vino acompañada de su vecina.',
  )

  // Mover fragmento sin clasificar a contexto_exposiciones
  await modal
    .getByTestId('anamnesis-unclassified-section')
    .locator('select')
    .selectOption('contexto_exposiciones')

  await modal.getByTestId('anamnesis-apply-btn').click()
  await expect(modal).toBeHidden()

  // Verificar campos y conservación íntegra de anamnesis_raw_text
  await expect(page.getByTestId('encounter-anam-motivo_consulta')).toHaveValue(
    'Consulta por dolor abdominal.',
  )
  await expect(page.getByTestId('encounter-anam-farmacos_alergias')).toHaveValue(
    'Alérgica a penicilina y toma losartán 50 mg.',
  )
  await expect(page.getByTestId('encounter-anam-contexto_exposiciones')).toHaveValue(
    'Vino acompañada de su vecina.',
  )
  await expect(page.getByTestId('encounter-raw-anamnesis')).toHaveValue(rawText)
  await expect(page.getByTestId('encounter-save-status')).toHaveText('Guardado', { timeout: 5000 })

  await page.reload()
  await expect(page.getByText('Anamnesis E2E')).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: 'Continuar' }).click()
  await expect(page.getByTestId('encounter-anam-motivo_consulta')).toHaveValue(
    'Consulta por dolor abdominal.',
  )
  await expect(page.getByTestId('encounter-raw-anamnesis')).toHaveValue(rawText)
  expect(consoleErrors).toEqual([])
})
