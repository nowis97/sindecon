import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from './db'
import { createNode, deleteNodeCascade } from './nodes'
import { saveArticle } from './articles'
import { buildExportZip, importFromZip, EXPORT_FORMAT_VERSION } from './exportImport'
import { listChildren } from './nodes'
import {
  seedClinicalTemplatesIfNeeded,
  createClinicalTemplate,
  createEncounterFromTemplate,
  softDeleteClinicalTemplate,
} from './clinical'

async function clearDb() {
  await Promise.all([
    db.nodes.clear(),
    db.articles.clear(),
    db.assets.clear(),
    db.meta.clear(),
    db.search_chunks.clear(),
  ])
}

/** Árbol de prueba: Tema ▸ Cardio ▸ Arritmias ▸ FA + artículo raíz. */
async function seedTree() {
  const tema = await createNode({ kind: 'folder', title: 'Medicina Interna' })
  const cardio = await createNode({ kind: 'folder', title: 'Cardiología', parent_id: tema.id })
  const arr = await createNode({ kind: 'folder', title: 'Arritmias', parent_id: cardio.id })
  const fa = await createNode({ kind: 'article', title: 'Fibrilación auricular', parent_id: arr.id })
  await saveArticle(fa.id, '# FA\n\nArritmia **supraventricular**.\n\n| Fármaco | Dosis |\n| --- | --- |\n| Amiodarona | 150 mg |')
  const raiz = await createNode({ kind: 'article', title: 'Nota suelta' })
  await saveArticle(raiz.id, 'Nota en la raíz.')
  return { tema, cardio, arr, fa, raiz }
}

beforeEach(clearDb)

describe('export/import portable', () => {
  it('round-trip completo: export → limpiar → import reconstruye el árbol', async () => {
    const { fa, raiz } = await seedTree()
    const zip = await buildExportZip()
    const buf = await zip.generateAsync({ type: 'nodebuffer' })

    // El zip es legible sin la app
    expect(Object.keys(zip.files)).toContain('Medicina Interna/Cardiología/Arritmias/Fibrilación auricular.md')
    expect(Object.keys(zip.files)).toContain('Nota suelta.md')
    const md = await zip.file('Medicina Interna/Cardiología/Arritmias/Fibrilación auricular.md')!.async('string')
    expect(md).toContain('---')
    expect(md).toContain('id: ' + fa.id)
    expect(md).toContain('# FA')

    const manifest = JSON.parse(await zip.file('_manifest.json')!.async('string'))
    expect(manifest.export_format_version).toBe(EXPORT_FORMAT_VERSION)

    await clearDb()
    const report = await importFromZip(buf)
    expect(report.nodesAdded).toBe(5) // 3 carpetas + 2 artículos
    expect(report.articlesAdded).toBe(2)

    // Estructura idéntica
    const roots = await listChildren(null)
    expect(roots.map((r) => r.title).sort()).toEqual(['Medicina Interna', 'Nota suelta'])
    const faImported = (await db.nodes.get(fa.id))!
    expect(faImported.title).toBe('Fibrilación auricular')
    expect((await db.articles.get(fa.id))?.body_md).toContain('Amiodarona')
    expect((await db.articles.get(raiz.id))?.body_md).toBe('Nota en la raíz.')
  })

  it('re-import no duplica nada', async () => {
    await seedTree()
    const buf = await (await buildExportZip()).generateAsync({ type: 'nodebuffer' })
    const report = await importFromZip(buf)
    expect(report.nodesAdded).toBe(0)
    expect(report.nodesSkipped + report.nodesUpdated).toBeGreaterThanOrEqual(5)
    expect((await db.nodes.filter((n) => n.deleted_at === null).toArray()).length).toBe(5)
  })

  it('edición local más reciente sobrevive al import', async () => {
    const { fa } = await seedTree()
    const buf = await (await buildExportZip()).generateAsync({ type: 'nodebuffer' })

    // Editamos localmente DESPUÉS del export
    await new Promise((r) => setTimeout(r, 5))
    await saveArticle(fa.id, '# FA editada después del export')

    await importFromZip(buf)
    expect((await db.articles.get(fa.id))?.body_md).toContain('editada después')
  })

  it('eliminación local más reciente NO es resucitada', async () => {
    const { fa } = await seedTree()
    const buf = await (await buildExportZip()).generateAsync({ type: 'nodebuffer' })

    await new Promise((r) => setTimeout(r, 5))
    await deleteNodeCascade(fa.id)

    await importFromZip(buf)
    expect((await db.nodes.get(fa.id))?.deleted_at).not.toBeNull()
  })

  it('tombstones del export propagan eliminaciones', async () => {
    const { fa } = await seedTree()
    // Export con todo vivo (lo que tendría el otro dispositivo)
    const aliveBuf = await (await buildExportZip()).generateAsync({ type: 'nodebuffer' })

    await new Promise((r) => setTimeout(r, 5))
    await deleteNodeCascade(fa.id)
    const deletedZip = await buildExportZip()
    const deleted = JSON.parse(await deletedZip.file('_deleted.json')!.async('string'))
    expect(deleted.map((d: { id: string }) => d.id)).toContain(fa.id)

    // Otro dispositivo: importa el estado vivo, luego recibe el export con tombstones
    await clearDb()
    await importFromZip(aliveBuf)
    expect((await db.nodes.get(fa.id))?.deleted_at).toBeNull()

    const report = await importFromZip(await deletedZip.generateAsync({ type: 'nodebuffer' }))
    expect(report.nodesDeleted).toBeGreaterThanOrEqual(1)
    expect((await db.nodes.get(fa.id))?.deleted_at).not.toBeNull()
  })

  it('valida el flujo bidireccional PC ↔ Móvil con capturas de Inbox sin pérdida de datos', async () => {
    // 1. Simulación Dispositivo Móvil: Captura notas en Inbox
    const mobileCapture = await createNode({
      kind: 'article',
      title: 'Foto ECG urgencias',
    })
    await saveArticle(mobileCapture.id, '![Foto](asset://mock-asset)\n\nRitmo sinusal con extrasístoles.')
    
    const mobileZip = await buildExportZip()
    const mobileBuf = await mobileZip.generateAsync({ type: 'nodebuffer' })

    // 2. Simulación Dispositivo PC: Crea categorías y temas
    await clearDb()
    const { tema, fa } = await seedTree()
    expect(await listChildren(null)).toHaveLength(2)

    // 3. PC importa el export del móvil
    const reportPC = await importFromZip(mobileBuf)
    expect(reportPC.nodesAdded).toBe(1)
    expect(reportPC.articlesAdded).toBe(1)

    // Verificamos que en PC existen tanto las capturas del móvil como los datos elaborados de PC
    const importedCapture = await db.nodes.get(mobileCapture.id)
    expect(importedCapture?.title).toBe('Foto ECG urgencias')
    expect((await db.nodes.get(fa.id))?.title).toBe('Fibrilación auricular')
    expect((await db.nodes.get(tema.id))?.title).toBe('Medicina Interna')

    // 4. PC edita un artículo y exporta hacia el móvil
    await new Promise((r) => setTimeout(r, 10))
    await saveArticle(fa.id, '# FA actualizada en PC con dosis definitivas')
    const pcZip = await buildExportZip()
    const pcBuf = await pcZip.generateAsync({ type: 'nodebuffer' })

    // 5. Móvil recibe export de PC: Debe actualizar FA y mantener su captura local
    await clearDb()
    // Restaurar estado inicial del móvil
    await db.nodes.add(mobileCapture)
    await db.articles.add({
      node_id: mobileCapture.id,
      body_md: '![Foto](asset://mock-asset)\n\nRitmo sinusal con extrasístoles.',
      tags: ['captura'],
    })

    const reportMobile = await importFromZip(pcBuf)
    expect(reportMobile.nodesAdded).toBeGreaterThanOrEqual(4) // Categorías y artículos de PC
    expect(reportMobile.nodesSkipped + reportMobile.nodesUpdated).toBeGreaterThanOrEqual(1)

    const mobileFA = await db.articles.get(fa.id)
    expect(mobileFA?.body_md).toContain('actualizada en PC con dosis definitivas')
    const mobileCapt = await db.nodes.get(mobileCapture.id)
    expect(mobileCapt?.title).toBe('Foto ECG urgencias')
  })

  it('reporte de importación refleja con precisión nodos añadidos, actualizados, eliminados y omitidos', async () => {
    const { fa } = await seedTree()
    const buf1 = await (await buildExportZip()).generateAsync({ type: 'nodebuffer' })

    // Reimport idéntico: 0 añadidos, todos omitidos
    const report1 = await importFromZip(buf1)
    expect(report1.nodesAdded).toBe(0)
    expect(report1.articlesAdded).toBe(0)
    expect(report1.nodesSkipped).toBe(5)

    // Modificamos fecha remota para forzar actualización
    await new Promise((r) => setTimeout(r, 10))
    await saveArticle(fa.id, '# FA versión 2')
    const buf2 = await (await buildExportZip()).generateAsync({ type: 'nodebuffer' })

    // Volvemos la versión local a la anterior
    await db.nodes.update(fa.id, { updated_at: 1000 })
    const report2 = await importFromZip(buf2)
    expect(report2.nodesUpdated).toBe(1)
  })

  it('importa correctamente un zip con assets binarios reales usando uint8array', async () => {
    const { fa } = await seedTree()
    const assetId = 'test-asset-123'
    const testBlob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' })
    await db.assets.add({
      id: assetId,
      node_id: fa.id,
      blob: testBlob,
      mime: 'image/png',
    })
    await saveArticle(fa.id, `# FA\n\n![ECG](asset://${assetId})`)

    const zip = await buildExportZip()
    expect(Object.keys(zip.files)).toContain(`assets/${assetId}.png`)

    const exportedBytes = await zip.generateAsync({ type: 'uint8array' })

    await clearDb()
    const report = await importFromZip(exportedBytes)
    expect(report.nodesAdded).toBe(5)
    expect(report.articlesAdded).toBe(2)

    const importedAssets = await db.assets.toArray()
    expect(importedAssets).toHaveLength(1)
    expect(importedAssets[0].id).toBe(assetId)
    expect(importedAssets[0].mime).toBe('image/png')
    expect(importedAssets[0].blob.size).toBe(8)
  })

  it('rechaza formatos con versión desconocida', async () => {
    await seedTree()
    const zip = await buildExportZip()
    zip.file('_manifest.json', JSON.stringify({ export_format_version: 999 }))
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    await expect(importFromZip(buf)).rejects.toThrow(/999/)
  })

  it('rechaza archivos que no son un export', async () => {
    await expect(importFromZip(new Uint8Array([1, 2, 3]))).rejects.toThrow()
  })

  it('exporta y restaura las marcas clínicas persistentes en db.meta', async () => {
    const { fa } = await seedTree()
    await db.meta.put({ key: 'clinical_marks', value: { [fa.id]: 'verified' } })

    const zip = await buildExportZip()
    expect(Object.keys(zip.files)).toContain('_clinical_marks.json')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })

    await clearDb()
    await importFromZip(buf)

    const restored = await db.meta.get('clinical_marks')
    expect(restored?.value).toEqual({ [fa.id]: 'verified' })
  })

  it('ignora _clinical_marks.json malformado o no tabular sin abortar importación', async () => {
    await seedTree()
    const zip = await buildExportZip()
    zip.file('_clinical_marks.json', JSON.stringify(['warning', 'critical']))
    const buf = await zip.generateAsync({ type: 'nodebuffer' })

    await clearDb()
    const report = await importFromZip(buf)
    expect(report.nodesAdded).toBe(5)

    const meta = await db.meta.get('clinical_marks')
    expect(meta).toBeUndefined()
  })

  it('excluye search_chunks y tablas de caché farmacológica del zip exportado y reindexa al importar', async () => {
    const { fa } = await seedTree()
    await db.pharma_drugs.put({
      id: 'pregabalina',
      inn: 'Pregabalina',
      atcCodes: ['N02BF02'],
      synonyms: ['Lyrica'],
      cypRoles: [],
      acbScore: 0,
      indications: [],
      coverage: { hasStructuredIndications: false, hasCypProfile: false },
      provenance: { source: 'cima' },
    })
    await db.pharma_combinations.put({
      id: 'isp-combo',
      displayName: 'Test A / B',
      synonyms: ['TestAB'],
      componentDrugIds: ['a', 'b'],
      provenance: { source: 'isp_cens' },
    })

    const zip = await buildExportZip()
    expect(
      Object.keys(zip.files).some(
        (k) =>
          k.includes('search_chunks') ||
          k.includes('pharma_drugs') ||
          k.includes('pharma_combinations'),
      ),
    ).toBe(false)

    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    await clearDb()
    await db.search_chunks.clear()
    await importFromZip(buf)

    const importedChunks = await db.search_chunks.where('node_id').equals(fa.id).toArray()
    expect(importedChunks.length).toBeGreaterThan(0)
  })
})

describe('clinical templates & encounters ZIP portability', () => {
  it('exporta solo plantillas no-sistema y atenciones filtrando por clinicalOwnerId, e ignora corruptos al importar', async () => {
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await seedClinicalTemplatesIfNeeded()

    const tplA = await createClinicalTemplate('a@cl.cl', {
      title: 'Tpl A',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const tplB = await createClinicalTemplate('b@cl.cl', {
      title: 'Tpl B',
      encounter_type: 'chronic',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const encA = await createEncounterFromTemplate(tplA, 'a@cl.cl')
    await createEncounterFromTemplate(tplB, 'b@cl.cl')

    const zip = await buildExportZip({ clinicalOwnerId: 'a@cl.cl' })
    const rawTpls = JSON.parse(await zip.file('_clinical_templates.json')!.async('string'))
    const rawEncs = JSON.parse(await zip.file('_clinical_encounters.json')!.async('string'))
    expect(rawTpls.map((t: { id: string }) => t.id)).toEqual([tplA.id])
    expect(rawEncs.map((e: { id: string }) => e.id)).toEqual([encA.id])

    // Inyectar entrada corrupta + simular pérdida local y reimportar
    rawTpls.push({ broken: true })
    zip.file('_clinical_templates.json', JSON.stringify(rawTpls))
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await seedClinicalTemplatesIfNeeded()

    const blob = await zip.generateAsync({ type: 'blob' })
    await importFromZip(blob)

    expect((await db.clinical_templates.get(tplA.id))?.title).toBe('Tpl A')
    expect((await db.clinical_encounters.get(encA.id))?.owner_id).toBe('a@cl.cl')
    expect(await db.clinical_templates.get('sys-clin-tpl-acute')).toBeDefined()
  })

  it('omite archivos clínicos cuando no hay registros propios y sigue importando ZIP antiguos', async () => {
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await seedClinicalTemplatesIfNeeded()

    const zip = await buildExportZip()
    expect(zip.file('_clinical_templates.json')).toBeNull()
    expect(zip.file('_clinical_encounters.json')).toBeNull()

    await expect(importFromZip(await zip.generateAsync({ type: 'blob' }))).resolves.toBeDefined()
  })

  it('protege plantillas de sistema, normaliza clinicalOwnerId y propaga tombstones al importar', async () => {
    await db.clinical_templates.clear()
    await db.clinical_encounters.clear()
    await seedClinicalTemplatesIfNeeded()

    const tplA = await createClinicalTemplate('a@cl.cl', {
      title: 'Tpl A',
      encounter_type: 'acute',
      age_group: 'adult',
      reason_tags: [],
      anamnesis_sections: [{ id: 's1', key: 'm', label: 'Motivo' }],
      vital_signs: [],
      physical_exam_segments: [],
      default_exam_suggestions: [],
    })
    const aliveBuf = await (await buildExportZip({ clinicalOwnerId: '  A@CL.CL  ' })).generateAsync({
      type: 'nodebuffer',
    })

    await new Promise((r) => setTimeout(r, 5))
    await softDeleteClinicalTemplate(tplA.id, 'a@cl.cl')
    const deletedZip = await buildExportZip({ clinicalOwnerId: 'a@cl.cl' })
    const rawDeleted = JSON.parse(await deletedZip.file('_clinical_templates.json')!.async('string'))
    // Inyecta intento de sobrescribir una plantilla maestra y de forjar owner_id: 'system'
    rawDeleted.push(
      {
        ...rawDeleted[0],
        id: 'sys-clin-tpl-acute',
        owner_id: 'a@cl.cl',
        is_system: false,
        title: 'Sobrescrita',
        updated_at: Date.now() + 999999,
        deleted_at: null,
      },
      {
        ...rawDeleted[0],
        id: 'forged-sys-owner',
        owner_id: 'system',
        is_system: false,
        title: 'Forjada',
        updated_at: Date.now() + 999999,
        deleted_at: null,
      },
    )
    deletedZip.file('_clinical_templates.json', JSON.stringify(rawDeleted))
    const deletedBuf = await deletedZip.generateAsync({ type: 'nodebuffer' })

    await db.clinical_templates.clear()
    await seedClinicalTemplatesIfNeeded()
    await importFromZip(aliveBuf)
    expect((await db.clinical_templates.get(tplA.id))?.deleted_at).toBeNull()

    await importFromZip(deletedBuf)
    expect((await db.clinical_templates.get(tplA.id))?.deleted_at).not.toBeNull()
    expect((await db.clinical_templates.get('sys-clin-tpl-acute'))?.is_system).toBe(true)
    expect((await db.clinical_templates.get('sys-clin-tpl-acute'))?.title).not.toBe('Sobrescrita')
    expect(await db.clinical_templates.get('forged-sys-owner')).toBeUndefined()
  })
})

