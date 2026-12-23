import { useI18n } from "../contexts/I18nContext";
import { useOwnerFormatters } from "./useOwnerFormatters";
import type { MemberBudgetLimit } from "../types";

/** One sentence that explains how a member's budget ceiling is made up. */
export function useBudgetLimitText() {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  return (limit: MemberBudgetLimit) => {
    const key = limit.pool_amount == null ? "orgOwner.maxBudget"
      : limit.pool_amount === 0 ? "budgetLimit.noPool"
      : limit.org_budget == null ? "budgetLimit.poolOnly"
      : "budgetLimit.orgAndPool";
    return t(key)
      .replace("{amount}", () => money(limit.amount))
      .replace("{org}", () => money(limit.org_budget ?? 0))
      .replace("{pool}", () => money(limit.pool_amount ?? 0))
      .replace("{center}", () => limit.cost_center ?? "");
  };
}
