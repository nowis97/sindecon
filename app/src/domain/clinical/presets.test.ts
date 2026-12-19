import { describe, expect, it } from 'vitest'
import { SYSTEM_CLINICAL_TEMPLATES, SYSTEM_CLINICAL_TEMPLATE_IDS } from './presets'
import { resolveClinicalOwnerId } from './types'

describe('clinical presets & owner resolution', () => {
  it('resuelve owner_id priorizando user.email, luego securityProfile.ownerEmail y finalmente local', () => {
    expect(
      resolveClinicalOwnerId(
        { id: '1', name: 'Dra. A', method: 'google', loggedAt: 1, email: '  Dra.A@Ejemplo.CL ' },
        { ownerEmail: 'otro@ejemplo.cl' },
      ),
    ).toBe('dra.a@ejemplo.cl')

    expect(
      resolveClinicalOwnerId(
        { id: '2', name: 'PIN', method: 'pin', loggedAt: 1 },
        { ownerEmail: 'Medico@Clinica.CL' },
      ),
    ).toBe('medico@clinica.cl')

    expect(resolveClinicalOwnerId(null, { ownerEmail: null })).toBe('local')
    expect(resolveClinicalOwnerId(undefined, undefined)).toBe('local')
  })

  it('define las 3 plantillas maestras inmutables con IDs deterministas y claves únicas', () => {
    expect(SYSTEM_CLINICAL_TEMPLATES).toHaveLength(3)
    const ids = SYSTEM_CLINICAL_TEMPLATES.map((t) => t.id)
    expect(ids).toEqual([
      SYSTEM_CLINICAL_TEMPLATE_IDS.acute,
      SYSTEM_CLINICAL_TEMPLATE_IDS.chronic,
      SYSTEM_CLINICAL_TEMPLATE_IDS.pregnancy,
    ])

    for (const tpl of SYSTEM_CLINICAL_TEMPLATES) {
      expect(tpl.is_system).toBe(true)
      expect(tpl.owner_id).toBe('system')
      expect(tpl.deleted_at).toBeNull()
      expect(tpl.anamnesis_sections.length).toBeGreaterThanOrEqual(5)

      const aKeys = new Set(tpl.anamnesis_sections.map((s) => s.key))
      expect(aKeys.size).toBe(tpl.anamnesis_sections.length)

      const vKeys = new Set(tpl.vital_signs.map((v) => v.key))
      expect(vKeys.size).toBe(tpl.vital_signs.length)

      const sKeys = new Set(tpl.physical_exam_segments.map((s) => s.key))
      expect(sKeys.size).toBe(tpl.physical_exam_segments.length)
    }

    const pregnancy = SYSTEM_CLINICAL_TEMPLATES.find((t) => t.encounter_type === 'pregnancy')!
    expect(pregnancy.age_group).toBe('pregnant')
    expect(pregnancy.vital_signs.some((v) => v.key === 'lcf')).toBe(true)
    expect(pregnancy.vital_signs.some((v) => v.key === 'au')).toBe(true)
  })
})
