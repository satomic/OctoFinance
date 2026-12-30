import { useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useScheduleFormat } from "../hooks/useScheduleFormat";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import type { ScheduleApi, ScheduleFailure } from "../hooks/useBudgetSchedules";
import { budgetMessageKey } from "../utils/budgetMessages";
import { OwnerSection } from "./OwnerShared";
import type { BudgetSchedule } from "../types";

const STATUS_BADGE = { active: "dash-badge-success", paused: "dash-badge-warning", completed: "dash-badge-muted" } as const;
const RUN_BADGE = { applied: "dash-badge-success", skipped: "dash-badge-muted", missed: "dash-badge-warning", blocked: "dash-badge-danger", failed: "dash-badge-danger" } as const;

/** The plans of an enterprise or organization: what changes next, what already ran, and the actions. */
export function ScheduledChanges({ api, targetLabel, canCreate, onCreate, onEdit }: {
  api: ScheduleApi;
  targetLabel: (plan: BudgetSchedule) => string;
  canCreate: boolean;
  onCreate: () => void;
  onEdit: (plan: BudgetSchedule) => void;
}) {
  const { t } = useI18n();
  const [showCompleted, setShowCompleted] = useState(false);
  const [deleting, setDeleting] = useState<BudgetSchedule | null>(null);
  const open = api.schedules.filter((plan) => plan.status !== "completed")
    .sort((a, b) => (a.next?.at ?? "").localeCompare(b.next?.at ?? ""));
  const completed = api.schedules.filter((plan) => plan.status === "completed")
    .sort((a, b) => (b.history[0]?.at ?? "").localeCompare(a.history[0]?.at ?? ""));

  return (
    <div data-help-anchor="schedules">
      <OwnerSection title={t("schedule.title")} extra={open.length > 0 && <span className="dash-badge dash-badge-muted">{open.length}</span>}>
        <div className="schedule-intro">
          <p className="cc-owner-setting-description">{t("schedule.description")}</p>
          {canCreate && <button type="button" className="btn btn-small btn-primary" onClick={onCreate}>+ {t("schedule.new")}</button>}
        </div>
        {api.failed && <p className="settings-error" role="alert">{t("schedule.loadFailed")}</p>}
        {open.length === 0 && !api.failed && <div className="dashboard-empty">{t("schedule.empty")}</div>}
        <div className="schedule-list">
          {open.map((plan) => <PlanCard key={plan.id} plan={plan} api={api} label={targetLabel(plan)} onEdit={onEdit} onDelete={setDeleting} />)}
          {completed.length > 0 && <button type="button" className="btn btn-small schedule-add" aria-expanded={showCompleted} onClick={() => setShowCompleted((value) => !value)}>
            {showCompleted ? "▾" : "▸"} {t("schedule.completed")} ({completed.length})
          </button>}
          {showCompleted && completed.map((plan) => <PlanCard key={plan.id} plan={plan} api={api} label={targetLabel(plan)} onEdit={onEdit} onDelete={setDeleting} />)}
        </div>
      </OwnerSection>
      {deleting && <DeleteDialog plan={deleting} label={targetLabel(deleting)} api={api} onClose={() => setDeleting(null)} />}
    </div>
  );
}

function PlanCard({ plan, api, label, onEdit, onDelete }: {
  plan: BudgetSchedule;
  api: ScheduleApi;
  label: string;
  onEdit: (plan: BudgetSchedule) => void;
  onDelete: (plan: BudgetSchedule) => void;
}) {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  const format = useScheduleFormat();
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = plan.upcoming[0];
  const last = plan.history[0];

  const togglePause = async () => {
    setBusy(true);
    const failure = await api.setPaused(plan.id, plan.status === "active");
    setBusy(false);
    setError(failure ? t(budgetMessageKey(failure.code)) : "");
  };

  return (
    <article className="schedule-card">
      <header>
        <strong>{label}</strong>
        <span className={`dash-badge ${STATUS_BADGE[plan.status]}`}>{t(`schedule.status.${plan.status}`)}</span>
        <span className="cc-user-muted">{t(`schedule.repeat.${plan.repeat}`)} · {plan.timezone}{plan.until && ` · ${t("schedule.untilShort").replace("{date}", plan.until)}`}</span>
        <div className="schedule-actions">
          {plan.can_edit ? <>
            {plan.status !== "completed" && <>
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => onEdit(plan)}>{t("budgetsDash.edit")}</button>
              <button type="button" className="btn btn-small" disabled={busy} onClick={togglePause}>{t(plan.status === "paused" ? "schedule.resume" : "schedule.pause")}</button>
            </>}
            <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => onDelete(plan)}>{t("budgetsDash.delete")}</button>
          </> : <span className="cc-user-muted">{t("schedule.readOnly")}</span>}
        </div>
      </header>
      {plan.note && <p className="cc-owner-setting-description">{plan.note}</p>}
      <ol className="schedule-timeline">
        {plan.steps.map((step, index) => <li key={index} className={plan.next?.step === index ? "schedule-timeline-next" : ""}>
          <span>{format.stepTime(plan.repeat, step)}</span>
          <strong>{format.amount(step.amount)}</strong>
        </li>)}
      </ol>
      {next && <p className="schedule-next">
        {t("schedule.next")}: <strong>{format.moment(next.at)}</strong> ({format.relative(next.at)}) → <strong>{format.amount(next.amount, plan.original)}</strong>
      </p>}
      {plan.original && <p className="cc-owner-setting-description">
        {plan.original.amount === null ? t("schedule.originalNone") : t("schedule.originalAmount").replace("{amount}", () => money(plan.original?.amount))}
      </p>}
      {plan.retry && <p className="settings-error" role="alert">
        {t("schedule.retrying").replace("{error}", () => t(budgetMessageKey(plan.retry?.error))).replace("{time}", () => format.moment(plan.retry?.at ?? ""))}
      </p>}
      {!plan.retry && last && (last.status === "blocked" || last.status === "failed") && <p className="settings-error" role="alert">
        {t("schedule.lastFailed").replace("{time}", () => format.moment(last.scheduled_for)).replace("{error}", () => t(budgetMessageKey(last.error)))}
      </p>}
      {error && <p className="settings-error" role="alert">{error}</p>}
      <footer>
        <span className="cc-user-muted">{t("schedule.createdBy").replace("{user}", () => plan.updated_by)}</span>
        {plan.history.length > 0 && <button type="button" className="btn btn-small" aria-expanded={showHistory} onClick={() => setShowHistory((value) => !value)}>
          {showHistory ? "▾" : "▸"} {t("budgetReq.tabHistory")} ({plan.history.length})
        </button>}
      </footer>
      {showHistory && <div className="cc-table-wrap"><table className="cc-table">
        <thead><tr>
          <th className="cc-th">{t("schedule.when")}</th>
          <th className="cc-th">{t("budgetReq.colStatus")}</th>
          <th className="cc-th">{t("budgetsDash.colAmount")}</th>
        </tr></thead>
        <tbody>{plan.history.map((run, index) => <tr key={index} className="cc-table-row">
          <td className="cc-td" title={`${t("schedule.plannedFor")}: ${format.moment(run.scheduled_for)}`}>{format.moment(run.status === "applied" ? run.at : run.scheduled_for)}</td>
          <td className="cc-td"><span className={`dash-badge ${RUN_BADGE[run.status]}`}>{t(`schedule.run.${run.status}`)}</span></td>
          <td className="cc-td">{run.status === "applied"
            ? `${run.previous_amount == null ? t("ccOwner.noBudget") : money(run.previous_amount)} → ${run.amount == null ? t("ccOwner.noBudget") : money(run.amount)}`
            : run.error ? t(budgetMessageKey(run.error)) : "—"}</td>
        </tr>)}</tbody>
      </table></div>}
    </article>
  );
}

function DeleteDialog({ plan, label, api, onClose }: { plan: BudgetSchedule; label: string; api: ScheduleApi; onClose: () => void }) {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  const [restore, setRestore] = useState(!!plan.original);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ScheduleFailure | null>(null);

  const confirm = async () => {
    setBusy(true);
    const result = await api.remove(plan.id, restore);
    setBusy(false);
    setFailure(result);
    if (!result) onClose();
  };

  return (
    <div className="settings-modal-overlay" onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div className="settings-modal cc-owner-budget-modal" role="dialog" aria-modal="true" aria-label={t("schedule.deleteTitle")}
        onKeyDown={(event) => { if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); } }}>
        <div className="settings-modal-header">
          <h2>{t("schedule.deleteTitle")}</h2>
          <button type="button" className="settings-close-btn" aria-label={t("budgetsDash.cancel")} disabled={busy} onClick={onClose}>&times;</button>
        </div>
        <div className="cc-owner-budget-form">
          <div className="settings-modal-body">
            <p>{t("schedule.deleteConfirm").replace("{budget}", () => label)}</p>
            {plan.original && <label className="cc-owner-hard-limit">
              <input type="checkbox" checked={restore} disabled={busy} onChange={(event) => setRestore(event.target.checked)} />
              <span>{plan.original.amount === null ? t("schedule.deleteRestoreNone") : t("schedule.deleteRestore").replace("{amount}", () => money(plan.original?.amount))}</span>
            </label>}
            {failure && <p className="settings-error" role="alert">{t(budgetMessageKey(failure.code))}</p>}
          </div>
          <div className="cc-owner-budget-footer">
            <button type="button" className="btn" disabled={busy} onClick={onClose}>{t("budgetsDash.cancel")}</button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={confirm} autoFocus>{t(busy ? "budgetsDash.deleting" : "budgetsDash.delete")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
