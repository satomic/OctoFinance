package app

import (
	"fmt"
	"strings"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

// Editing and deleting enterprise budgets from the budgets dashboard
// (Python routers/data.py update_enterprise_budget / delete_enterprise_budget).

// cachedBudget returns the synced budgets snapshot of an enterprise and the budget in it.
func cachedBudget(enterprise, budgetID string) (jx.M, jx.M) {
	snapshot := Collector.LoadLatestMap("budgets", enterprise)
	if snapshot == nil {
		return nil, nil
	}
	for _, b := range jx.GetMaps(snapshot, "budgets") {
		if jx.Str(b["id"]) == budgetID {
			return snapshot, b
		}
	}
	return snapshot, nil
}

func budgetError(result jx.M, fallback string) *Resp {
	response := jx.GetMap(result, "response")
	message := jx.Str(response["message"])
	if message == "" {
		message = jx.Str(response["text"])
	}
	if message == "" {
		message = jx.Str(result["error"])
	}
	if message == "" {
		message = fallback
	}
	status := 502
	if s, ok := jx.FloatOK(result["status_code"]); ok && s >= 400 && s < 500 {
		status = int(s)
	}
	return JSONStatus(status, jx.M{"error": message, "status_code": result["status_code"]})
}

func auditBudget(action string, c *Ctx, fields jx.M) {
	details := jx.M{}
	for k, v := range fields {
		if v != nil {
			details[k] = v
		}
	}
	AuditRecord(action, AuditActor(c), details)
}

func dataUpdateBudget(c *Ctx) any {
	enterprise, budgetID := c.Path("enterprise"), c.Path("budget_id")
	body, r := c.BindMap()
	if r != nil {
		return r
	}
	snapshot, cached := cachedBudget(enterprise, budgetID)
	payload := jx.M{}
	if v, ok := body["budget_amount"]; ok && v != nil {
		amount, isNum := jx.FloatOK(v)
		if !isNum || amount < 0 {
			return JSONStatus(422, jx.M{"error": "budget_amount must be a number >= 0"})
		}
		payload["budget_amount"] = amount
	}
	if v, ok := body["prevent_further_usage"].(bool); ok {
		payload["prevent_further_usage"] = v
	}
	willAlert, hasWillAlert := body["will_alert"].(bool)
	_, hasRecipients := body["alert_recipients"]
	if hasWillAlert || (hasRecipients && body["alert_recipients"] != nil) {
		current := jx.GetMap(cached, "budget_alerting")
		if !hasWillAlert {
			willAlert = jx.Truthy(current["will_alert"])
		}
		source := jx.Strings(current["alert_recipients"])
		if hasRecipients && body["alert_recipients"] != nil {
			source = jx.Strings(body["alert_recipients"])
		}
		recipients := jx.L{}
		for _, s := range source {
			if s = strings.TrimSpace(s); s != "" {
				recipients = append(recipients, s)
			}
		}
		payload["budget_alerting"] = jx.M{"will_alert": willAlert, "alert_recipients": recipients}
	}
	if len(payload) == 0 {
		return JSONStatus(400, jx.M{"error": "Nothing to update"})
	}

	api := APIs.APIForEnterprise(enterprise)
	if api == nil {
		return JSONStatus(404, jx.M{"error": fmt.Sprintf("No API client for enterprise '%s'", enterprise)})
	}
	result := api.UpdateBudget(c.R.Context(), "enterprise", enterprise, budgetID, payload)
	_, failed := result["error"]
	var errMsg any
	if failed {
		errMsg = result["error"]
	}
	auditBudget("update_budget", c, jx.M{
		"enterprise": enterprise, "budget_id": budgetID,
		"scope": jx.GetStr(cached, "budget_scope"), "entity_name": jx.GetStr(cached, "budget_entity_name"),
		"amount": payload["budget_amount"], "prevent_further_usage": payload["prevent_further_usage"],
		"alerting": payload["budget_alerting"], "success": !failed, "error": errMsg,
	})
	if failed {
		return budgetError(result, "Failed to update budget")
	}
	if snapshot != nil && cached != nil {
		for k, v := range payload {
			cached[k] = v
		}
		Collector.SaveJSON("budgets", enterprise, snapshot)
	}
	return jx.M{"updated": true, "budget_id": budgetID}
}

func dataDeleteBudget(c *Ctx) any {
	enterprise, budgetID := c.Path("enterprise"), c.Path("budget_id")
	snapshot, cached := cachedBudget(enterprise, budgetID)
	api := APIs.APIForEnterprise(enterprise)
	if api == nil {
		return JSONStatus(404, jx.M{"error": fmt.Sprintf("No API client for enterprise '%s'", enterprise)})
	}
	result := api.DeleteBudget(c.R.Context(), "enterprise", enterprise, budgetID)
	_, failed := result["error"]
	var errMsg any
	if failed {
		errMsg = result["error"]
	}
	auditBudget("delete_budget", c, jx.M{
		"enterprise": enterprise, "budget_id": budgetID,
		"scope": jx.GetStr(cached, "budget_scope"), "entity_name": jx.GetStr(cached, "budget_entity_name"),
		"amount": cached["budget_amount"], "success": !failed, "error": errMsg,
	})
	if failed {
		return budgetError(result, "Failed to delete budget")
	}
	if snapshot != nil {
		kept := jx.L{}
		for _, b := range jx.GetMaps(snapshot, "budgets") {
			if jx.Str(b["id"]) != budgetID {
				kept = append(kept, b)
			}
		}
		snapshot["budgets"] = kept
		snapshot["total"] = len(kept)
		Collector.SaveJSON("budgets", enterprise, snapshot)
	}
	return jx.M{"deleted": true, "budget_id": budgetID}
}
