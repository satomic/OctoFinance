import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useUIState } from "../contexts/UIStateContext";
import { MyDashboard } from "./MyDashboard";
import { BudgetRequestPanel } from "./BudgetRequestPanel";
import { PeriodToggle } from "./PeriodToggle";
import { SourceCodeLink } from "./SourceCodeLink";
import { UserMenu } from "./UserMenu";
import { OwnerCostCenterDashboard } from "./OwnerCostCenterDashboard";
import { OwnerOrgDashboard, type OrgTab } from "./OwnerOrgDashboard";
import { CountBadge } from "./CountBadge";
import { useRequestPolling } from "../hooks/usePendingRequests";
import { HelpAssistant } from "./HelpAssistant";
import { flashAnchor, useNavigationHandler } from "../help/helpNavigation";
import type { PeriodQuery } from "../utils/period";
import type { AuthUser, OwnedCostCenter, OwnedOrg, UpdateInfo } from "../types";

interface Props {
  user: AuthUser;
  version?: string;
  update?: UpdateInfo;
  onLogout: () => void;
}

/**
 * Layout shown to regular (non-admin) GitHub SSO users.
 * Scoped strictly to the signed-in user's own data plus the budget request flow.
 * Budget manager accounts have no GitHub data of their own and only get the owner views.
 */
export function UserPortal({ user, version, update, onLogout }: Props) {
  const { t } = useI18n();
  const ui = useUIState();
  const periodMode = ui.periodMode ?? "all";
  const range = ui.portalRange;
  const period = useMemo<PeriodQuery>(
    () => range ? { period: "all", date_from: range.from, date_to: range.to } : { period: periodMode },
    [periodMode, range],
  );
  const isAccount = user.auth_type === "account";
  const [tab, setTab] = useState<"usage" | "budget">("usage");
  const [ownedCenters, setOwnedCenters] = useState<OwnedCostCenter[]>([]);
  const [ownedOrgs, setOwnedOrgs] = useState<OwnedOrg[]>([]);
  const [pendingRequests, setPendingRequests] = useState(0);
  const [selectedRole, setSelectedRole] = useState("");
  const [orgTab, setOrgTab] = useState<OrgTab>("usage");
  const [rolesError, setRolesError] = useState(false);
  const [rolesLoaded, setRolesLoaded] = useState(false);

  const latestLoad = useRef(0);
  useEffect(() => () => { latestLoad.current = -1; }, []);
  const loadRoles = useCallback(async () => {
    const load = ++latestLoad.current;
    const loadJson = async <T,>(url: string): Promise<T> => {
      const response = await fetch(url);
      // Signed out by an administrator or a new password
      if (response.status === 401) onLogout();
      if (!response.ok) throw new Error("Unable to load roles");
      return response.json();
    };
    const [centers, orgs] = await Promise.allSettled([
      loadJson<{ cost_centers: OwnedCostCenter[] }>("/api/me/owned-cost-centers"),
      loadJson<{ orgs: OwnedOrg[]; pending_requests: number }>("/api/me/owned-orgs"),
    ]);
    if (load !== latestLoad.current) return;
    setOwnedCenters(centers.status === "fulfilled" ? centers.value.cost_centers : []);
    setOwnedOrgs(orgs.status === "fulfilled" ? orgs.value.orgs : []);
    setPendingRequests(orgs.status === "fulfilled" ? orgs.value.pending_requests : 0);
    setRolesLoaded(true);
    setRolesError(centers.status === "rejected" || orgs.status === "rejected");
  }, [onLogout]);
  useRequestPolling(loadRoles);

  const centerRole = (center: OwnedCostCenter) => JSON.stringify(["cost_center", center.enterprise, center.id]);
  const orgRole = (org: OwnedOrg) => JSON.stringify(["org", org.org]);
  const roles = [...ownedCenters.map(centerRole), ...ownedOrgs.map(orgRole)];
  const activeRole = roles.includes(selectedRole) ? selectedRole : isAccount ? roles[0] ?? "" : "";
  const selectedCenter = ownedCenters.find((center) => centerRole(center) === activeRole);
  const selectedOrg = ownedOrgs.find((org) => orgRole(org) === activeRole);
  const centerLabel = isAccount ? t("csvDash.costCenter") : t("ccOwner.owner");
  const orgLabel = isAccount ? t("orgOwnerAdmin.colOrg") : t("orgOwner.owner");
  const orgCount = ownedOrgs.length;
  const roleCount = ownedCenters.length + ownedOrgs.length;

  const selectRole = (role: string) => {
    setSelectedRole(role);
    setOrgTab("usage");
  };
  // Opens the requests of an organization that has some, starting with the one on screen.
  const openRequests = () => {
    const org = [...(selectedOrg ? [selectedOrg] : []), ...ownedOrgs].find((entry) => entry.pending_requests > 0) ?? selectedOrg ?? ownedOrgs[0];
    setSelectedRole(orgRole(org));
    setOrgTab("requests");
  };
  const requestsRef = useRef(openRequests);
  useEffect(() => { requestsRef.current = openRequests; });

  // Links from the help assistant (and #/... URL hashes)
  useNavigationHandler(useCallback((path: string[]) => {
    const [section, item = ""] = path;
    if (section === "me" && (item === "usage" || item === "budget")) {
      if (isAccount) return false;
      setSelectedRole("");
      setTab(item);
      flashAnchor(`me/${item}`);
      return true;
    }
    if (section === "me" && item === "approvals") {
      if (orgCount === 0) return false;
      requestsRef.current();
      flashAnchor("me/approvals");
      return true;
    }
    if (section === "me" && item === "role") {
      if (roleCount === 0) return false;
      flashAnchor("me/role");
      return true;
    }
    if ((section === "toolbar" && (item === "period" || item === "feedback")) || section === "user-menu") {
      flashAnchor(path.join("/"));
      return true;
    }
    return false;
  }, [roleCount, orgCount, isAccount]));

  const helpPage = selectedCenter
    ? `Cost center owner view: ${selectedCenter.name} (${selectedCenter.enterprise})`
    : selectedOrg
    ? `Organization owner view: ${selectedOrg.org} (${selectedOrg.enterprise})`
    : isAccount ? "Budget manager account without assignments" : tab === "usage" ? "My Usage" : "Budget Requests";

  return (
    <div className="app">
      <div className="status-bar">
        <div className="status-left">
          <span className="app-title">OctoFinance</span>
          {version && <span className="app-version">v{version}</span>}
          <span className="status-dot green" />
          <span className="status-text">{t(isAccount ? "budgetManager.portalTitle" : "me.portalTitle")}</span>
        </div>
        <div className="status-right">
          {roleCount > 0 && <select
            className="cc-native-select cc-role-select"
            data-help-anchor="me/role"
            aria-label={t("ccOwner.switchRole")}
            value={activeRole}
            onChange={(event) => selectRole(event.target.value)}
          >
            {!isAccount && <option value="">{t("ccOwner.personal")}</option>}
            {ownedCenters.length > 0 && <optgroup label={centerLabel}>
              {ownedCenters.map((center) => <option key={centerRole(center)} value={centerRole(center)}>{centerLabel}: {center.name} ({center.enterprise})</option>)}
            </optgroup>}
            {ownedOrgs.length > 0 && <optgroup label={orgLabel}>
              {ownedOrgs.map((org) => <option key={orgRole(org)} value={orgRole(org)}>{orgLabel}: {org.org} ({org.enterprise}){org.pending_requests > 0 && ` · ${t("orgReq.pendingCount").replace("{count}", String(org.pending_requests))}`}</option>)}
            </optgroup>}
          </select>}
          {orgCount > 0 && <button type="button" className="btn btn-small" data-help-anchor="me/approvals" onClick={openRequests}>
            {t("orgReq.review")}
            <CountBadge count={pendingRequests} label={t("budgetReq.kpiPending")} />
          </button>}
          <PeriodToggle
            value={periodMode}
            onChange={(v) => ui.patch({ periodMode: v, portalRange: null })}
            range={range}
            onRangeChange={(portalRange) => ui.patch({ portalRange })}
          />
          {!isAccount && !selectedCenter && !selectedOrg && <div className="view-toggle">
            <button
              className={`btn btn-small btn-toggle ${tab === "usage" ? "btn-toggle-active" : ""}`}
              data-help-anchor="me/usage"
              onClick={() => setTab("usage")}
            >
              {t("me.tabUsage")}
            </button>
            <button
              className={`btn btn-small btn-toggle ${tab === "budget" ? "btn-toggle-active" : ""}`}
              data-help-anchor="me/budget"
              onClick={() => setTab("budget")}
            >
              {t("me.tabBudget")}
            </button>
          </div>}
          <SourceCodeLink update={update} />
          <a
            className="btn btn-small btn-link-icon"
            data-help-anchor="toolbar/feedback"
            href="https://github.com/satomic/OctoFinance/issues/new"
            target="_blank"
            rel="noopener noreferrer"
            title={t("nav.feedback")}
            aria-label={t("nav.feedback")}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
              <path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm9 3a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM6.92 6.085h.001a.749.749 0 1 1-1.342-.67c.169-.339.436-.701.849-.977C6.845 4.16 7.369 4 8 4a2.756 2.756 0 0 1 1.637.525c.503.377.863.965.863 1.725 0 .448-.115.83-.329 1.15-.205.307-.47.513-.692.662-.109.072-.22.138-.313.195l-.006.004a6.24 6.24 0 0 0-.26.16.952.952 0 0 0-.276.245.75.75 0 0 1-1.248-.832c.184-.264.42-.489.692-.661.103-.067.207-.132.313-.195l.007-.004c.1-.061.182-.11.258-.161a.969.969 0 0 0 .277-.245C8.96 6.514 9 6.427 9 6.25a.612.612 0 0 0-.262-.525A1.27 1.27 0 0 0 8 5.5c-.369 0-.595.09-.74.187a1.01 1.01 0 0 0-.34.398Z" />
            </svg>
            {t("nav.feedback")}
          </a>
          <UserMenu user={user} onLogout={onLogout} />
        </div>
      </div>
      <div className="app-body">
        <main className="main-content">
          <div className="unified-dashboard">
            {rolesError && <p className="settings-error" role="alert">{t("ccOwner.loadFailed")}</p>}
            {selectedCenter ? <OwnerCostCenterDashboard key={activeRole} center={selectedCenter} centers={ownedCenters} period={period} isAccount={isAccount} />
              : selectedOrg ? <OwnerOrgDashboard key={activeRole} org={selectedOrg} orgs={ownedOrgs} period={period} isAccount={isAccount} tab={orgTab} onTabChange={setOrgTab} />
              : isAccount ? rolesLoaded && !rolesError && <div className="dashboard-empty">{t("budgetManager.noScopes")}</div>
              : tab === "usage" ? <MyDashboard period={period} /> : <BudgetRequestPanel />}
          </div>
        </main>
      </div>
      <HelpAssistant isAdmin={false} page={helpPage} />
    </div>
  );
}
