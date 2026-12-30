import { useCallback } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useUIState } from "../contexts/UIStateContext";
import { Dashboard } from "./Dashboard";
import { CsvDashboard } from "./CsvDashboard";
import { CostCenterDashboard } from "./CostCenterDashboard";
import { EnterpriseTeamsDashboard } from "./EnterpriseTeamsDashboard";
import { UnassignedCostCenterUsersDashboard } from "./UnassignedCostCenterUsersDashboard";
import { BudgetsDashboard } from "./BudgetsDashboard";
import { BudgetRequestsAdmin } from "./BudgetRequestsAdmin";
import { OrgOwnersDashboard } from "./OrgOwnersDashboard";
import { AuditLogDashboard } from "./AuditLogDashboard";
import { CountBadge } from "./CountBadge";
interface Props {
  refreshKey: number;
  pendingRequests: number;
}

export function UnifiedDashboard({ refreshKey, pendingRequests }: Props) {
  const { t } = useI18n();
  const ui = useUIState();
  const tab = ui.dashboardTab ?? "metrics";
  const setTab = useCallback(
    (v: "metrics" | "routing" | "ai" | "usage" | "costcenter" | "unassigned" | "budgets" | "requests" | "entteams" | "orgowners" | "auditlog") => ui.patch({ dashboardTab: v }),
    [ui],
  );

  return (
    <div className="unified-dashboard">
      <div className="dashboard-tab-bar">
        <div className="view-toggle">
          <button
            className={`btn btn-small btn-toggle ${tab === "metrics" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/metrics"
            onClick={() => setTab("metrics")}
          >
            {t("nav.dashMetrics")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "routing" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/routing"
            onClick={() => setTab("routing")}
          >
            {t("routing.tab")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "ai" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/ai"
            onClick={() => setTab("ai")}
          >
            {t("csvDash.tabs.ai")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "usage" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/usage"
            onClick={() => setTab("usage")}
          >
            {t("csvDash.tabs.usage")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "costcenter" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/costcenter"
            onClick={() => setTab("costcenter")}
          >
            {t("ccDash.tab")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "unassigned" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/unassigned"
            onClick={() => setTab("unassigned")}
          >
            {t("ccUnassigned.tab")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "entteams" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/entteams"
            onClick={() => setTab("entteams")}
          >
            {t("etDash.tab")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "budgets" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/budgets"
            onClick={() => setTab("budgets")}
          >
            {t("budgetsDash.tab")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "requests" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/requests"
            onClick={() => setTab("requests")}
          >
            {t("budgetReq.tab")}
            <CountBadge count={pendingRequests} label={t("budgetReq.kpiPending")} />
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "orgowners" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/orgowners"
            onClick={() => setTab("orgowners")}
          >
            {t("orgOwnerAdmin.tab")}
          </button>
          <button
            className={`btn btn-small btn-toggle ${tab === "auditlog" ? "btn-toggle-active" : ""}`}
            data-help-anchor="dashboard/auditlog"
            onClick={() => setTab("auditlog")}
          >
            {t("auditLog.tab")}
          </button>
        </div>
      </div>

      {tab === "metrics" ? (
        <Dashboard refreshKey={refreshKey} />
      ) : tab === "routing" ? (
        <Dashboard refreshKey={refreshKey} view="routing" />
      ) : tab === "costcenter" ? (
        <CostCenterDashboard refreshKey={refreshKey} />
      ) : tab === "unassigned" ? (
        <UnassignedCostCenterUsersDashboard refreshKey={refreshKey} />
      ) : tab === "entteams" ? (
        <EnterpriseTeamsDashboard refreshKey={refreshKey} />
      ) : tab === "budgets" ? (
        <BudgetsDashboard refreshKey={refreshKey} />
      ) : tab === "auditlog" ? (
        <AuditLogDashboard refreshKey={refreshKey} />
      ) : tab === "orgowners" ? (
        <OrgOwnersDashboard refreshKey={refreshKey} />
      ) : tab === "requests" ? (
        <BudgetRequestsAdmin refreshKey={refreshKey} />
      ) : (
        <CsvDashboard refreshKey={refreshKey} tab={tab as "ai" | "usage"} />
      )}
    </div>
  );
}
