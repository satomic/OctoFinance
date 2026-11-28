import { useMemo } from "react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
  ComposedChart, Line,
} from "recharts";
import { useI18n } from "../contexts/I18nContext";
import { SortTh } from "./SortTh";
import { useSortableRows } from "../hooks/useSortableRows";
import type { ByokSection, ModelRoutingSection } from "../types";

const TOOLTIP_STYLE = { background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 };

/* Stable colors per routing mode, so the chart, table dots and legend agree. */
const MODE_COLORS: Record<string, string> = {
  user_selected: "#58a6ff",
  product_selected: "#79c0ff",
  auto: "#d29922",
  fusion_standard: "#3fb950",
  fusion_high: "#bc8cff",
  fusion_max: "#f85149",
  fusion_fast: "#f778ba",
  unknown: "#8b949e",
};
const modeColor = (mode: string) => MODE_COLORS[mode] ?? "#8b949e";
const MODE_ORDER = ["user_selected", "product_selected", "auto", "fusion_standard", "fusion_high", "fusion_max", "fusion_fast", "unknown"];
const isRouted = (mode: string) => mode === "auto" || mode.startsWith("fusion_");

const fmt = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
/* A non-zero share below 0.05% would round to "0.0%" and read as "none". */
const pct = (num: number, den: number) => {
  if (den <= 0) return "—";
  const p = (num / den) * 100;
  return p > 0 && p < 0.05 ? "<0.1%" : `${p.toFixed(1)}%`;
};

/* Model usage: Copilot Fusion / Auto routing of GitHub-hosted requests. */
export function ModelRoutingPanel({ routing, creditPeriod }: { routing?: ModelRoutingSection; creditPeriod: string }) {
  const { t } = useI18n();
  const modeLabel = (mode: string) => {
    const key = `routing.mode.${mode}`;
    const label = t(key as Parameters<typeof t>[0]);
    return label === key ? mode : label;
  };

  const modeSorter = useSortableRows(routing?.modes ?? [], { share: (m) => m.requests, ai_credits: (m) => m.ai_credits ?? -1 });
  const routedModels = useMemo(() => (routing?.models ?? []).filter((m) => isRouted(m.mode)), [routing?.models]);
  const routedSorter = useSortableRows(routedModels);
  const clientSorter = useSortableRows(routing?.clients ?? [], { fusion_share: (c) => (c.requests > 0 ? c.fusion_requests / c.requests : -1) });

  const chartModes = useMemo(() => {
    const seen = new Set<string>();
    for (const d of routing?.daily ?? []) Object.keys(d.requests).forEach((m) => seen.add(m));
    return [...seen].sort((a, b) => {
      const ia = MODE_ORDER.indexOf(a), ib = MODE_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }, [routing?.daily]);
  const chartData = useMemo(
    () => (routing?.daily ?? []).map((d) => ({ day: d.day, ...d.requests })),
    [routing?.daily],
  );

  if (!routing?.available) {
    return <div className="chart-empty" data-testid="routing-unavailable">{t("routing.unavailable")}</div>;
  }
  const total = routing.total_requests;
  const hasCredits = routing.modes.some((m) => m.ai_credits !== null);

  return (
    <div data-testid="routing-panel">
      <div className="dashboard-kpi">
        <div className="stat-card">
          <div className="stat-value">{fmt(total)}</div>
          <div className="stat-label">{t("routing.kpiHostedRequests")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value" data-testid="routing-fusion-share">{pct(routing.fusion_requests, total)}</div>
          <div className="stat-label">{t("routing.kpiFusionShare")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{pct(routing.auto_requests, total)}</div>
          <div className="stat-label">{t("routing.kpiAutoShare")}</div>
        </div>
        {routing.custom_model_requests > 0 && (
          <div className="stat-card">
            <div className="stat-value">{fmt(routing.custom_model_requests)}</div>
            <div className="stat-label">{t("routing.kpiCustomModels")}</div>
          </div>
        )}
      </div>

      <div className="dashboard-charts">
        <div className="chart-card chart-card-wide">
          <h4>{t("routing.dailyChart")}</h4>
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                <YAxis tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {chartModes.map((m) => (
                  <Bar key={m} dataKey={m} name={modeLabel(m)} stackId="mode" fill={modeColor(m)} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="chart-empty">{t("dashboard.noData")}</div>
          )}
        </div>

        <div className="chart-card chart-card-wide">
          <h4>{t("routing.byMode")}</h4>
          <div className="chart-hint">{t("routing.byModeHint").replace("{credit}", creditPeriod || "-")}</div>
          <div className="dashboard-table-wrap">
            <table className="dashboard-table" data-testid="routing-mode-table">
              <thead>
                <tr>
                  <SortTh label={t("routing.colMode")} sortKey="mode" sorter={modeSorter} />
                  <SortTh label={t("routing.colRequests")} sortKey="requests" sorter={modeSorter} />
                  <SortTh label={t("csvDash.share")} sortKey="share" sorter={modeSorter} />
                  <SortTh label={t("routing.colPromptTokens")} sortKey="prompt_tokens" sorter={modeSorter} />
                  <SortTh label={t("routing.colOutputTokens")} sortKey="output_tokens" sorter={modeSorter} />
                  {hasCredits && <SortTh label={t("csvDash.requests")} sortKey="ai_credits" sorter={modeSorter} />}
                </tr>
              </thead>
              <tbody>
                {modeSorter.rows.map((m) => (
                  <tr key={m.mode} data-mode={m.mode}>
                    <td className="user-name">
                      <span className="dash-dot" style={{ background: modeColor(m.mode) }} />
                      {modeLabel(m.mode)}
                    </td>
                    <td>{fmt(m.requests)}</td>
                    <td>{pct(m.requests, total)}</td>
                    <td>{fmt(m.prompt_tokens)}</td>
                    <td>{fmt(m.output_tokens)}</td>
                    {hasCredits && <td>{m.ai_credits === null ? "—" : fmt(m.ai_credits)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="chart-card chart-card-wide">
          <h4>{t("routing.byClient")}</h4>
          <div className="dashboard-table-wrap">
            <table className="dashboard-table" data-testid="routing-client-table">
              <thead>
                <tr>
                  <SortTh label={t("routing.colClient")} sortKey="client" sorter={clientSorter} />
                  <SortTh label={t("routing.colRequests")} sortKey="requests" sorter={clientSorter} />
                  <SortTh label={t("routing.colFusionRequests")} sortKey="fusion_requests" sorter={clientSorter} />
                  <SortTh label={t("routing.kpiFusionShare")} sortKey="fusion_share" sorter={clientSorter} />
                </tr>
              </thead>
              <tbody>
                {clientSorter.rows.map((c) => (
                  <tr key={c.client}>
                    <td className="user-name">{c.client}</td>
                    <td>{fmt(c.requests)}</td>
                    <td>{fmt(c.fusion_requests)}</td>
                    <td>{pct(c.fusion_requests, c.requests)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {routedModels.length > 0 && (
          <div className="chart-card chart-card-wide">
            <h4>{t("routing.routedModels")}</h4>
            <div className="chart-hint">{t("routing.routedModelsHint")}</div>
            <div className="dashboard-table-wrap" style={{ maxHeight: 360 }}>
              <table className="dashboard-table" data-testid="routing-model-table">
                <thead>
                  <tr>
                    <SortTh label={t("routing.colMode")} sortKey="mode" sorter={routedSorter} />
                    <SortTh label={t("csvDash.model")} sortKey="model" sorter={routedSorter} />
                    <SortTh label={t("routing.colRequests")} sortKey="requests" sorter={routedSorter} />
                    <SortTh label={t("routing.colPromptTokens")} sortKey="prompt_tokens" sorter={routedSorter} />
                    <SortTh label={t("routing.colOutputTokens")} sortKey="output_tokens" sorter={routedSorter} />
                  </tr>
                </thead>
                <tbody>
                  {routedSorter.rows.map((m) => (
                    <tr key={`${m.mode}-${m.model}`}>
                      <td className="user-name">
                        <span className="dash-dot" style={{ background: modeColor(m.mode) }} />
                        {modeLabel(m.mode)}
                      </td>
                      <td>{m.model}</td>
                      <td>{fmt(m.requests)}</td>
                      <td>{fmt(m.prompt_tokens)}</td>
                      <td>{fmt(m.output_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
      <div className="chart-hint" style={{ marginTop: 8 }}>{t("routing.notes")}</div>
    </div>
  );
}

/* Local BYOK: requests Copilot CLI / the Copilot app sent straight to a user-configured provider. */
export function ByokPanel({ byok }: { byok?: ByokSection }) {
  const { t } = useI18n();
  const kindLabel = (kind: string) => {
    const key = `byok.kind.${kind}`;
    const label = t(key as Parameters<typeof t>[0]);
    return label === key ? kind : label;
  };
  const kindSorter = useSortableRows(byok?.kinds ?? []);
  const userSorter = useSortableRows(byok?.users ?? [], {
    total: (u) => u.cli_requests + u.app_requests,
    share: (u) => (u.cli_requests + u.app_requests > 0 ? u.byok_requests / (u.cli_requests + u.app_requests) : -1),
  });

  if (!byok?.available) {
    return <div className="chart-empty" data-testid="byok-unavailable">{t("byok.unavailable")}</div>;
  }
  const clientTotal = byok.cli_requests + byok.app_requests;

  return (
    <div data-testid="byok-panel">
      <div className="dashboard-kpi">
        <div className="stat-card">
          <div className="stat-value" data-testid="byok-requests">{fmt(byok.total_requests)}</div>
          <div className="stat-label">{t("byok.kpiRequests")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{byok.active_users}</div>
          <div className="stat-label">{t("byok.kpiUsers")}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{pct(byok.total_requests, clientTotal)}</div>
          <div className="stat-label">{t("byok.kpiShare")}</div>
        </div>
      </div>

      {byok.total_requests === 0 && byok.active_users === 0 ? (
        <div className="chart-empty">{t("byok.none")}</div>
      ) : (
        <div className="dashboard-charts">
          <div className="chart-card chart-card-wide">
            <h4>{t("byok.dailyChart")}</h4>
            <ResponsiveContainer width="100%" height={240}>
              <ComposedChart data={byok.daily}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                <YAxis yAxisId="left" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                <YAxis yAxisId="right" orientation="right" allowDecimals={false} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar yAxisId="left" dataKey="requests" name={t("byok.colRequests")} fill="#bc8cff" radius={[4, 4, 0, 0]} />
                <Line yAxisId="right" type="monotone" dataKey="users" name={t("byok.colUsers")} stroke="#3fb950" dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          <div className="chart-card chart-card-wide">
            <h4>{t("byok.byKind")}</h4>
            <div className="dashboard-table-wrap">
              <table className="dashboard-table" data-testid="byok-kind-table">
                <thead>
                  <tr>
                    <SortTh label={t("byok.colKind")} sortKey="byok_kind" sorter={kindSorter} />
                    <SortTh label={t("byok.colSurface")} sortKey="surface" sorter={kindSorter} />
                    <SortTh label={t("byok.colRequests")} sortKey="requests" sorter={kindSorter} />
                    <SortTh label={t("byok.colPrompts")} sortKey="prompts" sorter={kindSorter} />
                    <SortTh label={t("routing.colPromptTokens")} sortKey="prompt_tokens" sorter={kindSorter} />
                    <SortTh label={t("routing.colOutputTokens")} sortKey="output_tokens" sorter={kindSorter} />
                  </tr>
                </thead>
                <tbody>
                  {kindSorter.rows.map((k) => (
                    <tr key={`${k.byok_kind}-${k.surface}`} data-kind={k.byok_kind}>
                      <td className="user-name">{kindLabel(k.byok_kind)}</td>
                      <td>{k.surface}</td>
                      <td>{fmt(k.requests)}</td>
                      <td>{fmt(k.prompts)}</td>
                      <td>{fmt(k.prompt_tokens)}</td>
                      <td>{fmt(k.output_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="chart-card chart-card-wide">
            <h4>{t("byok.users")}</h4>
            <div className="dashboard-table-wrap" style={{ maxHeight: 360 }}>
              <table className="dashboard-table" data-testid="byok-user-table">
                <thead>
                  <tr>
                    <SortTh label={t("byok.colUser")} sortKey="user" sorter={userSorter} />
                    <SortTh label={t("byok.colRequests")} sortKey="byok_requests" sorter={userSorter} />
                    <SortTh label={t("byok.colClientRequests")} sortKey="total" sorter={userSorter} />
                    <SortTh label={t("byok.colShare")} sortKey="share" sorter={userSorter} />
                    <SortTh label={t("byok.colDays")} sortKey="byok_days" sorter={userSorter} />
                    <th>{t("byok.colKind")}</th>
                  </tr>
                </thead>
                <tbody>
                  {userSorter.rows.map((u) => (
                    <tr key={u.user}>
                      <td className="user-name">{u.user}</td>
                      <td>{fmt(u.byok_requests)}</td>
                      <td>{fmt(u.cli_requests + u.app_requests)}</td>
                      <td>{pct(u.byok_requests, u.cli_requests + u.app_requests)}</td>
                      <td>{u.byok_days}</td>
                      <td>{u.kinds.map(kindLabel).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      <div className="chart-hint" style={{ marginTop: 8 }}>{t("byok.notes")}</div>
    </div>
  );
}
