import { useI18n } from "../contexts/I18nContext";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { useScheduleFormat } from "../hooks/useScheduleFormat";
import type { BudgetSchedule } from "../types";

/** Small tag beside an amount: when a plan changes it next, and to what. */
export function ScheduleTag({ plan }: { plan: BudgetSchedule | undefined }) {
  const { t } = useI18n();
  const format = useScheduleFormat();
  const { money } = useOwnerFormatters();
  const next = plan?.upcoming[0];
  if (!plan || !next) return null;
  const amount = next.amount ?? plan.original?.amount;
  return (
    <span className={`schedule-tag ${plan.retry ? "schedule-tag-failed" : ""}`} title={t("schedule.title")}>
      {plan.status === "paused" ? `⏸ ${t("schedule.status.paused")}` : `⏱ ${format.moment(next.at)} → ${amount == null ? format.amount(null, plan.original) : money(amount)}`}
    </span>
  );
}

/** Reminder in the dialogs that change a budget by hand. */
export function ScheduleNotice({ plan }: { plan: BudgetSchedule | undefined }) {
  const { t } = useI18n();
  const format = useScheduleFormat();
  const next = plan?.upcoming[0];
  if (!plan || !next || plan.status !== "active") return null;
  return (
    <p className="cc-owner-budget-notice" role="status">
      {t("schedule.manualHint").replace("{time}", () => format.moment(next.at)).replace("{amount}", () => format.amount(next.amount, plan.original))}
    </p>
  );
}
