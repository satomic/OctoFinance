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

func TestMemberBudgetLimitAddsPoolOfBillingCostCenter(t *testing.T) {
	center := func(name, source string, capOn bool, credits any) jx.M {
		return jx.M{"name": name, "state": "active", "ai_credit_pool_enabled": capOn,
			"ai_credit_pool_state": jx.M{"target_amount": credits},
			"members":              []any{jx.M{"login": "Bob", "source_type": source}}}
	}
	centers := []jx.M{center("team", "Team", true, 100.0), center("direct", "User", true, 11700.0)}
	billing := BillingCostCenter(centers, "bob")
	if billing["name"] != "direct" {
		t.Fatalf("BillingCostCenter = %v, want direct", billing["name"])
	}
	for _, tc := range []struct {
		name   string
		mode   string
		org    any
		center jx.M
		amount float64
		pool   any
	}{
		{"org only", LimitOrg, 2000.0, billing, 2000, nil},
		{"org and pool", LimitOrgAndPool, 2000.0, billing, 2117, 117.0},
		{"cap off", LimitOrgAndPool, 2000.0, center("off", "User", false, 11700.0), 2000, 0.0},
		{"no cost center", LimitOrgAndPool, 2000.0, nil, 2000, 0.0},
		{"no org budget", LimitOrgAndPool, nil, billing, 117, 117.0},
	} {
		limit := MemberBudgetLimit(tc.mode, tc.org, tc.center)
		if limit["amount"] != tc.amount || limit["pool_amount"] != tc.pool {
			t.Errorf("%s: limit = %v, want amount %v pool %v", tc.name, limit, tc.amount, tc.pool)
		}
	}
	if limit := MemberBudgetLimit(LimitNone, 2000.0, billing); limit != nil {
		t.Errorf("LimitNone = %v, want nil", limit)
	}
}
