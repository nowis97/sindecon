import { test, expect, type Page } from '@playwright/test'

async function onboardWithPin4(page: Page): Promise<void> {
  await page.goto('/')
  await page.evaluate(async () => {
    localStorage.clear()
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('cuaderno-medico')
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
    })
  })
  await page.reload()

  await expect(page.getByTestId('login-screen')).toBeVisible()
  await page.getByTestId('setup-pin-input').fill('1234')
  await page.getByTestId('setup-pin-confirm-input').fill('1234')
  await page.getByTestId('setup-pin-submit-btn').click()
  await expect(page.getByTestId('header-security-btn')).toBeVisible({ timeout: 10000 })
}

test.describe('Búsqueda por concepto y especialidad (offline)', () => {
  test('encuentra término en sección interna, filtra por especialidad y salta directo al encabezado', async ({
    page,
  }) => {
    await onboardWithPin4(page)

    await page.evaluate(async () => {
      const dbReq = indexedDB.open('cuaderno-medico')
      await new Promise<void>((resolve, reject) => {
        dbReq.onerror = () => reject(dbReq.error)
        dbReq.onsuccess = () => {
          const db = dbReq.result
          const tx = db.transaction(['nodes', 'articles'], 'readwrite')
          const now = Date.now()
          tx.objectStore('nodes').put({
            id: 'esp-cardio',
            parent_id: null,
            kind: 'folder',
            title: 'Cardiología',
            order: 0,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('nodes').put({
            id: 'esp-ped',
            parent_id: null,
            kind: 'folder',
            title: 'Pediatría',
            order: 1,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('nodes').put({
            id: 'art-fa',
            parent_id: 'esp-cardio',
            kind: 'article',
            title: 'Fibrilación Auricular',
            order: 0,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('articles').put({
            node_id: 'art-fa',
            body_md:
              '# Fibrilación Auricular\n\n## Definición\nArritmia supraventricular.\n\n## Tratamiento\nAdministrar amiodarona intravenosa en paciente inestable.\n',
            tags: ['arritmia'],
          })
          tx.objectStore('nodes').put({
            id: 'art-bronq',
            parent_id: 'esp-ped',
            kind: 'article',
            title: 'Bronquiolitis',
            order: 0,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          tx.objectStore('articles').put({
            node_id: 'art-bronq',
            body_md: '# Bronquiolitis\n\n## Manejo\nHidratación y oxígeno.',
            tags: ['respiratorio'],
          })
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => {
            db.close()
            reject(tx.error)
          }
        }
      })
    })

    await page.reload()
    const isLocked = await page
      .getByTestId('pin-dots')
      .isVisible({ timeout: 2000 })
      .catch(() => false)
    if (isLocked) {
      await page.keyboard.type('1234')
    }
    await expect(page.getByTestId('header-security-btn')).toBeVisible({ timeout: 10000 })

    // Verificar operación completamente offline tras la carga inicial
    await page.context().setOffline(true)

    const homeSearch = page.getByLabel('Buscar en Mi Repositorio')
    await expect(homeSearch).toBeVisible({ timeout: 10000 })
    await homeSearch.fill('amiodarona')

    const matchesSection = page.getByLabel('Coincidencias en apuntes y PDFs')
    await expect(matchesSection).toContainText('Fibrilación Auricular', { timeout: 10000 })
    await expect(matchesSection).toContainText('Tratamiento')
    await expect(page.getByText('Sin coincidencias en el repositorio')).not.toBeVisible()

    await matchesSection.getByRole('button', { name: 'Pediatría', exact: true }).click()
    await expect(matchesSection).toContainText('Sin coincidencias')

    const cardioChip = matchesSection.getByRole('button', { name: 'Cardiología', exact: true })
    await cardioChip.click()
    await expect(cardioChip).toHaveAttribute('aria-pressed', 'true')
    await matchesSection.getByRole('button', { name: /Fibrilación Auricular/i }).click()

    await expect(page.locator('.article-reader-container #reader-sec-tratamiento')).toBeVisible({
      timeout: 10000,
    })
  })
})
