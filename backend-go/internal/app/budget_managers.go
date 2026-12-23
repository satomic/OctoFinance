package app

// Budget manager accounts: people without a GitHub account who manage budgets
// (Python services/budget_managers.py and routers/budget_managers.py). Stored in
// data/budget_managers.json, keyed by lowercase username and shared with Python.
//
// The session login is "local:<username>". GitHub logins cannot contain a colon,
// so an account can never be taken for the GitHub user of the same name.

import (
	"crypto/rand"
	"errors"
	"math/big"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

const (
	AccountAuthType    = "account"
	accountLoginPrefix = "local:"
	accountAccessEdit  = "edit"
	accountAccessView  = "view"

	accountMinPassword = 10
	accountMaxAttempts = 5
	accountLockTime    = 5 * time.Minute
	// Without characters that are easily confused when read aloud or retyped.
	accountPasswordAlphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
)

var (
	accountUsername = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._@+-]{2,63}$`)
	accountsMu      sync.Mutex

	accountAttemptsMu sync.Mutex
	accountAttempts   = map[string]accountAttempt{}
)

type accountAttempt struct {
	count int
	last  time.Time
}

func accountsFile() string { return dataPath("budget_managers.json") }

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

func loadAccounts() jx.M {
	if m := jx.Map(jx.ReadJSONOr(accountsFile(), jx.M{})); m != nil {
		return m
	}
	return jx.M{}
}

// updateAccounts saves the accounts unless change returns an error, which is
// the code the UI translates.
func updateAccounts(change func(accounts jx.M) (jx.M, error)) (account jx.M, err error) {
	accountsMu.Lock()
	defer accountsMu.Unlock()
	withFlock(strings.TrimSuffix(accountsFile(), ".json")+".lock", func() {
		accounts := loadAccounts()
		if account, err = change(accounts); err == nil {
			err = jx.WriteJSON(accountsFile(), accounts)
		}
	})
	return account, err
}

// GetAccount returns the account behind a session login, nil when it is not one.
func GetAccount(login string) jx.M {
	username, ok := strings.CutPrefix(login, accountLoginPrefix)
	if !ok {
		return nil
	}
	return jx.Map(loadAccounts()[strings.ToLower(username)])
}

func publicAccount(account jx.M) jx.M {
	out := jx.Copy(account)
	for _, key := range []string{"password_hash", "salt", "sessions_valid_after"} {
		delete(out, key)
	}
	return out
}

func isAccount(user jx.M) bool { return jx.Str(user["auth_type"]) == AccountAuthType }

func isViewOnly(user jx.M) bool {
	return isAccount(user) && jx.Str(user["access"]) == accountAccessView
}

// ---------------------------------------------------------------------------
// Assignable scopes
// ---------------------------------------------------------------------------

func assignableOrgs() []jx.M {
	result := []jx.M{}
	for name, data := range Collector.LoadAllLatest("org_owners") {
		snap := jx.Map(data)
		enterprise := jx.Str(snap["enterprise"])
		if enterprise == "" {
			continue // individual budgets exist only inside an enterprise
		}
		org := jx.Str(snap["org"])
		if org == "" {
			org = name
		}
		result = append(result, jx.M{"org": org, "enterprise": enterprise})
	}
	sort.SliceStable(result, func(i, j int) bool {
		return strings.ToLower(jx.Str(result[i]["org"])) < strings.ToLower(jx.Str(result[j]["org"]))
	})
	return result
}

func assignableCostCenters() []jx.M {
	result := []jx.M{}
	for enterprise, data := range Collector.LoadAllLatest("cost_centers") {
		for _, center := range jx.GetMaps(jx.Map(data), "cost_centers") {
			if !jx.Truthy(center["id"]) || jx.Str(jx.GetOr(center, "state", "active")) != "active" {
				continue
			}
			result = append(result, jx.M{"enterprise": enterprise, "id": jx.Str(center["id"]), "name": jx.GetStr(center, "name")})
		}
	}
	sort.SliceStable(result, func(i, j int) bool {
		a, b := jx.Str(result[i]["enterprise"]), jx.Str(result[j]["enterprise"])
		if a != b {
			return a < b
		}
		return strings.ToLower(jx.Str(result[i]["name"])) < strings.ToLower(jx.Str(result[j]["name"]))
	})
	return result
}

func centerKey(center jx.M) string {
	return jx.Str(center["enterprise"]) + "\x00" + jx.Str(center["id"])
}

// OrgsOf lists the orgs a GitHub org owner was allowed to manage, or a budget manager account was assigned.
func OrgsOf(user jx.M) []jx.M {
	login := jx.Str(user["login"])
	if !isAccount(user) {
		return OwnedOrgs(login)
	}
	assigned := jx.StrSet{}
	for _, org := range jx.Strings(GetAccount(login)["orgs"]) {
		assigned.Add(strings.ToLower(org))
	}
	result := []jx.M{}
	for _, entry := range assignableOrgs() {
		if assigned.Has(strings.ToLower(jx.Str(entry["org"]))) {
			result = append(result, entry)
		}
	}
	return result
}

// CentersOf lists the centers a member was made owner of, or a budget manager account was assigned.
func CentersOf(user jx.M) []jx.M {
	login := jx.Str(user["login"])
	if !isAccount(user) {
		return OwnedCostCenters(login)
	}
	assigned := jx.StrSet{}
	for _, center := range jx.GetMaps(GetAccount(login), "cost_centers") {
		assigned.Add(centerKey(center))
	}
	result := []jx.M{}
	for _, center := range assignableCostCenters() {
		if assigned.Has(centerKey(center)) {
			result = append(result, center)
		}
	}
	return result
}

// checkedScopes: assignments may name what exists now, or what the account already had.
func checkedScopes(orgs []string, centers []jx.M, account jx.M) (jx.L, jx.L, error) {
	knownOrgs := map[string]string{}
	for _, entry := range assignableOrgs() {
		knownOrgs[strings.ToLower(jx.Str(entry["org"]))] = jx.Str(entry["org"])
	}
	for _, org := range jx.Strings(account["orgs"]) {
		knownOrgs[strings.ToLower(org)] = org
	}
	knownCenters := jx.StrSet{}
	for _, center := range append(assignableCostCenters(), jx.GetMaps(account, "cost_centers")...) {
		knownCenters.Add(centerKey(center))
	}
	wantedOrgs, wantedCenters := map[string]bool{}, map[string]jx.M{}
	for _, org := range orgs {
		name, ok := knownOrgs[strings.ToLower(org)]
		if !ok {
			return nil, nil, errors.New("unknown_scope")
		}
		wantedOrgs[name] = true
	}
	for _, center := range centers {
		if !knownCenters.Has(centerKey(center)) {
			return nil, nil, errors.New("unknown_scope")
		}
		wantedCenters[centerKey(center)] = jx.M{"enterprise": jx.Str(center["enterprise"]), "id": jx.Str(center["id"])}
	}
	names := make([]string, 0, len(wantedOrgs))
	for name := range wantedOrgs {
		names = append(names, name)
	}
	sort.Strings(names)
	keys := make([]string, 0, len(wantedCenters))
	for key := range wantedCenters {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	outOrgs, outCenters := jx.L{}, jx.L{}
	for _, name := range names {
		outOrgs = append(outOrgs, name)
	}
	for _, key := range keys {
		outCenters = append(outCenters, wantedCenters[key])
	}
	return outOrgs, outCenters, nil
}

// ---------------------------------------------------------------------------
// Passwords and sign-in
// ---------------------------------------------------------------------------

func generateAccountPassword() string {
	out := make([]byte, 16)
	for i := range out {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(accountPasswordAlphabet))))
		if err != nil {
			panic(err)
		}
		out[i] = accountPasswordAlphabet[n.Int64()]
	}
	return string(out)
}

func setAccountPassword(account jx.M, password string, mustChange bool) {
	hash, salt := newPasswordHash(password)
	account["password_hash"], account["salt"] = hash, salt
	account["must_change_password"] = mustChange
	account["sessions_valid_after"] = nowUnix()
}

// registerAccountAttempt counts an attempt before checking it, so parallel guesses cannot slip through.
func registerAccountAttempt(key string) error {
	now := time.Now()
	accountAttemptsMu.Lock()
	defer accountAttemptsMu.Unlock()
	for name, a := range accountAttempts {
		if now.Sub(a.last) >= accountLockTime {
			delete(accountAttempts, name)
		}
	}
	a := accountAttempts[key]
	if a.count >= accountMaxAttempts {
		return errors.New("too_many_attempts")
	}
	accountAttempts[key] = accountAttempt{a.count + 1, now}
	return nil
}

func clearAccountAttempts(key string) {
	accountAttemptsMu.Lock()
	delete(accountAttempts, key)
	accountAttemptsMu.Unlock()
}

// verifyAccount hashes for unknown usernames too, so response times do not reveal which exist.
func verifyAccount(account jx.M, password string) bool {
	salt := jx.Str(account["salt"])
	if salt == "" {
		salt = strings.Repeat("00", 32)
	}
	return Auth.VerifyPassword(password, jx.Str(account["password_hash"]), salt) && account != nil
}

func authenticateAccount(username, password string) (jx.M, error) {
	key := strings.ToLower(strings.TrimSpace(username))
	if err := registerAccountAttempt(key); err != nil {
		return nil, err
	}
	account := jx.Map(loadAccounts()[key])
	if !verifyAccount(account, password) {
		return nil, errors.New("invalid_credentials")
	}
	clearAccountAttempts(key)
	if account["enabled"] != true {
		return nil, errors.New("account_disabled")
	}
	return account, nil
}

func changeAccountPassword(login, current, next string) (jx.M, error) {
	account := GetAccount(login)
	if account == nil {
		return nil, errors.New("not_found")
	}
	key := strings.ToLower(jx.Str(account["username"]))
	if err := registerAccountAttempt(key); err != nil {
		return nil, err
	}
	if !verifyAccount(account, current) {
		return nil, errors.New("wrong_password")
	}
	clearAccountAttempts(key)
	if utf8.RuneCountInString(next) < accountMinPassword || strings.ToLower(next) == key {
		return nil, errors.New("weak_password")
	}
	if next == current {
		return nil, errors.New("same_password")
	}
	return updateAccounts(func(accounts jx.M) (jx.M, error) {
		stored := jx.Map(accounts[key])
		if stored == nil {
			return nil, errors.New("not_found")
		}
		setAccountPassword(stored, next, false)
		return stored, nil
	})
}

// resolveAccountSession returns the current rights of an account session; nil
// once the account is disabled, deleted or has a new password.
func resolveAccountSession(session jx.M) jx.M {
	account := GetAccount(jx.Str(session["login"]))
	if account == nil || account["enabled"] != true || jx.Float(session["created_at"]) < jx.Float(account["sessions_valid_after"]) {
		return nil
	}
	return jx.Merge(session, jx.M{
		"name": account["display_name"], "is_admin": false,
		"access": account["access"], "must_change_password": account["must_change_password"] == true,
	})
}

func startAccountSession(c *Ctx, account jx.M) {
	token := Auth.CreateSession(accountLoginPrefix+jx.Str(account["username"]), jx.Str(account["display_name"]), "", AccountAuthType, false, nil)
	setSessionCookie(c.W, c.R, token)
}

func authAccountLogin(c *Ctx, username, password string) any {
	username = strings.TrimSpace(username)
	account, err := authenticateAccount(username, password)
	if err != nil {
		attempted := username
		if attempted == "" {
			attempted = "anonymous"
		}
		AuditRecord("login_failed", attempted, jx.M{"method": "account", "reason": err.Error()})
		return jx.M{"error": "Invalid username or password.", "code": err.Error()}
	}
	startAccountSession(c, account)
	AuditRecord("login", accountLoginPrefix+jx.Str(account["username"]), jx.M{"method": "account", "is_admin": false})
	return jx.M{"ok": true}
}

// authChangePassword: budget manager accounts change their own password; other sessions of the account end.
func authChangePassword(c *Ctx) any {
	var body struct {
		Current *string `json:"current_password"`
		New     *string `json:"new_password"`
	}
	if r := c.Bind(&body); r != nil {
		return r
	}
	missing := []string{}
	if body.Current == nil {
		missing = append(missing, "current_password")
	}
	if body.New == nil {
		missing = append(missing, "new_password")
	}
	if len(missing) > 0 {
		return Missing(missing...)
	}
	if !isAccount(c.User) {
		return JSONStatus(403, jx.M{"error": "Only budget manager accounts have a password here."})
	}
	account, err := changeAccountPassword(c.Login(), *body.Current, *body.New)
	if err != nil {
		return JSONStatus(400, jx.M{"code": err.Error()})
	}
	startAccountSession(c, account)
	AuditRecord("change_password", c.Login(), nil)
	return jx.M{"ok": true}
}

// ---------------------------------------------------------------------------
// Administrator endpoints
// ---------------------------------------------------------------------------

func init() { registerRoutes(registerBudgetManagerRoutes) }

func registerBudgetManagerRoutes(r *Router) {
	r.Handle("POST /api/auth/change-password", authChangePassword)
	r.Handle("GET /api/data/budget-managers", listBudgetManagers)
	r.Handle("POST /api/data/budget-managers", createBudgetManager)
	r.Handle("PUT /api/data/budget-managers/{username}", updateBudgetManager)
	r.Handle("DELETE /api/data/budget-managers/{username}", deleteBudgetManager)
	r.Handle("POST /api/data/budget-managers/{username}/reset-password", resetBudgetManagerPassword)
}

type accountParams struct {
	username, displayName, access string
	enabled                       bool
	orgs                          []string
	centers                       []jx.M
}

func parseAccountParams(c *Ctx, isNew bool) (*accountParams, *Resp) {
	body, keys, resp := ccoBody(c)
	if resp != nil {
		return nil, resp
	}
	v := &ccoValidator{body: body}
	empty := ""
	p := &accountParams{displayName: v.str("display_name", &empty), access: v.str("access", nil)}
	if s, ok := body["access"].(string); ok && s != accountAccessEdit && s != accountAccessView {
		v.add(jx.M{"type": "literal_error", "loc": jx.L{"body", "access"}, "msg": "Input should be 'edit' or 'view'", "input": s,
			"ctx": jx.M{"expected": "'edit' or 'view'"}})
	}
	if utf8.RuneCountInString(p.displayName) > 100 {
		v.add(jx.M{"type": "string_too_long", "loc": jx.L{"body", "display_name"}, "msg": "String should have at most 100 characters",
			"input": p.displayName, "ctx": jx.M{"max_length": 100}})
	}
	list := func(name string) jx.L {
		raw, ok := body[name]
		if !ok {
			return nil
		}
		items, ok := raw.([]any)
		if !ok {
			v.add(jx.M{"type": "list_type", "loc": jx.L{"body", name}, "msg": "Input should be a valid list", "input": raw})
		}
		return items
	}
	for i, item := range list("orgs") {
		s, ok := item.(string)
		if !ok {
			v.add(jx.M{"type": "string_type", "loc": jx.L{"body", "orgs", i}, "msg": "Input should be a valid string", "input": item})
		}
		p.orgs = append(p.orgs, s)
	}
	for i, item := range list("cost_centers") {
		center := jx.Map(item)
		_, okE := center["enterprise"].(string)
		_, okID := center["id"].(string)
		if !okE || !okID || len(center) != 2 {
			v.add(jx.M{"type": "model_type", "loc": jx.L{"body", "cost_centers", i}, "msg": "Input should have enterprise and id", "input": item})
		}
		p.centers = append(p.centers, center)
	}
	if isNew {
		p.username = strings.TrimSpace(v.str("username", nil))
		v.forbidExtra(keys, "display_name", "access", "orgs", "cost_centers", "username")
	} else {
		p.enabled = v.boolean("enabled", nil)
		v.forbidExtra(keys, "display_name", "access", "orgs", "cost_centers", "enabled")
	}
	return p, v.result()
}

func accountRefused(err error) *Resp {
	status := map[string]int{"not_found": 404, "username_taken": 409}[err.Error()]
	if status == 0 {
		status = http.StatusBadRequest
	}
	return ccoCode(status, err.Error()).resp()
}

func describeAccount(account jx.M) jx.M {
	names := map[string]string{}
	for _, center := range assignableCostCenters() {
		names[centerKey(center)] = jx.Str(center["name"])
	}
	centers := jx.L{}
	for _, center := range jx.GetMaps(account, "cost_centers") {
		name, ok := names[centerKey(center)]
		if !ok {
			name = jx.Str(center["id"])
		}
		centers = append(centers, name)
	}
	return jx.M{
		"username": account["username"], "display_name": account["display_name"], "access": account["access"],
		"account_enabled": account["enabled"], "orgs": account["orgs"], "cost_centers": centers,
	}
}

func listBudgetManagers(c *Ctx) any {
	if _, herr := ccoCurrentUser(c, true); herr != nil {
		return herr.resp()
	}
	stored := loadAccounts()
	keys := make([]string, 0, len(stored))
	for key := range stored {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	accounts := []jx.M{}
	for _, key := range keys {
		accounts = append(accounts, publicAccount(jx.Map(stored[key])))
	}
	orgs := []jx.M{}
	for _, entry := range assignableOrgs() {
		budgets := OrgBudgets(CachedBudgets(jx.Str(entry["enterprise"])), jx.Str(entry["org"]))
		orgs = append(orgs, jx.Merge(entry, jx.M{"has_budget": len(budgets) > 0}))
	}
	return jx.M{"accounts": accounts, "orgs": orgs, "cost_centers": assignableCostCenters()}
}

func createBudgetManager(c *Ctx) any {
	p, resp := parseAccountParams(c, true)
	if resp != nil {
		return resp
	}
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	if !accountUsername.MatchString(p.username) {
		return accountRefused(errors.New("invalid_username"))
	}
	if strings.EqualFold(p.username, jx.Str(Auth.LoadCredentials()["username"])) {
		return accountRefused(errors.New("username_taken"))
	}
	password := generateAccountPassword()
	account, err := updateAccounts(func(accounts jx.M) (jx.M, error) {
		key := strings.ToLower(p.username)
		if accounts[key] != nil {
			return nil, errors.New("username_taken")
		}
		orgs, centers, err := checkedScopes(p.orgs, p.centers, nil)
		if err != nil {
			return nil, err
		}
		account := jx.M{
			"username": p.username, "display_name": orDefault(strings.TrimSpace(p.displayName), p.username), "enabled": true,
			"access": p.access, "orgs": orgs, "cost_centers": centers,
			"created_by": jx.Str(user["login"]), "created_at": jx.NowISO(),
		}
		setAccountPassword(account, password, true)
		accounts[key] = account
		return account, nil
	})
	if err != nil {
		return accountRefused(err)
	}
	AuditRecord("create_budget_manager", jx.Str(user["login"]), describeAccount(account))
	return jx.M{"account": publicAccount(account), "password": password}
}

func orDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

// changeAccount runs change on an existing account under the store lock.
func changeAccount(username string, change func(accounts, account jx.M) error) (jx.M, error) {
	return updateAccounts(func(accounts jx.M) (jx.M, error) {
		account := jx.Map(accounts[strings.ToLower(username)])
		if account == nil {
			return nil, errors.New("not_found")
		}
		return account, change(accounts, account)
	})
}

func updateBudgetManager(c *Ctx) any {
	p, resp := parseAccountParams(c, false)
	if resp != nil {
		return resp
	}
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	account, err := changeAccount(c.Path("username"), func(_, account jx.M) error {
		orgs, centers, err := checkedScopes(p.orgs, p.centers, account)
		if err != nil {
			return err
		}
		if !p.enabled {
			account["sessions_valid_after"] = nowUnix()
		}
		account["display_name"] = orDefault(strings.TrimSpace(p.displayName), jx.Str(account["username"]))
		account["access"], account["enabled"] = p.access, p.enabled
		account["orgs"], account["cost_centers"] = orgs, centers
		return nil
	})
	if err != nil {
		return accountRefused(err)
	}
	AuditRecord("update_budget_manager", jx.Str(user["login"]), describeAccount(account))
	return jx.M{"account": publicAccount(account)}
}

func resetBudgetManagerPassword(c *Ctx) any {
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	password := generateAccountPassword()
	account, err := changeAccount(c.Path("username"), func(_, account jx.M) error {
		setAccountPassword(account, password, true)
		return nil
	})
	if err != nil {
		return accountRefused(err)
	}
	clearAccountAttempts(strings.ToLower(jx.Str(account["username"])))
	AuditRecord("reset_budget_manager_password", jx.Str(user["login"]), jx.M{"username": account["username"]})
	return jx.M{"account": publicAccount(account), "password": password}
}

func deleteBudgetManager(c *Ctx) any {
	user, herr := ccoCurrentUser(c, true)
	if herr != nil {
		return herr.resp()
	}
	username := c.Path("username")
	account, err := changeAccount(username, func(accounts, _ jx.M) error {
		delete(accounts, strings.ToLower(username))
		return nil
	})
	if err != nil {
		return accountRefused(err)
	}
	AuditRecord("delete_budget_manager", jx.Str(user["login"]), jx.M{"username": account["username"]})
	return jx.M{"ok": true}
}
