import { BookOpenText, ExternalLink, X } from 'lucide-react'
import type { DrugEntry, KnowledgeSource } from '../../domain/pharma'
import { PILL_BTN_SECONDARY } from '../common/DialogModal'

export interface DrugMonographPanelProps {
  drug: DrugEntry
  onClose: () => void
}

const SOURCE_LABEL: Record<KnowledgeSource, string> = {
  core: 'Core Pack SINDECON',
  cima: 'CIMA AEMPS',
  openfda: 'openFDA',
  rxclass: 'NLM RxNorm / RxClass',
  isp_cens: 'ISP Chile CSV',
  external_pack: 'Pack externo',
}

function truncateSection(text: string | undefined, maxLen = 700): string | undefined {
  if (!text) return undefined
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen).trimEnd()}…`
}

function safeHttpsUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' ? parsed.toString() : undefined
  } catch {
    return undefined
  }
}

/**
 * Panel clínico de solo lectura con la monografía farmacológica y procedencia del fármaco.
 */
export function DrugMonographPanel({ drug, onClose }: DrugMonographPanelProps) {
  const sections = [
    { label: 'Indicaciones', text: truncateSection(drug.monographText?.indications) },
    { label: 'Posología', text: truncateSection(drug.monographText?.posology) },
    { label: 'Contraindicaciones', text: truncateSection(drug.monographText?.contraindications) },
    { label: 'Interacciones', text: truncateSection(drug.monographText?.interactions) },
  ].filter((item): item is { label: string; text: string } => Boolean(item.text))

  const referenceHref = safeHttpsUrl(drug.provenance.referenceUrl)

  return (
    <section
      className="rounded-xl border border-[var(--ch-border-strong)] bg-[var(--ch-bg-primary)] p-3.5"
      data-testid="pharma-monograph-panel"
    >
      <header className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpenText className="h-4 w-4 text-[var(--ch-accent)]" aria-hidden="true" />
          <div>
            <h4 className="text-xs font-bold text-[var(--ch-text-primary)]">{drug.inn}</h4>
            <p className="text-[11px] text-[var(--ch-text-muted)]">
              Fuente: {SOURCE_LABEL[drug.provenance.source]}
              {drug.atcCodes.length > 0 ? ` · ATC ${drug.atcCodes.join(', ')}` : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className={PILL_BTN_SECONDARY}
          aria-label="Cerrar ficha"
        >
          <X className="h-3.5 w-3.5" />
          <span>Cerrar ficha</span>
        </button>
      </header>

      {sections.length > 0 ? (
        <dl className="mt-3 flex flex-col gap-2">
          {sections.map((section) => (
            <div key={section.label}>
              <dt className="text-[11px] font-semibold text-[var(--ch-text-secondary)]">
                {section.label}
              </dt>
              <dd className="text-[11px] leading-relaxed text-[var(--ch-text-muted)]">
                {section.text}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-2 text-[11px] text-[var(--ch-text-muted)]">
          No hay texto de monografía almacenado localmente para este fármaco.
        </p>
      )}

      {referenceHref && (
        <p className="mt-2.5">
          <a
            href={referenceHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ch-accent)] hover:underline"
          >
            <span>Abrir ficha oficial</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </p>
      )}
    </section>
  )
}
