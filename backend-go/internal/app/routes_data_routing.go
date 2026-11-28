package app

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

// Copilot Fusion / Auto model routing and local BYOK sections of the Usage
// Metrics dashboard (Python _RoutingByokAgg, _billing_route, _byok_users).

// Billing names routed models as "Auto: GPT-6.1 Sol" or "Fusion (High): GPT-6.1 Terra".
var dataRoutedModelPrefixRE = regexp.MustCompile(`(?i)^(auto|fusion\s*\(([^)]*)\))\s*:\s*`)
var dataWhitespaceRE = regexp.MustCompile(`\s+`)

// dataBillingRoute splits a billing model name into (routing mode, underlying
// model). The mode uses the usage metrics model_selection_mode values; a plain
// model name was requested specifically and is reported as "specific".
func dataBillingRoute(model string) (string, string) {
	s := strings.TrimSpace(model)
	idx := dataRoutedModelPrefixRE.FindStringSubmatchIndex(s)
	if idx == nil {
		return "specific", s
	}
	mode := "auto"
	if idx[4] >= 0 {
		tier := strings.ToLower(strings.TrimSpace(s[idx[4]:idx[5]]))
		mode = "fusion_" + dataWhitespaceRE.ReplaceAllString(tier, "_")
	}
	return mode, strings.TrimSpace(s[idx[1]:])
}

// dataNum is a numeric report field, or 0 when missing, null or not a number.
func dataNum(v any) float64 {
	switch t := v.(type) {
	case float64:
		return t
	case float32:
		return float64(t)
	case int:
		return float64(t)
	case int64:
		return float64(t)
	case json.Number:
		f, _ := t.Float64()
		return f
	}
	return 0
}

func dataIsTrue(v any) bool {
	b, ok := v.(bool)
	return ok && b
}

type dataTokenCounts struct {
	requests, promptTokens, outputTokens float64
}

func (c *dataTokenCounts) add(requests float64, usage jx.M) {
	c.requests += requests
	c.promptTokens += dataNum(usage["prompt_tokens_sum"])
	c.outputTokens += dataNum(usage["output_tokens_sum"])
}

func (c *dataTokenCounts) fill(m jx.M) jx.M {
	m["requests"] = c.requests
	m["prompt_tokens"] = c.promptTokens
	m["output_tokens"] = c.outputTokens
	return m
}

type dataRoutingModel struct {
	mode, model string
	counts      dataTokenCounts
	custom      float64
}

type dataRoutingClient struct{ requests, fusion float64 }

type dataByokKind struct {
	kind, surface string
	counts        dataTokenCounts
	prompts       float64
}

type dataByokDay struct{ users, requests float64 }

type dataRoutingAgg struct {
	routingAvailable, byokAvailable bool
	modes                           *dataOM[*dataTokenCounts]
	models                          *dataOM[*dataRoutingModel]
	clients                         *dataOM[*dataRoutingClient]
	routingDaily                    map[string]map[string]float64
	kinds                           *dataOM[*dataByokKind]
	byokDaily                       map[string]*dataByokDay
	cliRequests, appRequests        float64
}

func newDataRoutingAgg() *dataRoutingAgg {
	return &dataRoutingAgg{
		modes:        newDataOM[*dataTokenCounts](),
		models:       newDataOM[*dataRoutingModel](),
		clients:      newDataOM[*dataRoutingClient](),
		routingDaily: map[string]map[string]float64{},
		kinds:        newDataOM[*dataByokKind](),
		byokDaily:    map[string]*dataByokDay{},
	}
}

// add accumulates one org/enterprise day_totals entry or one user-level record.
func (a *dataRoutingAgg) add(src jx.M, day string, userLevel bool) {
	if clients, ok := src["totals_by_client"].([]any); ok {
		a.routingAvailable = true
		perDay, ok := a.routingDaily[day]
		if !ok {
			perDay = map[string]float64{}
			a.routingDaily[day] = perDay
		}
		for _, cv := range clients {
			client := jx.Map(cv)
			if client == nil {
				continue
			}
			ce := a.clients.at(jx.OrStr(client, "client", "unknown"), func() *dataRoutingClient { return &dataRoutingClient{} })
			ce.requests += dataNum(client["request_count"])
			for _, tm := range jx.GetMaps(client, "totals_by_model") {
				mode := jx.OrStr(tm, "model_selection_mode", "unknown")
				model := jx.OrStr(tm, "model", "unknown")
				requests := dataNum(tm["request_count"])
				usage := jx.GetMap(tm, "token_usage")
				a.modes.at(mode, func() *dataTokenCounts { return &dataTokenCounts{} }).add(requests, usage)
				me := a.models.at(mode+"\x00"+model, func() *dataRoutingModel { return &dataRoutingModel{mode: mode, model: model} })
				me.counts.add(requests, usage)
				if dataIsTrue(tm["is_custom_enterprise_model"]) {
					me.custom += requests
				}
				if strings.HasPrefix(mode, "fusion_") {
					ce.fusion += requests
				}
				perDay[mode] += requests
			}
		}
	}

	a.cliRequests += dataNum(jx.GetMap(src, "totals_by_cli")["request_count"])
	a.appRequests += dataNum(jx.GetMap(src, "totals_by_copilot_app")["request_count"])

	usersKey := "daily_active_local_byok_users"
	if userLevel {
		usersKey = "used_local_byok"
	}
	if !jx.Has(src, usersKey) && !jx.Has(src, "totals_by_local_byok") {
		return
	}
	a.byokAvailable = true
	var dayRequests float64
	for _, entry := range jx.GetMaps(src, "totals_by_local_byok") {
		kind := jx.OrStr(entry, "byok_kind", "unknown")
		surface := jx.OrStr(entry, "surface", "unknown")
		ke := a.kinds.at(kind+"\x00"+surface, func() *dataByokKind { return &dataByokKind{kind: kind, surface: surface} })
		requests := dataNum(entry["request_count"])
		ke.counts.add(requests, jx.GetMap(entry, "token_usage"))
		ke.prompts += dataNum(entry["prompt_count"])
		dayRequests += requests
	}
	var users float64
	if userLevel {
		if dataIsTrue(src["used_local_byok"]) || dayRequests > 0 {
			users = 1
		}
	} else {
		users = dataNum(src["daily_active_local_byok_users"])
	}
	dd, ok := a.byokDaily[day]
	if !ok {
		dd = &dataByokDay{}
		a.byokDaily[day] = dd
	}
	dd.users += users
	dd.requests += dayRequests
}

// dataCreditsByMode is an insertion-ordered map of billing routing mode -> AI credits.
type dataCreditsByMode struct {
	keys []string
	m    map[string]float64
}

func newDataCreditsByMode() *dataCreditsByMode { return &dataCreditsByMode{m: map[string]float64{}} }

func (c *dataCreditsByMode) add(mode string, v float64) {
	if _, ok := c.m[mode]; !ok {
		c.keys = append(c.keys, mode)
	}
	c.m[mode] += v
}

// routingOutput is the model_routing dashboard section.
func (a *dataRoutingAgg) routingOutput(credits *dataCreditsByMode) jx.M {
	remaining := map[string]bool{}
	for _, k := range credits.keys {
		remaining[k] = true
	}
	modes := jx.L{}
	var total, fusion, auto float64
	for _, mode := range a.modes.sortedKeysBy(func(x, y *dataTokenCounts) bool { return x.requests > y.requests }) {
		c := a.modes.m[mode]
		row := c.fill(jx.M{"mode": mode, "ai_credits": nil})
		creditMode := mode
		if mode == "user_selected" {
			creditMode = "specific"
		}
		if remaining[creditMode] {
			row["ai_credits"] = credits.m[creditMode]
			delete(remaining, creditMode)
		}
		modes = append(modes, row)
		total += c.requests
		if strings.HasPrefix(mode, "fusion_") {
			fusion += c.requests
		}
		if mode == "auto" {
			auto = c.requests
		}
	}
	for _, creditMode := range credits.keys {
		if !remaining[creditMode] {
			continue
		}
		mode := creditMode
		if creditMode == "specific" {
			mode = "user_selected"
		}
		modes = append(modes, (&dataTokenCounts{}).fill(jx.M{"mode": mode, "ai_credits": credits.m[creditMode]}))
	}
	models := jx.L{}
	var custom float64
	for _, k := range a.models.sortedKeysBy(func(x, y *dataRoutingModel) bool { return x.counts.requests > y.counts.requests }) {
		m := a.models.m[k]
		custom += m.custom
		models = append(models, m.counts.fill(jx.M{"mode": m.mode, "model": m.model, "custom_requests": m.custom}))
	}
	clients := jx.L{}
	for _, k := range a.clients.sortedKeysBy(func(x, y *dataRoutingClient) bool { return x.requests > y.requests }) {
		c := a.clients.m[k]
		clients = append(clients, jx.M{"client": k, "requests": c.requests, "fusion_requests": c.fusion})
	}
	days := jx.SortedKeys(a.routingDaily)
	daily := jx.L{}
	for _, d := range days {
		byMode := jx.M{}
		for mode, v := range a.routingDaily[d] {
			byMode[mode] = v
		}
		daily = append(daily, jx.M{"day": d, "requests": byMode})
	}
	return jx.M{
		"available":             a.routingAvailable,
		"total_requests":        total,
		"fusion_requests":       fusion,
		"auto_requests":         auto,
		"custom_model_requests": custom,
		"modes":                 modes,
		"models":                models,
		"clients":               clients,
		"daily":                 daily,
	}
}

// hostedRequestsByModel is GitHub-hosted requests per model name, across every mode.
func (a *dataRoutingAgg) hostedRequestsByModel() map[string]float64 {
	out := map[string]float64{}
	for _, m := range a.models.m {
		out[m.model] += m.counts.requests
	}
	return out
}

// byokOutput is the byok dashboard section.
func (a *dataRoutingAgg) byokOutput(users jx.L) jx.M {
	kinds := jx.L{}
	var total float64
	for _, k := range a.kinds.sortedKeysBy(func(x, y *dataByokKind) bool { return x.counts.requests > y.counts.requests }) {
		e := a.kinds.m[k]
		total += e.counts.requests
		kinds = append(kinds, e.counts.fill(jx.M{"byok_kind": e.kind, "surface": e.surface, "prompts": e.prompts}))
	}
	daily := jx.L{}
	for _, d := range jx.SortedKeys(a.byokDaily) {
		dd := a.byokDaily[d]
		daily = append(daily, jx.M{"day": d, "users": dd.users, "requests": dd.requests})
	}
	return jx.M{
		"available":      a.byokAvailable,
		"total_requests": total,
		"cli_requests":   a.cliRequests,
		"app_requests":   a.appRequests,
		"active_users":   len(users),
		"kinds":          kinds,
		"daily":          daily,
		"users":          users,
	}
}

type dataByokUser struct {
	login                                  string
	byokRequests, cliRequests, appRequests float64
	byokDays                               jx.StrSet
	kinds                                  jx.StrSet
}

// dataLoadFn reads a cached report (data_collector.load_latest), as an object or nil.
type dataLoadFn func(category, scope string) jx.M

// routingAggregate is Python routing_byok.aggregate: routing and BYOK over
// scopes without double counting. One scope and no filter uses the aggregated
// usage report; otherwise user-level records, each (user, day) counted once
// across scopes (a user in several orgs appears in each org's report), with a
// scope lacking a user-level report falling back to its aggregated report when
// there is no filter.
func routingAggregate(load dataLoadFn, scopes []string, filter *dataMemberFilter, from, to string) *dataRoutingAgg {
	agg := newDataRoutingAgg()
	if filter == nil && len(scopes) == 1 {
		routingAddAggregated(agg, load("usage", scopes[0]), from, to)
		return agg
	}
	seen := jx.StrSet{}
	for _, scope := range scopes {
		records := jx.GetMaps(load("usage_users", scope), "records")
		if len(records) == 0 {
			if filter == nil {
				routingAddAggregated(agg, load("usage", scope), from, to)
			}
			continue
		}
		for _, rec := range records {
			login := strings.ToLower(jx.Str(rec["user_login"]))
			day := dataGetStr(rec, "day", "")
			if login == "" || !dataInRange(day, from, to) {
				continue
			}
			if filter != nil && !filter.has(login) {
				continue
			}
			key := login + "\x00" + day
			if seen.Has(key) {
				continue
			}
			seen.Add(key)
			agg.add(rec, day, true)
		}
	}
	return agg
}

func routingAddAggregated(agg *dataRoutingAgg, report jx.M, from, to string) {
	for _, rec := range jx.GetMaps(report, "records") {
		for _, dt := range jx.GetMaps(rec, "day_totals") {
			day := dataGetStr(dt, "day", "")
			if dataInRange(day, from, to) {
				agg.add(dt, day, false)
			}
		}
	}
}

// routingCreditsByMode is Python routing_byok.credits_by_mode: AI credits per
// routing mode from the cached billing data, and the billing period.
func routingCreditsByMode(load dataLoadFn, scopes []string, from, to string) (*dataCreditsByMode, string) {
	out := newDataCreditsByMode()
	period := ""
	for _, scope := range scopes {
		pr := load("ai_credits", scope)
		if pr == nil {
			continue
		}
		tp := jx.Map(pr["timePeriod"])
		if !(jx.Truthy(tp["year"]) && jx.Truthy(tp["month"])) {
			continue
		}
		label := fmt.Sprintf("%s-%02d", jx.Str(tp["year"]), jx.Int(tp["month"]))
		if (from != "" && label < dataPrefix(from, 7)) || (to != "" && label > dataPrefix(to, 7)) {
			continue
		}
		period = label
		for _, item := range jx.GetMaps(pr, "usageItems") {
			mode, _ := dataBillingRoute(dataGetStr(item, "model", "unknown"))
			out.add(mode, jx.GetFloat(item, "grossQuantity"))
		}
	}
	return out, period
}

// dataByokUsers lists users with local BYOK activity in the range, from user-level records.
func dataByokUsers(load dataLoadFn, selected []string, filter *dataMemberFilter, from, to string) jx.L {
	agg := newDataOM[*dataByokUser]()
	seen := jx.StrSet{}
	for _, org := range selected {
		uu := load("usage_users", org)
		if uu == nil {
			continue
		}
		for _, rec := range jx.GetMaps(uu, "records") {
			login := jx.Str(jx.GetOr(rec, "user_login", ""))
			if login == "" || !dataInRange(dataGetStr(rec, "day", ""), from, to) {
				continue
			}
			if filter != nil && !filter.has(strings.ToLower(login)) {
				continue
			}
			// A user in several orgs appears with the same activity in each org's
			// report; count every (user, day) once.
			key := strings.ToLower(login) + "\x00" + dataGetStr(rec, "day", "")
			if seen.Has(key) {
				continue
			}
			seen.Add(key)
			entries := jx.GetMaps(rec, "totals_by_local_byok")
			var requests float64
			for _, e := range entries {
				requests += dataNum(e["request_count"])
			}
			u := agg.at(strings.ToLower(login), func() *dataByokUser { return &dataByokUser{login: login, kinds: jx.StrSet{}, byokDays: jx.StrSet{}} })
			u.byokRequests += requests
			u.cliRequests += dataNum(jx.GetMap(rec, "totals_by_cli")["request_count"])
			u.appRequests += dataNum(jx.GetMap(rec, "totals_by_copilot_app")["request_count"])
			if dataIsTrue(rec["used_local_byok"]) || requests > 0 {
				u.byokDays.Add(dataGetStr(rec, "day", ""))
			}
			for _, e := range entries {
				u.kinds.Add(jx.OrStr(e, "byok_kind", "unknown"))
			}
		}
	}
	out := jx.L{}
	for _, k := range agg.sortedKeysBy(func(x, y *dataByokUser) bool { return x.byokRequests > y.byokRequests }) {
		u := agg.m[k]
		if len(u.byokDays) == 0 {
			continue
		}
		kinds := u.kinds.Sorted()
		sort.Strings(kinds)
		out = append(out, jx.M{
			"user": u.login, "byok_requests": u.byokRequests, "byok_days": len(u.byokDays),
			"cli_requests": u.cliRequests, "app_requests": u.appRequests, "kinds": kinds,
		})
	}
	return out
}
