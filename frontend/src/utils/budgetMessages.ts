/** Locale keys for the error codes of budget, request and schedule endpoints. */
const MESSAGES = {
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
  request_not_found: "orgReq.gone",
  request_reviewed: "orgReq.alreadyReviewed",
  exceeds_budget_limit: "schedule.err.exceedsLimit",
  budget_not_found: "schedule.err.budgetNotFound",
  unknown_user: "schedule.err.unknownUser",
  schedule_exists: "schedule.err.exists",
  schedule_not_found: "schedule.err.notFound",
  schedule_completed: "schedule.err.completed",
  schedule_read_only: "schedule.readOnly",
  schedule_no_access: "schedule.err.noAccess",
  schedule_restore_failed: "schedule.err.restoreFailed",
  nothing_to_restore: "schedule.err.nothingToRestore",
  nothing_to_run: "schedule.err.nothingToRun",
  step_in_past: "schedule.err.inPast",
  steps_order: "schedule.err.order",
  steps_overlap: "schedule.err.overlap",
  restore_first: "schedule.err.restoreFirst",
  invalid_step: "schedule.err.invalidStep",
  invalid_until: "schedule.err.invalidStep",
  invalid_timezone: "schedule.err.invalidStep",
} as const;

export function budgetMessageKey(code: string | undefined) {
  return code && code in MESSAGES ? MESSAGES[code as keyof typeof MESSAGES] : "budgetManager.failed";
}
