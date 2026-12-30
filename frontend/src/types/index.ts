export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  toolCalls?: ToolCallInfo[];
}

export interface ToolCallInfo {
  id: string;
  name: string;
  status: "running" | "complete";
}

export interface OrgInfo {
  login: string;
  avatar_url?: string;
  description?: string;
  has_copilot: boolean;
  plan_type?: string;
  price_per_seat?: number;
  total_seats?: number;
  active_seats?: number;
  enterprise?: string;
  pat_user?: string;
  host?: string;
  /** No longer accessible to any PAT (deleted/left); its data is kept as history and not synced */
  archived?: boolean;
}

export interface PATInfo {
  id: string;
  label: string;
  token_masked: string;
  user_login: string;
  user_avatar: string;
  orgs: string[];
  /** PAT owner's role per org ("admin" | "member"); absent when unknown */
  org_roles?: Record<string, string>;
  enterprise_slugs: string[];
  include_organizations: boolean;
  /** "github.com" or "<subdomain>.ghe.com" */
  host?: string;
  created_at: string;
  last_synced_at: string;
  /** Result of the last token check (set by every sync) */
  credential?: CredentialCheck;
}

export type CredentialState = "ok" | "expiring" | "invalid" | "forbidden" | "unreachable";

export interface CredentialCheck {
  state: CredentialState;
  status: number | null;
  detail: string;
  expires_at: string | null;
  checked_at: string;
}

export interface CredentialProblem extends CredentialCheck {
  pat_id: string;
  label: string;
  user_login: string;
  host: string;
}

export interface SyncRun {
  trigger: "manual" | "scheduled" | "startup" | "chat" | "pat_change";
  started_at: string;
  finished_at: string;
  status: "success" | "failed";
  error_count: number;
  warning_count: number;
  errors: string[];
}

export interface SyncHealth {
  sync: {
    last_run: SyncRun | null;
    last_success_at: string | null;
    cron: string;
    cron_description: string;
  };
  credential_problems: CredentialProblem[];
}

export interface Overview {
  total_organizations: number;
  orgs_with_copilot: number;
  total_seats: number;
  total_active_seats: number;
  total_inactive_seats: number;
  utilization_pct: number;
  monthly_cost: number;
  monthly_waste: number;
  annual_waste: number;
}

export interface Recommendation {
  id: string;
  timestamp: string;
  org: string;
  type: string;
  affected_users: string[];
  description: string;
  estimated_monthly_savings: number;
  status: string;
}

export interface SSEEvent {
  type: "delta" | "message" | "tool_start" | "tool_complete" | "error" | "thinking_delta" | "usage";
  content: string;
  tool_call_id?: string;
  detail?: string;
}

export interface SessionInfo {
  session_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}

export interface ConsoleEntry {
  id: string;
  timestamp: number;
  type: "tool_start" | "tool_complete" | "thinking" | "usage" | "error" | "user" | "assistant" | "sync";
  title: string;
  detail?: string;
}

// Dashboard types
export interface DashboardKPI {
  total_seats: number;
  active_seats: number;
  inactive_seats: number;
  utilization_pct: number;
  monthly_cost: number;
  monthly_waste: number;
}

export interface SeatRecord {
  user: string;
  avatar: string;
  org: string;
  plan_type: string;
  created_at: string;
  last_activity_at: string | null;
  last_activity_editor: string | null;
  pending_cancellation_date: string | null;
  team: string;
}

export interface SeatInfo {
  breakdown: { pending_invitation: number; pending_cancellation: number; added_this_cycle: number };
  plans: Record<string, number>;
  features: Record<string, string>;
  seats: SeatRecord[];
}

/** How GitHub-hosted model requests were routed (usage metrics `model_selection_mode`). */
export type ModelSelectionMode =
  | "user_selected" | "product_selected" | "auto"
  | "fusion_standard" | "fusion_high" | "fusion_max" | "fusion_fast"
  | "unknown" | string;

export interface RoutingTokenCounts { requests: number; prompt_tokens: number; output_tokens: number }

/** Copilot Fusion / Auto routing, from `totals_by_client[].totals_by_model[]` (server-side). */
export interface ModelRoutingSection {
  available: boolean;
  total_requests: number;
  fusion_requests: number;
  auto_requests: number;
  custom_model_requests: number;
  /** ai_credits is null when billing has no counterpart (product_selected, unknown, or a user/team filter). */
  modes: (RoutingTokenCounts & { mode: ModelSelectionMode; ai_credits: number | null })[];
  models: (RoutingTokenCounts & { mode: ModelSelectionMode; model: string; custom_requests: number })[];
  clients: { client: string; requests: number; fusion_requests: number }[];
  daily: { day: string; requests: Record<string, number> }[];
}

/** Local BYOK in Copilot CLI and the Copilot app, from `totals_by_local_byok` (client telemetry, a lower bound). */
export interface ByokSection {
  available: boolean;
  total_requests: number;
  cli_requests: number;
  app_requests: number;
  active_users: number;
  kinds: (RoutingTokenCounts & { byok_kind: string; surface: string; prompts: number })[];
  daily: { day: string; users: number; requests: number }[];
  users: { user: string; byok_requests: number; byok_days: number; cli_requests: number; app_requests: number; kinds: string[] }[];
}

export interface DashboardData {
  kpi: DashboardKPI;
  seat_info: SeatInfo;
  daily_trend: {
    day: string; dau: number; wau: number; mau: number;
    chat_users: number; agent_users: number;
    interactions: number; code_gen: number; code_accept: number;
    loc_suggested: number; loc_accepted: number;
  }[];
  feature_usage: { feature: string; interactions: number; code_gen: number; code_accept: number; loc_suggested: number; loc_accepted: number }[];
  /** interactions come from client telemetry and include local BYOK prompts; hosted_requests counts GitHub-hosted model requests only. */
  model_usage: { model: string; interactions: number; code_gen: number; code_accept: number; loc_suggested: number; loc_accepted: number; hosted_requests?: number; ai_credits: number }[];
  ide_usage: { ide: string; interactions: number; code_gen: number; code_accept: number; loc_suggested: number; loc_accepted: number }[];
  language_usage: { language: string; code_gen: number; code_accept: number; loc_suggested: number; loc_accepted: number }[];
  code_completions: { language: string; suggestions: number; acceptances: number; lines_suggested: number; lines_accepted: number; engaged_users: number }[];
  ai_credit_detail: { model: string; gross_qty: number; discount_qty: number; net_qty: number; gross_amount: number; net_amount: number }[];
  ai_credit_period: string;
  model_routing?: ModelRoutingSection;
  byok?: ByokSection;
  chat_stats: { ide_chats: number; ide_copy_events: number; ide_insertion_events: number; dotcom_chats: number; pr_summaries: number };
  top_users: { user: string; interactions: number; code_gen: number; code_accept: number; loc_suggested: number; loc_accepted: number; days_active: number; used_agent: boolean; used_chat: boolean }[];
  orgs: string[];
  enterprise_teams: EnterpriseTeamOption[];
  selected_enterprise_team: string | null;
  team_filtered: boolean;
  team_member_count: number | null;
  users: string[];
  selected_user: string | null;
  date_range: { start: string; end: string };
}

export interface AiUsageMetricValues {
  input?: number | null;
  output?: number | null;
  cache_read?: number | null;
  cache_write?: number | null;
}

export interface AiUsageRecord extends AiUsageMetricValues {
  user: string;
  org: string;
  cost_center: string;
  requests: number;
  gross_amount: number;
  net_amount: number;
  days_active: number;
  quota: number;
  usage_pct: number;
  models: { model: string; requests: number }[];
}

export interface AiUsage {
  has_data: boolean;
  latest_date: string | null;
  users: AiUsageRecord[];
  daily_trend: { day: string; requests: number; amount: number; active_users: number }[];
  model_breakdown: { model: string; requests: number; amount: number; user_count: number }[];
  org_breakdown: { org: string; requests: number; amount: number; user_count: number }[];
  cost_center_breakdown: { cost_center: string; requests: number; amount: number; user_count: number }[];
  total_requests: number;
  total_cost: number;
}

export interface CsvTypeInfo {
  has_data: boolean;
  latest_date: string | null;
  earliest_date: string | null;
  file_count: number;
  total_records: number;
  orgs: string[];
  user_count: number;
}

export interface CsvInfo {
  ai_usage: CsvTypeInfo;
  usage_report: CsvTypeInfo;
}

export interface CsvUploadResult {
  status?: "ok" | "no_new_data";
  csv_type?: "ai_usage" | "usage_report";
  date_range?: { start: string; end: string };
  total_rows?: number;
  new_rows?: number;
  replaced_rows?: number;
  stored_rows?: number;
  file_saved?: string;
  error?: string;
  /** Known refusals ("unreadable_date") and the offending value. */
  code?: string;
  value?: string;
  status_code?: number;
}

export interface CsvFetchStartResult {
  status: "started" | "already_syncing" | "error";
  job_id?: string;
  enterprises?: string[];
  csv_types?: string[];
  date_range?: { start: string; end: string };
  error?: string;
}

export interface CsvFetchJob {
  job_id: string;
  running: boolean;
  step: number;
  total_steps: number;
  phase: string;
  started_at: string | null;
  finished_at: string | null;
  date_range: { start: string; end: string } | null;
  enterprises: string[];
  new_rows: number;
  results: Array<{
    enterprise: string;
    csv_type?: "ai_usage" | "usage_report";
    total_rows?: number;
    new_rows?: number;
    replaced_rows?: number;
    stored_rows?: number;
    date_range?: { start: string; end: string } | null;
    error?: string;
  }>;
  errors: Array<{ enterprise: string; csv_type?: string; error?: string }>;
}

// CSV Dashboard types
export interface AiUsageSection {
  has_data: boolean;
  date_range: { start: string; end: string };
  kpi: AiUsageMetricValues & { total_requests: number; total_cost: number; unique_users: number; unique_orgs: number };
  daily_trend: (AiUsageMetricValues & { day: string; requests: number; amount: number; active_users: number })[];
  model_breakdown: (AiUsageMetricValues & { model: string; requests: number; amount: number; user_count: number })[];
  org_breakdown: (AiUsageMetricValues & { org: string; requests: number; amount: number; user_count: number })[];
  cost_center_breakdown: (AiUsageMetricValues & { cost_center: string; requests: number; amount: number; user_count: number })[];
  users: AiUsageRecord[];
}

export interface UsageReportUser {
  user: string;
  org: string;
  cost_center: string;
  gross_amount: number;
  net_amount: number;
  quantity: number;
  days_active: number;
  skus: { sku: string; amount: number }[];
}

export interface UsageReportSection {
  has_data: boolean;
  date_range: { start: string; end: string };
  kpi: { total_gross: number; total_net: number; total_discount: number; unique_users: number; unique_orgs: number };
  daily_trend: { day: string; gross_amount: number; net_amount: number; active_users: number }[];
  product_breakdown: { product: string; gross_amount: number; net_amount: number; quantity: number; user_count: number }[];
  sku_breakdown: { sku: string; gross_amount: number; net_amount: number; quantity: number; user_count: number }[];
  org_breakdown: { org: string; gross_amount: number; net_amount: number; user_count: number }[];
  cost_center_breakdown: { cost_center: string; gross_amount: number; net_amount: number; user_count: number }[];
  users: UsageReportUser[];
}

export interface CsvDashboardData {
  ai_usage: AiUsageSection;
  usage_report: UsageReportSection;
  selected_enterprise_team: string | null;
  filters: {
    orgs: string[];
    cost_centers: string[];
    products: string[];
    skus: string[];
    users: string[];
    enterprise_teams: EnterpriseTeamOption[];
  };
}

// Cost Center dashboard types
export interface CostCenterMember {
  login: string;
  avatar_url: string;
  html_url: string;
  source_type: "User" | "Org" | "Team";
  source_name: string;
}

export interface CostCenter {
  id: string;
  name: string;
  state: "active" | "archived";
  resources: { type: string; name: string }[];
  members: CostCenterMember[];
  member_count: number;
  ai_credit_pool_enabled?: boolean;
  ai_credit_pool_state?: { target_amount: number | null; current_amount: number | null } | null;
}

export interface UserCostCenterEntry {
  login: string;
  avatar_url: string;
  html_url: string;
  cost_centers: { name: string; id: string; source_type: string; source_name: string }[];
}

export interface CostCenterShareInfo {
  cc_id: string;
  cc_name: string;
  token: string;
  mode: "public" | "password";
  url: string;
  created_at: string;
  updated_at: string;
}

export interface CostCenterDashboardData {
  enterprises: { slug: string; name: string }[];
  selected_enterprise: string;
  enterprise_name: string;
  cost_centers: CostCenter[];
  total_cost_centers: number;
  total_unique_members: number;
  user_map: UserCostCenterEntry[];
  no_data: boolean;
}

export interface CostCenterOption {
  id: string;
  name: string;
  state: "active" | "archived";
  member_count: number;
}

export interface OwnedCostCenter {
  enterprise: string;
  id: string;
  name: string;
}

export interface OwnedOrg {
  org: string;
  enterprise: string;
  /** Budget requests of members waiting for a decision; 0 when the user can only view. */
  pending_requests: number;
}

/** A person without a GitHub account who manages budgets of the assigned scopes. */
export interface BudgetManagerAccount {
  username: string;
  display_name: string;
  enabled: boolean;
  access: "edit" | "view";
  orgs: string[];
  cost_centers: { enterprise: string; id: string }[];
  must_change_password: boolean;
  created_by: string;
  created_at: string;
}

export type MemberBudgetLimitMode = "none" | "org_budget" | "org_budget_and_pool";

/** Ceiling for one member's individual budget; pool_amount is null when the credit pool is not counted. */
export interface MemberBudgetLimit {
  amount: number;
  org_budget: number | null;
  pool_amount: number | null;
  cost_center: string | null;
}

export interface OwnerUserBudget {
  login: string;
  can_edit: boolean;
  limit: MemberBudgetLimit | null;
  budgets: { id: string; amount: number; consumed_amount: number | null; remaining_amount: number | null; prevent_further_usage: boolean }[];
}

export interface OwnerOrgBudget {
  id: string;
  amount: number;
  consumed_amount: number | null;
  remaining_amount: number | null;
  usage_pct: number | null;
  prevent_further_usage: boolean;
}

export interface OrgOwnerDashboardData {
  org: string;
  enterprise: string;
  owners: { login: string; avatar_url?: string }[];
  members: { login: string; avatar_url?: string }[];
  member_count: number;
  synced_at: string | null;
  period: { mode: string; start: string; end: string };
  usage_scope: "billed" | "members";
  ai_usage: OwnerDashboardData["ai_usage"];
  usage: OwnerDashboardData["usage"];
  org_budgets: OwnerOrgBudget[];
  /** An administrator allows changing the org budget itself, and it can be changed right now. */
  can_edit_org_budget: boolean;
  member_budget_limit: MemberBudgetLimitMode;
  budget_status: "live" | "unavailable";
  budget_checked_at: string | null;
  budget_read_only_reason: "view_only" | "budgets_unavailable" | "org_budget_missing" | null;
  user_budgets: OwnerUserBudget[];
}

export interface OrgOwnerAdminEntry {
  org: string;
  enterprise: string | null;
  synced: boolean;
  synced_at: string | null;
  owners: { login: string; avatar_url?: string }[];
  member_count: number;
  enabled: boolean;
  org_budget_editable: boolean;
  updated_by: string | null;
  updated_at: string | null;
  org_budgets: OwnerOrgBudget[];
}

export interface OwnerDashboardData {
  enterprise: string;
  cost_center: CostCenter;
  period: { mode: string; start: string; end: string };
  credit_status: "live" | "cached" | "unavailable";
  credit_error: string | null;
  credit_checked_at: string | null;
  ambiguous_billing_scope: boolean;
  cap_verified: boolean;
  budget_status: "live" | "unavailable";
  budget_read_only_reason: "view_only" | "cap_off" | "cap_unknown" | "budgets_unavailable" | null;
  user_budgets: OwnerUserBudget[];
  ai_usage: {
    has_data: boolean;
    date_range?: { start: string; end: string };
    kpi?: AiUsageMetricValues & { total_requests: number; total_cost: number; unique_users: number };
    daily_trend?: (AiUsageMetricValues & { day: string; requests: number; amount: number })[];
    model_breakdown?: (AiUsageMetricValues & { model: string; requests: number; amount: number })[];
    users?: (AiUsageMetricValues & { user: string; requests: number; gross_amount: number; net_amount: number; days_active: number })[];
  };
  usage: {
    has_data: boolean;
    date_range?: { start: string; end: string };
    kpi?: { total_gross: number; total_net: number; total_discount: number; unique_users: number };
    users?: { user: string; gross_amount: number; net_amount: number }[];
  };
}

export interface UnassignedCostCenterUser {
  login: string;
  avatar_url: string;
  html_url: string;
  orgs: string[];
  teams: string[];
  plan_types: string[];
  last_activity_at: string;
  last_activity_editor: string;
  seat_count: number;
}

export interface UnassignedCostCenterUsersData {
  enterprises: { slug: string; name: string }[];
  selected_enterprise: string;
  enterprise_name: string;
  cost_centers: CostCenterOption[];
  unassigned_users: UnassignedCostCenterUser[];
  total_unassigned: number;
  total_copilot_users: number;
  assigned_user_count: number;
  orgs: string[];
  no_data: boolean;
}

export interface AssignCostCenterUsersResult {
  status?: string;
  error?: string;
  enterprise?: string;
  cost_center?: { id: string; name: string };
  assigned_users?: string[];
}

// Budgets dashboard types
export interface Budget {
  id: string;
  budget_type: string;
  scope: string;
  entity_name: string;
  skus: string[];
  amount: number;
  consumed_amount: number | null;
  remaining_amount: number | null;
  usage_pct: number | null;
  prevent_further_usage: boolean;
  will_alert: boolean;
  alert_recipients: string[];
}

export interface BudgetsDashboardData {
  enterprises: { slug: string; name: string }[];
  selected_enterprise: string;
  enterprise_name: string;
  budgets: Budget[];
  total_budgets: number;
  total_amount: number;
  hard_limit_count: number;
  alerting_count: number;
  scope_breakdown: { scope: string; count: number; amount: number }[];
  scopes: string[];
  live?: boolean;
  period?: string;
  current_month?: { start: string; end: string };
  total_consumed: number;
  total_remaining: number;
  tracked_budgets: number;
  no_data: boolean;
}

// ---------------------------------------------------------------------------
// Enterprise teams dashboard
// ---------------------------------------------------------------------------

export interface EnterpriseTeamMember {
  login: string;
  avatar_url: string;
  html_url: string;
  has_seat: boolean;
  orgs: string[];
  plan_types: string[];
  assigning_teams: { name: string; scope: "enterprise" | "organization" }[];
  last_activity_at: string;
  last_activity_editor: string;
  interactions: number;
  code_acceptances: number;
  loc_added: number;
  active_days: number;
  last_active_day: string;
  ai_requests: number;
  ai_net_amount: number;
  cost_centers: string[];
}

export interface EnterpriseTeam {
  id: number | null;
  slug: string;
  name: string;
  description: string;
  html_url: string;
  group_name: string;
  organization_selection_type: string;
  organizations: string[];
  members: EnterpriseTeamMember[];
  member_count: number;
  seat_count: number;
  no_seat_count: number;
  active_member_count: number;
  interactions: number;
  loc_added: number;
  ai_requests: number;
  ai_net_amount: number;
  seat_cost: number;
}

export interface EnterpriseTeamsTotals {
  total_teams: number;
  shown_teams: number;
  total_unique_members: number;
  members_with_seat: number;
  members_without_seat: number;
  total_seat_users: number;
  unassigned_seat_users: number;
  coverage_pct: number;
  ai_net_amount: number;
  seat_cost: number;
  price_per_seat: number;
}

export interface EnterpriseTeamsDashboardData {
  enterprises: { slug: string; name: string }[];
  selected_enterprise: string;
  enterprise_name: string;
  teams: EnterpriseTeam[];
  all_teams: { slug: string; name: string }[];
  orgs: string[];
  totals: EnterpriseTeamsTotals;
  unassigned_seat_users: EnterpriseTeamMember[];
  ai_usage_available: boolean;
  no_data: boolean;
}

export interface ChatModel {
  id: string;
  name: string;
  multiplier: number | null;
  is_premium: boolean | null;
  supported_reasoning_efforts: string[] | null;
  default_reasoning_effort: string | null;
}

export interface EnterpriseTeamOption {
  slug: string;
  name: string;
  enterprise: string;
  member_count: number;
}

// ---------------------------------------------------------------------------
// Auth / identity
// ---------------------------------------------------------------------------

export interface AuthUser {
  login: string;
  name: string;
  avatar_url: string;
  /** "account" is a budget manager account: local, without a GitHub identity. */
  auth_type: "local" | "github" | "account";
  must_change_password?: boolean;
  is_admin: boolean;
  github_id?: number | null;
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string;
  checked_at: string | null;
  error: string | null;
}

export interface AuthStatus {
  setup_required: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  is_admin: boolean;
  github_enabled: boolean;
  version?: string;
  update?: UpdateInfo;
}

export interface ChatAuthStatus {
  source?: { kind: "settings" | "env" | "pat" | "cli_login"; detail: string; token_masked: string };
  requested_host?: string;
  authenticated: boolean;
  login?: string;
  host?: string;
  fallback_used?: boolean;
  error?: string;
  models_available?: number | null;
  models_error?: string;
}

export interface ChatAuthResponse {
  config: { token_set: boolean; token_masked: string; host: string };
  status: ChatAuthStatus;
}

export interface GithubOAuthConfig {
  client_id: string;
  client_secret_set: boolean;
  client_secret_masked: string;
  callback_url: string;
  admins: string[];
  allow_all_users: boolean;
  host: string;
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// Budget requests
// ---------------------------------------------------------------------------

export type BudgetRequestStatus = "pending" | "approved" | "rejected";

export interface BudgetRequestHistoryEntry {
  action: string;
  by: string;
  at: string;
  amount?: number | null;
  comment?: string;
}

export interface GithubBudgetSync {
  status: "created" | "updated" | "failed" | "skipped";
  entity_type?: string;
  entity_name?: string;
  budget_id?: string;
  amount?: number;
  scope?: string;
  error?: string;
  reason?: string;
  synced_at?: string;
}

export type UserRequestType = "budget" | "cost_center";

/** A cost center the user could join or leave. */
export interface SelectableCostCenter {
  id: string;
  name: string;
  enterprise: string;
  enterprise_name: string;
  state: string;
  ai_credit_pool_enabled: boolean;
  member_count: number;
  is_member: boolean;
  is_direct: boolean;
  /** Membership inherited via an org/team resource — cannot be changed per user. */
  locked: boolean;
  source: string;
  source_name: string;
}

export interface MyCostCentersData {
  enterprises: { slug: string; name: string }[];
  cost_centers: SelectableCostCenter[];
}

export interface CostCenterPlanEntry {
  id: string;
  name: string;
  enterprise: string;
}

/** A user belongs to at most one cost center, so a request is a single move. */
export interface CostCenterPlan {
  from: CostCenterPlanEntry | null;
  to: CostCenterPlanEntry | null;
}

export interface CostCenterSyncResult {
  status: "applied" | "partial" | "failed" | "noop" | "skipped";
  added: CostCenterPlanEntry[];
  removed: CostCenterPlanEntry[];
  errors: { cost_center?: string; id?: string; action?: string; error: string }[];
  reassigned?: unknown[];
  error?: string | null;
  message?: string;
  reason?: string;
  synced_at?: string;
}

export interface BudgetRequest {
  id: string;
  request_type: UserRequestType;
  user_login: string;
  user_name: string;
  avatar_url: string;
  requested_amount: number | null;
  approved_amount: number | null;
  currency: string;
  org: string;
  cost_center_id: string;
  cost_center_plan: CostCenterPlan | null;
  cost_center_result?: CostCenterSyncResult | null;
  reason: string;
  status: BudgetRequestStatus;
  created_at: string;
  updated_at: string;
  reviewed_by: string;
  reviewed_at: string;
  review_comment: string;
  history: BudgetRequestHistoryEntry[];
  github_budget?: GithubBudgetSync | null;
}

export interface BudgetAuditEntry {
  request_id: string;
  request_type: UserRequestType;
  user_login: string;
  avatar_url: string;
  requested_amount: number;
  org: string;
  cost_center_plan: CostCenterPlan | null;
  reason: string;
  action: string;
  by: string;
  at: string;
  amount: number | null;
  comment: string;
  github_budget_status?: string | null;
  github_budget_error?: string | null;
}

/** A budget as reported by the GitHub Billing Budgets API. */
export interface UserBudget {
  id: string;
  scope: string;
  entity_type: string;
  entity_name: string;
  target_name: string;
  skus: string[];
  amount: number;
  consumed_amount: number | null;
  remaining_amount: number | null;
  usage_pct: number | null;
  prevent_further_usage: boolean;
  will_alert: boolean;
}

export interface MyCostCenter {
  id: string;
  name: string;
  enterprise: string;
  enterprise_name: string;
  state: string;
  ai_credit_pool_enabled: boolean;
  member_count: number;
  membership_source: string;
  membership_source_name: string;
  resources: { type: string; name: string }[];
  budget: UserBudget | null;
}

export interface BudgetRequestsData {
  requests: BudgetRequest[];
  is_admin: boolean;
  summary: {
    total: number;
    pending: number;
    approved: number;
    rejected: number;
    approved_amount: number;
    pending_amount: number;
    budget_requests: number;
    cost_center_requests: number;
  };
}

// ---------------------------------------------------------------------------
// Personal ("me") dashboard
// ---------------------------------------------------------------------------

export interface MySeat {
  org: string;
  plan_type: string;
  price_per_seat: number;
  created_at: string;
  last_activity_at: string;
  last_activity_editor: string;
  days_inactive: number | null;
  assigning_team: string;
  pending_cancellation_date: string | null;
}

export interface MyDashboardData {
  profile: AuthUser;
  seats: MySeat[];
  seat_summary: { seat_count: number; monthly_seat_cost: number; orgs: string[] };
  activity: {
    has_data: boolean;
    orgs: string[];
    kpi: {
      total_interactions: number;
      code_generated: number;
      code_accepted: number;
      acceptance_rate: number;
      active_days: number;
    };
    daily_trend: { day: string; interactions: number; generated: number; accepted: number }[];
    feature_breakdown: { feature: string; interactions: number; generated: number; accepted: number }[];
    language_breakdown: { language: string; generated: number; accepted: number; loc_added: number }[];
    model_breakdown: { model: string; generated: number; accepted: number }[];
    editor_breakdown: { ide: string; interactions: number; generated: number; accepted: number }[];
  };
  ai_usage: {
    has_data: boolean;
    org?: string;
    cost_center?: string;
    date_range: { start?: string; end?: string };
    kpi: AiUsageMetricValues & {
      total_requests: number;
      total_cost: number;
      net_cost: number;
      quota: number;
      usage_pct: number;
      active_days: number;
      models_used: number;
    };
    daily_trend: (AiUsageMetricValues & { day: string; requests: number; amount: number })[];
    model_breakdown: (AiUsageMetricValues & { model: string; requests: number; amount: number })[];
  };
  spend: {
    has_data: boolean;
    date_range: { start?: string; end?: string };
    kpi: { total_gross: number; total_net: number; active_days: number };
    daily_trend: { day: string; gross_amount: number; net_amount: number }[];
    sku_breakdown: { sku: string; gross_amount: number; net_amount: number; quantity: number }[];
    product_breakdown: { product: string; gross_amount: number; net_amount: number; quantity: number }[];
  };
  period: { mode: "all" | "current_month"; date_from: string; date_to: string; label: string };
  budget: {
    live: boolean;
    personal: UserBudget | null;
    universal: UserBudget | null;
    effective: UserBudget | null;
    effective_source: "personal" | "universal" | null;
    amount: number;
    consumed: number;
    consumed_source: "github" | "usage_data";
    remaining: number | null;
    usage_pct: number | null;
    error?: string;
  };
  cost_centers: MyCostCenter[];
  totals: {
    monthly_seat_cost: number;
    ai_credit_cost: number;
    estimated_total: number;
    budget_amount: number;
    budget_remaining: number | null;
  };
  budget_requests: BudgetRequest[];
  has_any_data: boolean;
}

export interface SavedPrompt {
  id: string;
  title: string;
  prompt: string;
  owner: string;
  shared: boolean;
  is_owner: boolean;
  use_count: number;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

// ---------------------------------------------------------------------------
// Scheduled budget changes
// ---------------------------------------------------------------------------

export type ScheduleRepeat = "once" | "weekly" | "monthly";

export interface ScheduleStep {
  /** One-time plans: `YYYY-MM-DDTHH:MM` in the plan's time zone. */
  at?: string;
  /** Weekly: 0 (Monday) to 6. Monthly: 1 to 31, or -1 (last day) to -10. */
  day?: number;
  time?: string;
  /** null puts back the amount the budget had before the plan changed it. */
  amount: number | null;
}

export interface ScheduleDefinition {
  repeat: ScheduleRepeat;
  timezone: string;
  steps: ScheduleStep[];
  /** Last day on which a cycle may start; "" for no end. */
  until: string;
  start_now: boolean;
  note: string;
}

export interface ScheduledChange {
  at: string;
  step: number;
  amount: number | null;
}

export interface BudgetSchedule extends Omit<ScheduleDefinition, "start_now"> {
  id: string;
  enterprise: string;
  target: { type: "user" | "budget"; login?: string; budget_id?: string; scope?: string; name?: string };
  status: "active" | "paused" | "completed";
  next: { at: string; step: number } | null;
  upcoming: ScheduledChange[];
  /** Present while the plan has changed the budget and may still put it back; null amount: there was no budget. */
  original?: { amount: number | null };
  retry?: { attempts: number; at: string; error: string };
  /** Newest first. */
  history: {
    at: string;
    scheduled_for: string;
    step: number;
    status: "applied" | "skipped" | "missed" | "blocked" | "failed";
    amount?: number | null;
    previous_amount?: number | null;
    error?: string;
  }[];
  can_edit: boolean;
  updated_by: string;
}
