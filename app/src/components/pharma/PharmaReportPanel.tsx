import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, OctagonAlert, ShieldAlert } from 'lucide-react'
import type {
  AlertSeverity,
  ClinicalAlert,
  EvaluationReport,
  MissingFlag,
  UncoveredRule,
} from '../../domain/pharma'
import { PILL_BTN_SECONDARY } from '../common/DialogModal'

export interface PharmaReportPanelProps {
  report: EvaluationReport | null
  uncoveredRules: UncoveredRule[]
  unresolvedQueries: string[]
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

function AlertCard({ alert }: { alert: ClinicalAlert }) {
  return (
    <li className="rounded-xl border border-[var(--ch-border-subtle)] bg-[var(--ch-bg-primary)] p-3">
      <div className="flex items-start gap-2">
        {severityIcon(alert.severity)}
        <div className="flex flex-col gap-1">
          <p className="text-xs font-bold text-[var(--ch-text-primary)]">{alert.title}</p>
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
  report,
  uncoveredRules,
  unresolvedQueries,
}: PharmaReportPanelProps) {
  const [showInfoAlerts, setShowInfoAlerts] = useState(false)

  const grouped = useMemo(() => {
    if (!report) return null
    return SEVERITY_ORDER.map((severity) => ({
      severity,
      alerts: report.alerts.filter((alert) => alert.severity === severity),
    }))
  }, [report])

  const uncoveredByFlag = useMemo(() => {
    const map = new Map<MissingFlag, UncoveredRule[]>()
    for (const rule of uncoveredRules) {
      const list = map.get(rule.missingFlag)
      if (list) list.push(rule)
      else map.set(rule.missingFlag, [rule])
    }
    return Array.from(map.entries())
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

  return (
    <section className="flex flex-col gap-4" data-testid="pharma-report">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[var(--ch-accent-soft)] px-3 py-1 text-xs font-bold text-[var(--ch-accent)]">
          {report.polypharmacySummary.activeIngredientCount}{' '}
          {report.polypharmacySummary.activeIngredientCount === 1
            ? 'principio activo'
            : 'principios activos'}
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
            ACB {report.polypharmacySummary.acbTotalScore}
          </span>
        ) : null}
        {report.polypharmacySummary.duplicateAtcGroups.map((group) => (
          <span
            key={group}
            className="rounded-full bg-[var(--cl-warn-soft)] px-3 py-1 text-xs font-semibold text-[var(--cl-warn)]"
          >
            Duplicidad: {group}
          </span>
        ))}
      </div>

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
              <span className="font-semibold">Sin {MISSING_FLAG_LABEL[flag]}:</span> no se evaluaron{' '}
              {rules.map((rule) => rule.title).join('; ')}.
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
              {warning.drugId}: {warning.message}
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
                  `${item.drugId} (${item.reason === 'no_matching_condition' ? 'sin diagnóstico que coincida' : 'ficha sin indicaciones mapeadas'})`,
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
