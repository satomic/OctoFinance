import { useState, useEffect, useCallback } from "react";
import type { OrgInfo, Overview, Recommendation, DashboardData, CsvInfo, CsvDashboardData, CostCenterDashboardData, UnassignedCostCenterUsersData, AssignCostCenterUsersResult, BudgetsDashboardData, EnterpriseTeamsDashboardData, ChatModel, CsvUploadResult, CsvFetchStartResult, CsvFetchJob } from "../types";

export function useOrgs() {
  const [orgs, setOrgs] = useState<OrgInfo[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchOrgs = useCallback(async () => {
    try {
      const res = await fetch("/api/data/orgs");
      const data = await res.json();
      setOrgs(data.orgs || []);
    } catch {
      setOrgs([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOrgs();
  }, [fetchOrgs]);

  return { orgs, loading, refetch: fetchOrgs };
}

export function useOverview() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchOverview = useCallback(async () => {
    try {
      const res = await fetch("/api/data/overview");
      const data = await res.json();
      setOverview(data);
    } catch {
      setOverview(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  return { overview, loading, refetch: fetchOverview };
}

export function usePendingActions() {
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchPending = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/actions/pending");
      const data = await res.json();
      setRecommendations(data.recommendations || []);
    } catch {
      setRecommendations([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPending();
  }, [fetchPending]);

  const executeAction = useCallback(async (id: string) => {
    const res = await fetch("/api/actions/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recommendation_id: id }),
    });
    const result = await res.json();
    await fetchPending();
    return result;
  }, [fetchPending]);

  const rejectAction = useCallback(async (id: string) => {
    const res = await fetch("/api/actions/reject", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recommendation_id: id }),
    });
    const result = await res.json();
    await fetchPending();
    return result;
  }, [fetchPending]);

  return { recommendations, loading, refetch: fetchPending, executeAction, rejectAction };
}

export function useSync() {
  const sync = useCallback(async () => {
    await postSync("/api/sync");
  }, []);

  /** Sync only a single enterprise-scoped dataset: 'cost_centers' | 'budgets'. */
  const syncDataset = useCallback(async (dataset: "cost_centers" | "budgets") => {
    await postSync(`/api/sync/dataset/${dataset}`);
  }, []);

  return { sync, syncDataset };
}

/** POST a sync trigger, reporting a rejected request to the browser console. */
async function postSync(url: string) {
  try {
    const res = await fetch(url, { method: "POST" });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[OctoFinance][sync] ${url} failed: HTTP ${res.status} ${res.statusText} ${body}`.trim());
      return;
    }
    const data = await res.json().catch(() => null);
    if (data?.status === "error") {
      console.error(`[OctoFinance][sync] ${url} rejected: ${data.error || "unknown error"}`);
    }
  } catch (err) {
    console.error(`[OctoFinance][sync] ${url} request failed:`, err);
  }
}

/**
 * Triggers a dataset-scoped sync and resolves once the background sync finishes.
 * Polls /api/health for the global is_syncing flag. Exposes a local `syncing`
 * state so a dashboard can show its own button spinner independently.
 */
export function useDatasetSync() {
  const [syncing, setSyncing] = useState(false);

  const runSync = useCallback(async (dataset: "cost_centers" | "budgets" | "enterprise_teams" | "org_owners", onDone?: () => void) => {
    setSyncing(true);
    try {
      await fetch(`/api/sync/dataset/${dataset}`, { method: "POST" }).catch(() => {});

      const started = Date.now();
      let sawSyncing = false;
      await new Promise<void>((resolve) => {
        const iv = setInterval(async () => {
          try {
            const res = await fetch("/api/health");
            const data = await res.json();
            const isSyncing = !!data.is_syncing;
            const elapsed = Date.now() - started;
            if (isSyncing) sawSyncing = true;
            // Done once we observed a sync that has finished...
            if (sawSyncing && !isSyncing) { clearInterval(iv); resolve(); return; }
            // ...or the sync was so fast/absent we never saw it (fallback after 3s)...
            if (!isSyncing && elapsed > 3000) { clearInterval(iv); resolve(); return; }
            // ...or a hard safety timeout.
            if (elapsed > 120000) { clearInterval(iv); resolve(); return; }
          } catch {
            /* ignore transient poll errors */
          }
        }, 1500);
      });
    } finally {
      setSyncing(false);
      onDone?.();
    }
  }, []);

  return { syncing, runSync };
}

export function useDashboard(selectedOrgs: string[], enterpriseTeam = "", user = "",
                             dateFrom = "", dateTo = "", refreshKey = 0) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const qp = new URLSearchParams();
      if (selectedOrgs.length > 0) qp.set("orgs", selectedOrgs.join(","));
      if (enterpriseTeam) qp.set("enterprise_team", enterpriseTeam);
      if (user) qp.set("user", user);
      if (dateFrom) qp.set("date_from", dateFrom);
      if (dateTo) qp.set("date_to", dateTo);
      const query = qp.toString();
      const res = await fetch(`/api/data/dashboard${query ? `?${query}` : ""}`);
      const json = await res.json();
      setData(json);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [selectedOrgs.join(","), enterpriseTeam, user, dateFrom, dateTo, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  return { data, loading, refetch: fetchDashboard };
}

export function useCsvInfo() {
  const [info, setInfo] = useState<CsvInfo | null>(null);

  const fetchInfo = useCallback(async () => {
    try {
      const res = await fetch("/api/data/csv-info");
      const data = await res.json();
      setInfo(data);
    } catch {
      setInfo(null);
    }
  }, []);

  useEffect(() => {
    fetchInfo();
  }, [fetchInfo]);

  const uploadCsv = useCallback(async (file: File): Promise<CsvUploadResult> => {
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetch("/api/data/upload-csv", {
      method: "POST",
      body: formData,
    });
    // A reverse proxy (e.g. nginx client_max_body_size) may reject large files
    // before they reach the backend, returning a non-JSON error page.
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      if (res.status === 413) {
        detail = "File too large — the server/proxy rejected it (HTTP 413). Increase the upload size limit (e.g. nginx client_max_body_size).";
      }
      await fetchInfo();
      return { error: detail, status_code: res.status };
    }
    let result: CsvUploadResult;
    try {
      result = await res.json();
    } catch {
      result = { error: `Unexpected non-JSON response (HTTP ${res.status}).` };
    }
    await fetchInfo();
    return result;
  }, [fetchInfo]);

  // Pull the same detail report CSVs straight from GitHub's billing reports API.
  // Generation takes minutes, so the backend runs it in the background and we
  // poll until it settles.
  const fetchCsvFromApi = useCallback(async (): Promise<CsvFetchStartResult> => {
    const res = await fetch("/api/data/fetch-csv", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!res.ok) return { status: "error", error: `HTTP ${res.status}` };
    try {
      return await res.json();
    } catch {
      return { status: "error", error: `Unexpected non-JSON response (HTTP ${res.status}).` };
    }
  }, []);

  const readCsvJob = useCallback(async (): Promise<CsvFetchJob | null> => {
    const res = await fetch("/api/data/fetch-csv/status");
    // A 401/500/proxy error is not "the job finished" — report nothing so the
    // caller keeps waiting instead of declaring a running job failed.
    if (!res.ok) return null;
    try {
      const body = (await res.json()) as CsvFetchJob;
      return typeof body?.running === "boolean" ? body : null;
    } catch {
      return null;
    }
  }, []);

  // Resolves when the given job stops running. `onProgress` fires on each poll
  // so the caller can show which report is being generated.
  const pollCsvFetch = useCallback(async (
    jobId: string,
    onProgress?: (job: CsvFetchJob) => void,
  ): Promise<CsvFetchJob | null> => {
    // The backend enforces its own (configurable) timeout and always flips the
    // job to not-running, so bound this loop by loss of contact with the server
    // rather than by wall clock, which no longer has a fixed upper bound.
    let unreachable = 0;
    while (unreachable < 60) {
      await new Promise((r) => setTimeout(r, 5000));
      const job = await readCsvJob();
      if (!job) {
        unreachable += 1;
        continue;
      }
      unreachable = 0;
      // A different job means ours was superseded; stop tracking it.
      if (jobId && job.job_id !== jobId) return null;
      onProgress?.(job);
      if (!job.running) {
        await fetchInfo();
        return job;
      }
    }
    return null;
  }, [fetchInfo, readCsvJob]);

  return { info, refetch: fetchInfo, uploadCsv, fetchCsvFromApi, readCsvJob, pollCsvFetch };
}

export function useCostCenterDashboard(params: {
  enterprise: string;
  costCenters: string[];
  state: string;
  search: string;
  /** bump to re-fetch, e.g. after a sync completes */
  refreshKey?: number;
}) {
  const [data, setData] = useState<CostCenterDashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const qp = new URLSearchParams();
      if (params.enterprise) qp.set("enterprise", params.enterprise);
      if (params.costCenters.length) qp.set("cost_centers", params.costCenters.join(","));
      if (params.state) qp.set("state", params.state);
      if (params.search) qp.set("search", params.search);
      const res = await fetch(`/api/data/cost-center-dashboard?${qp}`);
      const json = await res.json();
      setData(json);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [params.enterprise, params.costCenters.join(","), params.state, params.search, params.refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return { data, loading, refetch: fetchData };
}

export function useChatModels() {
  const [models, setModels] = useState<ChatModel[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/chat/models");
        const json = await res.json();
        if (!cancelled) setModels(json.models ?? []);
      } catch {
        if (!cancelled) setModels([]);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  return models;
}

export function useEnterpriseTeamsDashboard(params: {
  enterprise: string;
  teams: string[];
  search: string;
  /** bump to re-fetch, e.g. after a sync completes */
  refreshKey?: number;
}) {
  const [data, setData] = useState<EnterpriseTeamsDashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const qp = new URLSearchParams();
      if (params.enterprise) qp.set("enterprise", params.enterprise);
      if (params.teams.length) qp.set("teams", params.teams.join(","));
      if (params.search) qp.set("search", params.search);
      const res = await fetch(`/api/data/enterprise-teams-dashboard?${qp}`);
      const json = await res.json();
      setData(json);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [params.enterprise, params.teams.join(","), params.search, params.refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return { data, loading, refetch: fetchData };
}

export function useUnassignedCostCenterUsers(params: {
  enterprise: string;
  search: string;
  /** bump to re-fetch, e.g. after a sync completes */
  refreshKey?: number;
}) {
  const [data, setData] = useState<UnassignedCostCenterUsersData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const qp = new URLSearchParams();
      if (params.enterprise) qp.set("enterprise", params.enterprise);
      if (params.search) qp.set("search", params.search);
      const res = await fetch(`/api/data/cost-center-unassigned-users?${qp}`);
      const json = await res.json();
      setData(json);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [params.enterprise, params.search, params.refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const assignUsers = useCallback(async (
    enterprise: string,
    costCenterId: string,
    users: string[],
  ): Promise<AssignCostCenterUsersResult> => {
    const res = await fetch("/api/data/cost-center-unassigned-users/assign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enterprise, cost_center_id: costCenterId, users }),
    });
    let result: AssignCostCenterUsersResult;
    try {
      result = await res.json();
    } catch {
      result = { error: `Unexpected non-JSON response (HTTP ${res.status}).` };
    }
    if (!res.ok && !result.error) {
      result.error = `HTTP ${res.status}`;
    }
    if (!result.error) {
      await fetchData();
    }
    return result;
  }, [fetchData]);

  return { data, loading, refetch: fetchData, assignUsers };
}

export function useBudgetsDashboard(params: {
  enterprise: string;
  scope: string;
  search: string;
  period?: "all" | "current_month";
  /** bump to re-fetch, e.g. after a sync completes */
  refreshKey?: number;
}) {
  const [data, setData] = useState<BudgetsDashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async (live = false) => {
    setLoading(true);
    try {
      const qp = new URLSearchParams();
      if (params.enterprise) qp.set("enterprise", params.enterprise);
      if (params.scope) qp.set("scope", params.scope);
      if (params.search) qp.set("search", params.search);
      if (params.period) qp.set("period", params.period);
      // Budgets are the one dataset where staleness is misleading, so the
      // current-month view always pulls live numbers from the GitHub API.
      if (live || params.period === "current_month") qp.set("live", "true");
      const res = await fetch(`/api/data/budgets-dashboard?${qp}`);
      const json = await res.json();
      setData(json);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [params.enterprise, params.scope, params.search, params.period, params.refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return { data, loading, refetch: fetchData };
}

export function useCsvDashboard(params: {
  orgs: string[];
  costCenters: string[];
  products: string[];
  skus: string[];
  dateFrom: string;
  dateTo: string;
  enterpriseTeam?: string;
  user?: string;
  /** bump to re-fetch, e.g. after a sync completes */
  refreshKey?: number;
}) {
  const [data, setData] = useState<CsvDashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const qp = new URLSearchParams();
      if (params.orgs.length) qp.set("orgs", params.orgs.join(","));
      if (params.costCenters.length) qp.set("cost_centers", params.costCenters.join(","));
      if (params.products.length) qp.set("products", params.products.join(","));
      if (params.skus.length) qp.set("skus", params.skus.join(","));
      if (params.dateFrom) qp.set("date_from", params.dateFrom);
      if (params.dateTo) qp.set("date_to", params.dateTo);
      if (params.enterpriseTeam) qp.set("enterprise_team", params.enterpriseTeam);
      if (params.user) qp.set("user", params.user);
      const res = await fetch(`/api/data/csv-dashboard?${qp}`);
      const json = await res.json();
      setData(json);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [params.orgs.join(","), params.costCenters.join(","), params.products.join(","), // eslint-disable-line react-hooks/exhaustive-deps
      params.skus.join(","), params.dateFrom, params.dateTo, params.enterpriseTeam, params.user, params.refreshKey]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return { data, loading, refetch: fetchData };
}
