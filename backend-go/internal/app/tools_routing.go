package app

import (
	"strings"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

// Helpers of the get_model_routing / get_byok_usage tools (Python
// usage_tools.model_routing_result / byok_usage_result).

var routingQueryParams = []P{
	{Name: "org", Type: "string", Default: "", Desc: "Organization (or enterprise scope) name. Leave empty for every scope on the Usage Metrics dashboard."},
	{Name: "user", Type: "string", Default: "", Desc: "GitHub login to filter by. Leave empty for all users."},
	{Name: "date_from", Type: "string", Default: "", Desc: "Inclusive start day (YYYY-MM-DD). Leave empty for all cached days."},
	{Name: "date_to", Type: "string", Default: "", Desc: "Inclusive end day (YYYY-MM-DD). Leave empty for all cached days."},
}

var routingNotes = []string{
	"Requests are successful model calls that went through GitHub (one prompt can make several), not prompts.",
	"fusion_standard can include Auto Balance requests from clients without Fusion support. Copilot CLI reports Auto as Fusion (Balance -> fusion_standard, Intelligence -> fusion_high).",
	"ai_credits come from the billing API (billed as 'Fusion (High): <model>', 'Auto: <model>', or the plain model name for user_selected). They cover the billing month(s) in ai_credit_period, not the exact date range, and are null for modes with no billing counterpart and for every mode when a user filter is set (billing has no user dimension).",
	"Usage metrics measure activity, not charges; use AI credits for cost.",
}

var byokNotes = []string{
	"Local BYOK is reported from client telemetry in Copilot CLI and the Copilot app only (IDEs are not covered), so values are a lower bound.",
	"No model names are reported for local BYOK.",
	"BYOK requests are a subset of the Copilot CLI / Copilot app totals, not additional usage, and have no GitHub AI credit cost (the provider may charge).",
	"Enterprise custom models go through GitHub and are counted in get_model_routing (custom_model_requests), not here.",
}

const routingScopeNote = "Across several scopes each user-day is counted once: a user who belongs to several organizations " +
	"appears in each of their reports, so user-level records are deduplicated. A scope without a " +
	"user-level report adds its aggregated report as is."

func routingPct(part, whole float64) float64 {
	if whole == 0 {
		return 0
	}
	return jx.Round(part/whole*100, 1)
}

// routingScopes is the dashboard's scope list: organizations plus enterprise pseudo-orgs.
func routingScopes(dc *DataCollector, org string) []string {
	if org != "" {
		return []string{org}
	}
	scopes := []string{}
	for _, o := range APIs.AllOrgs() {
		scopes = append(scopes, jx.Str(o["login"]))
	}
	for _, e := range APIs.EnterprisePseudoOrgs() {
		scopes = append(scopes, EnterprisePseudoOrg(jx.Str(e["slug"])))
	}
	if len(scopes) == 0 {
		scopes = jx.SortedKeys(dc.LoadAllLatest("usage"))
	}
	return scopes
}

type routingQuery struct {
	scopes         []string
	user, from, to string
	filter         *dataMemberFilter
	load           dataLoadFn
}

func newRoutingQuery(dc *DataCollector, a Args) routingQuery {
	q := routingQuery{
		scopes: routingScopes(dc, a.Str("org")),
		user:   strings.TrimSpace(a.Str("user")),
		from:   a.Str("date_from"),
		to:     a.Str("date_to"),
		load:   dc.LoadLatestMap,
	}
	if q.user != "" {
		q.filter = dataSetFilter(jx.StrSet{strings.ToLower(q.user): {}})
	}
	return q
}

func (q routingQuery) common() jx.M {
	var user, from, to any
	if q.user != "" {
		user = q.user
	}
	if q.from != "" {
		from = q.from
	}
	if q.to != "" {
		to = q.to
	}
	return jx.M{"scopes": q.scopes, "user": user, "date_range": jx.M{"from": from, "to": to}}
}

func (q routingQuery) notes(base []string) []string {
	out := append([]string{}, base...)
	if len(q.scopes) > 1 {
		out = append(out, routingScopeNote)
	}
	return out
}

func routingTail(list jx.L, n int) jx.L {
	if len(list) > n {
		return list[len(list)-n:]
	}
	return list
}

func routingHead(list jx.L, n int) jx.L {
	if len(list) > n {
		return list[:n]
	}
	return list
}

func modelRoutingResult(dc *DataCollector, a Args) any {
	q := newRoutingQuery(dc, a)
	agg := routingAggregate(q.load, q.scopes, q.filter, q.from, q.to)
	credits, period := newDataCreditsByMode(), ""
	if q.filter == nil {
		credits, period = routingCreditsByMode(q.load, q.scopes, q.from, q.to)
	}
	r := agg.routingOutput(credits)
	total := jx.Float(r["total_requests"])
	modes := jx.L{}
	for _, m := range r["modes"].(jx.L) {
		row := jx.Copy(m.(jx.M))
		row["share_pct"] = routingPct(jx.Float(row["requests"]), total)
		modes = append(modes, row)
	}
	clients := jx.L{}
	for _, c := range r["clients"].(jx.L) {
		row := jx.Copy(c.(jx.M))
		row["fusion_share_pct"] = routingPct(jx.Float(row["fusion_requests"]), jx.Float(row["requests"]))
		clients = append(clients, row)
	}
	var creditPeriod any
	if period != "" {
		creditPeriod = period
	}
	out := q.common()
	fields := jx.M{
		"ai_credit_period":      creditPeriod,
		"available":             r["available"],
		"total_requests":        total,
		"fusion_requests":       r["fusion_requests"],
		"fusion_share_pct":      routingPct(jx.Float(r["fusion_requests"]), total),
		"auto_requests":         r["auto_requests"],
		"auto_share_pct":        routingPct(jx.Float(r["auto_requests"]), total),
		"custom_model_requests": r["custom_model_requests"],
		"modes":                 modes,
		"clients":               clients,
		"models":                routingHead(r["models"].(jx.L), 30),
		"daily":                 routingTail(r["daily"].(jx.L), 31),
		"notes":                 q.notes(routingNotes),
	}
	for k, v := range fields {
		out[k] = v
	}
	if r["available"] != true {
		out["error"] = "No model routing data (totals_by_client) in the cached usage reports for this selection. " +
			"These fields appear in Copilot usage metrics reports from late 2026; run sync_data to refresh."
	}
	return out
}

func byokUsageResult(dc *DataCollector, a Args) any {
	q := newRoutingQuery(dc, a)
	agg := routingAggregate(q.load, q.scopes, q.filter, q.from, q.to)
	b := agg.byokOutput(dataByokUsers(q.load, q.scopes, q.filter, q.from, q.to))
	clientTotal := jx.Float(b["cli_requests"]) + jx.Float(b["app_requests"])
	daily := jx.L{}
	for _, d := range b["daily"].(jx.L) {
		m := d.(jx.M)
		if jx.Float(m["requests"]) != 0 || jx.Float(m["users"]) != 0 {
			daily = append(daily, m)
		}
	}
	users := jx.L{}
	for _, u := range routingHead(b["users"].(jx.L), 50) {
		row := jx.Copy(u.(jx.M))
		row["byok_share_pct"] = routingPct(jx.Float(row["byok_requests"]), jx.Float(row["cli_requests"])+jx.Float(row["app_requests"]))
		users = append(users, row)
	}
	out := q.common()
	fields := jx.M{
		"available":                 b["available"],
		"total_requests":            b["total_requests"],
		"cli_requests":              b["cli_requests"],
		"app_requests":              b["app_requests"],
		"byok_share_of_cli_app_pct": routingPct(jx.Float(b["total_requests"]), clientTotal),
		"active_users":              b["active_users"],
		"kinds":                     b["kinds"],
		"daily":                     routingTail(daily, 31),
		"users":                     users,
		"notes":                     q.notes(byokNotes),
	}
	for k, v := range fields {
		out[k] = v
	}
	if b["available"] != true {
		out["error"] = "No BYOK data (totals_by_local_byok) in the cached usage reports for this selection. " +
			"These fields appear in Copilot usage metrics reports from late 2026; run sync_data to refresh."
	}
	return out
}
