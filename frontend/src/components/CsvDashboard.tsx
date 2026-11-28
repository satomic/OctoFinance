import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend, AreaChart, Area,
} from "recharts";
import { useI18n } from "../contexts/I18nContext";
import { useUIState } from "../contexts/UIStateContext";
import { useCsvDashboard } from "../hooks/useData";
import { currentMonthRange, resolveRange } from "../utils/period";
import { UserFilterSelect } from "./UserFilterSelect";
import { SortTh } from "./SortTh";
import { useSortableRows } from "../hooks/useSortableRows";
import { AiUsageMetricsPanel } from "./AiUsageMetricsPanel";
import { AI_USAGE_METRICS, formatAiMetric } from "../utils/aiUsageMetrics";
import type { AiUsageSection, UsageReportSection } from "../types";

const COLORS = ["#58a6ff", "#3fb950", "#d29922", "#f85149", "#bc8cff", "#f778ba", "#79c0ff", "#56d364"];
const TOOLTIP_STYLE = { background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 };

/* GitHub bills routed models as "Auto: <model name>" or "Fusion (<tier>): <model name>" */
const ROUTED_PREFIX = /^(auto|fusion\s*\(([^)]*)\))\s*:\s*/i;
/** "Auto", "Fusion High", ... for a routed model; null for a specifically requested one. */
const routeTag = (model: string): string | null => {
  const m = model.trim().match(ROUTED_PREFIX);
  if (!m) return null;
  return m[2] === undefined ? "Auto" : `Fusion ${m[2].trim()}`;
};
const isAutoModel = (model: string) => routeTag(model) !== null;
const shortModel = (model: string) => model.trim().replace(ROUTED_PREFIX, "") || model;
const fmtCredits = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });

function autoSharePct(models: { model: string; requests: number }[]): number {
  const total = models.reduce((s, m) => s + m.requests, 0);
  if (total <= 0) return 0;
  const auto = models.reduce((s, m) => (isAutoModel(m.model) ? s + m.requests : s), 0);
  return (auto / total) * 100;
}

interface Props {
  refreshKey: number;
  tab: "ai" | "usage";
}

/* ---------- Multi-select Dropdown ---------- */
function MultiSelect({
  label, options, selected, onChange,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (v: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    if (open) document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const isAll = selected.length === 0;
  const triggerLabel = isAll ? label : selected.length === 1 ? selected[0] : `${selected.length} / ${options.length}`;

  const toggle = (v: string) => {
    onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  };

  return (
    <div className="org-dropdown" ref={ref} style={{ minWidth: 140 }}>
      <button className="org-dropdown-trigger" onClick={() => setOpen((o) => !o)}>
        <span>{triggerLabel}</span>
        <span className="org-dropdown-arrow">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="org-dropdown-menu">
          <label className={`org-dropdown-item ${isAll ? "org-dropdown-item-active" : ""}`}>
            <input type="checkbox" checked={isAll} onChange={() => onChange([])} />
            <span>{label}</span>
          </label>
          <div className="org-dropdown-divider" />
          {options.map((opt) => (
            <label key={opt} className={`org-dropdown-item ${selected.includes(opt) ? "org-dropdown-item-active" : ""}`}>
              <input type="checkbox" checked={selected.includes(opt)} onChange={() => toggle(opt)} />
              <span>{opt}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- Collapsible Section ---------- */
function Section({ sectionKey, title, defaultOpen = true, children }: {
  sectionKey: string; title: string; defaultOpen?: boolean; children: React.ReactNode;
}) {
  const { dashboardSections, patch } = useUIState();
  const open = dashboardSections[`csv_${sectionKey}`] ?? defaultOpen;
  const toggle = useCallback(() => {
    patch({ dashboardSections: { ...dashboardSections, [`csv_${sectionKey}`]: !open } });
  }, [patch, dashboardSections, sectionKey, open]);
  return (
    <div className="dash-section">
      <div className="dash-section-header" onClick={toggle}>
        <span className="dash-section-chevron">{open ? "▼" : "▶"}</span>
        <h3 className="dash-section-title">{title}</h3>
      </div>
      {open && <div className="dash-section-body">{children}</div>}
    </div>
  );
}

/* ---------- AI Usage content ---------- */
function AiUsageContent({ data }: { data: AiUsageSection }) {
  const { t, lang } = useI18n();
  const metricValue = (value: number | null | undefined) => formatAiMetric(value, t("aiMetrics.notReported"), lang);
  const modelTotal = useMemo(
    () => data.model_breakdown.reduce((s, m) => s + m.requests, 0),
    [data.model_breakdown],
  );
  const modelSorter = useSortableRows(data.model_breakdown, { share: (m) => m.requests });
  const userSorter = useSortableRows(data.users, { auto_share: (u) => autoSharePct(u.models) });

  if (!data.has_data) {
    return <div className="dashboard-empty">{t("csvDash.noDataType")}</div>;
  }

  return (
    <>
      <div className="dashboard-kpi">
        <div className="stat-card">
          <div className="stat-value">{data.kpi.total_requests.toLocaleString()}</div>
          <div className="stat-label">{t("csvDash.totalRequests")}</div>
        </div>
        <div className="stat-card cost">
          <div className="stat-value cost">${data.kpi.total_cost.toFixed(2)}</div>
          <div className="stat-label">{t("csvDash.totalCost")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{data.kpi.unique_users}</div>
          <div className="stat-label">{t("csvDash.uniqueUsers")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{data.kpi.unique_orgs}</div>
          <div className="stat-label">{t("csvDash.uniqueOrgs")}</div>
        </div>
      </div>

      <Section sectionKey="aiMetrics" title={t("aiMetrics.title")}>
        <AiUsageMetricsPanel totals={data.kpi} daily={data.daily_trend} />
      </Section>

      <Section sectionKey="aiTrend" title={t("csvDash.dailyTrend")}>
        <div className="dashboard-charts">
          <div className="chart-card chart-card-wide">
            {data.daily_trend.length > 0 ? (
              <ResponsiveContainer width="100%" height={240}>
                <AreaChart data={data.daily_trend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: "var(--text-muted)" }} tickFormatter={(v) => v.slice(5)} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Area type="monotone" dataKey="requests" name="AI Credits" stroke="#bc8cff" fill="#bc8cff" fillOpacity={0.15} />
                  <Area type="monotone" dataKey="active_users" name="Active Users" stroke="#3fb950" fill="#3fb950" fillOpacity={0.15} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </AreaChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
        </div>
      </Section>

      <Section sectionKey="aiBreakdowns" title={t("csvDash.modelBreakdown")}>
        <div className="dashboard-charts">
          <div className="chart-card">
            <h4>{t("csvDash.modelBreakdown")}</h4>
            {data.model_breakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height={240}>
                <PieChart>
                  <Pie data={data.model_breakdown} dataKey="requests" nameKey="model"
                    cx="50%" cy="50%" outerRadius={80}
                    label={({ name, percent }: { name?: string; percent?: number }) =>
                      `${shortModel(name || "")} ${((percent || 0) * 100).toFixed(0)}%`}
                    labelLine={false}>
                    {data.model_breakdown.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                  </Pie>
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                </PieChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
          <div className="chart-card">
            <h4>{t("csvDash.orgBreakdown")}</h4>
            {data.org_breakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height={Math.max(200, data.org_breakdown.length * 36)}>
                <BarChart data={data.org_breakdown} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <YAxis dataKey="org" type="category" width={120} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="requests" name="AI Credits" fill="#58a6ff" radius={[0, 4, 4, 0]} />
                  <Bar dataKey="user_count" name="Users" fill="#3fb950" radius={[0, 4, 4, 0]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
          <div className="chart-card">
            <h4>{t("dashboard.costCenterBreakdown")}</h4>
            {data.cost_center_breakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height={Math.max(200, data.cost_center_breakdown.length * 36)}>
                <BarChart data={data.cost_center_breakdown} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <YAxis dataKey="cost_center" type="category" width={140} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: any, name?: string) => name === "amount" ? `$${Number(v).toFixed(2)}` : v} />
                  <Bar dataKey="requests" name="AI Credits" fill="#bc8cff" radius={[0, 4, 4, 0]} />
                  <Bar dataKey="user_count" name="Users" fill="#58a6ff" radius={[0, 4, 4, 0]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
          <div className="chart-card chart-card-wide">
            <h4>{t("csvDash.modelShareTable")}</h4>
            {data.model_breakdown.length > 0 ? (
              <div className="dashboard-table-wrap">
                <table className="dashboard-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <SortTh label={t("csvDash.model")} sortKey="model" sorter={modelSorter} />
                      <SortTh label={t("csvDash.requests")} sortKey="requests" sorter={modelSorter} />
                      <SortTh label={t("csvDash.share")} sortKey="share" sorter={modelSorter} />
                      <SortTh label={t("csvDash.cost")} sortKey="amount" sorter={modelSorter} />
                      <SortTh label={t("csvDash.uniqueUsers")} sortKey="user_count" sorter={modelSorter} />
                      {AI_USAGE_METRICS.map(({ key, label }) => <SortTh key={key} label={t(label)} sortKey={key} sorter={modelSorter} />)}
                    </tr>
                  </thead>
                  <tbody>
                    {modelSorter.rows.map((m, i) => {
                      const pct = modelTotal > 0 ? (m.requests / modelTotal) * 100 : 0;
                      return (
                        <tr key={m.model}>
                          <td className="rank">{i + 1}</td>
                          <td className="user-name">
                            <span className="dash-dot" style={{ background: COLORS[i % COLORS.length] }} />
                            {shortModel(m.model)}
                            {isAutoModel(m.model) && (
                              <span className="dash-badge dash-badge-muted">
                                {routeTag(m.model) === "Auto" ? t("csvDash.autoTag") : routeTag(m.model)}
                              </span>
                            )}
                          </td>
                          <td>{fmtCredits(m.requests)}</td>
                          <td>
                            <div className="quota-bar-wrap">
                              <div className="quota-bar">
                                <div className="quota-bar-fill" style={{ width: `${Math.min(pct, 100)}%`, background: COLORS[i % COLORS.length] }} />
                              </div>
                              <span className="quota-bar-label">{pct.toFixed(1)}%</span>
                            </div>
                          </td>
                          <td>${m.amount.toFixed(2)}</td>
                          <td>{m.user_count}</td>
                          {AI_USAGE_METRICS.map(({ key }) => <td key={key}>{metricValue(m[key])}</td>)}
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td />
                      <td className="user-name">{t("csvDash.total")}</td>
                      <td>{fmtCredits(modelTotal)}</td>
                      <td>100%</td>
                      <td>${data.model_breakdown.reduce((s, m) => s + m.amount, 0).toFixed(2)}</td>
                      <td />
                      {AI_USAGE_METRICS.map(({ key }) => <td key={key}>{metricValue(data.kpi[key])}</td>)}
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
        </div>
      </Section>

      <Section sectionKey="aiUsers" title={t("csvDash.userTable")}>
        <div className="dashboard-charts">
          <div className="chart-card chart-card-wide">
            {data.users.length > 0 ? (
              <div className="dashboard-table-wrap">
                <table className="dashboard-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <SortTh label={t("csvDash.user")} sortKey="user" sorter={userSorter} />
                      <SortTh label={t("csvDash.org")} sortKey="org" sorter={userSorter} />
                      <SortTh label={t("csvDash.costCenter")} sortKey="cost_center" sorter={userSorter} />
                      <SortTh label={t("csvDash.requests")} sortKey="requests" sorter={userSorter} />
                      <SortTh label={t("csvDash.grossAmount")} sortKey="gross_amount" sorter={userSorter} />
                      <SortTh label={t("csvDash.quota")} sortKey="quota" sorter={userSorter} />
                      <SortTh label={t("csvDash.quotaUsage")} sortKey="usage_pct" sorter={userSorter} />
                      <SortTh label={t("csvDash.autoShare")} sortKey="auto_share" sorter={userSorter} />
                      <SortTh label={t("csvDash.daysActive")} sortKey="days_active" sorter={userSorter} />
                      {AI_USAGE_METRICS.map(({ key, label }) => <SortTh key={key} label={t(label)} sortKey={key} sorter={userSorter} />)}
                      <th>{t("csvDash.models")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {userSorter.rows.map((u, i) => {
                      const autoPct = autoSharePct(u.models);
                      return (
                      <tr key={u.user}>
                        <td className="rank">{i + 1}</td>
                        <td className="user-name">{u.user}</td>
                        <td>{u.org}</td>
                        <td>{u.cost_center || "—"}</td>
                        <td>{u.requests.toLocaleString()}</td>
                        <td>${u.gross_amount.toFixed(2)}</td>
                        <td>{u.quota.toLocaleString()}</td>
                        <td>
                          <div className="quota-bar-wrap">
                            <div className="quota-bar">
                              <div
                                className={`quota-bar-fill ${u.usage_pct > 80 ? "danger" : u.usage_pct > 50 ? "warning" : "success"}`}
                                style={{ width: `${Math.min(u.usage_pct, 100)}%` }}
                              />
                            </div>
                            <span className="quota-bar-label">{u.usage_pct}%</span>
                          </div>
                        </td>
                        <td>
                          <div className="quota-bar-wrap">
                            <div className="quota-bar">
                              <div className="quota-bar-fill" style={{ width: `${Math.min(autoPct, 100)}%`, background: "#bc8cff" }} />
                            </div>
                            <span className="quota-bar-label">{autoPct.toFixed(1)}%</span>
                          </div>
                        </td>
                        <td>{u.days_active}</td>
                        {AI_USAGE_METRICS.map(({ key }) => <td key={key}>{metricValue(u[key])}</td>)}
                        <td className="model-tags">
                          {u.models.slice(0, 3).map((m) => (
                            <span key={m.model} className="dash-badge dash-badge-muted">
                              {routeTag(m.model) ? `${routeTag(m.model)} · ` : ""}{shortModel(m.model)}: {fmtCredits(m.requests)}
                            </span>
                          ))}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
        </div>
      </Section>
    </>
  );
}

/* ---------- Usage Report content ---------- */
function UsageContent({ data }: { data: UsageReportSection }) {
  const { t } = useI18n();
  const userSorter = useSortableRows(data.users);

  if (!data.has_data) {
    return <div className="dashboard-empty">{t("csvDash.noDataType")}</div>;
  }

  return (
    <>
      <div className="dashboard-kpi">
        <div className="stat-card cost">
          <div className="stat-value cost">${data.kpi.total_gross.toFixed(2)}</div>
          <div className="stat-label">{t("csvDash.totalGross")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">${data.kpi.total_net.toFixed(2)}</div>
          <div className="stat-label">{t("csvDash.totalNet")}</div>
        </div>
        <div className="stat-card warning">
          <div className="stat-value warning">${data.kpi.total_discount.toFixed(2)}</div>
          <div className="stat-label">{t("csvDash.totalDiscount")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{data.kpi.unique_users}</div>
          <div className="stat-label">{t("csvDash.uniqueUsers")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{data.kpi.unique_orgs}</div>
          <div className="stat-label">{t("csvDash.uniqueOrgs")}</div>
        </div>
      </div>

      <Section sectionKey="usageTrend" title={t("csvDash.dailyTrend")}>
        <div className="dashboard-charts">
          <div className="chart-card chart-card-wide">
            {data.daily_trend.length > 0 ? (
              <ResponsiveContainer width="100%" height={240}>
                <AreaChart data={data.daily_trend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: "var(--text-muted)" }} tickFormatter={(v) => v.slice(5)} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: any) => `$${Number(v).toFixed(4)}`} />
                  <Area type="monotone" dataKey="gross_amount" name="Gross" stroke="#58a6ff" fill="#58a6ff" fillOpacity={0.15} />
                  <Area type="monotone" dataKey="net_amount" name="Net" stroke="#3fb950" fill="#3fb950" fillOpacity={0.15} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </AreaChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
        </div>
      </Section>

      <Section sectionKey="usageBreakdowns" title={`${t("csvDash.productBreakdown")} & ${t("csvDash.skuBreakdown")}`}>
        <div className="dashboard-charts">
          <div className="chart-card">
            <h4>{t("csvDash.productBreakdown")}</h4>
            {data.product_breakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height={Math.max(120, data.product_breakdown.length * 40)}>
                <BarChart data={data.product_breakdown} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <YAxis dataKey="product" type="category" width={80} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: any, name?: string) => name?.includes("amount") ? `$${Number(v).toFixed(4)}` : v} />
                  <Bar dataKey="gross_amount" name="Gross" fill="#58a6ff" radius={[0, 4, 4, 0]} />
                  <Bar dataKey="net_amount" name="Net" fill="#3fb950" radius={[0, 4, 4, 0]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
          <div className="chart-card">
            <h4>{t("csvDash.skuBreakdown")}</h4>
            {data.sku_breakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height={Math.max(160, data.sku_breakdown.length * 40)}>
                <BarChart data={data.sku_breakdown} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <YAxis dataKey="sku" type="category" width={180} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: any, name?: string) => name?.includes("amount") ? `$${Number(v).toFixed(4)}` : v} />
                  <Bar dataKey="gross_amount" name="Gross" fill="#d29922" radius={[0, 4, 4, 0]} />
                  <Bar dataKey="net_amount" name="Net" fill="#bc8cff" radius={[0, 4, 4, 0]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
          <div className="chart-card">
            <h4>{t("csvDash.orgBreakdown")}</h4>
            {data.org_breakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height={Math.max(160, data.org_breakdown.length * 36)}>
                <BarChart data={data.org_breakdown} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <YAxis dataKey="org" type="category" width={120} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: any, name?: string) => name?.includes("amount") ? `$${Number(v).toFixed(4)}` : v} />
                  <Bar dataKey="gross_amount" name="Gross" fill="#58a6ff" radius={[0, 4, 4, 0]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
          <div className="chart-card">
            <h4>{t("dashboard.costCenterBreakdown")}</h4>
            {data.cost_center_breakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height={Math.max(160, data.cost_center_breakdown.length * 36)}>
                <BarChart data={data.cost_center_breakdown} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <YAxis dataKey="cost_center" type="category" width={140} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: any, name?: string) => name?.includes("amount") ? `$${Number(v).toFixed(4)}` : v} />
                  <Bar dataKey="gross_amount" name="Gross" fill="#bc8cff" radius={[0, 4, 4, 0]} />
                  <Bar dataKey="net_amount" name="Net" fill="#f778ba" radius={[0, 4, 4, 0]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
        </div>
      </Section>

      <Section sectionKey="usageUsers" title={t("csvDash.userTable")}>
        <div className="dashboard-charts">
          <div className="chart-card chart-card-wide">
            {data.users.length > 0 ? (
              <div className="dashboard-table-wrap">
                <table className="dashboard-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <SortTh label={t("csvDash.user")} sortKey="user" sorter={userSorter} />
                      <SortTh label={t("csvDash.org")} sortKey="org" sorter={userSorter} />
                      <SortTh label={t("csvDash.costCenter")} sortKey="cost_center" sorter={userSorter} />
                      <SortTh label={t("csvDash.grossAmount")} sortKey="gross_amount" sorter={userSorter} />
                      <SortTh label={t("csvDash.netAmount")} sortKey="net_amount" sorter={userSorter} />
                      <SortTh label={t("csvDash.quantity")} sortKey="quantity" sorter={userSorter} />
                      <SortTh label={t("csvDash.daysActive")} sortKey="days_active" sorter={userSorter} />
                      <th>{t("csvDash.skus")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {userSorter.rows.map((u, i) => (
                      <tr key={u.user}>
                        <td className="rank">{i + 1}</td>
                        <td className="user-name">{u.user}</td>
                        <td>{u.org}</td>
                        <td>{u.cost_center || "—"}</td>
                        <td>${u.gross_amount.toFixed(4)}</td>
                        <td>${u.net_amount.toFixed(4)}</td>
                        <td>{u.quantity.toFixed(4)}</td>
                        <td>{u.days_active}</td>
                        <td className="model-tags">
                          {u.skus.slice(0, 3).map((s) => (
                            <span key={s.sku} className="dash-badge dash-badge-muted">
                              {s.sku}: ${s.amount.toFixed(2)}
                            </span>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <div className="chart-empty">{t("csvDash.noData")}</div>}
          </div>
        </div>
      </Section>
    </>
  );
}

/* ---------- Main CSV Dashboard ---------- */
export function CsvDashboard({ refreshKey, tab }: Props) {
  const { t } = useI18n();
  const ui = useUIState();

  const orgs = ui.csvDashOrgs;
  const setOrgs = useCallback((v: string[]) => ui.patch({ csvDashOrgs: v }), [ui.patch]);
  const costCenters = ui.csvDashCostCenters;
  const setCostCenters = useCallback((v: string[]) => ui.patch({ csvDashCostCenters: v }), [ui.patch]);
  const products = ui.csvDashProducts;
  const setProducts = useCallback((v: string[]) => ui.patch({ csvDashProducts: v }), [ui.patch]);
  const skus = ui.csvDashSkus;
  const setSkus = useCallback((v: string[]) => ui.patch({ csvDashSkus: v }), [ui.patch]);
  const dateFrom = ui.csvDashDateFrom;
  // Current Month pins the range, so picking a date has to leave that mode or the
  // choice would be silently discarded. The untouched bound keeps the month value
  // that was on screen.
  const setDateFrom = useCallback((v: string) => {
    if (ui.periodMode === "current_month") {
      ui.patch({ periodMode: "all", csvDashDateFrom: v, csvDashDateTo: currentMonthRange().end });
    } else {
      ui.patch({ csvDashDateFrom: v });
    }
  }, [ui.patch, ui.periodMode]);
  const dateTo = ui.csvDashDateTo;
  const setDateTo = useCallback((v: string) => {
    if (ui.periodMode === "current_month") {
      ui.patch({ periodMode: "all", csvDashDateTo: v, csvDashDateFrom: currentMonthRange().start });
    } else {
      ui.patch({ csvDashDateTo: v });
    }
  }, [ui.patch, ui.periodMode]);
  const enterpriseTeam = ui.csvDashEnterpriseTeam;
  const selectedUser = ui.csvDashUser;

  const range = resolveRange(ui.periodMode, dateFrom, dateTo);
  const params = useMemo(() => ({
    orgs, costCenters, products, skus, dateFrom: range.from, dateTo: range.to, enterpriseTeam, user: selectedUser, refreshKey,
  }), [orgs.join(","), costCenters.join(","), products.join(","), skus.join(","), range.from, range.to, enterpriseTeam, selectedUser, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data, loading } = useCsvDashboard(params);

  const hasAnyData = data && (data.ai_usage?.has_data || data.usage_report?.has_data);

  const activeDateRange = useMemo(() => {
    if (!data) return null;
    const section = tab === "ai" ? data.ai_usage : data.usage_report;
    return section?.has_data ? section.date_range : null;
  }, [data, tab]);

  return (
    <div className="dashboard" key={`${refreshKey}-${tab}`}>
      {/* Left-aligned filters */}
      <div className="dashboard-filters">
        <div className="dashboard-filter-group">
          <label>{t("csvDash.filters")}:</label>
          {data && (
            <>
              <MultiSelect
                label={t("dashboard.allOrgs")}
                options={data.filters.orgs}
                selected={orgs}
                onChange={setOrgs}
              />
              <div className="org-dropdown" style={{ width: 140 }}>
                <select
                  className="cc-native-select"
                  value={enterpriseTeam}
                  onChange={(e) => ui.patch({ csvDashEnterpriseTeam: e.target.value })}
                  title={t("etFilter.hint")}
                >
                  <option value="">{t("etFilter.all")}</option>
                  {(data.filters.enterprise_teams ?? []).map((tm) => (
                    <option key={tm.slug} value={tm.slug}>
                      {tm.slug === "__no_team__" ? t("etFilter.none") : tm.name} ({tm.member_count})
                    </option>
                  ))}
                </select>
              </div>
              <UserFilterSelect
                options={data.filters.users ?? []}
                value={selectedUser}
                onChange={(v) => ui.patch({ csvDashUser: v })}
              />
              <MultiSelect
                label={t("csvDash.allCostCenters")}
                options={data.filters.cost_centers}
                selected={costCenters}
                onChange={setCostCenters}
              />
              {tab === "usage" && (                <>
                  <MultiSelect
                    label={t("csvDash.allProducts")}
                    options={data.filters.products}
                    selected={products}
                    onChange={setProducts}
                  />
                  <MultiSelect
                    label={t("csvDash.allSkus")}
                    options={data.filters.skus}
                    selected={skus}
                    onChange={setSkus}
                  />
                </>
              )}
            </>
          )}
        </div>
        <div className="dashboard-filter-group">
          <input
            type="date"
            className="dashboard-date-input"
            value={range.from || activeDateRange?.start || ""}
            onChange={(e) => setDateFrom(e.target.value)}
          />
          <span className="dashboard-date-sep">—</span>
          <input
            type="date"
            className="dashboard-date-input"
            value={range.to || activeDateRange?.end || ""}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </div>
      </div>

      {loading && !data && <div className="dashboard-loading">{t("loading")}</div>}
      {!loading && !hasAnyData && <div className="dashboard-empty">{t("csvDash.noData")}</div>}

      {data && (
        tab === "ai"
          ? <AiUsageContent data={data.ai_usage} />
          : <UsageContent data={data.usage_report} />
      )}
    </div>
  );
}
