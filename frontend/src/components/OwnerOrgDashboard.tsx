import { useEffect, useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { AiCreditsDownload } from "./AiCreditsDownload";
import { OrgBudgetDialog } from "./OrgBudgetDialog";
import { OwnerBudgetEditor, OwnerSection, OwnerUsageSections } from "./OwnerShared";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { useBudgetLimitText } from "../hooks/useBudgetLimitText";
import { usePeriodLabel } from "../hooks/usePeriodLabel";
import type { PeriodQuery } from "../utils/period";
import type { OrgOwnerDashboardData, OwnedOrg } from "../types";

interface Props {
  org: OwnedOrg;
  /** Every organization of the user, offered for a merged download. */
  orgs: OwnedOrg[];
  period: PeriodQuery;
  isAccount: boolean;
}

const BUDGET_MESSAGES = {
  view_only: "budgetManager.viewOnly",
  budgets_unavailable: "ccOwner.budgetsUnavailable",
  org_budget_missing: "orgOwner.orgBudgetMissing",
  budget_ambiguous: "ccOwner.budgetAmbiguous",
  budget_write_failed: "ccOwner.budgetWriteFailed",
  org_owner_only: "orgOwner.ownerOnly",
  org_member_only: "orgOwner.memberOnly",
  org_budget_ambiguous: "orgOwner.orgBudgetAmbiguous",
  org_budget_admin_only: "orgOwner.orgBudgetAdminOnly",
  membership_unverified: "orgOwner.membershipUnverified",
  pool_unverified: "budgetLimit.poolUnverified",
} as const;

const LIMIT_MESSAGES = {
  none: "orgOwner.limitOff",
  org_budget: "orgOwner.limitOn",
  org_budget_and_pool: "budgetLimit.rule",
} as const;

/** Organization owner view: org usage and member individual budgets. */
export function OwnerOrgDashboard({ org, orgs, period, isAccount }: Props) {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  const limitText = useBudgetLimitText();
  const periodLabel = usePeriodLabel(period);
  const [data, setData] = useState<OrgOwnerDashboardData | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [scope, setScope] = useState<"billed" | "members">("billed");
  const requestKey = JSON.stringify([org.org, period, scope, refresh]);
  const [loadedKey, setLoadedKey] = useState("");
  const loading = loadedKey !== requestKey;
  const [editingOrgBudget, setEditingOrgBudget] = useState(false);
  const [orgBudgetSaved, setOrgBudgetSaved] = useState(false);
  const [tab, setTab] = useState<"usage" | "settings">("usage");

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/me/owned-org?${new URLSearchParams({ org: org.org, ...period, scope })}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(response.status === 403 ? t("orgOwner.accessDenied") : result.detail || t("orgOwner.loadFailed"));
        setData(result);
        setError("");
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoadedKey(requestKey); });
    return () => controller.abort();
  }, [org.org, period, scope, requestKey, t]);

  const avatars = new Map((data?.members ?? []).map((member) => [member.login.toLowerCase(), member.avatar_url]));

  const saveBudget = async (login: string, amount: number, hardLimit: boolean) => {
    const response = await fetch("/api/me/owned-org/user-budget", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ org: org.org, login, amount, prevent_further_usage: hardLimit }),
    });
    if (response.ok) return null;
    const result = await response.json().catch(() => ({}));
    const code = result.detail?.code as string | undefined;
    if (code === "exceeds_budget_limit") return limitText(result.detail.limit);
    return code && code in BUDGET_MESSAGES
      ? t(BUDGET_MESSAGES[code as keyof typeof BUDGET_MESSAGES])
      : t(response.status === 403 ? "orgOwner.accessDenied" : "ccOwner.budgetWriteFailed");
  };

  const saveOrgBudget = async (amount: number) => {
    const response = await fetch("/api/me/owned-org/org-budget", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ org: org.org, amount }),
    }).catch(() => null);
    if (response?.ok) {
      setEditingOrgBudget(false);
      setOrgBudgetSaved(true);
      setRefresh((value) => value + 1);
      return null;
    }
    const code = (await response?.json().catch(() => ({})))?.detail?.code as string | undefined;
    return t(code && code in BUDGET_MESSAGES ? BUDGET_MESSAGES[code as keyof typeof BUDGET_MESSAGES] : "ccOwner.budgetWriteFailed");
  };

  if (!data) return (
    <div className="dashboard-empty">
      {loading ? t("loading") : <><p role="alert">{error}</p><button className="btn btn-small" onClick={() => setRefresh((value) => value + 1)}>{t("ccOwner.refresh")}</button></>}
    </div>
  );

  const reason = data.budget_read_only_reason;
  const orgBudget = data.org_budgets[0];
  const downloadUrl = (names: string[]) => `/api/me/owned-org/ai-credits.csv?${new URLSearchParams([
    ...names.map((name) => ["org", name]), ...Object.entries(period), ["scope", scope],
  ])}`;

  return (
    <div className="csv-dashboard cc-owner-dashboard">
      <div className="csv-filters cc-owner-toolbar">
        <div className="cc-owner-heading"><h2>{data.org}</h2><span className="cc-user-muted">{data.enterprise} · {t(isAccount ? "budgetManager.role" : "orgOwner.owner")}</span></div>
        <div className="cc-owner-toolbar-actions">
          <AiCreditsDownload
            key={requestKey}
            kind="org"
            url={downloadUrl}
            hasData={!loading && data.ai_usage.has_data}
            scopes={orgs.map((entry) => ({ key: entry.org, label: entry.org }))}
            current={org.org}
            periodLabel={scope === "members" ? `${periodLabel} · ${t("orgOwner.scopeMembers")}` : periodLabel}
          />
          <div className="view-toggle">
            <button className={`btn btn-small btn-toggle ${tab === "usage" ? "btn-toggle-active" : ""}`} onClick={() => setTab("usage")}>{t("orgOwner.usage")}</button>
            <button className={`btn btn-small btn-toggle ${tab === "settings" ? "btn-toggle-active" : ""}`} onClick={() => setTab("settings")}>{t("settings.title")}</button>
          </div>
          <button className="btn btn-small" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>{loading ? t("loading") : t("ccOwner.refresh")}</button>
        </div>
      </div>
      <OwnerSection title={t("orgOwner.orgBudget")} extra={
        <span className={`dash-badge ${data.budget_status === "live" ? "dash-badge-success" : "dash-badge-muted"}`} title={data.budget_checked_at ? new Date(data.budget_checked_at).toLocaleString() : undefined}>
          {t(data.budget_status === "live" ? "ccOwner.live" : "ccOwner.cached")}
        </span>
      }>
        {orgBudget ? <>
          <div className="dashboard-kpi cc-owner-credit-kpi">
            <div className="stat-card"><div className="stat-value">{money(orgBudget.amount)}</div><div className="stat-label">{t("budgetsDash.colAmount")}</div></div>
            <div className="stat-card"><div className="stat-value">{money(orgBudget.consumed_amount)}</div><div className="stat-label">{t("budgetsDash.colConsumed")}</div></div>
            <div className="stat-card"><div className={`stat-value ${orgBudget.remaining_amount != null && orgBudget.remaining_amount <= 0 ? "warning" : "success"}`}>{money(orgBudget.remaining_amount)}</div><div className="stat-label">{t("budgetsDash.colRemaining")}</div></div>
          </div>
          {orgBudget.consumed_amount != null && orgBudget.amount > 0 && <div className="me-quota-bar" role="progressbar" aria-label={t("budgetsDash.colConsumed")} aria-valuemin={0} aria-valuemax={orgBudget.amount} aria-valuenow={Math.min(orgBudget.amount, Math.max(0, orgBudget.consumed_amount))} aria-valuetext={`${money(orgBudget.consumed_amount)} / ${money(orgBudget.amount)}`}>
            <div className="me-quota-fill" style={{ width: `${Math.min(100, Math.max(0, orgBudget.consumed_amount / orgBudget.amount * 100))}%`, background: orgBudget.consumed_amount >= orgBudget.amount ? "var(--warning, #d29922)" : "var(--accent)" }} />
          </div>}
          {data.can_edit_org_budget && <div className="org-budget-actions">
            <button className="btn btn-small" disabled={loading} onClick={() => { setOrgBudgetSaved(false); setEditingOrgBudget(true); }}>{t("orgOwner.editOrgBudget")}</button>
            {orgBudgetSaved && <span className="budget-req-success" role="status">{t("orgOwner.orgBudgetSaved")}</span>}
          </div>}
          {data.org_budgets.length > 1 && <p className="cc-user-muted">{t("orgOwner.multipleOrgBudgets")}</p>}
        </> : <p className="cc-owner-budget-notice" role="status">{t("orgOwner.orgBudgetMissing")}</p>}
        <p className="cc-owner-setting-description">{t(LIMIT_MESSAGES[data.member_budget_limit])}</p>
        {data.budget_status !== "live" && <p className="settings-error" role="status">{t("ccOwner.budgetsUnavailable")}</p>}
      </OwnerSection>
      {editingOrgBudget && orgBudget && <OrgBudgetDialog org={data.org} budget={orgBudget} onClose={() => setEditingOrgBudget(false)} onSave={saveOrgBudget} />}
      {tab === "usage" ? (
        <>
          <div className="csv-filters cc-owner-toolbar">
            <div className="view-toggle" role="group" aria-label={t("orgOwner.scopeLabel")}>
              {(["billed", "members"] as const).map((option) => <button
                key={option}
                type="button"
                className={`btn btn-small btn-toggle ${scope === option ? "btn-toggle-active" : ""}`}
                aria-pressed={scope === option}
                disabled={loading}
                onClick={() => setScope(option)}
              >{t(option === "billed" ? "orgOwner.scopeBilled" : "orgOwner.scopeMembers")}</button>)}
            </div>
            <span className="cc-owner-setting-description">{t(scope === "billed" ? "orgOwner.scopeBilledHint" : "orgOwner.scopeMembersHint")}</span>
          </div>
          <OwnerUsageSections aiUsage={data.ai_usage} usage={data.usage} memberCount={data.member_count} avatars={avatars} noUsageText={t("orgOwner.noUsage")} />
        </>
      ) : (
        <>
          <OwnerBudgetEditor
            entries={data.user_budgets}
            avatars={avatars}
            budgetStatus={data.budget_status}
            readOnlyMessage={reason ? t(BUDGET_MESSAGES[reason]) : null}
            staleNotice={false}
            canEdit={data.budget_status === "live" && !reason}
            loading={loading}
            scopeLabel={`${data.org} · ${data.enterprise}`}
            confirmHint={t(isAccount ? "budgetManager.confirmHint" : "orgOwner.budgetConfirmHint")}
            onSave={saveBudget}
            onChanged={() => setRefresh((value) => value + 1)}
          >
            <p className="cc-owner-setting-description">{t("orgOwner.sharedBudgetHint")}</p>
          </OwnerBudgetEditor>
          <OwnerSection title={t("orgOwner.owners")}>
            <div className="cc-resource-tags">{data.owners.map((owner) => <span className="cc-resource-tag" key={owner.login}>{owner.login}</span>)}</div>
          </OwnerSection>
        </>
      )}
    </div>
  );
}
