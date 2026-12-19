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
  if (
    await loginScreen
      .waitFor({ state: 'visible', timeout: 3000 })
      .then(() => true)
      .catch(() => false)
  ) {
    await page.getByTestId('setup-pin-input').fill('1234')
    await page.getByTestId('setup-pin-confirm-input').fill('1234')
    await page.getByTestId('setup-pin-submit-btn').click()
  }

  await expect(page.getByTestId('mode-switch-work')).toBeVisible({ timeout: 15000 })
}

test('flujo Estudio → Laboral → duplicar plantilla → nueva atención → persistencia → copiar', async ({
  page,
}) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await onboardCleanSession(page)

  // 1. Cambiar a Laboral
  await page.getByTestId('mode-switch-work').click()
  await expect(page.getByTestId('clinical-new-encounter-btn')).toBeVisible()
  await expect(page.getByTestId('header-decks-btn')).toHaveCount(0)
  await expect(page.getByTestId('header-pharma-btn')).toBeVisible()

  // 2. Verificar 3 plantillas maestras
  await expect(page.getByTestId('clinical-tpl-card-sys-clin-tpl-acute')).toBeVisible()
  await expect(page.getByTestId('clinical-tpl-card-sys-clin-tpl-chronic')).toBeVisible()
  await expect(page.getByTestId('clinical-tpl-card-sys-clin-tpl-pregnancy')).toBeVisible()

  // 3. Duplicar Agudo, renombrar, motivo, reordenar sección y editar texto normal
  await page.getByTestId('tpl-clone-sys-clin-tpl-acute').click()
  await page.getByTestId('tpl-editor-title').fill('Cefalea Adulto')
  await page.getByTestId('tpl-editor-reason-input').fill('Cefalea intensa')
  await page.getByTestId('tpl-editor-reason-add').click()
  await page.getByTestId('tpl-sec-up-1').click()
  await page.getByTestId('tpl-seg-normal-0').fill('Vigil, orientado, sin focalidad.')
  await page.getByTestId('tpl-editor-save').click()
  await expect(page.getByText('Cefalea Adulto')).toBeVisible()

  // 4. Recargar y comprobar que sigue en Laboral con la plantilla personalizada
  await page.reload()
  await expect(page.getByTestId('clinical-new-encounter-btn')).toBeVisible({ timeout: 15000 })
  await expect(page.getByText('Cefalea Adulto')).toBeVisible()

  // 5. Crear nueva atención desde la plantilla personalizada
  const customCard = page.locator('article', { hasText: 'Cefalea Adulto' })
  await customCard.getByRole('button', { name: 'Usar' }).click()
  await page.getByTestId('encounter-alias-input').fill('Cefalea 38a')
  await page.getByTestId('encounter-raw-anamnesis').fill('Le duele desde ayer, tomó paracetamol')
  await page.getByTestId('encounter-vs-pa').fill('125/78')
  await page.getByTestId('encounter-fill-all-normal').click()
  await page.getByTestId('encounter-exam-0').click()
  await expect(page.getByTestId('encounter-save-status')).toHaveText('Guardado', { timeout: 5000 })

  // 6. Recargar, retomar borrador y verificar persistencia
  await page.reload()
  await expect(page.getByText('Cefalea 38a')).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: 'Continuar' }).click()
  await expect(page.getByTestId('encounter-alias-input')).toHaveValue('Cefalea 38a')
  await expect(page.getByTestId('encounter-vs-pa')).toHaveValue('125/78')
  await expect(page.getByTestId('encounter-pe-aspecto_general')).toHaveValue(
    'Vigil, orientado, sin focalidad.',
  )

  // 7. Copiar nota (o fallback), finalizar y volver a Estudio
  await page.getByTestId('encounter-copy-note').click()
  const fallbackTextarea = page.getByTestId('clinical-copy-fallback-textarea')
  const fallbackOpened = await fallbackTextarea
    .waitFor({ state: 'visible', timeout: 2000 })
    .then(() => true)
    .catch(() => false)
  if (fallbackOpened) {
    const noteText = await fallbackTextarea.inputValue()
    expect(noteText).toContain('Cefalea 38a')
    expect(noteText).toContain('PA: 125/78 mmHg')
    await page.getByRole('dialog').locator('button', { hasText: /^Cerrar$/ }).click()
    await expect(fallbackTextarea).toBeHidden()
  }

  await page.getByTestId('encounter-finish-btn').click()
  await expect(page.getByRole('button', { name: 'Reabrir borrador' })).toBeVisible()
  await page.getByTestId('encounter-back-btn').click()
  await page.getByTestId('mode-switch-study').click()
  await expect(page.getByTestId('header-decks-btn')).toBeVisible()
  expect(consoleErrors).toEqual([])
})
