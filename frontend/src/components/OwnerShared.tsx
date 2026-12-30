// Building blocks shared by the cost center owner and organization owner views.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useI18n } from "../contexts/I18nContext";
import { SortTh } from "./SortTh";
import { useSortableRows } from "../hooks/useSortableRows";
import { AiUsageMetricsPanel } from "./AiUsageMetricsPanel";
import { AI_USAGE_METRICS } from "../utils/aiUsageMetrics";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { useBudgetLimitText } from "../hooks/useBudgetLimitText";
import { ScheduleNotice, ScheduleTag } from "./ScheduleNotice";
import type { BudgetSchedule, MemberBudgetLimit, OwnerDashboardData, OwnerUserBudget } from "../types";

type ConsumptionMetric = "credits" | "aiCost" | "billed";

interface ConsumptionRow {
  label: string;
  credits: number;
  aiCost: number;
  billed?: number;
}

const BREAKDOWN_COLORS = ["#58a6ff", "#3fb950", "#39c5cf", "#d29922", "#f778ba", "#f85149"];

export function ConsumptionChart({ title, rows, metrics }: {
  title: string;
  rows: ConsumptionRow[];
  metrics: { key: ConsumptionMetric; label: string; currency?: boolean }[];
}) {
  const { t, lang } = useI18n();
  const [selectedMetric, setSelectedMetric] = useState<ConsumptionMetric>("credits");
  const [chartWidth, setChartWidth] = useState(0);
  const metric = metrics.find((option) => option.key === selectedMetric) ?? metrics[0];
  if (!metric) return null;

  const ranked = rows
    .map((row, index) => ({ ...row, value: row[metric.key] ?? 0, color: BREAKDOWN_COLORS[index % BREAKDOWN_COLORS.length] }))
    .filter((row) => Number.isFinite(row.value) && row.value !== 0)
    .sort((first, second) => second.value - first.value || first.label.localeCompare(second.label));
  const chartRows = ranked.slice(0, 10);
  const height = Math.max(180, chartRows.length * 32 + 36);
  const formatValue = (value: number) => metric.currency
    ? new Intl.NumberFormat(lang, { style: "currency", currency: "USD" }).format(value)
    : value.toLocaleString(lang, { maximumFractionDigits: 2 });

  return (
    <div className="cc-owner-breakdown" role="group" aria-label={title}>
      <div className="cc-owner-breakdown-controls">
        <div className="view-toggle" role="group" aria-label={title}>
          {metrics.map((option) => <button
            key={option.key}
            type="button"
            className={`btn btn-small btn-toggle ${metric.key === option.key ? "btn-toggle-active" : ""}`}
            aria-pressed={metric.key === option.key}
            onClick={() => setSelectedMetric(option.key)}
          >{option.label}</button>)}
        </div>
        {ranked.length > 10 && <span className="dash-badge dash-badge-muted">{t("ccOwner.chartTopTen")} · 10 / {ranked.length}</span>}
      </div>
      {chartRows.length ? <div className="cc-owner-ranking-chart" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 300, height }} onResize={(width) => setChartWidth(width)}>
          <BarChart data={chartRows} layout="vertical" margin={{ top: 8, right: 16, bottom: 0, left: 0 }} accessibilityLayer>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
            <XAxis
              type="number"
              domain={[(minimum: number) => Math.min(0, minimum), (maximum: number) => Math.max(0, maximum)]}
              tick={{ fontSize: 11, fill: "var(--text-muted)" }}
              tickFormatter={(value: number) => `${metric.currency ? "$" : ""}${value.toLocaleString(lang, { notation: "compact", maximumFractionDigits: 1 })}`}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              dataKey="label"
              type="category"
              width={128}
              interval={0}
              tick={{ fontSize: 11, fill: "var(--text-secondary)" }}
              tickFormatter={(value: string) => value.length > 19 ? `${value.slice(0, 17)}...` : value}
              axisLine={false}
              tickLine={false}
            />
            <ReferenceLine x={0} stroke="var(--border)" />
            <Tooltip
              cursor={{ fill: "var(--bg-tertiary)", opacity: 0.5 }}
              position={chartWidth > 0 && chartWidth < 400 ? { x: 0 } : undefined}
              wrapperStyle={{ maxWidth: "calc(100% - 16px)" }}
              contentStyle={{ background: "var(--bg-secondary)", borderColor: "var(--border)", borderRadius: 6, color: "var(--text-primary)", fontSize: 12, maxWidth: 240, whiteSpace: "normal", overflowWrap: "anywhere" }}
              itemStyle={{ color: "var(--text-primary)", whiteSpace: "normal" }}
              formatter={(value) => formatValue(Number(value))}
            />
            <Bar dataKey="value" name={metric.label} maxBarSize={18} radius={[0, 4, 4, 0]} isAnimationActive={false}>
              {chartRows.map((row) => <Cell key={row.label} fill={row.color} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div> : <div className="cc-owner-chart-empty">{t("ccOwner.chartEmpty")}</div>}
    </div>
  );
}

export function OwnerSection({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <details className="dash-section cc-owner-section" open>
      <summary className="dash-section-header">
        <span className="dash-section-chevron" aria-hidden="true">&#9660;</span>
        <h3 className="dash-section-title">{title}</h3>
        {extra && <span className="dash-section-extra">{extra}</span>}
      </summary>
      <div className="dash-section-body">{children}</div>
    </details>
  );
}


/** Billed usage KPIs, AI token metrics, model and member consumption for an owner's scope. */
export function OwnerUsageSections({ aiUsage, usage, memberCount, avatars, noUsageText }: {
  aiUsage: OwnerDashboardData["ai_usage"];
  usage: OwnerDashboardData["usage"];
  memberCount: number;
  avatars: Map<string, string | undefined>;
  noUsageText: string;
}) {
  const { t } = useI18n();
  const { money, number, metricValue } = useOwnerFormatters();
  const aiUsers = new Map((aiUsage.users ?? []).map((user) => [user.user.toLowerCase(), user]));
  const spendUsers = new Map((usage.users ?? []).map((user) => [user.user.toLowerCase(), user]));
  const userRows = [...new Set([...avatars.keys(), ...aiUsers.keys(), ...spendUsers.keys()])].map((login) => ({
    login,
    avatar: avatars.get(login),
    credits: aiUsers.get(login)?.requests ?? 0,
    aiCost: aiUsers.get(login)?.gross_amount ?? 0,
    billed: spendUsers.get(login)?.net_amount ?? 0,
    input: aiUsers.get(login)?.input,
    output: aiUsers.get(login)?.output,
    cache_read: aiUsers.get(login)?.cache_read,
    cache_write: aiUsers.get(login)?.cache_write,
  }));
  const sorter = useSortableRows(userRows);

  return (
    <>
      <OwnerSection title={t("ccOwner.billedUsage")} extra={
        (aiUsage.date_range || usage.date_range) && <span className="cc-user-muted">{aiUsage.date_range?.start || usage.date_range?.start} / {aiUsage.date_range?.end || usage.date_range?.end}</span>
      }>
        <div className="dashboard-kpi">
          <div className="stat-card"><div className="stat-value">{number(aiUsage.kpi?.total_requests)}</div><div className="stat-label">{t("ccOwner.credits")}</div></div>
          <div className="stat-card cost"><div className="stat-value cost">{money(aiUsage.kpi?.total_cost)}</div><div className="stat-label">{t("ccOwner.aiCost")}</div></div>
          <div className="stat-card cost"><div className="stat-value cost">{money(usage.kpi?.total_net)}</div><div className="stat-label">{t("ccOwner.billedCost")}</div></div>
          <div className="stat-card"><div className="stat-value">{memberCount}</div><div className="stat-label">{t("ccDash.colMembers")}</div></div>
        </div>
        {!aiUsage.has_data && !usage.has_data && <div className="dashboard-empty">{noUsageText}</div>}
        {!!aiUsage.daily_trend?.length && <div className="cc-owner-chart">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={aiUsage.daily_trend}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="day" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip contentStyle={{ background: "var(--bg-secondary)", borderColor: "var(--border)", color: "var(--text-primary)" }} />
              <Area dataKey="requests" name={t("ccOwner.credits")} stroke="var(--accent)" fill="var(--accent)" fillOpacity={0.15} />
            </AreaChart>
          </ResponsiveContainer>
        </div>}
      </OwnerSection>
      {aiUsage.has_data && <OwnerSection title={t("aiMetrics.title")}>
        <AiUsageMetricsPanel totals={aiUsage.kpi} daily={aiUsage.daily_trend} />
      </OwnerSection>}
      {!!aiUsage.model_breakdown?.length && <OwnerSection title={t("ccOwner.models")}>
        <ConsumptionChart
          title={t("ccOwner.models")}
          rows={aiUsage.model_breakdown.map((model) => ({ label: model.model, credits: model.requests, aiCost: model.amount }))}
          metrics={[{ key: "credits", label: t("ccOwner.credits") }, { key: "aiCost", label: t("ccOwner.aiCost"), currency: true }]}
        />
        <div className="cc-table-wrap"><table className="cc-table"><thead><tr><th className="cc-th">{t("ccOwner.model")}</th><th className="cc-th cc-th-num">{t("ccOwner.credits")}</th><th className="cc-th cc-th-num">{t("ccOwner.aiCost")}</th>
          {AI_USAGE_METRICS.map(({ key, label }) => <th key={key} className="cc-th cc-th-num">{t(label)}</th>)}
        </tr></thead>
          <tbody>{aiUsage.model_breakdown.map((model) => <tr key={model.model} className="cc-table-row"><td className="cc-td">{model.model}</td><td className="cc-td cc-td-num">{number(model.requests)}</td><td className="cc-td cc-td-num">{money(model.amount)}</td>
            {AI_USAGE_METRICS.map(({ key }) => <td key={key} className="cc-td cc-td-num">{metricValue(model[key])}</td>)}
          </tr>)}</tbody>
        </table></div>
      </OwnerSection>}
      <OwnerSection title={t("ccOwner.members")}>
        <ConsumptionChart
          title={t("ccOwner.members")}
          rows={userRows.map((user) => ({ ...user, label: user.login }))}
          metrics={[
            ...(aiUsage.has_data ? [{ key: "credits" as const, label: t("ccOwner.credits") }, { key: "aiCost" as const, label: t("ccOwner.aiCost"), currency: true }] : []),
            ...(usage.has_data ? [{ key: "billed" as const, label: t("ccOwner.billedCost"), currency: true }] : []),
          ]}
        />
        <div className="cc-table-wrap"><table className="cc-table"><thead><tr>
          <SortTh label={t("ccDash.colUser")} sortKey="login" sorter={sorter} className="cc-th" />
          <SortTh label={t("ccOwner.credits")} sortKey="credits" sorter={sorter} className="cc-th cc-th-num" />
          <SortTh label={t("ccOwner.aiCost")} sortKey="aiCost" sorter={sorter} className="cc-th cc-th-num" />
          <SortTh label={t("ccOwner.billedCost")} sortKey="billed" sorter={sorter} className="cc-th cc-th-num" />
          {AI_USAGE_METRICS.map(({ key, label }) => <SortTh key={key} label={t(label)} sortKey={key} sorter={sorter} className="cc-th cc-th-num" />)}
        </tr></thead><tbody>{sorter.rows.map((user) => <tr key={user.login} className="cc-table-row">
          <td className="cc-td"><div className="cc-member-info">{user.avatar && <img src={user.avatar} alt="" className="cc-member-avatar" />}<span>{user.login}</span></div></td>
          <td className="cc-td cc-td-num">{aiUsage.has_data ? number(user.credits) : t("ccOwner.unknown")}</td>
          <td className="cc-td cc-td-num">{aiUsage.has_data ? money(user.aiCost) : t("ccOwner.unknown")}</td>
          <td className="cc-td cc-td-num">{usage.has_data ? money(user.billed) : t("ccOwner.unknown")}</td>
          {AI_USAGE_METRICS.map(({ key }) => <td key={key} className="cc-td cc-td-num">{metricValue(user[key])}</td>)}
        </tr>)}</tbody></table></div>
      </OwnerSection>
    </>
  );
}

function LimitCell({ limit }: { limit: MemberBudgetLimit | null }) {
  const { money } = useOwnerFormatters();
  const limitText = useBudgetLimitText();
  if (!limit) return <>-</>;
  return <span title={limitText(limit)}>
    {money(limit.amount)}
    {!!limit.pool_amount && <span className="cc-user-muted cc-owner-limit-parts">{money(limit.org_budget ?? 0)} + {money(limit.pool_amount)}</span>}
  </span>;
}

/**
 * Member individual budgets table plus the confirm-and-save dialog.
 * `onSave` returns an error message, or null when GitHub accepted the budget.
 */
export function OwnerBudgetEditor({ entries, avatars, budgetStatus, readOnlyMessage, staleNotice, canEdit, loading, scopeLabel, confirmHint, onSave, onChanged, planOf, onSchedule, children }: {
  entries: OwnerUserBudget[];
  avatars: Map<string, string | undefined>;
  budgetStatus: "live" | "unavailable";
  readOnlyMessage: string | null;
  staleNotice: boolean;
  canEdit: boolean;
  loading: boolean;
  scopeLabel: string;
  confirmHint: string;
  onSave: (login: string, amount: number, hardLimit: boolean) => Promise<string | null>;
  onChanged: () => void;
  /** The scheduled change of a member's budget, where plans are supported. */
  planOf?: (login: string) => BudgetSchedule | undefined;
  onSchedule?: (login: string) => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  const limitText = useBudgetLimitText();
  const [editingUser, setEditingUser] = useState<string | null>(null);
  const [budgetAmount, setBudgetAmount] = useState("");
  const [hardLimit, setHardLimit] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);
  const budgetTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (editingUser === null) return;
    return () => { budgetTriggerRef.current?.focus(); };
  }, [editingUser]);

  const editingEntry = entries.find((entry) => entry.login === editingUser);
  const limit = editingEntry?.limit ?? null;
  const showLimits = entries.some((entry) => entry.limit);
  const canSaveBudget = canEdit && editingEntry?.can_edit === true && !loading;

  const saveBudget = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingUser || !canSaveBudget || saving) return;
    const amount = Number(budgetAmount);
    if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) {
      setSaveError(t("budgetReq.invalidAmount"));
      return;
    }
    if (limit && amount > limit.amount) {
      setSaveError(limitText(limit));
      return;
    }
    setSaving(true);
    setSaveError("");
    setSaved(false);
    try {
      const failure = await onSave(editingUser, amount, hardLimit);
      if (failure) {
        setSaveError(failure);
      } else {
        setEditingUser(null);
        setSaved(true);
      }
    } catch {
      setSaveError(t("ccOwner.budgetWriteFailed"));
    } finally {
      setSaving(false);
      onChanged();
    }
  };

  return (
    <>
      <OwnerSection title={t("ccOwner.individualBudgets")}>
        <p className="cc-owner-setting-description">{t("budgetReq.budgetCycleHint")}</p>
        {children}
        {readOnlyMessage && <p className="cc-owner-budget-notice" role="status">{readOnlyMessage}</p>}
        {staleNotice && <p className="cc-owner-budget-notice" role="status">{t("ccOwner.budgetsUnavailable")}</p>}
        {saved && <p className="budget-req-success" role="status">{t("ccOwner.budgetSaved")}</p>}
        <div className="cc-table-wrap"><table className="cc-table cc-owner-budget-table">
          <thead><tr>
            <th className="cc-th">{t("ccDash.colUser")}</th>
            <th className="cc-th cc-th-num">{t("budgetsDash.colAmount")} (USD)</th>
            <th className="cc-th cc-th-num">{t("budgetsDash.colConsumed")} (USD)</th>
            <th className="cc-th cc-th-num">{t("budgetsDash.colRemaining")} (USD)</th>
            {showLimits && <th className="cc-th cc-th-num">{t("budgetLimit.column")} (USD)</th>}
            <th className="cc-th">{t("budgetsDash.colHardLimit")}</th>
            <th className="cc-th">{t("ccOwner.editBudget")}</th>
          </tr></thead>
          <tbody>{entries.map((entry) => <tr key={entry.login} className="cc-table-row">
            <td className="cc-td"><div className="cc-member-info">{avatars.get(entry.login.toLowerCase()) && <img className="cc-member-avatar" src={avatars.get(entry.login.toLowerCase())} alt="" />}<strong>{entry.login}</strong></div></td>
            <td className="cc-td cc-td-num">{entry.budgets.length ? entry.budgets.map((budget) => <div key={budget.id}>{money(budget.amount)}</div>) : t(budgetStatus === "live" ? "ccOwner.noBudget" : "ccOwner.unknown")}
              <ScheduleTag plan={planOf?.(entry.login)} /></td>
            <td className="cc-td cc-td-num">{entry.budgets.length ? entry.budgets.map((budget) => <div key={budget.id}>{money(budget.consumed_amount)}</div>) : t("ccOwner.unknown")}</td>
            <td className="cc-td cc-td-num">{entry.budgets.length ? entry.budgets.map((budget) => <div key={budget.id}>{money(budget.remaining_amount)}</div>) : t("ccOwner.unknown")}</td>
            {showLimits && <td className="cc-td cc-td-num"><LimitCell limit={entry.limit} /></td>}
            <td className="cc-td">{entry.budgets.map((budget) => <div key={budget.id}><span className={`dash-badge ${budget.prevent_further_usage ? "dash-badge-success" : "dash-badge-muted"}`}>{t(budget.prevent_further_usage ? "budgetsDash.hardLimit" : "budgetsDash.softLimit")}</span></div>)}</td>
            <td className="cc-td"><button className="btn btn-small" disabled={!canEdit || !entry.can_edit || loading || saving} onClick={(event) => {
              budgetTriggerRef.current = event.currentTarget;
              setEditingUser(entry.login);
              setBudgetAmount(entry.budgets[0]?.amount.toString() ?? "");
              setHardLimit(entry.budgets[0]?.prevent_further_usage ?? true);
              setSaveError("");
              setSaved(false);
            }}>{t(entry.budgets.length ? "ccOwner.editBudget" : "ccOwner.setBudget")}</button>
            {onSchedule && <button type="button" className="btn btn-small schedule-row-btn" disabled={!canEdit || !entry.can_edit || loading || saving || planOf?.(entry.login)?.can_edit === false} aria-label={`${t("schedule.action.schedule")}: ${entry.login}`} title={t("schedule.action.schedule")} onClick={() => onSchedule(entry.login)}>⏱</button>}
            {entry.budgets.length > 1 && <p className="cc-user-muted">{t("ccOwner.budgetAmbiguous")}</p>}</td>
          </tr>)}</tbody>
        </table></div>
      </OwnerSection>
      {editingUser !== null && <div className="settings-modal-overlay" onClick={(event) => { if (event.target === event.currentTarget && !saving) setEditingUser(null); }}>
        <div className="settings-modal cc-owner-budget-modal" role="dialog" aria-modal="true" aria-labelledby="cc-owner-confirm-title" aria-describedby="cc-owner-budget-hint" onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            if (!saving) setEditingUser(null);
          }
          if (event.key === "Tab") {
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]'));
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }}>
          <div className="settings-modal-header">
            <h2 id="cc-owner-confirm-title">{t("ccOwner.budgetConfirmTitle")}</h2>
            <button type="button" className="settings-close-btn" aria-label={t("ccUnassigned.cancel")} disabled={saving} onClick={() => setEditingUser(null)}>&times;</button>
          </div>
          <form className="cc-owner-budget-form" onSubmit={saveBudget}>
            <div className="settings-modal-body">
              <div className="cc-owner-budget-identity">
                {avatars.get(editingUser.toLowerCase())
                  ? <img className="cc-owner-budget-avatar" src={avatars.get(editingUser.toLowerCase())} alt="" />
                  : <span className="cc-owner-budget-avatar" aria-hidden="true">{editingUser.slice(0, 2).toUpperCase()}</span>}
                <div><strong>{editingUser}</strong><span>{scopeLabel}</span></div>
              </div>
              <dl className="cc-owner-budget-summary">
                <div><dt>{t("budgetsDash.colAmount")}</dt><dd>{editingEntry?.budgets.length ? money(editingEntry.budgets[0].amount) : t("ccOwner.noBudget")}</dd></div>
                <div><dt>{t("budgetsDash.colConsumed")}</dt><dd>{money(editingEntry?.budgets[0]?.consumed_amount)}</dd></div>
              </dl>
              <label className="budget-req-field">
                <span>{t("budgetReq.amount")} (USD / {t("budgetReq.perMonth")})</span>
                <input type="number" min="0.01" max={limit?.amount} step="0.01" required value={budgetAmount} disabled={saving || !canSaveBudget} onChange={(event) => setBudgetAmount(event.target.value)} autoFocus />
              </label>
              {limit && <p className="pat-form-hint">{limitText(limit)}</p>}
              <label className="cc-owner-hard-limit">
                <input type="checkbox" checked={hardLimit} disabled={saving || !canSaveBudget} onChange={(event) => setHardLimit(event.target.checked)} />
                <span>{t("budgetReq.hardLimit")}</span>
              </label>
              <p className="pat-form-hint" id="cc-owner-budget-hint">{confirmHint}</p>
              <ScheduleNotice plan={planOf?.(editingUser)} />
              {readOnlyMessage && <p className="cc-owner-budget-notice" role="status">{readOnlyMessage}</p>}
              {saveError && <p className="settings-error" role="alert">{saveError}</p>}
            </div>
            <div className="cc-owner-budget-footer">
              <button type="button" className="btn" disabled={saving} onClick={() => setEditingUser(null)}>{t("ccUnassigned.cancel")}</button>
              <button type="submit" className="btn btn-primary" disabled={saving || !canSaveBudget}>{saving ? t("loading") : t("ccOwner.confirmSave")}</button>
            </div>
          </form>
        </div>
      </div>}
    </>
  );
}
