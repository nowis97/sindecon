import { test, expect, type Page } from '@playwright/test'

interface SeedNodeInput {
  id: string
  parent_id: string | null
  kind: 'folder' | 'article'
  title: string
  order: number
}

interface SeedArticleInput {
  node_id: string
  body_md: string
  tags: string[]
}

interface SeedFlashcardInput {
  id: string
  node_id: string
  front: string
  back: string
  source_type: 'manual' | 'structural' | 'cloud_ai' | 'local_ai' | 'local_ml' | 'eunacom'
  interval: number
  ease_factor: number
  reps: number
  lapses: number
  due_date: number
}

async function installClinicalMlMocks(
  page: Page,
  options?: { failWith?: string },
): Promise<void> {
  const failMessage = options?.failWith ?? null

  await page.route('https://huggingface.co/**', async (route) => {
    await route.abort('failed')
  })
  await page.route('https://cdn-lfs*.huggingface.co/**', async (route) => {
    await route.abort('failed')
  })

  await page.addInitScript((workerFailMessage: string | null) => {
    const OriginalWorker = window.Worker

    class MockClinicalMlWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null
      onerror: ((ev: ErrorEvent) => void) | null = null

      postMessage(msg: {
        id: number
        type: string
        texts?: string[]
        sentences?: string[]
      }) {
        queueMicrotask(() => {
          if (workerFailMessage) {
            this.onmessage?.({
              data: { id: msg.id, ok: false, error: workerFailMessage },
            } as MessageEvent)
            return
          }

          if (msg.type === 'EMBED_BATCH') {
            const vectors = (msg.texts ?? []).map((text) => {
              const low = text.toLowerCase()
              if (low.includes('haloperidol')) return [1, 0, 0, 0]
              if (low.includes('delirium')) return [0, 1, 0, 0]
              if (low.includes('lorazepam')) return [0, 0, 1, 0]
              return [0, 0, 0, 1]
            })
            this.onmessage?.({
              data: { id: msg.id, ok: true, type: 'EMBED_BATCH', vectors },
            } as MessageEvent)
          } else if (msg.type === 'NER_BATCH') {
            const entities = (msg.sentences ?? []).map((sentence) => {
              const idx = sentence.indexOf('haloperidol')
              return idx >= 0
                ? [
                    {
                      word: 'haloperidol',
                      entity_group: 'CHEM',
                      score: 0.99,
                      start: idx,
                      end: idx + 11,
                    },
                  ]
                : []
            })
            this.onmessage?.({
              data: { id: msg.id, ok: true, type: 'NER_BATCH', entities },
            } as MessageEvent)
          } else if (msg.type === 'DISPOSE') {
            this.onmessage?.({
              data: { id: msg.id, ok: true, type: 'DISPOSE' },
            } as MessageEvent)
          }
        })
      }

      terminate() {}
      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() {
        return true
      }
    }

    window.Worker = new Proxy(OriginalWorker, {
      construct(target, args, newTarget) {
        const url = String(args[0] ?? '')
        if (url.includes('clinicalMl')) {
          return new MockClinicalMlWorker() as unknown as Worker
        }
        return Reflect.construct(target, args, newTarget)
      },
    })
  }, failMessage)
}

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

async function seedClinicalData(
  page: Page,
  payload: {
    nodes: SeedNodeInput[]
    articles: SeedArticleInput[]
    flashcards?: SeedFlashcardInput[]
  },
): Promise<void> {
  await page.evaluate(async (seed) => {
    const dbReq = indexedDB.open('cuaderno-medico')
    await new Promise<void>((resolve, reject) => {
      dbReq.onerror = () => reject(dbReq.error)
      dbReq.onsuccess = () => {
        const db = dbReq.result
        const stores = seed.flashcards?.length
          ? ['nodes', 'articles', 'flashcards']
          : ['nodes', 'articles']
        const tx = db.transaction(stores, 'readwrite')
        const now = Date.now()

        for (const node of seed.nodes) {
          tx.objectStore('nodes').put({
            id: node.id,
            parent_id: node.parent_id,
            kind: node.kind,
            title: node.title,
            order: node.order,
            system: null,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
        }

        for (const art of seed.articles) {
          tx.objectStore('articles').put({
            node_id: art.node_id,
            body_md: art.body_md,
            tags: art.tags,
          })
        }

        for (const fc of seed.flashcards ?? []) {
          tx.objectStore('flashcards').put({
            id: fc.id,
            node_id: fc.node_id,
            front: fc.front,
            back: fc.back,
            source_type: fc.source_type,
            interval: fc.interval,
            ease_factor: fc.ease_factor,
            reps: fc.reps,
            lapses: fc.lapses,
            due_date: fc.due_date,
            created_at: now - 86_400_000,
            updated_at: now - 86_400_000,
          })
        }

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
  }, payload)
}

async function lockReloadAndUnlockWithPin4(page: Page): Promise<void> {
  await page.getByTestId('header-lock-btn').click()
  await expect(page.getByTestId('login-screen')).toBeVisible()

  await page.reload()
  await expect(page.getByTestId('pin-dots')).toBeVisible({ timeout: 10000 })
  await page.keyboard.type('1234')
  await expect(page.getByTestId('header-security-btn')).toBeVisible({ timeout: 10000 })
}

async function verifyClozeStudyCard(page: Page): Promise<void> {
  const studyDialog = page.getByRole('dialog', { name: 'Repaso Activo SM-2' })
  await expect(studyDialog).toBeVisible({ timeout: 10000 })

  const progressLabel = studyDialog.getByText(/^Tarjeta \d+ de \d+$/)
  const showAnswerBtn = studyDialog.getByRole('button', { name: /Mostrar Respuesta/ })
  const frontFace = studyDialog.locator('.flashcard-front')

  while (true) {
    await expect(showAnswerBtn).toBeVisible({ timeout: 10000 })
    const prevProgress = (await progressLabel.innerText()).trim()
    const frontText = (await frontFace.textContent()) ?? ''
    if (frontText.includes('[…]')) {
      break
    }

    const match = /^Tarjeta (\d+) de (\d+)$/.exec(prevProgress)
    expect(match).not.toBeNull()
    const current = Number(match?.[1] ?? 0)
    const total = Number(match?.[2] ?? 0)
    expect(current).toBeLessThan(total)

    await showAnswerBtn.click()
    await studyDialog.getByRole('button', { name: /Bueno/ }).click()
    await expect(progressLabel).not.toHaveText(prevProgress, { timeout: 10000 })
  }

  await expect(frontFace).toContainText('[…]')
  await expect(frontFace).toContainText('prolongación del QT')

  await showAnswerBtn.click()
  await expect(frontFace).toContainText('haloperidol intravenoso')
  await expect(studyDialog.locator('.flashcard-back')).toContainText('haloperidol intravenoso')

  await studyDialog.getByRole('button', { name: 'Cerrar repaso' }).click()
  await expect(studyDialog).not.toBeVisible()
}

test.describe('Mazos ML Clínico ONNX (Artículo y Carpeta)', () => {
  test('genera mazo de carpeta con deduplicación, cloze NER y estudio SM-2 sin LLM', async ({
    page,
  }) => {
    await installClinicalMlMocks(page)
    await onboardWithPin4(page)

    const futureDueDate = Date.now() + 7 * 24 * 60 * 60 * 1000
    await seedClinicalData(page, {
      nodes: [
        { id: 'folder-ml-test', parent_id: null, kind: 'folder', title: 'Psiquiatría ML', order: 99 },
        { id: 'art-ml-1', parent_id: 'folder-ml-test', kind: 'article', title: 'Agitación', order: 0 },
        { id: 'art-ml-2', parent_id: 'folder-ml-test', kind: 'article', title: 'Delirium', order: 1 },
      ],
      articles: [
        {
          node_id: 'art-ml-1',
          body_md:
            '# Agitación\n## Fármacos\nEl haloperidol intravenoso puede asociarse a prolongación del QT y arritmias graves.',
          tags: [],
        },
        {
          node_id: 'art-ml-2',
          body_md:
            '# Delirium\n## Criterios\nLa combinación de agitación + inatención + alteración de conciencia obliga a sospechar delirium.\n\n## Farmacocinética\nEl lorazepam se metaboliza mediante glucuronidación hepática sin metabolitos activos.',
          tags: [],
        },
      ],
      flashcards: [
        {
          id: 'fc-existing-lorazepam',
          node_id: 'art-ml-2',
          front: '¿Cómo se metaboliza y elimina el lorazepam?',
          back: 'Mediante glucuronidación hepática.',
          source_type: 'manual',
          interval: 7,
          ease_factor: 2.5,
          reps: 2,
          lapses: 0,
          due_date: futureDueDate,
        },
      ],
    })

    await lockReloadAndUnlockWithPin4(page)

    await page.getByRole('button', { name: 'Abrir Psiquiatría ML' }).click()
    await expect(page.getByRole('heading', { name: 'Psiquiatría ML' })).toBeVisible({ timeout: 10000 })

    await page.getByTestId('folder-deck-btn').click()
    await expect(page.getByText('Mazo de carpeta: Psiquiatría ML')).toBeVisible()
    await expect(page.getByTestId('ml-mode-tab')).toBeVisible()
    await page.getByTestId('ml-mode-tab').click()
    await page.getByTestId('generate-trigger-btn').click()

    await expect(page.getByTestId('save-deck-btn')).toBeEnabled({ timeout: 10000 })

    // Verificar supresión de duplicado ya existente en el mazo
    const skippedToggleBtn = page.getByRole('button', { name: /Omitidas por duplicado \(1\)/ })
    await expect(skippedToggleBtn).toBeVisible()
    await skippedToggleBtn.click()
    await expect(page.getByText('Ya en mazo')).toBeVisible()
    await expect(page.getByText(/El lorazepam se metaboliza/)).toBeVisible()

    // Verificar generación del cloze NER y tarjeta Reverse QG multi-artículo en los <textarea>
    await expect
      .poll(
        async () => {
          const values = await page
            .locator('textarea')
            .evaluateAll((els) => els.map((el) => (el as HTMLTextAreaElement).value))
          return (
            values.some((v) => v.includes('{{c1::haloperidol intravenoso}}')) &&
            values.some((v) => v.includes('obliga a sospechar **delirium**'))
          )
        },
        { timeout: 10000 },
      )
      .toBe(true)

    await page.getByTestId('save-deck-btn').click()
    await expect(page.getByTestId('save-deck-btn')).not.toBeVisible({ timeout: 10000 })

    const savedRows = await page.evaluate(async () => {
      const dbReq = indexedDB.open('cuaderno-medico')
      return await new Promise<Array<{ id: string; node_id: string; front: string; source_type: string }>>(
        (resolve, reject) => {
          dbReq.onerror = () => reject(dbReq.error)
          dbReq.onsuccess = () => {
            const db = dbReq.result
            const tx = db.transaction(['flashcards'], 'readonly')
            const req = tx.objectStore('flashcards').getAll()
            req.onsuccess = () => {
              const all = req.result as Array<{
                id: string
                node_id: string
                front: string
                source_type: string
              }>
              db.close()
              resolve(all.filter((r) => r.node_id === 'art-ml-1' || r.node_id === 'art-ml-2'))
            }
            req.onerror = () => {
              db.close()
              reject(req.error)
            }
          }
        },
      )
    })

    expect(savedRows.length).toBeGreaterThanOrEqual(3)
    expect(
      savedRows.some(
        (r) =>
          r.node_id === 'art-ml-1' &&
          r.source_type === 'local_ml' &&
          r.front.includes('{{c1::haloperidol intravenoso}}'),
      ),
    ).toBe(true)
    expect(
      savedRows.some(
        (r) =>
          r.node_id === 'art-ml-2' &&
          r.source_type === 'local_ml' &&
          r.front.includes('delirium'),
      ),
    ).toBe(true)

    // Estudiar el mazo recién generado desde FolderExplorerView y validar cloze {{c1::...}}
    await expect(page.getByRole('button', { name: 'Repasar carpeta (2)' })).toBeVisible({
      timeout: 10000,
    })
    await page.getByRole('button', { name: 'Repasar carpeta (2)' }).click()
    await verifyClozeStudyCard(page)
  })

  test('genera y estudia flashcard ML Clínico (ONNX) desde artículo individual con 4 pestañas', async ({
    page,
  }) => {
    await installClinicalMlMocks(page)
    await onboardWithPin4(page)

    await seedClinicalData(page, {
      nodes: [
        { id: 'folder-single-ml', parent_id: null, kind: 'folder', title: 'Urgencias ML', order: 99 },
        {
          id: 'art-single-1',
          parent_id: 'folder-single-ml',
          kind: 'article',
          title: 'Intoxicación Aguda',
          order: 0,
        },
      ],
      articles: [
        {
          node_id: 'art-single-1',
          body_md:
            '# Intoxicación Aguda\n## Antídotos y Fármacos\nEl haloperidol intravenoso puede asociarse a prolongación del QT y arritmias graves.',
          tags: [],
        },
      ],
    })

    await lockReloadAndUnlockWithPin4(page)

    await page.getByRole('button', { name: 'Abrir Urgencias ML' }).click()
    await page.getByRole('button', { name: 'Intoxicación Aguda' }).first().click()
    await expect(
      page.getByRole('region', { name: 'Vista de lectura de ficha clínica' }),
    ).toContainText('prolongación del QT', { timeout: 10000 })

    await page.getByRole('button', { name: 'Flashcards' }).click()
    await page.getByRole('button', { name: /Generar Flashcards con IA/ }).click()

    // Verificar visibilidad de las 4 pestañas de modo en artículo individual
    await expect(page.getByRole('button', { name: 'Extractor Rápido (Offline)' })).toBeVisible()
    await expect(page.getByTestId('ml-mode-tab')).toBeVisible()
    await expect(page.getByRole('button', { name: 'IA Local (WebGPU)' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'IA Cloud' })).toBeVisible()

    await page.getByTestId('ml-mode-tab').click()
    await page.getByTestId('generate-trigger-btn').click()

    await expect(page.getByTestId('save-deck-btn')).toBeEnabled({ timeout: 10000 })
    await expect(page.locator('textarea').first()).toHaveValue(/\{\{c1::haloperidol intravenoso\}\}/)

    await page.getByTestId('save-deck-btn').click()
    await expect(page.getByText('1 en mazo')).toBeVisible({ timeout: 10000 })

    await page.getByRole('button', { name: 'Repasar Ahora (1)' }).click()
    await verifyClozeStudyCard(page)
  })

  test('muestra fallback a Extractor Rápido (0 MB) cuando falla el worker ML Clínico ONNX', async ({
    page,
  }) => {
    await installClinicalMlMocks(page, {
      failWith: 'Sin conexión para descargar modelo ONNX',
    })
    await onboardWithPin4(page)

    await seedClinicalData(page, {
      nodes: [
        { id: 'folder-fallback-ml', parent_id: null, kind: 'folder', title: 'Toxicología ML', order: 99 },
        {
          id: 'art-fallback-1',
          parent_id: 'folder-fallback-ml',
          kind: 'article',
          title: 'Manejo Inicial',
          order: 0,
        },
      ],
      articles: [
        {
          node_id: 'art-fallback-1',
          body_md:
            '# Manejo Inicial\n## Prioridades\n> [!PERLA] Conducta inicial\n> Asegurar vía aérea y monitorización electrocardiográfica continua.',
          tags: [],
        },
      ],
    })

    await lockReloadAndUnlockWithPin4(page)

    await page.getByRole('button', { name: 'Abrir Toxicología ML' }).click()
    await page.getByRole('button', { name: 'Manejo Inicial' }).first().click()
    await expect(
      page.getByRole('region', { name: 'Vista de lectura de ficha clínica' }),
    ).toContainText('Asegurar vía aérea', { timeout: 10000 })

    await page.getByRole('button', { name: 'Flashcards' }).click()
    await page.getByRole('button', { name: /Generar Flashcards con IA/ }).click()

    await page.getByTestId('ml-mode-tab').click()
    await page.getByTestId('generate-trigger-btn').click()

    await expect(page.getByText('Sin conexión para descargar modelo ONNX')).toBeVisible({
      timeout: 10000,
    })
    const fallbackBtn = page.getByRole('button', { name: 'Usar Extractor Rápido (0 MB)' })
    await expect(fallbackBtn).toBeVisible()
    await fallbackBtn.click()

    await expect(page.getByTestId('save-deck-btn')).toBeEnabled({ timeout: 10000 })
    await expect(page.getByText('Estructural')).toBeVisible()
    await expect(page.locator('textarea').nth(1)).toHaveValue(/Asegurar vía aérea/)

    await page.getByTestId('save-deck-btn').click()
    await expect(page.getByText('1 en mazo')).toBeVisible({ timeout: 10000 })
  })
})
