import { describe, expect, it } from 'vitest'
import { applyAnamnesisProposal } from './applyProposal'

const sections = [
  { id: 's1', key: 'motivo', label: 'Motivo' },
  { id: 's2', key: 'ap', label: 'Anamnesis próxima' },
  { id: 's3', key: 'farm', label: 'Fármacos' },
]

describe('applyAnamnesisProposal', () => {
  it('aplica add, replace y skip sin mutar el mapa original ni tocar claves ajenas', () => {
    const current = { motivo: 'Fiebre', ap: 'Viejo', farm: 'Losartán', extra: 'Conservar' }
    const next = applyAnamnesisProposal(current, sections, [
      { sectionKey: 'motivo', text: '  Tos seca  ', mode: 'add' },
      { sectionKey: 'ap', text: '  Inicio hace 2 días.  ', mode: 'replace' },
      { sectionKey: 'farm', text: 'Ignorar', mode: 'skip' },
      { sectionKey: 'desconocida', text: 'Ignorar', mode: 'replace' },
    ])

    expect(next).toEqual({
      motivo: 'Fiebre\nTos seca',
      ap: 'Inicio hace 2 días.',
      farm: 'Losartán',
      extra: 'Conservar',
    })
    expect(current.motivo).toBe('Fiebre')
  })

  it('en modo add sobre campo vacío no deja salto de línea inicial, y texto vacío conserva previo', () => {
    const next = applyAnamnesisProposal({ motivo: '   ', ap: 'Previo' }, sections, [
      { sectionKey: 'motivo', text: 'Cefalea', mode: 'add' },
      { sectionKey: 'ap', text: '   ', mode: 'add' },
    ])
    expect(next.motivo).toBe('Cefalea')
    expect(next.ap).toBe('Previo')
  })
})
