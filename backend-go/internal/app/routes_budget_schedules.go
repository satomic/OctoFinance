package app

// Scheduled budget changes: administrators for every enterprise budget,
// organization owners and budget managers for the budgets of their
// organizations (Python routers/budget_schedules.py).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func init() { registerRoutes(registerScheduleRoutes) }

func registerScheduleRoutes(r *Router) {
	r.Handle("GET /api/data/budget-schedules", scheduleAdminList)
	r.Handle("POST /api/data/budget-schedules/preview", scheduleAdminPreview)
	r.Handle("POST /api/data/budget-schedules", scheduleAdminCreate)
	r.Handle("PUT /api/data/budget-schedules/{schedule_id}", scheduleAdminUpdate)
	r.Handle("POST /api/data/budget-schedules/{schedule_id}/pause", scheduleAdminPause)
	r.Handle("DELETE /api/data/budget-schedules/{schedule_id}", scheduleAdminDelete)

	r.Handle("GET /api/me/owned-org/budget-schedules", scheduleOrgList)
	r.Handle("POST /api/me/owned-org/budget-schedules/preview", scheduleOrgPreview)
	r.Handle("POST /api/me/owned-org/budget-schedules", scheduleOrgCreate)
	r.Handle("PUT /api/me/owned-org/budget-schedules/{schedule_id}", scheduleOrgUpdate)
	r.Handle("POST /api/me/owned-org/budget-schedules/{schedule_id}/pause", scheduleOrgPause)
	r.Handle("DELETE /api/me/owned-org/budget-schedules/{schedule_id}", scheduleOrgDelete)
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

// scheduleBody is a plan as sent by the UI. Which budget it is for: an
// administrator names an enterprise plus budget_id or login; an organization
// owner names an org plus login, or no login for the organization budget.
type scheduleBody struct {
	scheduleInput
	Enterprise string `json:"enterprise"`
	BudgetID   string `json:"budget_id"`
	Login      string `json:"login"`
	Org        string `json:"org"`
	ScheduleID string `json:"schedule_id"`
}

func scheduleInvalid(message string) *Resp {
	return JSONStatus(422, jx.M{"detail": jx.L{jx.M{"type": "value_error", "loc": jx.L{"body"}, "msg": message}}})
}

func scheduleParse(c *Ctx, into any) *Resp {
	decoder := json.NewDecoder(bytes.NewReader(c.Body()))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(into); err != nil {
		return scheduleInvalid(err.Error())
	}
	return nil
}

func scheduleParseBody(c *Ctx) (*scheduleBody, *Resp) {
	body := &scheduleBody{}
	if resp := scheduleParse(c, body); resp != nil {
		return nil, resp
	}
	if body.Repeat != repeatOnce && body.Repeat != repeatWeekly && body.Repeat != repeatMonthly {
		return nil, scheduleInvalid("repeat should be 'once', 'weekly' or 'monthly'")
	}
	if len([]rune(body.Note)) > 200 {
		return nil, scheduleInvalid("note should have at most 200 characters")
	}
	for _, step := range body.Steps {
		if amount := step.Amount; amount != nil && (*amount < 0 || math.IsInf(*amount, 0) || !ccoMultipleOf(*amount, 0.01)) {
			return nil, scheduleInvalid("amount should be a multiple of 0.01 and at least 0")
		}
	}
	return body, nil
}

func scheduleRefused(err error) *Resp {
	var refused scheduleError
	if !errors.As(err, &refused) {
		Logger.Error("[budget-schedule] " + err.Error())
		return HTTPError(500, "Internal Server Error")
	}
	status := 400
	switch refused {
	case scheduleNotFoundCode:
		status = 404
	case scheduleAlreadyExistsCode, scheduleCompletedCode:
		status = 409
	}
	return orgoCode(status, string(refused)).resp()
}

// ---------------------------------------------------------------------------
// GitHub access while a plan runs
// ---------------------------------------------------------------------------

func (e *ccoHTTPError) code() string {
	if code := jx.Str(jx.Get(jx.Map(e.detail), "code")); code != "" {
		return code
	}
	return jx.Str(e.detail)
}

// asScheduleError turns a refusal into a skipped step and an outage into a retry.
func (e *ccoHTTPError) asScheduleError() error {
	if e.status < 500 {
		return scheduleBlocked(e.code())
	}
	return errors.New(e.code())
}

func scheduleRead(ctx context.Context, plan *budgetSchedule) (jx.M, error) {
	budgets, herr := orgoLiveBudgets(ctx, plan.Enterprise)
	if herr != nil {
		return nil, errors.New(herr.code())
	}
	if plan.Target.Type == scheduleTargetUser {
		budget, herr := orgoMemberBudget(budgets, plan.Target.Login)
		if herr != nil {
			return nil, errors.New(herr.code())
		}
		return budget, nil
	}
	if budget := scheduleFindBudget(budgets, plan.Target.BudgetID); budget != nil {
		return budget, nil
	}
	return nil, errors.New("budget_not_found")
}

func scheduleFindBudget(budgets []jx.M, id string) jx.M {
	for _, budget := range budgets {
		if jx.Str(budget["id"]) == id {
			return budget
		}
	}
	return nil
}

// scheduleCheck decides whether the person whose plan it is may still set this amount.
func scheduleCheck(ctx context.Context, plan *budgetSchedule, amount float64) error {
	authority := plan.Authority
	if authority.Admin {
		return nil
	}
	user := jx.M{"login": authority.Login, "auth_type": authority.AuthType}
	var entry jx.M
	for _, owned := range OrgsOf(user) {
		if strings.EqualFold(jx.Str(owned["org"]), authority.Org) {
			entry = owned
		}
	}
	if entry == nil {
		return scheduleBlocked("schedule_no_access")
	}
	org := jx.Str(entry["org"])
	if isAccount(user) {
		account := GetAccount(authority.Login)
		if account["enabled"] != true || account["access"] != accountAccessEdit {
			return scheduleBlocked("schedule_no_access")
		}
	} else {
		own, herr := orgoLiveMembership(ctx, org, authority.Login)
		if herr != nil {
			return herr.asScheduleError()
		}
		if own == nil || own["role"] != "admin" || own["state"] != "active" {
			return scheduleBlocked("schedule_no_access")
		}
	}
	if plan.Target.Type != scheduleTargetUser {
		if !orgBudgetEditable(org) {
			return scheduleBlocked("org_budget_admin_only")
		}
		return nil
	}
	if herr := orgoVerifyMember(ctx, org, plan.Target.Login); herr != nil {
		return herr.asScheduleError()
	}
	if _, herr := orgoCheckedMemberBudget(ctx, entry, plan.Target.Login, amount); herr != nil {
		return herr.asScheduleError()
	}
	return nil
}

func scheduleWrite(ctx context.Context, plan *budgetSchedule, current jx.M, amount *float64) error {
	budgetID := jx.Str(jx.Get(current, "id"))
	if plan.Target.Type == scheduleTargetUser && amount != nil {
		if _, _, herr := orgoWriteMemberBudget(ctx, plan.Enterprise, plan.Target.Login, *amount, current, nil); herr != nil {
			return errors.New(herr.code())
		}
	} else {
		api := APIs.APIForEnterprise(plan.Enterprise)
		if api == nil {
			return errors.New("budgets_unavailable")
		}
		var result jx.M
		if amount == nil {
			result = api.DeleteBudget(ctx, "enterprise", plan.Enterprise, budgetID)
		} else {
			result = api.UpdateBudget(ctx, "enterprise", plan.Enterprise, budgetID, jx.M{"budget_amount": *amount})
		}
		if result == nil || jx.Truthy(result["error"]) {
			return errors.New("budget_write_failed")
		}
	}
	if current == nil {
		return nil
	}
	snapshot, cached := cachedBudget(plan.Enterprise, budgetID)
	if cached == nil {
		return nil
	}
	if amount != nil {
		cached["budget_amount"] = *amount
	} else {
		kept := jx.L{}
		for _, budget := range jx.GetMaps(snapshot, "budgets") {
			if jx.Str(budget["id"]) != budgetID {
				kept = append(kept, budget)
			}
		}
		snapshot["budgets"], snapshot["total"] = kept, len(kept)
	}
	Collector.SaveJSON("budgets", plan.Enterprise, snapshot)
	return nil
}

var scheduleOperations = scheduleOps{read: scheduleRead, check: scheduleCheck, write: scheduleWrite}

// scheduleSaved returns the plan after running what is already due, so "starting now" shows its result.
func scheduleSaved(c *Ctx, plan *budgetSchedule) any {
	if err := runDueSchedules(context.WithoutCancel(c.R.Context()), scheduleOperations); err != nil {
		return scheduleRefused(err)
	}
	schedules, err := loadSchedules()
	if err != nil {
		return scheduleRefused(err)
	}
	if stored := findSchedule(schedules, plan.ID); stored != nil {
		plan = stored
	}
	return plan.view(nil)
}

func scheduleDelete(c *Ctx, actor string) any {
	err := deleteSchedule(context.WithoutCancel(c.R.Context()), c.Path("schedule_id"), c.QueryBool("restore", false), scheduleOperations, actor)
	var refused scheduleError
	if errors.As(err, &refused) {
		return scheduleRefused(err)
	}
	if err != nil {
		return orgoCode(502, "schedule_restore_failed", "error", err.Error()).resp()
	}
	return jx.M{"deleted": true}
}

func schedulePause(c *Ctx, actor string) any {
	var body struct {
		Paused *bool `json:"paused"`
	}
	if resp := scheduleParse(c, &body); resp != nil {
		return resp
	}
	if body.Paused == nil {
		return Missing("paused")
	}
	plan, err := setSchedulePaused(c.Path("schedule_id"), *body.Paused, actor)
	if err != nil {
		return scheduleRefused(err)
	}
	return scheduleSaved(c, plan)
}

func scheduleSendPreview(body *scheduleBody, existing *budgetSchedule) any {
	upcoming, err := previewSchedule(body.scheduleInput, existing)
	if err != nil {
		return scheduleRefused(err)
	}
	return jx.M{"upcoming": upcoming}
}

// ---------------------------------------------------------------------------
// Administrator endpoints
// ---------------------------------------------------------------------------

func scheduleAdminAuthority(user jx.M) scheduleAuthority {
	return scheduleAuthority{Admin: true, Login: jx.Str(user["login"]), AuthType: jx.Str(user["auth_type"])}
}

func scheduleAdminList(c *Ctx) any {
	if _, herr := ccoCurrentUser(c, true); herr != nil {
		return herr.resp()
	}
	q := &ccoQuery{c: c}
	enterprise := q.required("enterprise")
	if r := q.result(); r != nil {
		return r
	}
	schedules, err := loadSchedules()
	if err != nil {
		return scheduleRefused(err)
	}
	views := []scheduleView{}
	for _, plan := range schedules {
		if plan.Enterprise == enterprise {
			views = append(views, plan.view(ccoBoolPtr(true)))
		}
	}
	return jx.M{"schedules": views}
}

func scheduleAdminPreview(c *Ctx) any {
	if _, herr := ccoCurrentUser(c, true); herr != nil {
		return herr.resp()
	}
	body, resp := scheduleParseBody(c)
	if resp != nil {
		return resp
	}
	schedules, err := loadSchedules()
	if err != nil {
		return scheduleRefused(err)
	}
	return scheduleSendPreview(body, findSchedule(schedules, body.ScheduleID))
}

func scheduleAdminCreate(c *Ctx) any {
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	body, resp := scheduleParseBody(c)
	if resp != nil {
		return resp
	}
	budgets, herr := orgoLiveBudgets(c.R.Context(), body.Enterprise)
	if herr != nil {
		return herr.resp()
	}
	login := strings.TrimSpace(body.Login)
	var target scheduleTarget
	if body.BudgetID != "" {
		budget := scheduleFindBudget(budgets, body.BudgetID)
		if budget == nil {
			return orgoCode(404, "budget_not_found").resp()
		}
		name := jx.Str(budget["budget_entity_name"])
		if name == "" {
			name = jx.Str(budget["user"])
		}
		target = scheduleTarget{Type: scheduleTargetBudget, BudgetID: body.BudgetID, Scope: jx.Str(budget["budget_scope"]), Name: name}
		if target.Scope == ScopeUser && len(ccoIndividualCreditBudgets([]jx.M{budget}, name)) == 1 {
			login = name
		}
	} else {
		known := false
		for _, person := range BuildUserRoster() {
			known = known || strings.EqualFold(jx.Str(person["login"]), login)
		}
		if !known {
			return orgoCode(400, "unknown_user").resp()
		}
	}
	if login != "" {
		if _, herr := orgoMemberBudget(budgets, login); herr != nil {
			return herr.resp()
		}
		target = scheduleTarget{Type: scheduleTargetUser, Login: login}
	}
	plan, err := createSchedule(body.scheduleInput, body.Enterprise, target, scheduleAdminAuthority(user), jx.Str(user["login"]))
	if err != nil {
		return scheduleRefused(err)
	}
	return scheduleSaved(c, plan)
}

func scheduleAdminUpdate(c *Ctx) any {
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	body, resp := scheduleParseBody(c)
	if resp != nil {
		return resp
	}
	plan, err := updateSchedule(c.Path("schedule_id"), body.scheduleInput, scheduleAdminAuthority(user), jx.Str(user["login"]))
	if err != nil {
		return scheduleRefused(err)
	}
	return scheduleSaved(c, plan)
}

func scheduleAdminPause(c *Ctx) any {
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	return schedulePause(c, jx.Str(user["login"]))
}

func scheduleAdminDelete(c *Ctx) any {
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	return scheduleDelete(c, jx.Str(user["login"]))
}

// ---------------------------------------------------------------------------
// Organization owner endpoints
// ---------------------------------------------------------------------------

func scheduleOrgAuthority(user, entry jx.M) scheduleAuthority {
	return scheduleAuthority{Login: jx.Str(user["login"]), AuthType: jx.Str(user["auth_type"]), Org: jx.Str(entry["org"])}
}

// scheduleOrgPlans lists the plans of the org's members and of the org budget.
func scheduleOrgPlans(entry jx.M) ([]*budgetSchedule, error) {
	schedules, err := loadSchedules()
	if err != nil {
		return nil, err
	}
	org := jx.Str(entry["org"])
	members := orgoMemberLogins(OrgSnapshot(org))
	plans := []*budgetSchedule{}
	for _, plan := range schedules {
		if plan.Enterprise != jx.Str(entry["enterprise"]) {
			continue
		}
		concerns := plan.Target.Scope == ScopeOrganization && strings.EqualFold(plan.Target.Name, org)
		if plan.Target.Type == scheduleTargetUser {
			concerns = members.Has(strings.ToLower(plan.Target.Login))
		}
		if concerns {
			plans = append(plans, plan)
		}
	}
	return plans, nil
}

// scheduleOrgCanEdit: plans of an administrator or another organization can only be seen.
func scheduleOrgCanEdit(plan *budgetSchedule, entry jx.M) bool {
	org := jx.Str(entry["org"])
	if plan.Authority.Admin || !strings.EqualFold(plan.Authority.Org, org) {
		return false
	}
	return plan.Target.Type == scheduleTargetUser || orgBudgetEditable(org)
}

// scheduleOrgPlan is the plan named in the path, when the user may change it.
func scheduleOrgPlan(c *Ctx) (jx.M, jx.M, *budgetSchedule, *Resp) {
	q := &ccoQuery{c: c}
	rawOrg := q.required("org")
	if r := q.result(); r != nil {
		return nil, nil, nil, r
	}
	user, entry, herr := orgoVerifyEditor(c, rawOrg)
	if herr != nil {
		return nil, nil, nil, herr.resp()
	}
	plans, err := scheduleOrgPlans(entry)
	if err != nil {
		return nil, nil, nil, scheduleRefused(err)
	}
	plan := findSchedule(plans, c.Path("schedule_id"))
	if plan == nil {
		return nil, nil, nil, orgoCode(404, scheduleNotFoundCode).resp()
	}
	if !scheduleOrgCanEdit(plan, entry) {
		return nil, nil, nil, orgoCode(403, "schedule_read_only").resp()
	}
	return user, entry, plan, nil
}

// scheduleCheckOrgSteps refuses amounts above the limit now rather than when the step runs.
func scheduleCheckOrgSteps(ctx context.Context, entry jx.M, login string, steps []scheduleStep) *ccoHTTPError {
	highest := 0.0
	for _, step := range steps {
		if step.Amount == nil {
			continue
		}
		if *step.Amount <= 0 {
			return orgoCode(400, "invalid_step")
		}
		highest = max(highest, *step.Amount)
	}
	_, herr := orgoCheckedMemberBudget(ctx, entry, login, highest)
	return herr
}

func scheduleOrgList(c *Ctx) any {
	q := &ccoQuery{c: c}
	rawOrg := q.required("org")
	if r := q.result(); r != nil {
		return r
	}
	user, entry, herr := orgoRequireOwner(c, rawOrg)
	if herr != nil {
		return herr.resp()
	}
	plans, err := scheduleOrgPlans(entry)
	if err != nil {
		return scheduleRefused(err)
	}
	views := []scheduleView{}
	for _, plan := range plans {
		views = append(views, plan.view(ccoBoolPtr(!isViewOnly(user) && scheduleOrgCanEdit(plan, entry))))
	}
	return jx.M{"schedules": views}
}

func scheduleOrgPreview(c *Ctx) any {
	q := &ccoQuery{c: c}
	rawOrg := q.required("org")
	if r := q.result(); r != nil {
		return r
	}
	_, entry, herr := orgoRequireOwner(c, rawOrg)
	if herr != nil {
		return herr.resp()
	}
	body, resp := scheduleParseBody(c)
	if resp != nil {
		return resp
	}
	plans, err := scheduleOrgPlans(entry)
	if err != nil {
		return scheduleRefused(err)
	}
	return scheduleSendPreview(body, findSchedule(plans, body.ScheduleID))
}

func scheduleOrgCreate(c *Ctx) any {
	body, resp := scheduleParseBody(c)
	if resp != nil {
		return resp
	}
	ctx := c.R.Context()
	login := strings.ToLower(strings.TrimSpace(body.Login))
	var user, entry jx.M
	var herr *ccoHTTPError
	var target scheduleTarget
	if login != "" {
		if user, entry, herr = orgoVerifyBudgetWrite(c, body.Org, login); herr != nil {
			return herr.resp()
		}
		if herr = scheduleCheckOrgSteps(ctx, entry, login, body.Steps); herr != nil {
			return herr.resp()
		}
		target = scheduleTarget{Type: scheduleTargetUser, Login: login}
	} else {
		if user, entry, herr = orgoVerifyEditor(c, body.Org); herr != nil {
			return herr.resp()
		}
		budget, herr := orgoEditableOrgBudget(ctx, entry)
		if herr != nil {
			return herr.resp()
		}
		target = scheduleTarget{Type: scheduleTargetBudget, BudgetID: jx.Str(budget["id"]), Scope: ScopeOrganization, Name: jx.Str(entry["org"])}
	}
	if _, _, herr := orgoRequireOwner(c, jx.Str(entry["org"])); herr != nil {
		return herr.resp()
	}
	plan, err := createSchedule(body.scheduleInput, jx.Str(entry["enterprise"]), target, scheduleOrgAuthority(user, entry), jx.Str(user["login"]))
	if err != nil {
		return scheduleRefused(err)
	}
	return scheduleSaved(c, plan)
}

func scheduleOrgUpdate(c *Ctx) any {
	body, resp := scheduleParseBody(c)
	if resp != nil {
		return resp
	}
	user, entry, plan, resp := scheduleOrgPlan(c)
	if resp != nil {
		return resp
	}
	if plan.Target.Type == scheduleTargetUser {
		if herr := orgoVerifyMember(c.R.Context(), jx.Str(entry["org"]), plan.Target.Login); herr != nil {
			return herr.resp()
		}
		if herr := scheduleCheckOrgSteps(c.R.Context(), entry, plan.Target.Login, body.Steps); herr != nil {
			return herr.resp()
		}
	}
	plan, err := updateSchedule(plan.ID, body.scheduleInput, scheduleOrgAuthority(user, entry), jx.Str(user["login"]))
	if err != nil {
		return scheduleRefused(err)
	}
	return scheduleSaved(c, plan)
}

func scheduleOrgPause(c *Ctx) any {
	user, _, _, resp := scheduleOrgPlan(c)
	if resp != nil {
		return resp
	}
	return schedulePause(c, jx.Str(user["login"]))
}

func scheduleOrgDelete(c *Ctx) any {
	user, _, _, resp := scheduleOrgPlan(c)
	if resp != nil {
		return resp
	}
	return scheduleDelete(c, jx.Str(user["login"]))
}
