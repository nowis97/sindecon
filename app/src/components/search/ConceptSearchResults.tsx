import React from 'react'
import { Brain, FileText, Folder, Sparkles } from 'lucide-react'
import type { GroupedConceptSearchResult } from '../../domain/hybridSearch'
import type { SearchNavigationTarget, SemanticSearchStatus, SpecialtyFilterOption } from '../../hooks/useSearch'
import { CLINICAL_MARK_META, type ClinicalMark } from '../../utils/clinicalMarks'

export interface ConceptSearchResultsProps {
  query: string
  results: GroupedConceptSearchResult[]
  specialtyOptions: SpecialtyFilterOption[]
  activeSpecialtyId: string
  onChangeSpecialty: (specialtyId: string) => void
  semanticEnabled: boolean
  semanticStatus: SemanticSearchStatus
  semanticProgress?: number
  semanticError?: string | null
  onToggleSemantic: () => void
  onSelectResult: (nodeId: string, target: SearchNavigationTarget) => void
  clinicalMarks?: Record<string, ClinicalMark>
  activeIndex?: number
  onHoverIndex?: (idx: number) => void
  showSpecialtyFilter?: boolean
  emptyMessage?: string
}

export const ConceptSearchResults: React.FC<ConceptSearchResultsProps> = ({
  query,
  results,
  specialtyOptions,
  activeSpecialtyId,
  onChangeSpecialty,
  semanticEnabled,
  semanticStatus,
  semanticProgress = 0,
  semanticError = null,
  onToggleSemantic,
  onSelectResult,
  clinicalMarks = {},
  activeIndex = -1,
  onHoverIndex,
  showSpecialtyFilter = true,
  emptyMessage,
}) => {
  const semanticLabel =
    semanticStatus === 'downloading'
      ? `Descargando IA (${semanticProgress}%)`
      : semanticStatus === 'indexing'
        ? `Indexando (${semanticProgress}%)`
        : semanticEnabled && semanticStatus === 'ready'
          ? 'IA conceptual activa'
          : 'IA conceptual'

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        {showSpecialtyFilter && (
          <div
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
            role="group"
            aria-label="Filtrar por especialidad"
          >
            <button
              type="button"
              onClick={() => onChangeSpecialty('all')}
              aria-pressed={activeSpecialtyId === 'all'}
              className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-colors ${
                activeSpecialtyId === 'all'
                  ? 'border-[var(--cl-accent)] bg-[var(--cl-accent)] text-white'
                  : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
              }`}
            >
              Todas
            </button>
            {specialtyOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeSpecialty(opt.id)}
                aria-pressed={activeSpecialtyId === opt.id}
                className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-colors ${
                  activeSpecialtyId === opt.id
                    ? 'border-[var(--cl-accent)] bg-[var(--cl-accent)] text-white'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-fg-2)] hover:border-[var(--cl-accent)]'
                }`}
              >
                {opt.title}
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          onClick={onToggleSemantic}
          aria-pressed={semanticEnabled}
          className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition-colors ${
            semanticEnabled
              ? 'border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)] text-[var(--cl-diagnostic)]'
              : 'border-[var(--cl-border)] bg-[var(--cl-surface)] text-[var(--cl-muted)] hover:text-[var(--cl-fg)]'
          }`}
        >
          <Brain className="h-3 w-3" />
          <span>{semanticLabel}</span>
        </button>
      </div>

      {semanticError && (
        <p className="m-0 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-[var(--cl-fg-2)]">
          {semanticError}
        </p>
      )}

      {results.length === 0 ? (
        <div className="py-5 text-center text-xs text-[var(--cl-muted)]">
          {emptyMessage ?? `Sin coincidencias en contenido o conceptos para «${query}».`}
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {results.map((item, idx) => {
            const mark = clinicalMarks[item.nodeId]
            const isSelected = idx === activeIndex
            const locationLabel =
              item.primaryHit.sourceKind === 'pdf'
                ? `PDF · Pág. ${item.primaryHit.pageNumber ?? 1}`
                : item.primaryHit.sectionTitle
            return (
              <li key={item.nodeId}>
                <button
                  type="button"
                  data-active-result={isSelected ? 'true' : undefined}
                  onMouseEnter={() => onHoverIndex?.(idx)}
                  onClick={() =>
                    onSelectResult(item.nodeId, {
                      sectionAnchor: item.primaryHit.sectionAnchor,
                      pageNumber: item.primaryHit.pageNumber,
                    })
                  }
                  className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left cursor-pointer transition-colors ${
                    isSelected
                      ? 'border-[var(--cl-accent)] bg-[var(--cl-accent-soft)]'
                      : 'border-[var(--cl-border-soft)] bg-[var(--cl-surface)] hover:border-[var(--cl-accent)]'
                  }`}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--cl-diagnostic)]" />
                      <span className="truncate text-xs font-bold text-[var(--cl-fg)]">
                        {item.title}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {item.matchKind === 'semantic' && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--cl-accent-border)] bg-[var(--cl-accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--cl-diagnostic)]">
                          <Sparkles className="h-2.5 w-2.5" />
                          <span>Concepto</span>
                        </span>
                      )}
                      {mark && (
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${CLINICAL_MARK_META[mark].badgeClass}`}
                        >
                          {CLINICAL_MARK_META[mark].shortLabel}
                        </span>
                      )}
                    </span>
                  </span>

                  <span className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--cl-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <Folder className="h-2.5 w-2.5" />
                      <span>{item.specialty}</span>
                    </span>
                    <span>·</span>
                    <span className="font-semibold text-[var(--cl-fg-2)]">{locationLabel}</span>
                    {item.extraMatchesCount > 0 && (
                      <span className="rounded bg-[var(--cl-surface-warm)] px-1.5 py-0.5 text-[10px] text-[var(--cl-fg-2)]">
                        +{item.extraMatchesCount} {item.extraMatchesCount === 1 ? 'sección' : 'secciones'}
                      </span>
                    )}
                  </span>

                  {item.primaryHit.snippet.length > 0 && (
                    <span className="block m-0 line-clamp-2 text-[11px] leading-relaxed text-[var(--cl-fg-2)]">
                      {item.primaryHit.snippet.map((seg, sIdx) =>
                        seg.highlight ? (
                          <mark
                            key={sIdx}
                            className="rounded bg-amber-300/60 px-0.5 font-semibold text-slate-900 dark:bg-amber-400/35 dark:text-amber-100"
                          >
                            {seg.text}
                          </mark>
                        ) : (
                          <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
                        ),
                      )}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
