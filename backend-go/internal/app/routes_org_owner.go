package app

// Organization owners: admin enablement and owner-scoped org views and budgets
// (Python services/org_owners.py and routers/org_owner.py).

import (
	"context"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func init() { registerRoutes(registerOrgOwnerRoutes) }

func registerOrgOwnerRoutes(r *Router) {
	r.Handle("GET /api/data/org-owners", orgoList)
	r.Handle("PUT /api/data/org-owner-setting", orgoUpdateSetting)
	r.Handle("PUT /api/data/org-owner-org-budget", orgoUpdateOrgBudgetAccess)
	r.Handle("PUT /api/data/org-owner-budget-limit", orgoUpdateLimit)
	r.Handle("GET /api/me/owned-orgs", orgoMyOrgs)
	r.Handle("GET /api/me/owned-org", orgoDashboard)
	r.Handle("GET /api/me/owned-org/ai-credits.csv", orgoDownloadAICredits)
	r.Handle("PUT /api/me/owned-org/user-budget", orgoSaveUserBudget)
	r.Handle("GET /api/me/owned-org/budget-requests", orgoBudgetRequests)
	r.Handle("POST /api/me/owned-org/budget-request-review", orgoReviewBudgetRequest)
	r.Handle("PUT /api/me/owned-org/org-budget", orgoSaveOrgBudget)
}

// ---------------------------------------------------------------------------
// Settings (data/org_owner_settings.json):
// {"member_budget_limit": mode, "orgs": {org_lower: {enabled, updated_by, updated_at, org_budget_editable}}}
// ---------------------------------------------------------------------------

const ScopeOrganization = "organization"

// Ceilings for the individual budgets that owners set. GitHub counts a user
// budget against everything the user consumes, included credits and paid usage
// alike, while an org budget only covers paid usage after the included credits
// run out. LimitOrgAndPool therefore adds the included credits of the member's
// cost center to the org budget.
const (
	LimitNone       = "none"
	LimitOrg        = "org_budget"
	LimitOrgAndPool = "org_budget_and_pool"

	usdPerAICredit = 0.01
)

func isLimitMode(mode string) bool {
	return mode == LimitNone || mode == LimitOrg || mode == LimitOrgAndPool
}

var orgOwnerSettingsMu sync.Mutex

func orgOwnerSettingsFile() string { return dataPath("org_owner_settings.json") }

// LoadOrgOwnerSettings returns the settings with defaults applied.
func LoadOrgOwnerSettings() jx.M {
	m := jx.Map(jx.ReadJSONOr(orgOwnerSettingsFile(), jx.M{}))
	if m == nil {
		m = jx.M{}
	}
	orgs := jx.Map(m["orgs"])
	if orgs == nil {
		orgs = jx.M{}
	}
	mode, _ := m["member_budget_limit"].(string)
	if !isLimitMode(mode) {
		// Files written before the three-way setting hold an on/off switch.
		mode = LimitOrg
		if m["limit_to_org_budget"] == false {
			mode = LimitNone
		}
	}
	return jx.M{"member_budget_limit": mode, "orgs": orgs}
}

func updateOrgOwnerSettings(change func(jx.M)) jx.M {
	orgOwnerSettingsMu.Lock()
	defer orgOwnerSettingsMu.Unlock()
	var settings jx.M
	withFlock(strings.TrimSuffix(orgOwnerSettingsFile(), ".json")+".lock", func() {
		settings = LoadOrgOwnerSettings()
		change(settings)
		_ = os.MkdirAll(filepath.Dir(orgOwnerSettingsFile()), 0o755)
		_ = jx.WriteJSON(orgOwnerSettingsFile(), settings)
	})
	return settings
}

// SetOrgOwnerEnabled lets (or stops) an org's owners act as owners.
func SetOrgOwnerEnabled(org string, enabled bool, actor string) jx.M {
	return updateOrgOwnerSettings(func(s jx.M) {
		orgs := jx.Map(s["orgs"])
		orgs[strings.ToLower(org)] = jx.Merge(jx.Map(orgs[strings.ToLower(org)]), jx.M{"enabled": enabled, "updated_by": actor, "updated_at": jx.NowISO()})
	})
}

// SetOrgBudgetEditable also lets the org's owners and its budget manager
// accounts change the org budget itself, which is the ceiling of member budgets.
func SetOrgBudgetEditable(org string, editable bool) jx.M {
	return updateOrgOwnerSettings(func(s jx.M) {
		orgs := jx.Map(s["orgs"])
		orgs[strings.ToLower(org)] = jx.Merge(jx.Map(orgs[strings.ToLower(org)]), jx.M{"org_budget_editable": editable})
	})
}

func orgBudgetEditable(org string) bool {
	return jx.GetMap(jx.GetMap(LoadOrgOwnerSettings(), "orgs"), strings.ToLower(org))["org_budget_editable"] == true
}

// SetMemberBudgetLimit picks the global ceiling for budgets set by owners.
func SetMemberBudgetLimit(mode string) jx.M {
	return updateOrgOwnerSettings(func(s jx.M) { s["member_budget_limit"] = mode })
}

// OrgSnapshot returns the synced owners/members of an org (case-insensitive).
func OrgSnapshot(org string) jx.M {
	if snap := Collector.LoadLatestMap("org_owners", org); snap != nil {
		return snap
	}
	for name, data := range Collector.LoadAllLatest("org_owners") {
		if strings.EqualFold(name, org) {
			return jx.Map(data)
		}
	}
	return nil
}

// OrgBudgets returns the org-scope AI credit budgets that target org.
func OrgBudgets(budgets []jx.M, org string) []jx.M {
	out := []jx.M{}
	for _, b := range budgets {
		skus := jx.GetList(b, "budget_product_skus")
		if !jx.Truthy(skus) {
			skus = jx.L{b["budget_product_sku"]}
		}
		credits := false
		for _, s := range skus {
			if s == AICreditsSKU {
				credits = true
			}
		}
		if b["budget_scope"] == ScopeOrganization && credits && strings.EqualFold(jx.Str(b["budget_entity_name"]), org) {
			out = append(out, b)
		}
	}
	return out
}

// OrgBudgetLimit is the tightest org budget amount (nil when none is numeric).
func OrgBudgetLimit(budgets []jx.M) any {
	var limit any
	for _, b := range budgets {
		amount, ok := jx.FloatOK(b["budget_amount"])
		if !ok {
			continue
		}
		if limit == nil || amount < limit.(float64) {
			limit = amount
		}
	}
	return limit
}

// BillingCostCenter is the active cost center that login's usage is billed to.
// A user listed directly in a cost center is billed there, before team or org matches.
func BillingCostCenter(centers []jx.M, login string) jx.M {
	ranks := map[string]int{"User": 0, "Team": 1, "Org": 2}
	var best jx.M
	var bestRank int
	var bestPool float64
	for _, center := range centers {
		if state := jx.Str(center["state"]); state != "" && !strings.EqualFold(state, "active") {
			continue
		}
		for _, member := range jx.GetMaps(center, "members") {
			if !strings.EqualFold(jx.Str(member["login"]), login) {
				continue
			}
			rank, ok := ranks[jx.Str(member["source_type"])]
			if !ok {
				rank = len(ranks)
			}
			pool := PoolAmount(center)
			if best == nil || rank < bestRank || (rank == bestRank && pool < bestPool) {
				best, bestRank, bestPool = center, rank, pool
			}
			break
		}
	}
	return best
}

func roundCents(amount float64) float64 { return math.Round(amount*100) / 100 }

// PoolAmount is a cost center's included credits in USD; 0 unless its AI Credit Cap is on.
func PoolAmount(center jx.M) float64 {
	if center == nil || center["ai_credit_pool_enabled"] != true {
		return 0
	}
	credits, ok := jx.FloatOK(jx.GetMap(center, "ai_credit_pool_state")["target_amount"])
	if !ok || credits < 0 {
		return 0
	}
	return roundCents(credits * usdPerAICredit)
}

// MemberBudgetLimit is the ceiling for one member's individual budget with its
// parts, nil when unlimited. pool_amount is nil when the mode does not count
// the credit pool at all.
func MemberBudgetLimit(mode string, orgAmount any, center jx.M) jx.M {
	if mode == LimitNone {
		return nil
	}
	amount, _ := orgAmount.(float64)
	var pool, name any
	if mode == LimitOrgAndPool {
		value := PoolAmount(center)
		pool = value
		amount += value
		if value > 0 {
			name = center["name"]
		}
	}
	return jx.M{"amount": roundCents(amount), "org_budget": orgAmount, "pool_amount": pool, "cost_center": name}
}

// SeatOrgs maps a lowercase login to the orgs that grant (and so bill) its Copilot seat.
func SeatOrgs() map[string]jx.StrSet {
	result := map[string]jx.StrSet{}
	for scope, raw := range Collector.LoadAllLatest("seats") {
		snapshot := jx.Map(raw)
		for _, seat := range jx.GetMaps(snapshot, "seats") {
			login := strings.ToLower(jx.Str(jx.GetMap(seat, "assignee")["login"]))
			org := scope
			if jx.Truthy(snapshot["_enterprise_slug"]) {
				org = jx.Str(jx.GetMap(seat, "organization")["login"])
			}
			if login == "" || org == "" {
				continue
			}
			if result[login] == nil {
				result[login] = jx.StrSet{}
			}
			result[login].Add(strings.ToLower(org))
		}
	}
	return result
}

// SeatOrgBudget is the tightest budget among the orgs that bill login's seat.
func SeatOrgBudget(budgets []jx.M, login string, orgsByLogin map[string]jx.StrSet) any {
	matched := []jx.M{}
	for org := range orgsByLogin[strings.ToLower(login)] {
		matched = append(matched, OrgBudgets(budgets, org)...)
	}
	return OrgBudgetLimit(matched)
}

func orgoCachedCenters(enterprise string) []jx.M {
	return jx.GetMaps(Collector.LoadLatestMap("cost_centers", enterprise), "cost_centers")
}

// orgoCentersWithLivePools returns the synced cost centers (they carry the
// members) with their current credit pools.
func orgoCentersWithLivePools(ctx context.Context, enterprise string) []jx.M {
	centers := orgoCachedCenters(enterprise)
	api := APIs.APIForEnterprise(enterprise)
	if len(centers) == 0 || api == nil {
		return centers
	}
	current, err := api.GetEnterpriseCostCenters(ctx, enterprise)
	if err != nil {
		return centers
	}
	latest := map[string]jx.M{}
	for _, center := range current {
		latest[jx.Str(center["id"])] = center
	}
	out := make([]jx.M, 0, len(centers))
	for _, center := range centers {
		if fresh := latest[jx.Str(center["id"])]; fresh != nil {
			center = jx.Merge(center, jx.M{
				"state":                  fresh["state"],
				"ai_credit_pool_enabled": fresh["ai_credit_pool_enabled"],
				"ai_credit_pool_state":   fresh["ai_credit_pool_state"],
			})
		}
		out = append(out, center)
	}
	return out
}

func orgIsCachedAdmin(snap jx.M, login string) bool {
	for _, a := range jx.GetMaps(snap, "admins") {
		if strings.EqualFold(jx.Str(a["login"]), login) {
			return true
		}
	}
	return false
}

// OwnedOrgs lists enabled orgs (inside an enterprise) where login is a synced org owner.
func OwnedOrgs(login string) []jx.M {
	enabled := jx.StrSet{}
	for org, entry := range jx.GetMap(LoadOrgOwnerSettings(), "orgs") {
		if jx.Map(entry)["enabled"] == true {
			enabled.Add(org)
		}
	}
	result := []jx.M{}
	for name, data := range Collector.LoadAllLatest("org_owners") {
		snap := jx.Map(data)
		org := jx.Str(snap["org"])
		if org == "" {
			org = name
		}
		enterprise := jx.Str(snap["enterprise"])
		if !enabled.Has(strings.ToLower(org)) || enterprise == "" || !orgIsCachedAdmin(snap, login) {
			continue
		}
		result = append(result, jx.M{"org": org, "enterprise": enterprise})
	}
	sort.SliceStable(result, func(i, j int) bool {
		return strings.ToLower(jx.Str(result[i]["org"])) < strings.ToLower(jx.Str(result[j]["org"]))
	})
	return result
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

func orgoCode(status int, code string, extra ...any) *ccoHTTPError {
	detail := jx.M{"code": code}
	for i := 0; i+1 < len(extra); i += 2 {
		detail[extra[i].(string)] = extra[i+1]
	}
	return &ccoHTTPError{status, detail}
}

func orgoLiveBudgets(ctx context.Context, enterprise string) ([]jx.M, *ccoHTTPError) {
	api := APIs.APIForEnterprise(enterprise)
	if api == nil {
		return nil, orgoCode(503, "budgets_unavailable")
	}
	budgets, err := api.GetAllBudgetsPaginated(ctx, "enterprise", enterprise, "", true)
	if err != nil {
		return nil, orgoCode(502, "budgets_unavailable")
	}
	return budgets, nil
}

func orgoNormalize(budgets []jx.M, enterprise string) []jx.M {
	out := []jx.M{}
	for _, b := range budgets {
		out = append(out, NormalizeBudget(b, "enterprise", enterprise))
	}
	return out
}

func orgoListOf(snap jx.M, key string) []jx.M {
	list := jx.GetMaps(snap, key)
	if list == nil {
		list = []jx.M{}
	}
	return list
}

func orgoEntry(org string, snap jx.M, settings jx.M) jx.M {
	var enterprise any
	budgets := []jx.M{}
	if ent := jx.Str(snap["enterprise"]); snap != nil && ent != "" {
		enterprise = ent
		budgets = OrgBudgets(CachedBudgets(ent), org)
	}
	entry := jx.GetMap(jx.GetMap(settings, "orgs"), strings.ToLower(org))
	var syncedAt any
	if snap != nil {
		syncedAt = snap["synced_at"]
	}
	return jx.M{
		"org":                 org,
		"enterprise":          enterprise,
		"synced":              snap != nil,
		"synced_at":           syncedAt,
		"owners":              orgoListOf(snap, "admins"),
		"member_count":        len(jx.GetMaps(snap, "members")),
		"enabled":             entry["enabled"] == true,
		"org_budget_editable": entry["org_budget_editable"] == true,
		"updated_by":          entry["updated_by"],
		"updated_at":          entry["updated_at"],
		"org_budgets":         orgoNormalize(budgets, jx.Str(enterprise)),
	}
}

func orgoRequireOwner(c *Ctx, org string) (jx.M, jx.M, *ccoHTTPError) {
	user, herr := ccoCurrentUser(c, false)
	if herr != nil {
		return nil, nil, herr
	}
	for _, entry := range OrgsOf(user) {
		if strings.EqualFold(jx.Str(entry["org"]), org) {
			return user, entry, nil
		}
	}
	return nil, nil, &ccoHTTPError{403, "You are not an enabled owner of this organization"}
}

func orgoLiveMembership(ctx context.Context, org, login string) (jx.M, *ccoHTTPError) {
	api := APIs.APIForOrg(org)
	if api == nil {
		return nil, orgoCode(503, "membership_unverified")
	}
	membership, err := api.GetOrgMembership(ctx, org, login)
	if err != nil {
		return nil, orgoCode(503, "membership_unverified")
	}
	return membership, nil
}

// orgoVerifyEditor checks the org owner role live on GitHub. A budget manager
// account has no GitHub role; its assignment and access level count instead.
func orgoVerifyEditor(c *Ctx, org string) (jx.M, jx.M, *ccoHTTPError) {
	user, entry, herr := orgoRequireOwner(c, org)
	if herr != nil {
		return nil, nil, herr
	}
	if isViewOnly(user) {
		return nil, nil, orgoCode(403, "view_only")
	}
	if !isAccount(user) {
		own, herr := orgoLiveMembership(c.R.Context(), jx.Str(entry["org"]), jx.Str(user["login"]))
		if herr != nil {
			return nil, nil, herr
		}
		if own == nil || own["role"] != "admin" || own["state"] != "active" {
			return nil, nil, orgoCode(403, "org_owner_only")
		}
	}
	return user, entry, nil
}

// orgoVerifyBudgetWrite checks the editor's role and the target's membership live on GitHub.
func orgoVerifyBudgetWrite(c *Ctx, org, login string) (jx.M, jx.M, *ccoHTTPError) {
	user, entry, herr := orgoVerifyEditor(c, org)
	if herr != nil {
		return nil, nil, herr
	}
	if herr := orgoVerifyMember(c.R.Context(), jx.Str(entry["org"]), login); herr != nil {
		return nil, nil, herr
	}
	return user, entry, nil
}

func orgoVerifyMember(ctx context.Context, org, login string) *ccoHTTPError {
	target, herr := orgoLiveMembership(ctx, org, login)
	if herr != nil {
		return herr
	}
	if target == nil || target["state"] != "active" {
		return orgoCode(403, "org_member_only")
	}
	return nil
}

// orgoCheckedMemberBudget returns the member's current individual budget (nil
// without one), once amount is within the limit.
func orgoCheckedMemberBudget(ctx context.Context, entry jx.M, login string, amount float64) (jx.M, *ccoHTTPError) {
	org, enterprise := jx.Str(entry["org"]), jx.Str(entry["enterprise"])
	budgets, herr := orgoLiveBudgets(ctx, enterprise)
	if herr != nil {
		return nil, herr
	}
	matched := OrgBudgets(budgets, org)
	if len(matched) == 0 {
		return nil, orgoCode(403, "org_budget_missing")
	}
	limitMode := jx.Str(LoadOrgOwnerSettings()["member_budget_limit"])
	var center jx.M
	if limitMode == LimitOrgAndPool {
		if center = BillingCostCenter(orgoCachedCenters(enterprise), login); center != nil {
			latest, herr := ccoLiveCenter(ctx, enterprise, jx.Str(center["id"]))
			if herr != nil {
				return nil, orgoCode(503, "pool_unverified")
			}
			center = jx.Merge(jx.M{"name": center["name"]}, latest)
			if jx.GetOr(center, "state", "active") != "active" {
				center = nil
			}
		}
	}
	if limit := MemberBudgetLimit(limitMode, OrgBudgetLimit(matched), center); limit != nil && amount > limit["amount"].(float64) {
		return nil, orgoCode(400, "exceeds_budget_limit", "limit", limit)
	}
	return orgoMemberBudget(budgets, login)
}

func orgoMemberBudget(budgets []jx.M, login string) (jx.M, *ccoHTTPError) {
	matches := ccoIndividualCreditBudgets(budgets, login)
	if len(matches) > 1 || (len(matches) == 1 && !jx.Truthy(matches[0]["id"])) {
		return nil, orgoCode(409, "budget_ambiguous")
	}
	if len(matches) == 0 {
		return nil, nil
	}
	return matches[0], nil
}

// orgoWriteMemberBudget updates current or creates the budget on GitHub, and
// returns what happened and the budget ID. With a nil prevent an existing
// budget keeps its hard limit setting.
func orgoWriteMemberBudget(ctx context.Context, enterprise, login string, amount float64, current jx.M, prevent *bool) (string, any, *ccoHTTPError) {
	api := APIs.APIForEnterprise(enterprise)
	if api == nil {
		return "", nil, orgoCode(503, "budgets_unavailable")
	}
	fields := jx.M{"budget_amount": amount}
	if prevent != nil || current == nil {
		fields["prevent_further_usage"] = prevent == nil || *prevent
	}
	var result jx.M
	if current != nil {
		result = api.UpdateBudget(ctx, "enterprise", enterprise, jx.Str(current["id"]), fields)
	} else {
		result = api.CreateBudget(ctx, "enterprise", enterprise, jx.Merge(fields, jx.M{
			"budget_type": BudgetType, "budget_product_sku": AICreditsSKU,
			"budget_scope": ScopeUser, "budget_entity_name": login, "user": login,
			"consumed_amount": 0, "budget_alerting": jx.M{"will_alert": false, "alert_recipients": jx.L{}},
		}))
	}
	if result == nil || jx.Truthy(result["error"]) {
		return "", nil, orgoCode(502, "budget_write_failed")
	}
	if current != nil {
		return "updated", current["id"], nil
	}
	if created := result["budget"]; jx.Truthy(created) {
		result = jx.Map(created)
	}
	return "created", jx.Get(result, "id"), nil
}

// orgoEditableOrgBudget returns the org's single AI credits budget, when an administrator allows changing it.
func orgoEditableOrgBudget(ctx context.Context, entry jx.M) (jx.M, *ccoHTTPError) {
	budgets, herr := orgoLiveBudgets(ctx, jx.Str(entry["enterprise"]))
	if herr != nil {
		return nil, herr
	}
	matches := OrgBudgets(budgets, jx.Str(entry["org"]))
	if len(matches) == 0 {
		return nil, orgoCode(403, "org_budget_missing")
	}
	if len(matches) > 1 || !jx.Truthy(matches[0]["id"]) {
		return nil, orgoCode(409, "org_budget_ambiguous")
	}
	if !orgBudgetEditable(jx.Str(entry["org"])) {
		return nil, orgoCode(403, "org_budget_admin_only")
	}
	return matches[0], nil
}

// orgoInScope reports whether a record is billed to org, or, given members, belongs to one of those users.
func orgoInScope(r CSVRecord, enterprise, org, start, end string, members jx.StrSet) bool {
	if members != nil {
		if !members.Has(strings.ToLower(r["username"])) {
			return false
		}
	} else if !strings.EqualFold(r["organization"], org) {
		return false
	}
	recEnt := r["enterprise"]
	if recEnt == "" {
		recEnt = r["enterprise_slug"]
	}
	if recEnt != "" && !strings.EqualFold(recEnt, enterprise) {
		return false
	}
	day := r["date"]
	return !((start != "" && day < start) || (end != "" && day > end))
}

// orgoScopedRecords returns the shared rows, callers must not modify them.
func orgoScopedRecords(records []CSVRecord, enterprise, org, start, end string, members jx.StrSet) []CSVRecord {
	result := []CSVRecord{}
	for _, r := range records {
		if orgoInScope(r, enterprise, org, start, end, members) {
			result = append(result, r)
		}
	}
	return result
}

// ---------------------------------------------------------------------------
// Administrator endpoints
// ---------------------------------------------------------------------------

func orgoList(c *Ctx) any {
	if _, herr := ccoCurrentUser(c, true); herr != nil {
		return herr.resp()
	}
	settings := LoadOrgOwnerSettings()
	type item struct {
		org  string
		snap jx.M
	}
	byKey := map[string]item{}
	for name, data := range Collector.LoadAllLatest("org_owners") {
		snap := jx.Map(data)
		org := jx.Str(snap["org"])
		if org == "" {
			org = name
		}
		byKey[strings.ToLower(org)] = item{org, snap}
	}
	for _, o := range APIs.AllOrgs() {
		login := jx.Str(o["login"])
		if _, ok := byKey[strings.ToLower(login)]; !ok {
			byKey[strings.ToLower(login)] = item{login, nil}
		}
	}
	orgs := []jx.M{}
	for _, it := range byKey {
		orgs = append(orgs, orgoEntry(it.org, it.snap, settings))
	}
	sort.SliceStable(orgs, func(i, j int) bool {
		return strings.ToLower(jx.Str(orgs[i]["org"])) < strings.ToLower(jx.Str(orgs[j]["org"]))
	})
	return jx.M{"member_budget_limit": settings["member_budget_limit"], "orgs": orgs}
}

func orgoUpdateSetting(c *Ctx) any {
	return orgoSetPermission(c, "set_org_owner_budget_access", SetOrgOwnerEnabled)
}

// orgoUpdateOrgBudgetAccess: whether the org's owners and budget manager
// accounts may change the org budget itself.
func orgoUpdateOrgBudgetAccess(c *Ctx) any {
	return orgoSetPermission(c, "set_org_budget_edit_access", func(org string, enabled bool, _ string) jx.M {
		return SetOrgBudgetEditable(org, enabled)
	})
}

// orgoSetPermission turns an org permission on or off; turning it on needs an
// org budget that exists on GitHub now.
func orgoSetPermission(c *Ctx, action string, set func(org string, enabled bool, actor string) jx.M) any {
	body, keys, resp := ccoBody(c)
	if resp != nil {
		return resp
	}
	v := &ccoValidator{body: body}
	rawOrg := v.str("org", nil)
	if s, ok := body["org"].(string); ok && len([]rune(s)) < 1 {
		v.add(jx.M{"type": "string_too_short", "loc": jx.L{"body", "org"},
			"msg": "String should have at least 1 character", "input": s, "ctx": jx.M{"min_length": 1}})
	}
	enabled := v.boolean("enabled", nil)
	v.forbidExtra(keys, "org", "enabled")
	if r := v.result(); r != nil {
		return r
	}
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	snap := OrgSnapshot(rawOrg)
	if snap == nil {
		return orgoCode(404, "org_not_synced").resp()
	}
	org := jx.Str(snap["org"])
	if org == "" {
		org = rawOrg
	}
	if enabled {
		enterprise := jx.Str(snap["enterprise"])
		if enterprise == "" {
			return orgoCode(400, "org_no_enterprise").resp()
		}
		budgets, herr := orgoLiveBudgets(c.R.Context(), enterprise)
		if herr != nil {
			return orgoCode(503, "org_budget_unknown").resp()
		}
		if len(OrgBudgets(budgets, org)) == 0 {
			return orgoCode(400, "org_budget_missing").resp()
		}
	}
	actor := jx.Str(user["login"])
	settings := set(org, enabled, actor)
	AppendAuditLog(jx.M{
		"timestamp": jx.NowISO(), "action": action,
		"actor": actor, "org": org, "enabled": enabled,
	})
	return orgoEntry(org, snap, settings)
}

func orgoUpdateLimit(c *Ctx) any {
	body, keys, resp := ccoBody(c)
	if resp != nil {
		return resp
	}
	v := &ccoValidator{body: body}
	mode := v.str("mode", nil)
	if s, ok := body["mode"].(string); ok && !isLimitMode(s) {
		expected := "'none', 'org_budget' or 'org_budget_and_pool'"
		v.add(jx.M{"type": "literal_error", "loc": jx.L{"body", "mode"}, "msg": "Input should be " + expected,
			"input": s, "ctx": jx.M{"expected": expected}})
	}
	v.forbidExtra(keys, "mode")
	if r := v.result(); r != nil {
		return r
	}
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	settings := SetMemberBudgetLimit(mode)
	AppendAuditLog(jx.M{
		"timestamp": jx.NowISO(), "action": "set_org_owner_budget_limit",
		"actor": jx.Str(user["login"]), "budget_limit": mode,
	})
	return jx.M{"member_budget_limit": settings["member_budget_limit"]}
}

// ---------------------------------------------------------------------------
// Org owner endpoints
// ---------------------------------------------------------------------------

// orgoMyOrgs lists the orgs with their pending budget requests; the total counts
// a member of several orgs once.
func orgoMyOrgs(c *Ctx) any {
	user, herr := ccoCurrentUser(c, false)
	if herr != nil {
		return herr.resp()
	}
	orgs := []jx.M{}
	pending := jx.StrSet{}
	for _, entry := range OrgsOf(user) {
		count := 0
		if !isViewOnly(user) {
			for _, r := range orgoMemberRequests(jx.Str(entry["org"])) {
				if r["status"] == brStatusPending {
					count++
					pending.Add(jx.Str(r["id"]))
				}
			}
		}
		orgs = append(orgs, jx.Merge(entry, jx.M{"pending_requests": count}))
	}
	return jx.M{"orgs": orgs, "pending_requests": len(pending)}
}

// orgoMemberRequests lists the budget requests of the org's synced members.
func orgoMemberRequests(org string) []jx.M {
	return brMemberBudgetRequests(orgoMemberLogins(OrgSnapshot(org)))
}

func orgoBudgetRequests(c *Ctx) any {
	q := &ccoQuery{c: c}
	rawOrg := q.required("org")
	if r := q.result(); r != nil {
		return r
	}
	user, entry, herr := orgoRequireOwner(c, rawOrg)
	if herr != nil {
		return herr.resp()
	}
	return jx.M{"requests": orgoMemberRequests(jx.Str(entry["org"])), "can_review": !isViewOnly(user)}
}

// orgoReviewBudgetRequest approves or rejects a member's budget request, under the
// same checks as setting the budget directly. A budget that cannot be written
// leaves the request pending.
func orgoReviewBudgetRequest(c *Ctx) any {
	body, keys, resp := ccoBody(c)
	if resp != nil {
		return resp
	}
	v := &ccoValidator{body: body}
	rawOrg := v.str("org", nil)
	requestID := v.str("request_id", nil)
	decision := v.str("decision", nil)
	if s, ok := body["decision"].(string); ok && s != "approve" && s != "reject" {
		v.add(jx.M{"type": "literal_error", "loc": jx.L{"body", "decision"}, "msg": "Input should be 'approve' or 'reject'", "input": s})
	}
	var amount float64
	if raw, ok := body["amount"]; ok && raw != nil {
		var valid bool
		if amount, valid = v.number("amount"); valid && (!(amount > 0) || math.IsInf(amount, 0) || !ccoMultipleOf(amount, 0.01)) {
			v.add(jx.M{"type": "value_error", "loc": jx.L{"body", "amount"}, "msg": "Input should be a multiple of 0.01 and greater than 0", "input": raw})
		}
	}
	prevent := v.boolean("prevent_further_usage", ccoBoolPtr(true))
	comment := strings.TrimSpace(v.str("comment", ccoStrPtr("")))
	if len([]rune(comment)) > 1000 {
		v.add(jx.M{"type": "string_too_long", "loc": jx.L{"body", "comment"}, "msg": "String should have at most 1000 characters"})
	}
	v.forbidExtra(keys, "org", "request_id", "decision", "amount", "prevent_further_usage", "comment")
	if r := v.result(); r != nil {
		return r
	}
	ctx := c.R.Context()
	user, entry, herr := orgoVerifyEditor(c, rawOrg)
	if herr != nil {
		return herr.resp()
	}
	org, enterprise := jx.Str(entry["org"]), jx.Str(entry["enterprise"])
	if brFind(orgoMemberRequests(org), requestID) == nil {
		return orgoCode(404, brNotFoundCode).resp()
	}
	target, refused := brClaimReview(requestID)
	if refused != "" {
		status := 409
		if refused == brNotFoundCode {
			status = 404
		}
		return orgoCode(status, refused).resp()
	}
	defer brReleaseReview(requestID)
	var approvedAmount any
	var githubResult jx.M
	if decision == "approve" {
		login := strings.ToLower(jx.Str(target["user_login"]))
		if amount == 0 {
			amount = jx.Float(target["requested_amount"])
		}
		if herr := orgoVerifyMember(ctx, org, login); herr != nil {
			return herr.resp()
		}
		current, herr := orgoCheckedMemberBudget(ctx, entry, login, amount)
		if herr != nil {
			return herr.resp()
		}
		if _, _, herr := orgoRequireOwner(c, org); herr != nil {
			return herr.resp()
		}
		status, budgetID, herr := orgoWriteMemberBudget(ctx, enterprise, login, amount, current, &prevent)
		if herr != nil {
			return herr.resp()
		}
		approvedAmount = amount
		githubResult = jx.M{
			"status": status, "entity_type": "enterprise", "entity_name": enterprise,
			"budget_id": budgetID, "amount": amount, "scope": ScopeUser, "synced_at": jx.NowISO(),
		}
	}
	reviewed := brRecordReview(requestID, jx.Str(user["login"]), decision == "approve", comment, approvedAmount, githubResult, nil, org)
	if reviewed == nil {
		return orgoCode(404, brNotFoundCode).resp()
	}
	return jx.M{"ok": true, "request": reviewed}
}

func orgoDashboard(c *Ctx) any {
	q := &ccoQuery{c: c}
	rawOrg := q.required("org")
	usageScope := "billed"
	if c.Query("scope", "billed") == "members" {
		usageScope = "members"
	}
	if r := q.result(); r != nil {
		return r
	}
	user, entry, herr := orgoRequireOwner(c, rawOrg)
	if herr != nil {
		return herr.resp()
	}
	mode, start, end, herr := ownerPeriod(c)
	if herr != nil {
		return herr.resp()
	}
	org, enterprise := jx.Str(entry["org"]), jx.Str(entry["enterprise"])
	snap := OrgSnapshot(org)
	settings := LoadOrgOwnerSettings()
	var memberLogins jx.StrSet
	if usageScope == "members" {
		memberLogins = orgoMemberLogins(snap)
	}
	budgetStatus := "live"
	var checkedAt any
	budgets, berr := orgoLiveBudgets(c.R.Context(), enterprise)
	if berr != nil {
		budgets = CachedBudgets(enterprise)
		budgetStatus = "unavailable"
	} else {
		checkedAt = jx.NowISO()
	}
	matched := OrgBudgets(budgets, org)
	limitMode := jx.Str(settings["member_budget_limit"])
	orgAmount := OrgBudgetLimit(matched)
	var centers []jx.M
	if limitMode == LimitOrgAndPool {
		centers = orgoCentersWithLivePools(c.R.Context(), enterprise)
	}
	var readOnly any
	switch {
	case isViewOnly(user):
		readOnly = "view_only"
	case budgetStatus != "live":
		readOnly = "budgets_unavailable"
	case len(matched) == 0:
		readOnly = "org_budget_missing"
	}
	userBudgets := []jx.M{}
	seen := jx.StrSet{}
	for _, member := range jx.GetMaps(snap, "members") {
		login := jx.Str(member["login"])
		if login == "" || seen.Has(strings.ToLower(login)) {
			continue
		}
		seen.Add(strings.ToLower(login))
		matches := ccoIndividualCreditBudgets(budgets, login)
		var limit any
		if len(matched) > 0 {
			if l := MemberBudgetLimit(limitMode, orgAmount, BillingCostCenter(centers, login)); l != nil {
				limit = l
			}
		}
		userBudgets = append(userBudgets, jx.M{
			"login":    login,
			"budgets":  orgoNormalize(matches, enterprise),
			"can_edit": readOnly == nil && len(matches) <= 1,
			"limit":    limit,
		})
	}
	if _, _, herr := orgoRequireOwner(c, org); herr != nil {
		return herr.resp()
	}
	members := orgoListOf(snap, "members")
	return jx.M{
		"org":                     org,
		"enterprise":              enterprise,
		"owners":                  orgoListOf(snap, "admins"),
		"members":                 members,
		"member_count":            len(members),
		"synced_at":               snap["synced_at"],
		"period":                  jx.M{"mode": mode, "start": start, "end": end},
		"usage_scope":             usageScope,
		"ai_usage":                BuildAIUsageSection(lowercaseLogins(orgoScopedRecords(LoadAllCSVRecords(CSVTypeAI), enterprise, org, start, end, memberLogins))),
		"usage":                   BuildUsageSection(lowercaseLogins(orgoScopedRecords(LoadAllCSVRecords(CSVTypeUsage), enterprise, org, start, end, memberLogins))),
		"org_budgets":             orgoNormalize(matched, enterprise),
		"can_edit_org_budget":     orgBudgetEditable(org) && budgetStatus == "live" && len(matched) == 1 && !isViewOnly(user),
		"member_budget_limit":     limitMode,
		"budget_status":           budgetStatus,
		"budget_checked_at":       checkedAt,
		"budget_read_only_reason": readOnly,
		"user_budgets":            userBudgets,
	}
}

func orgoMemberLogins(snap jx.M) jx.StrSet {
	logins := jx.StrSet{}
	for _, m := range jx.GetMaps(snap, "members") {
		if login := jx.Str(m["login"]); login != "" {
			logins.Add(strings.ToLower(login))
		}
	}
	return logins
}

// orgoDownloadAICredits serves the AI credit rows behind the org owner view, in GitHub's report format.
// "org" may be repeated: the rows of all these orgs are merged into one file, each row once.
func orgoDownloadAICredits(c *Ctx) any {
	q := &ccoQuery{c: c}
	q.required("org")
	if r := q.result(); r != nil {
		return r
	}
	type orgScope struct {
		enterprise, org string
		members         jx.StrSet
	}
	byMembers := c.Query("scope", "billed") == "members"
	selected := jx.StrSet{}
	scopes := []orgScope{}
	for _, rawOrg := range c.R.URL.Query()["org"] {
		_, entry, herr := orgoRequireOwner(c, rawOrg)
		if herr != nil {
			return herr.resp()
		}
		scope := orgScope{enterprise: jx.Str(entry["enterprise"]), org: jx.Str(entry["org"])}
		if selected.Has(strings.ToLower(scope.org)) {
			continue
		}
		selected.Add(strings.ToLower(scope.org))
		if byMembers {
			scope.members = orgoMemberLogins(OrgSnapshot(scope.org))
		}
		scopes = append(scopes, scope)
	}
	_, start, end, herr := ownerPeriod(c)
	if herr != nil {
		return herr.resp()
	}
	records := []CSVRecord{}
	for _, r := range LoadAllCSVRecords(CSVTypeAI) {
		if !slices.ContainsFunc(scopes, func(s orgScope) bool {
			return orgoInScope(r, s.enterprise, s.org, start, end, s.members)
		}) {
			continue
		}
		// Usage billed to other orgs may name repositories this owner cannot see.
		if r["repository"] != "" && !selected.Has(strings.ToLower(r["organization"])) {
			r = maps.Clone(r)
			r["repository"] = ""
		}
		records = append(records, r)
	}
	if len(records) == 0 {
		return orgoCode(404, "no_usage_data").resp()
	}
	name := []string{"ai-credits", scopes[0].org}
	if len(scopes) > 1 {
		name[1] = strconv.Itoa(len(scopes)) + "-organizations"
	}
	if byMembers {
		name = append(name, "all-member-usage")
	}
	SendCSVExport(c.W, name, CSVColumns(CSVTypeAI), records)
	return nil
}

// orgoSaveOrgBudget changes the amount of the org's existing AI credits budget, when an administrator allows it.
func orgoSaveOrgBudget(c *Ctx) any {
	body, keys, resp := ccoBody(c)
	if resp != nil {
		return resp
	}
	v := &ccoValidator{body: body}
	rawOrg := v.str("org", nil)
	amount, ok := v.number("amount")
	if ok && (math.IsNaN(amount) || math.IsInf(amount, 0) || amount < 0 || !ccoMultipleOf(amount, 0.01)) {
		v.add(jx.M{"type": "value_error", "loc": jx.L{"body", "amount"}, "msg": "Input should be a multiple of 0.01 and at least 0", "input": body["amount"]})
	}
	v.forbidExtra(keys, "org", "amount")
	if r := v.result(); r != nil {
		return r
	}
	ctx := c.R.Context()
	user, entry, herr := orgoVerifyEditor(c, rawOrg)
	if herr != nil {
		return herr.resp()
	}
	org, enterprise := jx.Str(entry["org"]), jx.Str(entry["enterprise"])
	current, herr := orgoEditableOrgBudget(ctx, entry)
	if herr != nil {
		return herr.resp()
	}
	if _, _, herr := orgoRequireOwner(c, org); herr != nil {
		return herr.resp()
	}
	api := APIs.APIForEnterprise(enterprise)
	if api == nil {
		return orgoCode(503, "budgets_unavailable").resp()
	}
	budgetID := jx.Str(current["id"])
	result := api.UpdateBudget(ctx, "enterprise", enterprise, budgetID, jx.M{"budget_amount": amount})
	if result == nil || jx.Truthy(result["error"]) {
		return orgoCode(502, "budget_write_failed").resp()
	}
	if snapshot, cached := cachedBudget(enterprise, budgetID); cached != nil {
		cached["budget_amount"] = amount
		Collector.SaveJSON("budgets", enterprise, snapshot)
	}
	AppendAuditLog(jx.M{
		"timestamp": jx.NowISO(), "action": "owner_set_org_budget",
		"actor": jx.Str(user["login"]), "org": org, "enterprise": enterprise, "amount": amount,
		"previous_amount": current["budget_amount"], "budget_id": budgetID,
	})
	return jx.M{"ok": true}
}

func orgoSaveUserBudget(c *Ctx) any {
	body, keys, resp := ccoBody(c)
	if resp != nil {
		return resp
	}
	v := &ccoValidator{body: body}
	rawOrg := v.str("org", nil)
	rawLogin := v.str("login", nil)
	for _, name := range []string{"org", "login"} {
		if s, ok := body[name].(string); ok && len([]rune(s)) < 1 {
			v.add(jx.M{"type": "string_too_short", "loc": jx.L{"body", name},
				"msg": "String should have at least 1 character", "input": s, "ctx": jx.M{"min_length": 1}})
		}
	}
	amount, amountOK := v.number("amount")
	if amountOK {
		switch {
		case math.IsNaN(amount) || math.IsInf(amount, 0):
			v.add(jx.M{"type": "finite_number", "loc": jx.L{"body", "amount"}, "msg": "Input should be a finite number", "input": body["amount"]})
		case !ccoMultipleOf(amount, 0.01):
			v.add(jx.M{"type": "multiple_of", "loc": jx.L{"body", "amount"}, "msg": "Input should be a multiple of 0.01",
				"input": body["amount"], "ctx": jx.M{"multiple_of": 0.01}})
		case !(amount > 0):
			v.add(jx.M{"type": "greater_than", "loc": jx.L{"body", "amount"}, "msg": "Input should be greater than 0",
				"input": body["amount"], "ctx": jx.M{"gt": 0.0}})
		}
	}
	prevent := v.boolean("prevent_further_usage", ccoBoolPtr(true))
	v.forbidExtra(keys, "org", "login", "amount", "prevent_further_usage")
	if r := v.result(); r != nil {
		return r
	}
	ctx := c.R.Context()
	login := strings.ToLower(strings.TrimSpace(rawLogin))
	user, entry, herr := orgoVerifyBudgetWrite(c, rawOrg, login)
	if herr != nil {
		return herr.resp()
	}
	org, enterprise := jx.Str(entry["org"]), jx.Str(entry["enterprise"])
	current, herr := orgoCheckedMemberBudget(ctx, entry, login, amount)
	if herr != nil {
		return herr.resp()
	}
	if _, _, herr := orgoRequireOwner(c, org); herr != nil {
		return herr.resp()
	}
	action, budgetID, herr := orgoWriteMemberBudget(ctx, enterprise, login, amount, current, &prevent)
	if herr != nil {
		return herr.resp()
	}
	AppendAuditLog(jx.M{
		"timestamp": jx.NowISO(), "action": "org_owner_set_individual_budget",
		"actor": jx.Str(user["login"]), "org": org, "enterprise": enterprise, "login": login,
		"amount": amount, "prevent_further_usage": prevent, "result": action, "budget_id": budgetID,
	})
	return jx.M{"ok": true, "status": action}
}
