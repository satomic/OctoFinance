import { useI18n } from "../contexts/I18nContext";
import type { PeriodQuery } from "../utils/period";

export function usePeriodLabel(period: PeriodQuery): string {
  const { t } = useI18n();
  if ("date_from" in period) return `${period.date_from} ~ ${period.date_to}`;
  return t(period.period === "current_month" ? "period.currentMonth" : "period.historical");
}
