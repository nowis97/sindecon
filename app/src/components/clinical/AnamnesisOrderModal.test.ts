import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SYSTEM_CLINICAL_TEMPLATES } from '../../domain/clinical/presets'
import type { AnamnesisOrderingResult } from '../../domain/clinical/anamnesis/types'
import { AnamnesisOrderModal } from './AnamnesisOrderModal'
import {
  buildAnamnesisProposals,
  buildInitialAnamnesisModes,
  moveAnamnesisFragment,
} from '../../domain/clinical/anamnesis/proposalHelpers'
import { ClinicalEncounterView } from './ClinicalEncounterView'

const sections = SYSTEM_CLINICAL_TEMPLATES[0].anamnesis_sections

describe('AnamnesisOrderModal', () => {
  it('renderiza los 4 motores locales y el aviso de privacidad 100% local', () => {
    const html = renderToStaticMarkup(
      createElement(AnamnesisOrderModal, {
        isOpen: true,
        rawText: 'Consulta por tos.',
        sections,
        encounterType: 'acute',
        currentData: {},
        onApply: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('100% local · ningún dato del paciente sale de tu dispositivo')
    expect(html).toContain('data-testid="anamnesis-engine-rules"')
    expect(html).toContain('data-testid="anamnesis-engine-e5_small"')
    expect(html).toContain('data-testid="anamnesis-engine-zero_shot_nli"')
    expect(html).toContain('data-testid="anamnesis-engine-webllm"')
    expect(html).toContain('data-testid="anamnesis-analyze-btn"')
    expect(html).toContain('data-testid="anamnesis-apply-btn"')
  })

  it('inicializa modos por sección: skip si vacía, add si ya existe texto, replace si no existe', () => {
    const [s1, s2, s3] = sections
    const result: AnamnesisOrderingResult = {
      engine: 'rules',
      warnings: [],
      segments: [
        { id: 'seg-0', text: 'Consulta por tos.', sectionKey: s1.key, confidence: 0.7, source: 'rules' },
        { id: 'seg-1', text: 'Fiebre desde ayer.', sectionKey: s2.key, confidence: 0.7, source: 'rules' },
      ],
    }
    const modes = buildInitialAnamnesisModes(
      [s1, s2, s3],
      { [s1.key]: 'Texto previo' },
      result,
    )
    expect(modes[s1.key]).toBe('add')
    expect(modes[s2.key]).toBe('replace')
    expect(modes[s3.key]).toBe('skip')
  })

  it('al mover un fragmento extractivo a una sección vacía cambia su modo desde skip', () => {
    const [s1, s2] = sections
    const result: AnamnesisOrderingResult = {
      engine: 'e5_small',
      warnings: [],
      segments: [
        { id: 'seg-0', text: 'Alergia a penicilina.', sectionKey: null, confidence: 0.5, source: 'e5_small' },
      ],
    }
    const next = moveAnamnesisFragment(
      {
        result,
        webLlmDrafts: {},
        modes: { [s1.key]: 'skip', [s2.key]: 'skip' },
      },
      'seg-0',
      s1.key,
      { [s1.key]: 'Previo' },
    )
    expect(next.result.segments[0].sectionKey).toBe(s1.key)
    expect(next.modes[s1.key]).toBe('add')

    const nextEmpty = moveAnamnesisFragment(
      {
        result,
        webLlmDrafts: {},
        modes: { [s1.key]: 'skip', [s2.key]: 'skip' },
      },
      'seg-0',
      s2.key,
      {},
    )
    expect(nextEmpty.result.segments[0].sectionKey).toBe(s2.key)
    expect(nextEmpty.modes[s2.key]).toBe('replace')
  })

  it('al mover el último fragmento fuera de una sección en replace la reinicia a skip', () => {
    const [s1, s2] = sections
    const result: AnamnesisOrderingResult = {
      engine: 'rules',
      warnings: [],
      segments: [
        { id: 'seg-0', text: 'Consulta por tos.', sectionKey: s1.key, confidence: 0.7, source: 'rules' },
        { id: 'seg-1', text: 'Fiebre desde ayer.', sectionKey: s2.key, confidence: 0.7, source: 'rules' },
        { id: 'seg-2', text: 'Escalofríos.', sectionKey: s2.key, confidence: 0.6, source: 'rules' },
      ],
    }

    const movedLast = moveAnamnesisFragment(
      {
        result,
        webLlmDrafts: {},
        modes: { [s1.key]: 'replace', [s2.key]: 'add' },
      },
      'seg-0',
      s2.key,
      { [s1.key]: 'Texto previo a proteger' },
    )
    expect(movedLast.modes[s1.key]).toBe('skip')
    expect(movedLast.modes[s2.key]).toBe('add')

    const movedOneOfTwo = moveAnamnesisFragment(
      {
        result,
        webLlmDrafts: {},
        modes: { [s1.key]: 'replace', [s2.key]: 'replace' },
      },
      'seg-1',
      s1.key,
      {},
    )
    expect(movedOneOfTwo.modes[s2.key]).toBe('replace')
  })

  it('al mover un fragmento en webllm lo anexa con salto de línea, lo quita de Sin clasificar y activa el modo', () => {
    const [s1, s2] = sections
    const result: AnamnesisOrderingResult = {
      engine: 'webllm',
      warnings: [],
      draftBySection: { [s1.key]: 'Línea previa IA.' },
      segments: [
        { id: 'uncls-0', text: 'Fragmento suelto.', sectionKey: null, confidence: 0, source: 'webllm' },
      ],
    }
    const next = moveAnamnesisFragment(
      {
        result,
        webLlmDrafts: { [s1.key]: 'Línea previa IA.' },
        modes: { [s1.key]: 'skip', [s2.key]: 'skip' },
      },
      'uncls-0',
      s1.key,
      {},
    )
    expect(next.result.segments).toHaveLength(0)
    expect(next.webLlmDrafts[s1.key]).toBe('Línea previa IA.\nFragmento suelto.')
    expect(next.modes[s1.key]).toBe('replace')

    const proposals = buildAnamnesisProposals([s1, s2], next.result, next.webLlmDrafts, next.modes)
    expect(proposals).toEqual([
      { sectionKey: s1.key, text: 'Línea previa IA.\nFragmento suelto.', mode: 'replace' },
      { sectionKey: s2.key, text: '', mode: 'skip' },
    ])
  })

  it('ClinicalEncounterView deshabilita el botón Ordenar anamnesis cuando el relato está vacío y lo habilita con texto', () => {
    const tpl = SYSTEM_CLINICAL_TEMPLATES[0]
    const baseEncounter = {
      id: 'enc-order',
      owner_id: 'doc@cl.cl',
      template_id: tpl.id,
      template_title_snapshot: tpl.title,
      encounter_type: tpl.encounter_type,
      status: 'draft' as const,
      alias: '',
      sections_snapshot: {
        title: tpl.title,
        encounter_type: tpl.encounter_type,
        age_group: tpl.age_group,
        anamnesis_sections: tpl.anamnesis_sections,
        vital_signs: tpl.vital_signs,
        physical_exam_segments: tpl.physical_exam_segments,
      },
      anamnesis_raw_text: '   ',
      anamnesis_sections_data: {},
      vital_signs_data: {},
      physical_exam_data: {},
      diagnoses: [],
      pertinent_exams: [],
      plan_notes: '',
      created_at: 1,
      updated_at: 1,
      deleted_at: null,
    }

    const emptyHtml = renderToStaticMarkup(
      createElement(ClinicalEncounterView, {
        encounter: baseEncounter,
        onSave: async (e) => e,
        onBack: () => {},
        onDelete: () => {},
      }),
    )
    expect(emptyHtml).toContain('data-testid="encounter-order-anamnesis-btn"')
    expect(emptyHtml).toMatch(/data-testid="encounter-order-anamnesis-btn"[^>]*disabled=""/)

    const filledHtml = renderToStaticMarkup(
      createElement(ClinicalEncounterView, {
        encounter: { ...baseEncounter, anamnesis_raw_text: 'Consulta por tos.' },
        onSave: async (e) => e,
        onBack: () => {},
        onDelete: () => {},
      }),
    )
    expect(filledHtml).toContain('data-testid="encounter-order-anamnesis-btn"')
    expect(filledHtml).not.toMatch(/data-testid="encounter-order-anamnesis-btn"[^>]*disabled=""/)
  })
})
