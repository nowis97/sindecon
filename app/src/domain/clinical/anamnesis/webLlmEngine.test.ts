import { describe, expect, it, vi } from 'vitest'
import { orderAnamnesisWithWebLlm, parseWebLlmAnamnesisJson } from './webLlmEngine'

const sections = [
  { id: '1', key: 'motivo', label: 'Motivo de consulta', hint: 'Razón principal' },
  { id: '2', key: 'farmacos', label: 'Fármacos' },
]

describe('webLlmEngine', () => {
  it('parsea JSON con fences markdown y manda claves desconocidas a unclassified', () => {
    const raw = 'Aquí tienes:\n```json\n{"motivo":"Cefalea","inventada":"Dato extra","unclassified":["Otro"]}\n```'
    const parsed = parseWebLlmAnamnesisJson(raw, new Set(['motivo', 'farmacos']))
    expect(parsed.draftBySection).toEqual({ motivo: 'Cefalea' })
    expect(parsed.unclassified).toEqual(['Otro', 'Dato extra'])
    expect(parsed.warnings.length).toBeGreaterThan(0)
  })

  it('si el modelo devuelve respuesta corrupta no pierde datos y avisa', async () => {
    const res = await orderAnamnesisWithWebLlm(
      'Dolor de cabeza desde ayer.',
      sections,
      'acute',
      async () => 'no soy json',
    )
    expect(res.engine).toBe('webllm')
    expect(res.warnings.length).toBeGreaterThan(0)
    expect(res.segments.some((s) => s.sectionKey === null && s.text.includes('Dolor de cabeza'))).toBe(true)
  })

  it('parsea JSON malformado devolviendo warning claro', () => {
    const parsed = parseWebLlmAnamnesisJson('{"motivo": "Cefalea",}', new Set(['motivo']))
    expect(parsed.draftBySection).toEqual({})
    expect(parsed.unclassified).toEqual([])
    expect(parsed.warnings[0]).toContain('No se pudo leer la respuesta JSON')
  })

  it('acepta valores en array por sección y unclassified como string', () => {
    const raw = '{"motivo":["Cefalea frontal","Náuseas"],"farmacos":"","unclassified":"Dato aislado"}'
    const parsed = parseWebLlmAnamnesisJson(raw, new Set(['motivo', 'farmacos']))
    expect(parsed.draftBySection).toEqual({ motivo: 'Cefalea frontal\nNáuseas' })
    expect(parsed.unclassified).toEqual(['Dato aislado'])
    expect(parsed.warnings).toEqual([])
  })

  it('construye prompt con tipo de encuentro, secciones y hints y retorna segmentos no clasificados', async () => {
    const runPrompt = vi.fn<(prompt: string, maxTokens: number) => Promise<string>>(async () =>
      JSON.stringify({
        motivo: 'Control de HTA',
        farmacos: 'Losartán 50 mg/día',
        unclassified: ['Trae exámenes antiguos'],
      }),
    )

    const res = await orderAnamnesisWithWebLlm(
      'Control de HTA. Toma Losartán 50 mg/día. Trae exámenes antiguos.',
      sections,
      'chronic',
      runPrompt,
    )

    expect(runPrompt).toHaveBeenCalledTimes(1)
    const [prompt, maxTokens] = runPrompt.mock.calls[0]
    expect(prompt).toContain('tipo: chronic')
    expect(prompt).toContain('"motivo": Motivo de consulta (Razón principal)')
    expect(prompt).toContain('"farmacos": Fármacos')
    expect(maxTokens).toBe(400)
    expect(res.engine).toBe('webllm')
    expect(res.draftBySection).toEqual({
      motivo: 'Control de HTA',
      farmacos: 'Losartán 50 mg/día',
    })
    expect(res.segments).toEqual([
      {
        id: 'uncls-0',
        text: 'Trae exámenes antiguos',
        sectionKey: null,
        confidence: 0,
        source: 'webllm',
      },
    ])
    expect(res.warnings).toEqual([])
  })
})
