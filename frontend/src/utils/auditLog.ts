// Turns raw audit log entries into readable, localized descriptions.

export type AuditCategory = "auth" | "settings" | "data" | "costCenter" | "orgOwner" | "budget" | "ai";

export interface AuditEntry {
  timestamp: string;
  action: string;
  actor?: string;
  [key: string]: unknown;
}

export const CATEGORY_COLORS: Record<AuditCategory, string> = {
  auth: "#8b949e",
  settings: "#d29922",
  data: "#39c5cf",
  costCenter: "#58a6ff",
  orgOwner: "#a371f7",
  budget: "#3fb950",
  ai: "#f778ba",
};

const CATEGORY_BY_ACTION: Record<string, AuditCategory> = {
  auth_setup: "auth", login: "auth", login_failed: "auth", logout: "auth", change_password: "auth",
  create_budget_manager: "settings", update_budget_manager: "settings", reset_budget_manager_password: "settings", delete_budget_manager: "settings",
  update_sso_config: "settings", add_pat: "settings", update_pat: "settings", delete_pat: "settings",
  update_sync_settings: "settings", update_chat_auth: "settings",
  start_sync: "data", upload_csv: "data", fetch_csv: "data",
  set_cost_center_share: "costCenter", delete_cost_center_share: "costCenter", set_cost_center_owner: "costCenter",
  set_cost_center_ai_credit_pool: "costCenter", assign_cost_center_users: "costCenter", owner_set_individual_budget: "costCenter",
  set_org_owner_budget_access: "orgOwner", set_org_owner_budget_limit: "orgOwner", org_owner_set_individual_budget: "orgOwner",
  set_org_budget_edit_access: "orgOwner", owner_set_org_budget: "orgOwner",
  update_budget: "budget", delete_budget: "budget",
  execute_recommendation: "ai", approve_recommendation: "ai", reject_recommendation: "ai",
  batch_remove_seats: "ai", ai_tool_write: "ai",
};

export const CATEGORY_ORDER: AuditCategory[] = ["auth", "settings", "data", "costCenter", "orgOwner", "budget", "ai"];

export function categoryOf(action: string): AuditCategory {
  return CATEGORY_BY_ACTION[action] ?? (/^budget_(request|schedule)_/.test(action) ? "budget" : "settings");
}

const str = (value: unknown) => (value === null || value === undefined ? "" : String(value));
const shortId = (value: unknown) => str(value).slice(0, 8);
export const humanize = (code: string) => code.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** Whether the change failed (a red badge is shown). */
export function isFailure(entry: AuditEntry): boolean {
  if (entry.action === "login_failed" || entry.success === false || entry.github_status === "failed") return true;
  if (entry.error) return true;
  const api = entry.api_result as Record<string, unknown> | undefined;
  return !!(api && typeof api === "object" && api.error);
}

/**
 * The locale key of the sentence for an entry, plus its placeholder values.
 * Template keys live under "auditLog.act.*"; unknown actions fall back to a humanized code.
 */
export function describe(
  entry: AuditEntry,
  money: (value: number) => string,
  scopeLabel: (scope: string) => string = (scope) => scope,
): { key: string | null; params: Record<string, string> } {
  const on = entry.enabled === true || entry.ai_credit_pool_enabled === true;
  const cc = str(entry.cost_center_name) || shortId(entry.cost_center_id);
  const amount = typeof entry.amount === "number" ? money(entry.amount) : str(entry.amount);
  const range = entry.date_range as { start?: string; end?: string } | undefined;
  const params: Record<string, string> = {
    cc,
    org: str(entry.org),
    user: str(entry.user_login || entry.login),
    amount,
    label: str(entry.label),
    previous: typeof entry.previous_amount === "number" ? money(entry.previous_amount) : str(entry.previous_amount),
    account: str(entry.username),
    dataset: str(entry.dataset),
    file: str(entry.filename),
    rows: str(entry.new_rows ?? 0),
    count: str(Array.isArray(entry.users) ? entry.users.length : Array.isArray(entry.usernames) ? entry.usernames.length : ""),
    tool: humanize(str(entry.tool)),
    range: range ? `${range.start ?? ""} ~ ${range.end ?? ""}` : "",
    target: [entry.scope ? scopeLabel(str(entry.scope)) : "", str(entry.entity_name)].filter(Boolean).join(" / ") || str(entry.login) || shortId(entry.budget_id),
  };
  const variant = (() => {
    switch (entry.action) {
      case "update_pat": return entry.token_replaced ? "update_pat_token" : "update_pat";
      case "start_sync": return entry.scope === "org" ? "start_sync_org" : entry.scope === "dataset" ? "start_sync_dataset" : "start_sync_all";
      case "set_cost_center_share": return entry.created ? "set_cost_center_share_new" : "set_cost_center_share";
      case "set_cost_center_owner":
      case "set_cost_center_ai_credit_pool":
      case "set_org_owner_budget_limit":
        if (entry.budget_limit === "org_budget_and_pool") return `${entry.action}_pool`;
        return `${entry.action}_${on || entry.budget_limit === "org_budget" ? "on" : "off"}`;
      case "set_org_budget_edit_access":
      case "set_org_owner_budget_access": return `${entry.action}_${on ? "on" : "off"}`;
      case "budget_schedule_run": return entry.result === "applied" ? entry.action : "budget_schedule_not_run";
      case "budget_request_created": return entry.request_type === "cost_center" ? "budget_request_created_cc" : "budget_request_created";
      default: return entry.action;
    }
  })();
  return { key: variant in KNOWN_TEMPLATES ? `auditLog.act.${variant}` : null, params };
}

// Every sentence template key (value unused; it only marks the key as known).
export const KNOWN_TEMPLATES: Record<string, true> = Object.fromEntries([
  "auth_setup", "login", "login_failed", "logout", "change_password",
  "create_budget_manager", "update_budget_manager", "reset_budget_manager_password", "delete_budget_manager",
  "update_sso_config", "add_pat", "update_pat", "update_pat_token", "delete_pat", "update_sync_settings", "update_chat_auth",
  "start_sync_all", "start_sync_dataset", "start_sync_org", "upload_csv", "fetch_csv",
  "set_cost_center_share", "set_cost_center_share_new", "delete_cost_center_share",
  "set_cost_center_owner_on", "set_cost_center_owner_off", "set_cost_center_ai_credit_pool_on", "set_cost_center_ai_credit_pool_off",
  "assign_cost_center_users", "owner_set_individual_budget",
  "set_org_owner_budget_access_on", "set_org_owner_budget_access_off", "set_org_owner_budget_limit_on", "set_org_owner_budget_limit_off",
  "set_org_owner_budget_limit_pool",
  "set_org_budget_edit_access_on", "set_org_budget_edit_access_off", "owner_set_org_budget",
  "org_owner_set_individual_budget", "update_budget", "delete_budget",
  "budget_request_created", "budget_request_created_cc", "budget_request_approved", "budget_request_rejected",
  "budget_request_amount_updated", "budget_request_github_resync", "budget_request_withdrawn", "budget_request_deleted",
  "budget_schedule_created", "budget_schedule_updated", "budget_schedule_paused", "budget_schedule_resumed", "budget_schedule_deleted",
  "budget_schedule_run", "budget_schedule_not_run",
  "execute_recommendation", "approve_recommendation", "reject_recommendation", "batch_remove_seats", "ai_tool_write",
].map((name) => [name, true]));

/** Fields shown with a localized label in the detail panel, in this order. */
export const DETAIL_FIELDS = [
  "enterprise", "org", "cost_center_name", "user_login", "login", "amount", "prevent_further_usage",
  "label", "host", "method", "mode", "comment", "reason", "error", "github_error", "tool",
] as const;
// Noise kept only in the raw JSON view.
export const HIDDEN_FIELDS = new Set(["timestamp", "action", "actor", "api_result", "results", "result", "success", "enabled", "ai_credit_pool_enabled", "budget_limit",
  "cost_center_id", "pat_id", "request_id", "session_id", "budget_id", "schedule_id", "recommendation_id"]);
