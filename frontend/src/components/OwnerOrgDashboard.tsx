import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { AiCreditsDownload } from "./AiCreditsDownload";
import { OrgBudgetDialog } from "./OrgBudgetDialog";
import { CountBadge } from "./CountBadge";
import { OrgBudgetRequests } from "./OrgBudgetRequests";
import { OwnerBudgetEditor, OwnerSection, OwnerUsageSections } from "./OwnerShared";
import { ScheduleDialog, type ScheduleTargetOption } from "./ScheduleDialog";
import { ScheduledChanges } from "./ScheduledChanges";
import { ScheduleTag } from "./ScheduleNotice";
import { useBudgetSchedules } from "../hooks/useBudgetSchedules";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { useBudgetLimitText } from "../hooks/useBudgetLimitText";
import { usePeriodLabel } from "../hooks/usePeriodLabel";
import { budgetMessageKey } from "../utils/budgetMessages";
import type { PeriodQuery } from "../utils/period";
import type { BudgetSchedule, OrgOwnerDashboardData, OwnedOrg } from "../types";

interface Props {
  org: OwnedOrg;
  /** Every organization of the user, offered for a merged download. */
  orgs: OwnedOrg[];
  period: PeriodQuery;
  isAccount: boolean;
  tab: OrgTab;
  onTabChange: (tab: OrgTab) => void;
}

export type OrgTab = "usage" | "settings" | "requests";

const LIMIT_MESSAGES = {
  none: "orgOwner.limitOff",
  org_budget: "orgOwner.limitOn",
  org_budget_and_pool: "budgetLimit.rule",
} as const;

const ORG_TARGET = "org budget";

/** Organization owner view: org usage and member individual budgets. */
export function OwnerOrgDashboard({ org, orgs, period, isAccount, tab, onTabChange }: Props) {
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

  const reload = useCallback(() => setRefresh((value) => value + 1), []);
  const schedules = useBudgetSchedules({ org: org.org }, refresh, reload);
  const [scheduling, setScheduling] = useState<{ key?: string; plan?: BudgetSchedule } | null>(null);
  const openPlans = schedules.schedules.filter((plan) => plan.status !== "completed");
  const planOf = (login: string) => openPlans.find((plan) => plan.target.type === "user" && plan.target.login?.toLowerCase() === login.toLowerCase());
  const orgPlan = openPlans.find((plan) => plan.target.type === "budget");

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
    return t(code ? budgetMessageKey(code) : response.status === 403 ? "orgOwner.accessDenied" : "ccOwner.budgetWriteFailed");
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
    return t(code ? budgetMessageKey(code) : "ccOwner.budgetWriteFailed");
  };

  if (!data) return (
    <div className="dashboard-empty">
      {loading ? t("loading") : <><p role="alert">{error}</p><button className="btn btn-small" onClick={() => setRefresh((value) => value + 1)}>{t("ccOwner.refresh")}</button></>}
    </div>
  );

  const reason = data.budget_read_only_reason;
  const orgBudget = data.org_budgets[0];
  const canEditMembers = data.budget_status === "live" && !reason;
  const targetOf = (plan: BudgetSchedule) => plan.target.type === "user" ? plan.target.login?.toLowerCase() : ORG_TARGET;
  const targets: ScheduleTargetOption[] = [
    ...(data.can_edit_org_budget ? [{ key: ORG_TARGET, label: `${data.org} · ${t("orgOwner.orgBudget")}`, amount: orgBudget.amount }] : []),
    ...(canEditMembers ? data.user_budgets.filter((entry) => entry.can_edit) : []).map((entry) => ({
      key: entry.login.toLowerCase(), label: entry.login, login: entry.login, amount: entry.budgets[0]?.amount ?? null, limit: entry.limit,
    })),
  ];
  // One plan per budget: opening a budget that has one changes it, if this organization made it.
  const openSchedule = (key: string, plan: BudgetSchedule | undefined) => setScheduling({ key, plan });
  const taken = new Set(openPlans.map(targetOf));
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
            <button className={`btn btn-small btn-toggle ${tab === "usage" ? "btn-toggle-active" : ""}`} onClick={() => onTabChange("usage")}>{t("orgOwner.usage")}</button>
            <button className={`btn btn-small btn-toggle ${tab === "settings" ? "btn-toggle-active" : ""}`} onClick={() => onTabChange("settings")}>{t("settings.title")}</button>
            <button className={`btn btn-small btn-toggle ${tab === "requests" ? "btn-toggle-active" : ""}`} onClick={() => onTabChange("requests")}>{t("budgetReq.tab")}<CountBadge count={org.pending_requests} label={t("budgetReq.kpiPending")} /></button>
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
            <div className="stat-card"><div className="stat-value">{money(orgBudget.amount)}</div><div className="stat-label">{t("budgetsDash.colAmount")}</div><ScheduleTag plan={orgPlan} /></div>
            <div className="stat-card"><div className="stat-value">{money(orgBudget.consumed_amount)}</div><div className="stat-label">{t("budgetsDash.colConsumed")}</div></div>
            <div className="stat-card"><div className={`stat-value ${orgBudget.remaining_amount != null && orgBudget.remaining_amount <= 0 ? "warning" : "success"}`}>{money(orgBudget.remaining_amount)}</div><div className="stat-label">{t("budgetsDash.colRemaining")}</div></div>
          </div>
          {orgBudget.consumed_amount != null && orgBudget.amount > 0 && <div className="me-quota-bar" role="progressbar" aria-label={t("budgetsDash.colConsumed")} aria-valuemin={0} aria-valuemax={orgBudget.amount} aria-valuenow={Math.min(orgBudget.amount, Math.max(0, orgBudget.consumed_amount))} aria-valuetext={`${money(orgBudget.consumed_amount)} / ${money(orgBudget.amount)}`}>
            <div className="me-quota-fill" style={{ width: `${Math.min(100, Math.max(0, orgBudget.consumed_amount / orgBudget.amount * 100))}%`, background: orgBudget.consumed_amount >= orgBudget.amount ? "var(--warning, #d29922)" : "var(--accent)" }} />
          </div>}
          {data.can_edit_org_budget && <div className="org-budget-actions">
            <button className="btn btn-small" disabled={loading} onClick={() => { setOrgBudgetSaved(false); setEditingOrgBudget(true); }}>{t("orgOwner.editOrgBudget")}</button>
            <button className="btn btn-small" disabled={loading || orgPlan?.can_edit === false} onClick={() => openSchedule(ORG_TARGET, orgPlan)}>⏱ {t("schedule.action.schedule")}</button>
            {orgBudgetSaved && <span className="budget-req-success" role="status">{t("orgOwner.orgBudgetSaved")}</span>}
          </div>}
          {data.org_budgets.length > 1 && <p className="cc-user-muted">{t("orgOwner.multipleOrgBudgets")}</p>}
        </> : <p className="cc-owner-budget-notice" role="status">{t("orgOwner.orgBudgetMissing")}</p>}
        <p className="cc-owner-setting-description">{t(LIMIT_MESSAGES[data.member_budget_limit])}</p>
        {data.budget_status !== "live" && <p className="settings-error" role="status">{t("ccOwner.budgetsUnavailable")}</p>}
      </OwnerSection>
      {editingOrgBudget && orgBudget && <OrgBudgetDialog org={data.org} budget={orgBudget} plan={orgPlan} onClose={() => setEditingOrgBudget(false)} onSave={saveOrgBudget} />}
      {scheduling && <ScheduleDialog
        api={schedules}
        targets={targets.filter((option) => scheduling.key === option.key || !taken.has(option.key))}
        initialTarget={targets.find((option) => option.key === scheduling.key)}
        plan={scheduling.plan}
        onClose={() => setScheduling(null)}
        onSaved={() => setScheduling(null)}
      />}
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
      ) : tab === "requests" ? (
        <OrgBudgetRequests org={data.org} budgets={data.user_budgets} pending={org.pending_requests} onReviewed={reload} />
      ) : (
        <>
          <OwnerBudgetEditor
            entries={data.user_budgets}
            avatars={avatars}
            budgetStatus={data.budget_status}
            readOnlyMessage={reason ? t(budgetMessageKey(reason)) : null}
            staleNotice={false}
            canEdit={canEditMembers}
            loading={loading}
            scopeLabel={`${data.org} · ${data.enterprise}`}
            confirmHint={t(isAccount ? "budgetManager.confirmHint" : "orgOwner.budgetConfirmHint")}
            onSave={saveBudget}
            onChanged={reload}
            planOf={planOf}
            onSchedule={(login) => openSchedule(login.toLowerCase(), planOf(login))}
          >
            <p className="cc-owner-setting-description">{t("orgOwner.sharedBudgetHint")}</p>
          </OwnerBudgetEditor>
          <ScheduledChanges
            api={schedules}
            targetLabel={(plan) => plan.target.login ?? `${plan.target.name} · ${t("orgOwner.orgBudget")}`}
            canCreate={targets.length > 0}
            onCreate={() => setScheduling({})}
            onEdit={(plan) => setScheduling({ key: targetOf(plan), plan })}
          />
          <OwnerSection title={t("orgOwner.owners")}>
            <div className="cc-resource-tags">{data.owners.map((owner) => <span className="cc-resource-tag" key={owner.login}>{owner.login}</span>)}</div>
          </OwnerSection>
        </>
      )}
    </div>
  );
}
