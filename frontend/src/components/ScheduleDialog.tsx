import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useBudgetLimitText } from "../hooks/useBudgetLimitText";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { useScheduleFormat } from "../hooks/useScheduleFormat";
import type { ScheduleApi, ScheduleFailure } from "../hooks/useBudgetSchedules";
import { budgetMessageKey } from "../utils/budgetMessages";
import type { BudgetSchedule, MemberBudgetLimit, ScheduleDefinition, ScheduledChange, ScheduleRepeat, ScheduleStep } from "../types";

/** A budget a plan can be made for. `login` names a user's individual budget, which may not exist yet. */
export interface ScheduleTargetOption {
  key: string;
  label: string;
  login?: string;
  budget_id?: string;
  /** Current amount; null when there is no budget yet. */
  amount: number | null;
  limit?: MemberBudgetLimit | null;
}

interface StepDraft {
  id: number;
  date: string;
  time: string;
  day: number;
  restore: boolean;
  amount: string;
}

const OTHER_USER = "other-user";
const REPEATS: ScheduleRepeat[] = ["once", "monthly", "weekly"];
const MONTH_DAYS = [...Array.from({ length: 31 }, (_, index) => index + 1), ...Array.from({ length: 10 }, (_, index) => -1 - index)];
const BROWSER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

let nextId = 0;
const draft = (fields: Partial<StepDraft> = {}): StepDraft =>
  ({ id: ++nextId, date: "", time: "00:00", day: 1, restore: false, amount: "", ...fields });

/** Wall-clock date and time of a moment in a time zone. */
function wallClock(moment: Date, zone: string): { date: string; time: string } {
  const [date, time] = moment.toLocaleString("sv-SE", { timeZone: zone }).split(" ");
  return { date, time: time.slice(0, 5) };
}

/** When GitHub starts counting the next month's usage. */
function nextBillingMonth(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

function toDraft(step: ScheduleStep): StepDraft {
  const [date = "", time = ""] = (step.at ?? "").split("T");
  return draft({ date, time: step.time || time, day: step.day ?? 1, restore: step.amount === null, amount: step.amount === null ? "" : String(step.amount) });
}

/** Creates or changes the plan of one budget. */
export function ScheduleDialog({ api, targets, initialTarget, plan, allowOtherUser = false, onClose, onSaved }: {
  api: ScheduleApi;
  targets: ScheduleTargetOption[];
  initialTarget?: ScheduleTargetOption;
  /** The plan to change; without it a new one is made. */
  plan?: BudgetSchedule;
  allowOtherUser?: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  const limitText = useBudgetLimitText();
  const format = useScheduleFormat();
  const [targetKey, setTargetKey] = useState(initialTarget?.key ?? "");
  const [otherLogin, setOtherLogin] = useState("");
  const [zone, setZone] = useState(plan?.timezone ?? BROWSER_ZONE);
  const [repeat, setRepeat] = useState<ScheduleRepeat>(plan?.repeat ?? "once");
  const [startNow, setStartNow] = useState(!plan);
  const [until, setUntil] = useState(plan?.until ?? "");
  const [note, setNote] = useState(plan?.note ?? "");
  const [steps, setSteps] = useState<StepDraft[]>(() => plan
    ? plan.steps.map(toDraft)
    : [draft(wallClock(new Date(), BROWSER_ZONE)), draft({ ...wallClock(nextBillingMonth(), BROWSER_ZONE), restore: true })]);
  const [preview, setPreview] = useState<{ key: string; at: number; result: ScheduledChange[] | ScheduleFailure } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Focus moves into the dialog, so Escape works before anything in it was selected.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus();
  }, []);

  const target = targets.find((option) => option.key === targetKey);
  const limit = target?.limit ?? null;
  const zones = [...new Set([BROWSER_ZONE, "UTC", zone])];
  // Steps of a one-time plan that already ran stay as they are.
  const ranUntil = plan && plan.repeat === "once" && repeat === "once" && zone === plan.timezone && !startNow
    ? plan.steps.filter((step) => step.at && step.at <= Object.values(wallClock(new Date(), zone)).join("T")).length : 0;

  const failureText = (failure: ScheduleFailure) =>
    failure.code === "exceeds_budget_limit" && failure.limit ? limitText(failure.limit as MemberBudgetLimit) : t(budgetMessageKey(failure.code));

  const amountsValid = steps.every((step) => {
    const value = Number(step.amount);
    return step.restore || (step.amount.trim() !== "" && Number.isFinite(value) && value >= 0 && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001);
  });
  const definition = useMemo<ScheduleDefinition>(() => ({
    repeat, timezone: zone, until: repeat === "once" ? "" : until, start_now: startNow, note,
    steps: steps.map((step) => ({
      amount: step.restore ? null : Number(step.amount) || 0,
      ...(repeat === "once" ? { at: `${step.date}T${step.time}` } : { day: step.day, time: step.time }),
    })),
  }), [repeat, zone, until, startNow, note, steps]);
  const previewKey = JSON.stringify({ ...definition, note: "" });
  const previewPlan = api.preview;
  const planId = plan?.id ?? "";

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      previewPlan(JSON.parse(previewKey), planId, controller.signal)
        .then((result) => setPreview({ key: previewKey, at: Date.now(), result }))
        .catch(() => undefined);
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [previewPlan, previewKey, planId]);

  const change = (id: number, fields: Partial<StepDraft>) =>
    setSteps((current) => current.map((step) => step.id === id ? { ...step, ...fields } : step));

  const chooseRepeat = (next: ScheduleRepeat) => {
    if (next === repeat) return;
    setRepeat(next);
    // Days mean something else in every mode, so start from a sensible pair.
    if (next === "monthly") setSteps(([first]) => [draft({ day: -5, amount: first.amount }), draft({ day: 1, restore: true })]);
    if (next === "weekly") setSteps(([first]) => [draft({ day: 0, amount: first.amount }), draft({ day: 5, restore: true })]);
    if (next === "once") setSteps(([first]) => [draft({ ...wallClock(new Date(), zone), amount: first.amount }), draft({ ...wallClock(nextBillingMonth(), zone), restore: true })]);
    // GitHub counts usage per UTC month.
    if (next === "monthly") setZone("UTC");
    setStartNow(next === "once");
  };

  const addStep = () => setSteps((current) => {
    const last = current[current.length - 1];
    return [...current, draft({ date: last.date, time: last.time, day: last.day })];
  });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!amountsValid) {
      setError(t("orgOwner.orgBudgetInvalid"));
      return;
    }
    const highest = Math.max(...definition.steps.map((step) => step.amount ?? 0));
    if (limit && highest > limit.amount) {
      setError(limitText(limit));
      return;
    }
    setSaving(true);
    setError("");
    const failure = plan
      ? await api.update(plan.id, definition)
      : await api.create(definition, targetKey === OTHER_USER ? { login: otherLogin.trim() } : target?.login ? { login: target.login } : { budget_id: target?.budget_id });
    setSaving(false);
    if (failure) setError(failureText(failure));
    else onSaved();
  };

  const upcoming = preview?.key === previewKey && Array.isArray(preview.result) ? preview.result : null;
  const problem = preview?.key === previewKey && !Array.isArray(preview.result) ? preview.result : null;

  return (
    <div className="settings-modal-overlay">
      <div className="settings-modal cc-owner-budget-modal schedule-modal" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="schedule-dialog-title"
        onKeyDown={(event) => { if (event.key === "Escape" && !saving) { event.stopPropagation(); onClose(); } }}>
        <div className="settings-modal-header">
          <h2 id="schedule-dialog-title">{t(plan ? "schedule.editTitle" : "schedule.newTitle")}</h2>
          <button type="button" className="settings-close-btn" aria-label={t("budgetsDash.cancel")} disabled={saving} onClick={onClose}>&times;</button>
        </div>
        <form className="cc-owner-budget-form" onSubmit={save}>
          <div className="settings-modal-body">
            {plan || initialTarget ? (
              <dl className="cc-owner-budget-summary">
                <div><dt>{t("schedule.budget")}</dt><dd>{target?.label ?? plan?.target.login ?? plan?.target.name}</dd></div>
                <div><dt>{t("orgReq.currentBudget")}</dt><dd>{target ? target.amount === null ? t("ccOwner.noBudget") : money(target.amount) : t("ccOwner.unknown")}</dd></div>
              </dl>
            ) : (
              <div className="budget-req-row">
                <label className="budget-req-field">
                  <span>{t("schedule.budget")}</span>
                  <select className="cc-native-select" required value={targetKey} disabled={saving} onChange={(event) => setTargetKey(event.target.value)} autoFocus>
                    <option value="" disabled>{t("schedule.chooseBudget")}</option>
                    {allowOtherUser && <option value={OTHER_USER}>{t("schedule.otherUser")}</option>}
                    {targets.map((option) => <option key={option.key} value={option.key}>{option.label} · {option.amount === null ? t("ccOwner.noBudget") : money(option.amount)}</option>)}
                  </select>
                </label>
                {targetKey === OTHER_USER && <label className="budget-req-field">
                  <span>{t("schedule.login")}</span>
                  <input required value={otherLogin} disabled={saving} placeholder="octocat" onChange={(event) => setOtherLogin(event.target.value)} />
                </label>}
              </div>
            )}

            <div className="view-toggle schedule-repeat" role="group" aria-label={t("schedule.repeat")}>
              {REPEATS.map((option) => <button key={option} type="button" className={`btn btn-small btn-toggle ${repeat === option ? "btn-toggle-active" : ""}`} aria-pressed={repeat === option} disabled={saving} onClick={() => chooseRepeat(option)}>{t(`schedule.repeat.${option}`)}</button>)}
            </div>

            <ol className="schedule-steps">
              {steps.map((step, index) => {
                const ran = index < ranUntil;
                const now = repeat === "once" && index === 0 && startNow;
                return <li key={step.id}>
                  {repeat === "once" && index === 0 && !ran && <select className="cc-native-select" aria-label={t("schedule.when")} value={startNow ? "now" : "at"} disabled={saving} onChange={(event) => setStartNow(event.target.value === "now")}>
                    <option value="now">{t("schedule.now")}</option>
                    <option value="at">{t("schedule.atTime")}</option>
                  </select>}
                  {repeat === "once" && !now && <input type="date" required aria-label={t("schedule.when")} value={step.date} disabled={saving || ran} onChange={(event) => change(step.id, { date: event.target.value })} />}
                  {repeat === "monthly" && <select className="cc-native-select" aria-label={t("schedule.when")} value={step.day} disabled={saving} onChange={(event) => change(step.id, { day: Number(event.target.value) })}>
                    {MONTH_DAYS.map((day) => <option key={day} value={day}>{format.monthDay(day)}</option>)}
                  </select>}
                  {repeat === "weekly" && <select className="cc-native-select" aria-label={t("schedule.when")} value={step.day} disabled={saving} onChange={(event) => change(step.id, { day: Number(event.target.value) })}>
                    {format.weekdays.map((name, day) => <option key={name} value={day}>{name}</option>)}
                  </select>}
                  {!now && <input type="time" required aria-label={t("schedule.when")} value={step.time} disabled={saving || ran} onChange={(event) => change(step.id, { time: event.target.value })} />}
                  <span aria-hidden="true">→</span>
                  {index > 0 && <select className="cc-native-select" aria-label={t("schedule.action")} value={step.restore ? "restore" : "set"} disabled={saving || ran} onChange={(event) => change(step.id, { restore: event.target.value === "restore" })}>
                    <option value="restore">{t("schedule.restore")}</option>
                    <option value="set">{t("schedule.setTo")}</option>
                  </select>}
                  {!step.restore && <label className="schedule-amount">$<input type="number" min="0" max={limit?.amount} step="0.01" required aria-label={t("budgetReq.amount")} value={step.amount} disabled={saving || ran} autoFocus={index === 0 && !!initialTarget && !plan} onChange={(event) => change(step.id, { amount: event.target.value })} /></label>}
                  {ran ? <span className="cc-user-muted">{t("schedule.done")}</span>
                    : index > 0 && <button type="button" className="btn btn-small btn-ghost" aria-label={t("schedule.removeStep")} title={t("schedule.removeStep")} disabled={saving} onClick={() => setSteps((current) => current.filter((item) => item.id !== step.id))}>✕</button>}
                </li>;
              })}
            </ol>
            {steps.length < 12 && <button type="button" className="btn btn-small schedule-add" disabled={saving} onClick={addStep}>+ {t("schedule.addStep")}</button>}
            {limit && <p className="pat-form-hint">{limitText(limit)}</p>}

            {repeat !== "once" && <label className="cc-owner-hard-limit">
              <input type="checkbox" checked={startNow} disabled={saving} onChange={(event) => setStartNow(event.target.checked)} />
              <span>{t("schedule.startNow")}</span>
            </label>}
            <div className="budget-req-row">
              <label className="budget-req-field">
                <span>{t("schedule.timezone")}</span>
                <select className="cc-native-select" value={zone} disabled={saving} onChange={(event) => setZone(event.target.value)}>
                  {zones.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
              {repeat !== "once" && <label className="budget-req-field">
                <span>{t("schedule.until")}</span>
                <input type="date" value={until} disabled={saving} onChange={(event) => setUntil(event.target.value)} />
              </label>}
              <label className="budget-req-field">
                <span>{t("schedule.note")}</span>
                <input maxLength={200} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
              </label>
            </div>
            <p className="pat-form-hint">{t("schedule.cycleHint").replace("{time}", () => format.moment(nextBillingMonth().toISOString()))}</p>

            <div className="schedule-preview" aria-live="polite">
              <strong>{t("schedule.preview")}</strong>
              {problem ? <p className="cc-owner-budget-notice">{failureText(problem)}</p>
                : <ul>{(upcoming ?? []).map((item) => <li key={item.at}>
                  <span>{preview && Date.parse(item.at) <= preview.at ? t("schedule.now") : format.moment(item.at)}</span>
                  <span>{item.amount !== null && steps[item.step]?.amount.trim() === "" ? "—" : format.amount(item.amount)}</span>
                </li>)}</ul>}
            </div>
            {error && <p className="settings-error" role="alert">{error}</p>}
          </div>
          <div className="cc-owner-budget-footer">
            <button type="button" className="btn" disabled={saving} onClick={onClose}>{t("budgetsDash.cancel")}</button>
            <button type="submit" className="btn btn-primary" disabled={saving || !!problem}>{t(saving ? "budgetsDash.saving" : "schedule.save")}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
