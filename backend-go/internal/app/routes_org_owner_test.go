package app

import (
	"testing"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func TestOrgBudgetsMatchOrgScopeAICreditsAndTightestLimit(t *testing.T) {
	budget := func(scope, entity, sku string, amount any) jx.M {
		return jx.M{"budget_scope": scope, "budget_entity_name": entity, "budget_product_sku": sku, "budget_amount": amount}
	}
	budgets := []jx.M{
		budget("organization", "Acme", "ai_credits", 300.0),
		budget("organization", "acme", "ai_credits", 120.0),
		budget("organization", "acme", "actions", 10.0),
		budget("organization", "other", "ai_credits", 5.0),
		budget("enterprise", "acme", "ai_credits", 1.0),
		{"budget_scope": "organization", "budget_entity_name": "ACME", "budget_product_skus": []any{"ai_credits"}, "budget_amount": 200.0},
	}
	matched := OrgBudgets(budgets, "ACME")
	if len(matched) != 3 {
		t.Fatalf("OrgBudgets matched %d budgets, want 3", len(matched))
	}
	if limit := OrgBudgetLimit(matched); limit != 120.0 {
		t.Errorf("OrgBudgetLimit = %v, want 120", limit)
	}
	if limit := OrgBudgetLimit(nil); limit != nil {
		t.Errorf("OrgBudgetLimit(nil) = %v, want nil", limit)
	}
}
