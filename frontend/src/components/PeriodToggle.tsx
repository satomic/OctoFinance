import { useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { fullMonthOf, monthRange, recentMonths, type DateRange } from "../utils/period";

interface Props {
  value: "all" | "current_month";
  onChange: (v: "all" | "current_month") => void;
  /** Optional date window shown next to the switch, e.g. "2026-08-01 ~ 2026-08-31". */
  hint?: string;
  /** With `onRangeChange`, a third option lets the user pick a month or any dates. */
  range?: DateRange | null;
  onRangeChange?: (range: DateRange) => void;
}

/**
 * Switch between the full history and the running billing cycle.
 * Budgets reset monthly, so "current month" is what tells a user how much
 * allowance is actually left.
 */
export function PeriodToggle({ value, onChange, hint, range, onRangeChange }: Props) {
  const { t } = useI18n();
  const mode = range ? "custom" : value;
  return (
    <div className="period-toggle" data-help-anchor="toolbar/period">
      <div className="view-toggle">
        <button
          className={`btn btn-small btn-toggle ${mode === "all" ? "btn-toggle-active" : ""}`}
          onClick={() => onChange("all")}
          title={t("period.historicalHint")}
        >
          {t("period.historical")}
        </button>
        <button
          className={`btn btn-small btn-toggle ${mode === "current_month" ? "btn-toggle-active" : ""}`}
          onClick={() => onChange("current_month")}
          title={t("period.currentMonthHint")}
        >
          {t("period.currentMonth")}
        </button>
        {onRangeChange && <button
          className={`btn btn-small btn-toggle ${mode === "custom" ? "btn-toggle-active" : ""}`}
          onClick={() => { if (!range) onRangeChange(monthRange(recentMonths(2)[1])); }}
          title={t("period.customHint")}
        >
          {t("period.custom")}
        </button>}
      </div>
      {mode === "current_month" && hint && <span className="period-hint">{hint}</span>}
      {range && onRangeChange && <RangePicker key={`${range.from}:${range.to}`} range={range} onChange={onRangeChange} />}
    </div>
  );
}

function RangePicker({ range, onChange }: { range: DateRange; onChange: (range: DateRange) => void }) {
  const { t, lang } = useI18n();
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  const months = recentMonths(24);
  const month = fullMonthOf(range);
  const valid = from >= "2000-01-01" && from <= to && to <= "9999-12-31";
  const changed = from !== range.from || to !== range.to;
  const monthLabel = new Intl.DateTimeFormat(lang, { year: "numeric", month: "long" });

  return (
    <form className="period-range" onSubmit={(event) => { event.preventDefault(); if (valid) onChange({ from, to }); }}>
      <select className="cc-native-select" aria-label={t("period.month")} value={month} onChange={(event) => onChange(monthRange(event.target.value))}>
        {!months.includes(month) && <option value={month} disabled>{t("period.customDates")}</option>}
        {months.map((option) => <option key={option} value={option}>{monthLabel.format(new Date(`${option}-01T00:00:00`))}</option>)}
      </select>
      <input type="date" className="dashboard-date-input" aria-label={t("csvDash.dateFrom")} required value={from} onChange={(event) => setFrom(event.target.value)} />
      <span className="dashboard-date-sep">~</span>
      <input type="date" className="dashboard-date-input" aria-label={t("csvDash.dateTo")} required value={to} min={from} onChange={(event) => setTo(event.target.value)} />
      {changed && <button type="submit" className="btn btn-small btn-primary" disabled={!valid}>{t("period.apply")}</button>}
    </form>
  );
}
