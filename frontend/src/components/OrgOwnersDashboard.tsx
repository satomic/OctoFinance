import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useDatasetSync } from "../hooks/useData";
import { BudgetManagers } from "./BudgetManagers";
import { OwnerSection } from "./OwnerShared";
import type { MemberBudgetLimitMode, OrgOwnerAdminEntry } from "../types";

interface Props {
  refreshKey: number;
}

const ERROR_MESSAGES = {
  org_budget_missing: "orgOwnerAdmin.errorBudgetMissing",
  org_budget_unknown: "orgOwnerAdmin.errorBudgetUnknown",
  org_no_enterprise: "orgOwnerAdmin.noEnterprise",
  org_not_synced: "orgOwnerAdmin.notSynced",
} as const;

const LIMIT_OPTIONS = [
  { mode: "none", label: "orgOwnerAdmin.limitNone", hint: "orgOwnerAdmin.limitNoneHint" },
  { mode: "org_budget", label: "orgOwnerAdmin.limitLabel", hint: "orgOwnerAdmin.limitHint" },
  { mode: "org_budget_and_pool", label: "orgOwnerAdmin.limitPool", hint: "orgOwnerAdmin.limitPoolHint" },
] as const;

/** Administrator page: who owns each org, and whether org owners may set member budgets. */
export function OrgOwnersDashboard({ refreshKey }: Props) {
  const { t } = useI18n();
  const [orgs, setOrgs] = useState<OrgOwnerAdminEntry[] | null>(null);
  const [limit, setLimit] = useState<MemberBudgetLimitMode | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const { syncing, runSync } = useDatasetSync();

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/data/org-owners", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(t("orgOwnerAdmin.loadFailed"));
        const result = await response.json();
        setOrgs(result.orgs);
        setLimit(result.member_budget_limit);
        setError("");
      })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => controller.abort();
  }, [refreshKey, reload, t]);

  const refetch = useCallback(() => setReload((value) => value + 1), []);
  const handleSync = useCallback(async () => {
    await runSync("budgets");
    await runSync("org_owners", refetch);
  }, [runSync, refetch]);

  const put = async (url: string, body: object) => {
    const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = result.detail?.code as keyof typeof ERROR_MESSAGES | undefined;
      throw new Error(code && code in ERROR_MESSAGES ? t(ERROR_MESSAGES[code]) : t("ccOwner.saveFailed"));
    }
    return result;
  };

  const toggleOrg = async (entry: OrgOwnerAdminEntry, url: string, enabled: boolean) => {
    setPending(entry.org);
    setError("");
    try {
      const updated: OrgOwnerAdminEntry = await put(url, { org: entry.org, enabled });
      setOrgs((previous) => previous?.map((item) => item.org === entry.org ? updated : item) ?? null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(null);
    }
  };

  const changeLimit = async (mode: MemberBudgetLimitMode) => {
    setPending("__limit__");
    setError("");
    try {
      setLimit((await put("/api/data/org-owner-budget-limit", { mode })).member_budget_limit);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(null);
    }
  };

  const money = (value: number | null | undefined) => value == null ? t("ccOwner.unknown") : `$${value.toFixed(2)}`;
  const blockReason = (entry: OrgOwnerAdminEntry) =>
    !entry.synced ? t("orgOwnerAdmin.notSynced")
      : !entry.enterprise ? t("orgOwnerAdmin.noEnterprise")
      : !entry.org_budgets.length ? t("orgOwnerAdmin.noOrgBudget")
      : "";

  return (
    <div className="csv-dashboard cc-owner-dashboard">
      <div className="csv-filters">
        <span className="cc-owner-setting-description">{t("orgOwnerAdmin.description")}</span>
        <button className="btn btn-small" style={{ marginLeft: "auto" }} onClick={handleSync} disabled={syncing} title={t("orgOwnerAdmin.syncHint")}>
          {syncing ? t("status.syncing") : `⟳ ${t("orgOwnerAdmin.sync")}`}
        </button>
      </div>
      {error && <div className="settings-error" role="alert">{error}</div>}
      <OwnerSection title={t("orgOwnerAdmin.limitTitle")}>
        <div className="budget-limit-options" role="radiogroup" aria-label={t("orgOwnerAdmin.limitTitle")}>
          {LIMIT_OPTIONS.map(({ mode, label, hint }) => <label key={mode} className="budget-limit-option">
            <input type="radio" name="member-budget-limit" checked={limit === mode} disabled={limit === null || pending !== null} onChange={() => changeLimit(mode)} />
            <span><strong>{t(label)}</strong><span className="cc-owner-setting-description">{t(hint)}</span></span>
          </label>)}
        </div>
      </OwnerSection>
      <OwnerSection title={t("orgOwnerAdmin.title")}>
        {orgs === null ? <div className="dashboard-empty">{error ? "" : t("loading")}</div>
          : !orgs.length ? <div className="dashboard-empty">{t("orgOwnerAdmin.noOrgs")}</div>
          : <div className="cc-table-wrap"><table className="cc-table org-owner-table">
            <thead><tr>
              <th className="cc-th">{t("orgOwnerAdmin.colOrg")}</th>
              <th className="cc-th">{t("orgOwnerAdmin.colEnterprise")}</th>
              <th className="cc-th">{t("orgOwner.owners")}</th>
              <th className="cc-th cc-th-num">{t("ccDash.colMembers")}</th>
              <th className="cc-th cc-th-num">{t("orgOwner.orgBudget")} (USD)</th>
              <th className="cc-th">{t("orgOwnerAdmin.colAccess")}</th>
              <th className="cc-th">{t("orgOwnerAdmin.colOrgBudgetAccess")}</th>
            </tr></thead>
            <tbody>{orgs.map((entry) => {
              const reason = blockReason(entry);
              const budget = entry.org_budgets[0];
              return <tr key={entry.org} className="cc-table-row">
                <td className="cc-td"><strong>{entry.org}</strong></td>
                <td className="cc-td">{entry.enterprise ?? <span className="cc-muted">{t("orgOwnerAdmin.noEnterpriseShort")}</span>}</td>
                <td className="cc-td">
                  {entry.synced ? <div className="cc-resource-tags">{entry.owners.map((owner) => <span key={owner.login} className="cc-member-info">
                    {owner.avatar_url && <img src={owner.avatar_url} alt="" className="cc-member-avatar" />}<span>{owner.login}</span>
                  </span>)}</div> : <span className="cc-muted">{t("orgOwnerAdmin.notSynced")}</span>}
                </td>
                <td className="cc-td cc-td-num">{entry.synced ? entry.member_count : "-"}</td>
                <td className="cc-td cc-td-num">{budget ? <>{money(budget.amount)}<div className="cc-user-muted">{t("budgetsDash.colConsumed")}: {money(budget.consumed_amount)}</div></> : <span className="cc-muted">{t("ccOwner.noBudget")}</span>}</td>
                <td className="cc-td">
                  <label className="cc-owner-toggle">
                    <span className="toggle-switch">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={`${t("orgOwnerAdmin.colAccess")}: ${entry.org}`}
                        checked={entry.enabled}
                        disabled={pending !== null || (!entry.enabled && !!reason)}
                        onChange={(event) => toggleOrg(entry, "/api/data/org-owner-setting", event.target.checked)}
                      />
                      <span className="toggle-slider" />
                    </span>
                    <span>{t(entry.enabled ? "ccOwner.enabled" : "ccOwner.disabled")}</span>
                  </label>
                  {reason && <div className="cc-user-muted">{reason}</div>}
                  {entry.updated_by && <div className="cc-user-muted" title={entry.updated_at ? new Date(entry.updated_at).toLocaleString() : undefined}>{t("orgOwnerAdmin.changedBy")}: {entry.updated_by}</div>}
                </td>
                <td className="cc-td">
                  <label className="cc-owner-toggle">
                    <span className="toggle-switch">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={`${t("orgOwnerAdmin.colOrgBudgetAccess")}: ${entry.org}`}
                        checked={entry.org_budget_editable}
                        disabled={pending !== null || (!entry.org_budget_editable && !!reason)}
                        onChange={(event) => toggleOrg(entry, "/api/data/org-owner-org-budget", event.target.checked)}
                      />
                      <span className="toggle-slider" />
                    </span>
                    <span>{t(entry.org_budget_editable ? "ccOwner.enabled" : "ccOwner.disabled")}</span>
                  </label>
                </td>
              </tr>;
            })}</tbody>
          </table></div>}
        {!!orgs?.length && <p className="cc-owner-setting-description org-budget-access-hint">{t("orgOwnerAdmin.orgBudgetAccessHint")}</p>}
      </OwnerSection>
      <BudgetManagers refreshKey={refreshKey + reload} />
    </div>
  );
}
