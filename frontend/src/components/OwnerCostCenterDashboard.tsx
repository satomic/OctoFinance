import { useEffect, useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { AiCreditsDownload } from "./AiCreditsDownload";
import { OwnerBudgetEditor, OwnerSection, OwnerUsageSections } from "./OwnerShared";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { useBudgetLimitText } from "../hooks/useBudgetLimitText";
import { usePeriodLabel } from "../hooks/usePeriodLabel";
import type { PeriodQuery } from "../utils/period";
import type { OwnedCostCenter, OwnerDashboardData } from "../types";

interface Props {
  center: OwnedCostCenter;
  /** Every cost center of the user, offered for a merged download. */
  centers: OwnedCostCenter[];
  period: PeriodQuery;
  isAccount: boolean;
}

const BUDGET_MESSAGES = {
  view_only: "budgetManager.viewOnly",
  cap_admin_only: "ccOwner.capAdminOnly",
  cap_off: "ccOwner.capOffReadOnly",
  cap_unknown: "ccOwner.capUnknownReadOnly",
  budgets_unavailable: "ccOwner.budgetsUnavailable",
  budget_member_only: "ccOwner.budgetMemberOnly",
  budget_member_unverified: "ccOwner.budgetMemberUnverified",
  budget_ambiguous: "ccOwner.budgetAmbiguous",
  budget_write_failed: "ccOwner.budgetWriteFailed",
} as const;

const centerKey = (center: OwnedCostCenter) => JSON.stringify([center.enterprise, center.id]);

export function OwnerCostCenterDashboard({ center, centers, period, isAccount }: Props) {
  const { t } = useI18n();
  const { number } = useOwnerFormatters();
  const limitText = useBudgetLimitText();
  const periodLabel = usePeriodLabel(period);
  const [data, setData] = useState<OwnerDashboardData | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const requestKey = JSON.stringify([center.enterprise, center.id, period, refresh]);
  const [loadedKey, setLoadedKey] = useState("");
  const loading = loadedKey !== requestKey;
  const [tab, setTab] = useState<"usage" | "settings">("usage");

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ enterprise: center.enterprise, cost_center_id: center.id, ...period });
    fetch(`/api/me/owned-cost-center?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(response.status === 403 ? t("ccOwner.accessDenied") : result.detail || t("ccOwner.loadFailed"));
        setData(result);
        setError("");
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(String(failure));
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoadedKey(requestKey); });
    return () => controller.abort();
  }, [center.enterprise, center.id, period, requestKey, t]);

  const avatars = new Map((data?.cost_center.members ?? []).map((member) => [member.login.toLowerCase(), member.avatar_url]));
  const budgetReason = data?.budget_read_only_reason;
  const canEditBudgets = data?.cap_verified === true && data.cost_center.ai_credit_pool_enabled === true && data.budget_status === "live" && !budgetReason;

  const saveBudget = async (login: string, amount: number, hardLimit: boolean) => {
    const response = await fetch("/api/me/owned-cost-center/user-budget", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enterprise: center.enterprise, cost_center_id: center.id, login, amount, prevent_further_usage: hardLimit }),
    });
    if (response.ok) return null;
    const result = await response.json().catch(() => ({}));
    if (result.detail?.code === "exceeds_budget_limit") return limitText(result.detail.limit);
    const code = result.detail?.code as keyof typeof BUDGET_MESSAGES | undefined;
    return code && code in BUDGET_MESSAGES ? t(BUDGET_MESSAGES[code]) : t(response.status === 403 ? "ccOwner.accessDenied" : "ccOwner.budgetWriteFailed");
  };

  if (!data) return (
    <div className="dashboard-empty">
      {loading ? t("loading") : <><p role="alert">{error}</p><button className="btn btn-small" onClick={() => setRefresh((value) => value + 1)}>{t("ccOwner.refresh")}</button></>}
    </div>
  );

  const downloadUrl = (keys: string[]) => `/api/me/owned-cost-center/ai-credits.csv?${new URLSearchParams([
    ...centers.filter((entry) => keys.includes(centerKey(entry))).flatMap((entry) => [["enterprise", entry.enterprise], ["cost_center_id", entry.id]]),
    ...Object.entries(period),
  ])}`;
  const pool = data.cost_center.ai_credit_pool_state;
  const consumed = pool?.current_amount;
  const allowance = pool?.target_amount;
  const remaining = consumed != null && allowance != null ? Math.max(0, allowance - consumed) : null;
  const capEnabled = data.cost_center.ai_credit_pool_enabled;

  return (
    <div className="csv-dashboard cc-owner-dashboard">
      <div className="csv-filters cc-owner-toolbar">
        <div className="cc-owner-heading"><h2>{center.name}</h2><span className="cc-user-muted">{center.enterprise} · {t(isAccount ? "budgetManager.role" : "ccOwner.owner")}</span></div>
        <div className="cc-owner-toolbar-actions">
          <AiCreditsDownload
            key={requestKey}
            kind="cost_center"
            url={downloadUrl}
            hasData={!loading && data.ai_usage.has_data}
            scopes={centers.map((entry) => ({ key: centerKey(entry), label: entry.name, note: entry.enterprise }))}
            current={centerKey(center)}
            periodLabel={periodLabel}
          />
          <div className="view-toggle">
            <button className={`btn btn-small btn-toggle ${tab === "usage" ? "btn-toggle-active" : ""}`} onClick={() => setTab("usage")}>{t("ccOwner.usage")}</button>
            <button className={`btn btn-small btn-toggle ${tab === "settings" ? "btn-toggle-active" : ""}`} onClick={() => setTab("settings")}>{t("settings.title")}</button>
          </div>
          <button className="btn btn-small" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>{loading ? t("loading") : t("ccOwner.refresh")}</button>
        </div>
      </div>
      <OwnerSection title={t("ccOwner.currentCredits")} extra={
        <span className={`dash-badge ${data.credit_status === "live" ? "dash-badge-success" : "dash-badge-muted"}`} title={data.credit_checked_at ? new Date(data.credit_checked_at).toLocaleString() : undefined}>
          {t(data.credit_status === "live" ? "ccOwner.live" : "ccOwner.cached")}
        </span>
      }>
        <div className="cc-owner-cap">
          <label className="cc-owner-toggle">
            <span className="toggle-switch">
              <input type="checkbox" role="switch" aria-label={t("ccOwner.capLabel")} checked={capEnabled === true} disabled readOnly />
              <span className="toggle-slider" />
            </span>
            <strong>{t("ccOwner.capLabel")}: {typeof capEnabled === "boolean" ? t(capEnabled ? "ccOwner.enabled" : "ccOwner.disabled") : t("ccOwner.unknown")}</strong>
          </label>
          <span className="cc-owner-setting-description">{t("ccOwner.capAdminOnly")}</span>
        </div>
        {data.credit_status === "unavailable" && <p className="settings-error" role="status">{t("ccOwner.liveFailed")}</p>}
        <div className="dashboard-kpi cc-owner-credit-kpi">
          <div className="stat-card"><div className="stat-value">{number(consumed)}</div><div className="stat-label">{t("ccOwner.consumed")}</div></div>
          <div className="stat-card"><div className="stat-value">{number(allowance)}</div><div className="stat-label">{t("ccOwner.allowance")}</div></div>
          <div className="stat-card"><div className={`stat-value ${remaining === 0 ? "warning" : "success"}`}>{number(remaining)}</div><div className="stat-label">{t("ccOwner.remaining")}</div></div>
        </div>
        {consumed != null && allowance != null && allowance > 0 && <div className="me-quota-bar" role="progressbar" aria-label={t("ccOwner.consumed")} aria-valuemin={0} aria-valuemax={allowance} aria-valuenow={Math.min(allowance, Math.max(0, consumed))} aria-valuetext={`${number(consumed)} / ${number(allowance)}`}>
          <div className="me-quota-fill" style={{ width: `${Math.min(100, Math.max(0, consumed / allowance * 100))}%`, background: consumed >= allowance ? "var(--warning, #d29922)" : "var(--accent)" }} />
        </div>}
      </OwnerSection>
      {tab === "usage" ? (
        <>
          {data.ambiguous_billing_scope && <p className="settings-error" role="status">{t("ccOwner.ambiguous")}</p>}
          <OwnerUsageSections aiUsage={data.ai_usage} usage={data.usage} memberCount={data.cost_center.member_count} avatars={avatars} noUsageText={t("ccOwner.noUsage")} />
        </>
      ) : (
        <>
          <OwnerBudgetEditor
            entries={data.user_budgets ?? []}
            avatars={avatars}
            budgetStatus={data.budget_status}
            readOnlyMessage={budgetReason ? t(BUDGET_MESSAGES[budgetReason]) : null}
            staleNotice={data.budget_status !== "live" && budgetReason !== "budgets_unavailable"}
            canEdit={canEditBudgets}
            loading={loading}
            scopeLabel={`${center.name} · ${center.enterprise}`}
            confirmHint={t("ccOwner.budgetConfirmHint")}
            onSave={saveBudget}
            onChanged={() => setRefresh((value) => value + 1)}
          >
            {data.user_budgets?.some((entry) => entry.limit) && <p className="cc-owner-setting-description">{t("budgetLimit.rule")}</p>}
          </OwnerBudgetEditor>
          <OwnerSection title={t("ccDash.colResources")}>
            <div className="cc-resource-tags">{data.cost_center.resources.map((resource) => <span className="cc-resource-tag" key={`${resource.type}:${resource.name}`}>{resource.type}: {resource.name}</span>)}</div>
          </OwnerSection>
        </>
      )}
    </div>
  );
}
