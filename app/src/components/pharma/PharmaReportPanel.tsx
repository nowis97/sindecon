import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Info,
  OctagonAlert,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react'
import { resolveWithdrawalProfile, summarizeDeprescribing } from '../../domain/pharma'
import type {
  AlertSeverity,
  CatalogIndex,
  ClinicalAlert,
  DeprescribingCandidate,
  DeprescribingSimulation,
  EvaluationReport,
  MissingFlag,
  UncoveredRule,
} from '../../domain/pharma'
import { PILL_BTN_PRIMARY, PILL_BTN_SECONDARY } from '../common/DialogModal'

export interface PharmaReportPanelProps {
  catalogIndex: CatalogIndex
  report: EvaluationReport | null
  uncoveredRules: UncoveredRule[]
  unresolvedQueries: string[]
  onFocusMissingFlag?: (flag: MissingFlag) => void
  deprescribingCandidates?: readonly DeprescribingCandidate[]
  simulatedDropDrugIds?: readonly string[]
  simulation?: DeprescribingSimulation | null
  onToggleSimulateDrop?: (drugId: string) => void
  onResetSimulation?: () => void
  onApplySimulation?: () => void
  onCopyDeprescribingPlan?: () => void
  deprescribingPlanCopied?: boolean
}

function resolveDrugLabel(id: string, catalogIndex: CatalogIndex): string {
  return catalogIndex.drugsById.get(id)?.inn ?? id
}

function countCriticalHighAlerts(alerts: readonly ClinicalAlert[]): number {
  let count = 0
  for (const alert of alerts) {
    if (alert.severity === 'critical' || alert.severity === 'high') {
      count += 1
    }
  }
  return count
}

function formatCandidateDeltas(deltas: DeprescribingCandidate['deltas']): string[] {
  const chips: string[] = []
  if (deltas.totalAlerts < 0) {
    chips.push(`−${-deltas.totalAlerts} ${deltas.totalAlerts === -1 ? 'alerta' : 'alertas'}`)
  }
  if (deltas.acbScore < 0) {
    chips.push(`−${-deltas.acbScore} ACB`)
  }
  if (deltas.sedativeFallScore < 0) {
    chips.push(`−${-deltas.sedativeFallScore} caídas`)
  }
  if (deltas.serotonergicCount < 0) {
    chips.push(`−${-deltas.serotonergicCount} serotonina`)
  }
  if (deltas.duplicateCount < 0) {
    chips.push(
      `−${-deltas.duplicateCount} ${deltas.duplicateCount === -1 ? 'duplicidad' : 'duplicidades'}`,
    )
  }
  return chips
}

const SEVERITY_ORDER: AlertSeverity[] = ['critical', 'high', 'moderate', 'info']

const SEVERITY_LABEL: Record<AlertSeverity, string> = {
  critical: 'Críticas',
  high: 'Altas',
  moderate: 'Moderadas',
  info: 'Informativas',
}

const MISSING_FLAG_LABEL: Record<MissingFlag, string> = {
  ageYears: 'edad',
  eGfr: 'eGFR',
  childPugh: 'Child-Pugh',
  pregnant: 'embarazo',
  breastfeeding: 'lactancia',
  qtcMs: 'QTc',
}

function severityIcon(severity: AlertSeverity) {
  switch (severity) {
    case 'critical':
      return <OctagonAlert className="h-4 w-4 text-[var(--cl-danger)]" />
    case 'high':
      return <AlertTriangle className="h-4 w-4 text-[var(--cl-warn)]" />
    case 'moderate':
      return <ShieldAlert className="h-4 w-4 text-[var(--ch-accent)]" />
    case 'info':
      return <Info className="h-4 w-4 text-[var(--ch-text-muted)]" />
  }
}

function AlertCard({ alert, catalogIndex }: { alert: ClinicalAlert; catalogIndex: CatalogIndex }) {
  return (
    <li className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3">
      <div className="flex items-start gap-2">
        {severityIcon(alert.severity)}
        <div className="flex flex-col gap-1">
          <p className="text-xs font-bold text-[var(--ch-text-primary)]">{alert.title}</p>
          {alert.involvedDrugIds.length > 0 ? (
            <p className="text-[11px] font-medium text-[var(--ch-text-secondary)]">
              Fármacos: {alert.involvedDrugIds.map((id) => resolveDrugLabel(id, catalogIndex)).join(', ')}
            </p>
          ) : null}
          {alert.mechanism ? (
            <p className="text-[11px] text-[var(--ch-text-muted)]">Mecanismo: {alert.mechanism}</p>
          ) : null}
          <p className="text-[11px] text-[var(--ch-text-secondary)]">{alert.clinicalRisk}</p>
          <p className="text-[11px] text-[var(--ch-text-secondary)]">
            <span className="font-semibold">Acción:</span> {alert.recommendedAction}
          </p>
          <p className="text-[10px] text-[var(--ch-text-muted)]">Fuente: {alert.source}</p>
        </div>
      </div>
    </li>
  )
}

/**
 * Panel de reporte clínico farmacéutico: resumen de polifarmacia/ACB, cobertura de evaluación,
 * alertas agrupadas por severidad y auditoría de indicaciones/omisiones.
 */
export function PharmaReportPanel({
  catalogIndex,
  report,
  uncoveredRules,
  unresolvedQueries,
  onFocusMissingFlag,
  deprescribingCandidates,
  simulatedDropDrugIds,
  simulation,
  onToggleSimulateDrop,
  onResetSimulation,
  onApplySimulation,
  onCopyDeprescribingPlan,
  deprescribingPlanCopied = false,
}: PharmaReportPanelProps) {
  const [showInfoAlerts, setShowInfoAlerts] = useState(false)

  const grouped = useMemo(() => {
    if (!report) return null
    return SEVERITY_ORDER.map((severity) => ({
      severity,
      alerts: report.alerts.filter((alert) => alert.severity === severity),
    }))
  }, [report])

  const deprescribing = useMemo(
    () => (report ? summarizeDeprescribing(report) : null),
    [report],
  )

  const hasSerotonergicAlert = useMemo(
    () => Boolean(report?.alerts.some((alert) => alert.category === 'serotonergic_burden')),
    [report],
  )

  const topCandidates = useMemo(
    () => (deprescribingCandidates ?? []).slice(0, 3),
    [deprescribingCandidates],
  )

  const simulatedSet = useMemo(
    () => new Set(simulatedDropDrugIds ?? []),
    [simulatedDropDrugIds],
  )

  const simulationTaperingNotes = useMemo(() => {
    if (!simulatedDropDrugIds || simulatedDropDrugIds.length === 0) return []
    const items: Array<{
      drugId: string
      inn: string
      taperingNote?: string
      monitoringNote?: string
    }> = []
    for (const drugId of simulatedDropDrugIds) {
      const drug = catalogIndex.drugsById.get(drugId)
      const profile = drug
        ? resolveWithdrawalProfile(drug)
        : deprescribingCandidates?.find((c) => c.drugId === drugId)?.withdrawal
      if (profile?.mode === 'taper') {
        items.push({
          drugId,
          inn: drug?.inn ?? resolveDrugLabel(drugId, catalogIndex),
          taperingNote: profile.taperingNote,
          monitoringNote: profile.monitoringNote,
        })
      }
    }
    return items
  }, [simulatedDropDrugIds, catalogIndex, deprescribingCandidates])

  const uncoveredByFlag = useMemo(() => {
    const byFlag = new Map<
      MissingFlag,
      Map<string, { ruleId: string; title: string; affectedDrugIds: string[] }>
    >()
    for (const rule of uncoveredRules) {
      let byRule = byFlag.get(rule.missingFlag)
      if (!byRule) {
        byRule = new Map()
        byFlag.set(rule.missingFlag, byRule)
      }
      const existing = byRule.get(rule.ruleId)
      if (existing) {
        for (const drugId of rule.affectedDrugIds) {
          if (!existing.affectedDrugIds.includes(drugId)) {
            existing.affectedDrugIds.push(drugId)
          }
        }
      } else {
        byRule.set(rule.ruleId, {
          ruleId: rule.ruleId,
          title: rule.title,
          affectedDrugIds: [...rule.affectedDrugIds],
        })
      }
    }
    return Array.from(byFlag.entries()).map(
      ([flag, byRule]) => [flag, Array.from(byRule.values())] as const,
    )
  }, [uncoveredRules])

  if (!report) {
    return (
      <section className="flex flex-col gap-2" data-testid="pharma-report-empty">
        <h3 className="text-sm font-bold text-[var(--ch-text-primary)]">Resultado</h3>
        <p className="text-xs text-[var(--ch-text-muted)]">
          Agrega al menos un fármaco al esquema para evaluar interacciones y polifarmacia.
        </p>
      </section>
    )
  }

  const deprescribingSummaryParts = [
    deprescribing?.isPolypharmacy ? 'Polifarmacia activa (≥5 principios)' : null,
    deprescribing && deprescribing.duplicateCount > 0
      ? `${deprescribing.duplicateCount} ${deprescribing.duplicateCount === 1 ? 'duplicidad' : 'duplicidades'}`
      : null,
    deprescribing && deprescribing.beersStoppCount > 0
      ? `${deprescribing.beersStoppCount} ${deprescribing.beersStoppCount === 1 ? 'criterio Beers/STOPP' : 'criterios Beers/STOPP'}`
      : null,
    deprescribing && deprescribing.acbTotalScore >= 2
      ? `Carga ACB ${deprescribing.acbTotalScore}`
      : null,
    deprescribing && deprescribing.sedativeFallScore >= 2
      ? `Caídas/FRIDs ${deprescribing.sedativeFallScore}`
      : null,
    hasSerotonergicAlert && deprescribing && deprescribing.serotonergicCount >= 2
      ? `Serotonina ${deprescribing.serotonergicCount}`
      : null,
  ].filter((part): part is string => Boolean(part))

  const deprescribingSummaryText =
    deprescribingSummaryParts.length > 0
      ? deprescribingSummaryParts.join(' · ')
      : 'Opciones priorizadas según alertas activas o auditoría de indicaciones.'

  return (
    <section className="flex flex-col gap-4" data-testid="pharma-report">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[var(--ch-accent-soft)] px-3 py-1 text-xs font-bold text-[var(--ch-accent)]">
          {`${report.polypharmacySummary.activeIngredientCount} ${
            report.polypharmacySummary.activeIngredientCount === 1
              ? 'principio activo'
              : 'principios activos'
          }${
            report.polypharmacySummary.prnOnlyIngredientCount > 0
              ? ` (${report.polypharmacySummary.scheduledIngredientCount} pautados · ${report.polypharmacySummary.prnOnlyIngredientCount} SOS)`
              : ''
          }`}
        </span>
        {report.polypharmacySummary.isHyperPolypharmacy ? (
          <span className="rounded-full bg-[var(--cl-danger-soft)] px-3 py-1 text-xs font-bold text-[var(--cl-danger)]">
            Hiperpolifarmacia ≥10
          </span>
        ) : report.polypharmacySummary.isPolypharmacy ? (
          <span className="rounded-full bg-[var(--cl-warn-soft)] px-3 py-1 text-xs font-bold text-[var(--cl-warn)]">
            Polifarmacia ≥5
          </span>
        ) : null}
        {report.polypharmacySummary.acbTotalScore > 0 ? (
          <span className="rounded-full bg-[var(--ch-bg-primary)] px-3 py-1 text-xs font-semibold text-[var(--ch-text-secondary)]">
            {`ACB ${report.polypharmacySummary.acbTotalScore}`}
          </span>
        ) : null}
        {report.polypharmacySummary.sedativeFallScore >= 2 ? (
          <span className="rounded-full bg-[var(--cl-warn-soft)] px-3 py-1 text-xs font-semibold text-[var(--cl-warn)]">
            {`Caídas/FRIDs ${report.polypharmacySummary.sedativeFallScore}`}
          </span>
        ) : null}
        {hasSerotonergicAlert && report.polypharmacySummary.serotonergicCount >= 2 ? (
          <span className="rounded-full bg-[var(--cl-danger-soft)] px-3 py-1 text-xs font-semibold text-[var(--cl-danger)]">
            {`Serotonina ${report.polypharmacySummary.serotonergicCount}`}
          </span>
        ) : null}
        {report.polypharmacySummary.duplicateAtcGroups.map((group) => (
          <span
            key={group}
            className="rounded-full bg-[var(--cl-warn-soft)] px-3 py-1 text-xs font-semibold text-[var(--cl-warn)]"
          >
            {`Duplicidad: ${group}`}
          </span>
        ))}
      </div>

      {(deprescribing?.hasOpportunities || topCandidates.length > 0) && (
        <div
          className="rounded-xl border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] p-3"
          data-testid="pharma-deprescribing-summary"
        >
          <h4 className="text-xs font-bold text-[var(--cl-warn)]">
            Oportunidades de desprescripción
          </h4>
          <p className="mt-1 text-[11px] text-[var(--ch-text-secondary)]">
            {deprescribingSummaryText}
          </p>

          {topCandidates.length > 0 && (
            <div className="mt-2.5 flex flex-col gap-2 border-t border-[var(--cl-warn-border)]/60 pt-2">
              <p className="text-[11px] font-semibold text-[var(--ch-text-primary)]">
                Top {topCandidates.length} candidatos sugeridos
              </p>
              <ul className="flex flex-col gap-2">
                {topCandidates.map((candidate) => {
                  const isSimulated = simulatedSet.has(candidate.drugId)
                  const deltaChips = formatCandidateDeltas(candidate.deltas)
                  const withdrawalTooltip = [
                    candidate.withdrawal.taperingNote,
                    candidate.withdrawal.monitoringNote,
                  ]
                    .filter(Boolean)
                    .join(' ')

                  return (
                    <li
                      key={candidate.drugId}
                      className="rounded-lg border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-[var(--ch-text-primary)]">
                              {candidate.inn}
                            </span>
                            <span
                              title={withdrawalTooltip || undefined}
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                candidate.withdrawal.mode === 'taper'
                                  ? 'bg-[var(--cl-warn-soft)] text-[var(--cl-warn)]'
                                  : 'bg-[var(--ch-bg-elevated)] text-[var(--ch-text-secondary)]'
                              }`}
                            >
                              {candidate.withdrawal.mode === 'taper'
                                ? 'Descenso gradual'
                                : 'Retiro directo'}
                            </span>
                            {candidate.guardsStartOmission && (
                              <span className="rounded-full bg-[var(--cl-danger-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--cl-danger)]">
                                Protege START
                              </span>
                            )}
                          </div>

                          {deltaChips.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {deltaChips.map((chip) => (
                                <span
                                  key={chip}
                                  className="rounded-full bg-[var(--ch-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--ch-accent)]"
                                >
                                  {chip}
                                </span>
                              ))}
                            </div>
                          )}

                          {candidate.reasons[0] && (
                            <p className="text-[11px] text-[var(--ch-text-secondary)]">
                              {candidate.reasons[0]}
                            </p>
                          )}
                          {candidate.withdrawal.mode === 'taper' &&
                            candidate.withdrawal.taperingNote && (
                              <p className="text-[10px] text-[var(--ch-text-muted)]">
                                {candidate.withdrawal.taperingNote}
                              </p>
                            )}
                        </div>

                        <button
                          type="button"
                          onClick={() => onToggleSimulateDrop?.(candidate.drugId)}
                          aria-pressed={isSimulated}
                          data-testid={`pharma-simulate-toggle-${candidate.drugId}`}
                          className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition ${
                            isSimulated
                              ? 'border-[var(--ch-accent)] bg-[var(--ch-accent-soft)] text-[var(--ch-accent)]'
                              : 'border-[var(--ch-border-subtle)] bg-[var(--ch-bg-elevated)] text-[var(--ch-text-secondary)] hover:border-[var(--ch-accent)] hover:text-[var(--ch-text-primary)]'
                          }`}
                        >
                          {isSimulated ? 'En simulación' : 'Simular retiro'}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {simulation && simulatedDropDrugIds && simulatedDropDrugIds.length > 0 && (
        <div
          className="rounded-xl border border-[var(--ch-accent)] bg-[var(--ch-accent-soft)]/50 p-3"
          data-testid="pharma-simulation-banner"
        >
          <div className="flex flex-col gap-2">
            <div>
              <h4 className="text-xs font-bold text-[var(--ch-accent)]">
                Simulación de desprescripción (esquema activo sin modificar)
              </h4>
              <p className="mt-0.5 text-[11px] text-[var(--ch-text-secondary)]">
                {`Retiro simulado: ${simulatedDropDrugIds.map((id) => resolveDrugLabel(id, catalogIndex)).join(', ')}`}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-4">
              <div className="rounded-lg bg-[var(--ch-bg-primary)] px-2.5 py-1.5 font-semibold text-[var(--ch-text-primary)]">
                {`Alertas: ${simulation.baseReport.alerts.length} → ${simulation.simulatedReport.alerts.length}`}
              </div>
              <div className="rounded-lg bg-[var(--ch-bg-primary)] px-2.5 py-1.5 font-semibold text-[var(--ch-text-primary)]">
                {`Críticas/Altas: ${countCriticalHighAlerts(simulation.baseReport.alerts)} → ${countCriticalHighAlerts(simulation.simulatedReport.alerts)}`}
              </div>
              <div className="rounded-lg bg-[var(--ch-bg-primary)] px-2.5 py-1.5 font-semibold text-[var(--ch-text-primary)]">
                {`ACB: ${simulation.baseReport.polypharmacySummary.acbTotalScore} → ${simulation.simulatedReport.polypharmacySummary.acbTotalScore}`}
              </div>
              <div className="rounded-lg bg-[var(--ch-bg-primary)] px-2.5 py-1.5 font-semibold text-[var(--ch-text-primary)]">
                {`Caídas/FRIDs: ${simulation.baseReport.polypharmacySummary.sedativeFallScore} → ${simulation.simulatedReport.polypharmacySummary.sedativeFallScore}`}
              </div>
            </div>

            {simulation.newlyTriggeredStartRules.length > 0 && (
              <div className="rounded-lg border border-[var(--cl-warn-border)] bg-[var(--cl-warn-soft)] p-2 text-[11px] text-[var(--cl-warn)]">
                <span className="font-bold">Advertencia START:</span>{' '}
                {`este retiro activaría ${simulation.newlyTriggeredStartRules.length} omisión(es) terapéutica(s): ${simulation.newlyTriggeredStartRules.map((rule) => rule.title).join('; ')}.`}
              </div>
            )}

            {simulationTaperingNotes.length > 0 && (
              <ul className="flex flex-col gap-1 rounded-lg bg-[var(--ch-bg-primary)] p-2 text-[11px] text-[var(--ch-text-secondary)]">
                {simulationTaperingNotes.map((item) => (
                  <li key={item.drugId}>
                    <span className="font-semibold text-[var(--ch-text-primary)]">
                      {`${item.inn} (Descenso gradual):`}
                    </span>{' '}
                    {[item.taperingNote, item.monitoringNote].filter(Boolean).join(' ')}
                  </li>
                ))}
              </ul>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onCopyDeprescribingPlan}
                className={PILL_BTN_SECONDARY}
                data-testid="pharma-copy-deprescribing-plan"
              >
                {deprescribingPlanCopied ? (
                  <Check className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{deprescribingPlanCopied ? 'Plan copiado' : 'Copiar plan'}</span>
              </button>
              <button
                type="button"
                onClick={onApplySimulation}
                className={PILL_BTN_PRIMARY}
                data-testid="pharma-apply-simulation"
              >
                <span>Aplicar al esquema</span>
              </button>
              <button
                type="button"
                onClick={onResetSimulation}
                className={PILL_BTN_SECONDARY}
                data-testid="pharma-reset-simulation"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Restaurar</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {(uncoveredByFlag.length > 0 || unresolvedQueries.length > 0 || report.coverageWarnings.length > 0) && (
        <div
          className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3"
          data-testid="pharma-coverage"
        >
          <h4 className="text-xs font-bold text-[var(--ch-text-primary)]">
            Cobertura de la evaluación
          </h4>

          {uncoveredByFlag.map(([flag, rules]) => (
            <p key={flag} className="mt-1.5 text-[11px] text-[var(--ch-text-secondary)]">
              {onFocusMissingFlag ? (
                <button
                  type="button"
                  onClick={() => onFocusMissingFlag(flag)}
                  data-testid={`pharma-focus-flag-${flag}`}
                  className="font-semibold text-[var(--ch-accent)] underline-offset-2 hover:underline"
                >
                  Sin {MISSING_FLAG_LABEL[flag]}:
                </button>
              ) : (
                <span className="font-semibold">Sin {MISSING_FLAG_LABEL[flag]}:</span>
              )}{' '}
              no se evaluaron{' '}
              {rules
                .map((rule) => {
                  const drugLabels = rule.affectedDrugIds.map((id) =>
                    resolveDrugLabel(id, catalogIndex),
                  )
                  return drugLabels.length > 0
                    ? `${rule.title} (${drugLabels.join(', ')})`
                    : rule.title
                })
                .join('; ')}
              .
            </p>
          ))}

          {unresolvedQueries.length > 0 && (
            <p className="mt-1.5 text-[11px] text-[var(--cl-danger)]">
              Fármacos no reconocidos (sin evaluar): {unresolvedQueries.join(', ')}.
            </p>
          )}

          {report.coverageWarnings.map((warning, idx) => (
            <p
              key={`${warning.drugId}:${warning.message}:${idx}`}
              className="mt-1.5 text-[11px] text-[var(--ch-text-muted)]"
            >
              {resolveDrugLabel(warning.drugId, catalogIndex)}: {warning.message}
            </p>
          ))}
        </div>
      )}

      {grouped?.map(({ severity, alerts }) => {
        if (alerts.length === 0) return null
        const isCollapsed = severity === 'info' && !showInfoAlerts
        return (
          <div key={severity} data-testid={`pharma-alerts-${severity}`}>
            <div className="mb-1.5 flex items-center justify-between">
              <h4 className="text-xs font-bold text-[var(--ch-text-secondary)]">
                {SEVERITY_LABEL[severity]} ({alerts.length})
              </h4>
              {severity === 'info' ? (
                <button
                  type="button"
                  onClick={() => setShowInfoAlerts((prev) => !prev)}
                  aria-expanded={showInfoAlerts}
                  className={PILL_BTN_SECONDARY}
                >
                  <span>{showInfoAlerts ? 'Ocultar' : `Ver ${alerts.length} más`}</span>
                </button>
              ) : null}
            </div>
            {!isCollapsed && (
              <ul className="flex flex-col gap-2">
                {alerts.map((alert, idx) => (
                  <AlertCard
                    key={`${alert.id}:${alert.involvedDrugIds.join(',')}:${idx}`}
                    alert={alert}
                    catalogIndex={catalogIndex}
                  />
                ))}
              </ul>
            )}
          </div>
        )
      })}

      <div className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3">
        <h4 className="flex items-center gap-1.5 text-xs font-bold text-[var(--ch-text-primary)]">
          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--ch-accent)]" />
          <span>Auditoría de indicaciones</span>
        </h4>

        <p className="mt-1.5 text-[11px] text-[var(--ch-text-secondary)]">
          Cubiertos por diagnóstico: {report.indicationAudit.coveredDrugs.length}
        </p>

        {report.indicationAudit.drugsWithoutDocumentedIndication.length > 0 && (
          <p className="mt-1 text-[11px] text-[var(--ch-text-secondary)]">
            Sin indicación documentada:{' '}
            {report.indicationAudit.drugsWithoutDocumentedIndication
              .map(
                (item) =>
                  `${resolveDrugLabel(item.drugId, catalogIndex)} (${item.reason === 'no_matching_condition' ? 'sin diagnóstico que coincida' : 'ficha sin indicaciones mapeadas'})`,
              )
              .join(', ')}
          </p>
        )}

        {report.indicationAudit.missingStartTherapies.length > 0 && (
          <ul className="mt-1.5 flex flex-col gap-1">
            {report.indicationAudit.missingStartTherapies.map((therapy) => (
              <li key={therapy.ruleId} className="text-[11px] text-[var(--cl-warn)]">
                {therapy.title}: {therapy.rationale}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
