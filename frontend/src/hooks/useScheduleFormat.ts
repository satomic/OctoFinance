import { useMemo } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useOwnerFormatters } from "./useOwnerFormatters";
import type { BudgetSchedule, ScheduleStep } from "../types";

/** Monday to Sunday in the interface language; index 0 is Monday. */
function weekdayNames(lang: string): string[] {
  const format = new Intl.DateTimeFormat(lang, { weekday: "long", timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, index) => format.format(new Date(Date.UTC(2024, 0, 1 + index))));
}

/** Texts for budget plans: when a step runs and what it does. */
export function useScheduleFormat() {
  const { t, lang } = useI18n();
  const { money } = useOwnerFormatters();
  const weekdays = useMemo(() => weekdayNames(lang), [lang]);

  const monthDay = (day: number) =>
    day > 0 ? t("schedule.dayOfMonth").replace("{day}", String(day))
      : day === -1 ? t("schedule.lastDay")
      : t("schedule.daysBeforeLast").replace("{count}", String(-1 - day));

  return {
    weekdays,
    monthDay,
    /** A moment in the reader's own time zone. */
    moment: (iso: string) => new Date(iso).toLocaleString(lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", ...(new Date(iso).getFullYear() !== new Date().getFullYear() && { year: "numeric" }) }),
    relative: (iso: string) => {
      const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
      const format = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
      return Math.abs(minutes) >= 1440 ? format.format(Math.round(minutes / 1440), "day")
        : Math.abs(minutes) >= 60 ? format.format(Math.round(minutes / 60), "hour") : format.format(minutes, "minute");
    },
    stepTime: (repeat: BudgetSchedule["repeat"], step: ScheduleStep) =>
      repeat === "once" ? (step.at ?? "").replace("T", " ")
        : `${repeat === "weekly" ? weekdays[step.day ?? 0] : monthDay(step.day ?? 1)} ${step.time}`,
    /** What a step sets, as "$200.00" or "original amount", with its value once the plan has recorded it. */
    amount: (value: number | null, original?: BudgetSchedule["original"]) =>
      value !== null ? money(value)
        : !original ? t("schedule.original")
        : original.amount === null ? t("ccOwner.noBudget")
        : `${money(original.amount)} (${t("schedule.original")})`,
  };
}
