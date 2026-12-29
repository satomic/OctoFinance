import { createContext, useContext, useState, useCallback, useEffect, type ReactNode } from "react";
import type { DateRange } from "../utils/period";

const STORAGE_KEY = "octofinance-ui-state";

export interface UIState {
  currentView: "chat" | "dashboard";
  periodMode: "all" | "current_month";
  /** Month or dates picked in the personal portal; overrides periodMode there. */
  portalRange: DateRange | null;
  dashboardTab: "metrics" | "routing" | "ai" | "usage" | "costcenter" | "unassigned" | "budgets" | "requests" | "entteams" | "orgowners" | "auditlog";
  consoleOpen: boolean;
  sidebarWidth: number;
  sidebarHidden: boolean;
  sidebarCollapsed: Record<string, boolean>;
  sidebarPanelHeights: Record<string, number>;
  currentSessionId: string | null;
  dashboardSections: Record<string, boolean>;
  dashboardSelectedOrgs: string[] | null;
  dashboardDateFrom: string;
  dashboardDateTo: string;
  dashboardEnterpriseTeam: string;
  dashboardUser: string;
  // Chat
  chatModel: string;
  // CSV dashboard filters
  csvDashOrgs: string[];
  csvDashCostCenters: string[];
  csvDashProducts: string[];
  csvDashSkus: string[];
  csvDashDateFrom: string;
  csvDashDateTo: string;
  csvDashEnterpriseTeam: string;
  csvDashUser: string;
  // Cost Center dashboard filters
  ccDashEnterprise: string;
  ccDashCostCenters: string[];
  ccDashState: string;
  ccDashSearch: string;
  ccUnassignedSearch: string;
  // Budgets dashboard filters
  budgetsDashEnterprise: string;
  budgetsDashScope: string;
  budgetsDashSearch: string;
  // Enterprise teams dashboard filters
  etDashEnterprise: string;
  etDashTeams: string[];
  etDashSearch: string;
}


const DEFAULTS: UIState = {
  currentView: "chat",
  periodMode: "all",
  portalRange: null,
  dashboardTab: "metrics",
  consoleOpen: false,
  sidebarWidth: 320,
  sidebarHidden: false,
  sidebarCollapsed: {
    overview: false,
    organizations: false,
    sessions: false,
    actions: true,
  },
  sidebarPanelHeights: {},
  currentSessionId: null,
  dashboardSections: {},
  dashboardSelectedOrgs: null,
  dashboardDateFrom: "",
  dashboardDateTo: "",
  dashboardEnterpriseTeam: "",
  dashboardUser: "",
  chatModel: "",
  csvDashOrgs: [],
  csvDashCostCenters: [],
  csvDashProducts: [],
  csvDashSkus: [],
  csvDashDateFrom: "",
  csvDashDateTo: "",
  csvDashEnterpriseTeam: "",
  csvDashUser: "",
  ccDashEnterprise: "",
  ccDashCostCenters: [],
  ccDashState: "active",
  ccDashSearch: "",
  ccUnassignedSearch: "",
  budgetsDashEnterprise: "",
  budgetsDashScope: "all",
  budgetsDashSearch: "",
  etDashEnterprise: "",
  etDashTeams: [],
  etDashSearch: "",
};

interface UIStateContextValue extends UIState {
  patch: (partial: Partial<UIState>) => void;
}

const UIStateContext = createContext<UIStateContextValue>({
  ...DEFAULTS,
  patch: () => {},
});

export function UIStateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<UIState>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return { ...DEFAULTS, ...parsed };
      }
    } catch {
      // ignore
    }
    return DEFAULTS;
  });

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  const patch = useCallback((partial: Partial<UIState>) => {
    setState((prev) => ({ ...prev, ...partial }));
  }, []);

  return (
    <UIStateContext.Provider value={{ ...state, patch }}>
      {children}
    </UIStateContext.Provider>
  );
}

export function useUIState() {
  return useContext(UIStateContext);
}
