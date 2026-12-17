package app

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/satomic/octofinance/backend-go/internal/ghapi"
	"github.com/satomic/octofinance/backend-go/internal/githost"
	"github.com/satomic/octofinance/backend-go/internal/jx"
)

// APIManager manages one GitHub client per PAT plus aggregated discovery
// results (orgs with enterprise grouping, enterprises, users).
type APIManager struct {
	mu              sync.RWMutex
	rebuildMu       sync.Mutex
	recovering      atomic.Bool
	instances       map[string]*ghapi.Client // pat_id -> client
	instanceOrder   []string
	orgToPat        map[string]string
	allOrgs         []jx.M          // live + archived orgs
	discoveredUsers map[string]jx.M // pat_id -> user
	userOrder       []string
	allEnterprises  []jx.M
	lastRebuild     time.Time
}

// APIs is the global API manager.
var APIs = &APIManager{
	instances:       map[string]*ghapi.Client{},
	orgToPat:        map[string]string{},
	discoveredUsers: map[string]jx.M{},
}

type discovery struct {
	user        jx.M
	orgs        []jx.M
	enterprises []jx.M
}

// discover runs user/org/enterprise discovery for one PAT outside the lock.
// previous holds the orgs discovered last time; orgs this PAT listed before
// but GitHub no longer returns become archived (kept as history, not synced).
func discoverPAT(ctx context.Context, pat jx.M, api *ghapi.Client, previous []jx.M, verbose bool) (*discovery, error) {
	label := jx.Str(pat["label"])
	patID := jx.Str(pat["id"])
	host := jx.OrStr(pat, "host", githost.DefaultHost)

	user, err := api.DiscoverUser(ctx)
	if err != nil {
		return nil, err
	}
	if verbose {
		printf("[APIManager] PAT '%s' authenticated as: %s", label, jx.GetStr(user, "login", "unknown"))
	}
	Pats.Update(patID, jx.M{"user_login": jx.GetStr(user, "login"), "user_avatar": jx.GetStr(user, "avatar_url")})
	patFields := jx.M{
		"pat_id":    patID,
		"pat_label": label,
		"pat_user":  jx.GetStr(user, "login"),
		"host":      host,
	}

	entries := []jx.M{}
	if jx.GetBoolDef(pat, "include_organizations", true) {
		orgs, err := api.DiscoverOrgs(ctx)
		if err != nil {
			printf("[APIManager] Failed to discover organizations for PAT '%s': %v", label, err)
			// Not knowing the org list is no reason to drop or archive orgs
			for _, o := range previous {
				if jx.Str(o["pat_id"]) == patID {
					entries = append(entries, o)
				}
			}
		} else {
			logins := jx.L{}
			liveLogins := []string{}
			for _, o := range orgs {
				logins = append(logins, jx.Str(o["login"]))
				liveLogins = append(liveLogins, jx.Str(o["login"]))
			}
			if verbose {
				printf("[APIManager] PAT '%s' has %d orgs: %v", label, len(orgs), logins)
			}
			roles := recordOrgRoles(ctx, api, patID, orgs)
			orgEnterprises := jx.M{}
			for _, o := range orgs {
				login := jx.Str(o["login"])
				enterprise := "Unknown"
				detail, derr := api.GetOrgDetail(ctx, login)
				if derr == nil {
					enterprise = strings.TrimSpace(jx.GetStr(detail, "company"))
					if enterprise == "" {
						enterprise = "Independent"
					}
				} else if verbose {
					printf("[APIManager] Failed to get detail for %s: %v", login, derr)
				}
				var role any
				if r, ok := roles[strings.ToLower(login)]; ok {
					role = r
				}
				orgEnterprises[login] = enterprise
				entries = append(entries, jx.Merge(o, patFields, jx.M{
					"enterprise":      enterprise,
					"membership_role": role,
				}))
			}
			archived := archiveMissingOrgs(pat, liveLogins, previous)
			archivedList := jx.L{}
			for _, a := range archived {
				archivedList = append(archivedList, a)
				entries = append(entries, jx.Merge(a, patFields, jx.M{"archived": true, "membership_role": nil}))
			}
			Pats.Update(patID, jx.M{"orgs": logins, "org_enterprises": orgEnterprises, "archived_orgs": archivedList})
		}
	} else {
		Pats.Update(patID, jx.M{"orgs": jx.L{}})
		recordOrgRoles(ctx, api, patID, nil)
		if verbose {
			printf("[APIManager] PAT '%s' has organization scanning disabled, skipping org discovery", label)
		}
	}

	var ents []jx.M
	manual := jx.Strings(pat["enterprise_slugs"])
	if len(manual) > 0 {
		for _, s := range manual {
			ents = append(ents, jx.M{"slug": s, "name": s, "id": nil, "role": "member"})
		}
		if verbose {
			printf("[APIManager] PAT '%s' using %d manually specified enterprise(s): %v", label, len(ents), manual)
		}
	} else {
		ents = api.DiscoverEnterprises(ctx)
		if verbose {
			slugs := []string{}
			for _, e := range ents {
				slugs = append(slugs, jx.Str(e["slug"]))
			}
			printf("[APIManager] PAT '%s' auto-discovered %d enterprise(s): %v", label, len(ents), slugs)
		}
	}
	entEntries := []jx.M{}
	for _, e := range ents {
		entEntries = append(entEntries, jx.Merge(e, jx.M{
			"pat_id":    patID,
			"pat_label": label,
			"pat_user":  jx.GetStr(user, "login"),
			"host":      host,
		}))
	}
	Pats.Update(patID, jx.M{"last_synced_at": jx.NowISO()})
	return &discovery{user: user, orgs: entries, enterprises: entEntries}, nil
}

// archiveMissingOrgs returns a PAT's archived orgs after a successful org
// discovery: orgs it listed last time but GitHub no longer returns become
// archived; archived orgs that are visible again are restored.
func archiveMissingOrgs(pat jx.M, liveLogins []string, previous []jx.M) []jx.M {
	patID := jx.Str(pat["id"])
	live := jx.StrSet{}
	for _, login := range liveLogins {
		live.Add(login)
	}
	known := map[string]jx.M{}
	for _, o := range previous {
		if jx.Str(o["pat_id"]) == patID {
			known[jx.Str(o["login"])] = o
		}
	}
	enterprises := jx.GetMap(pat, "org_enterprises")
	archived := []jx.M{}
	seen := jx.StrSet{}
	for _, a := range jx.Maps(pat["archived_orgs"]) {
		login := jx.Str(a["login"])
		if login == "" || live.Has(login) || seen.Has(login) {
			continue
		}
		seen.Add(login)
		archived = append(archived, a)
	}
	now := jx.NowISO()
	for _, login := range jx.Strings(pat["orgs"]) {
		if live.Has(login) || seen.Has(login) {
			continue
		}
		seen.Add(login)
		prev := known[login]
		enterprise := jx.Str(prev["enterprise"])
		if enterprise == "" {
			enterprise = jx.Str(enterprises[login])
		}
		if enterprise == "" {
			enterprise = "Unknown"
		}
		archived = append(archived, jx.M{
			"login":       login,
			"avatar_url":  prev["avatar_url"],
			"description": prev["description"],
			"enterprise":  enterprise,
			"archived_at": now,
		})
		printf("[APIManager] Organization '%s' is no longer accessible to PAT '%s'; keeping it as history", login, jx.Str(pat["label"]))
	}
	return archived
}

// recordOrgRoles looks up the PAT owner's role in each org and stores it on the
// PAT as org_roles. Copilot data needs an organization owner (or a role with
// Copilot access), so a 403 in an org where the owner is only a "member" is
// expected rather than a broken PAT. Returns nil when the roles are unknown.
func recordOrgRoles(ctx context.Context, api *ghapi.Client, patID string, orgs []jx.M) map[string]string {
	if len(orgs) == 0 {
		Pats.Update(patID, jx.M{"org_roles": jx.M{}})
		return map[string]string{}
	}
	roles := api.GetOrgMemberships(ctx)
	api.ConsumeFailure() // a failed role lookup is not a sync problem
	known := jx.M{}
	for _, o := range orgs {
		login := jx.Str(o["login"])
		if r, ok := roles[strings.ToLower(login)]; ok {
			known[login] = r
		}
	}
	Pats.Update(patID, jx.M{"org_roles": known})
	return roles
}

// OrgRole is the PAT owner's role in an org ("admin"/"member"), or "" when unknown.
func (a *APIManager) OrgRole(org string) string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	for _, o := range a.allOrgs {
		if jx.Str(o["login"]) == org {
			return jx.Str(o["membership_role"])
		}
	}
	return ""
}

// merge folds one PAT's discovery into the aggregate (first PAT wins, a live
// org replaces an archived one). Caller holds mu.
func (a *APIManager) mergeLocked(patID string, d *discovery) {
	if _, ok := a.discoveredUsers[patID]; !ok {
		a.userOrder = append(a.userOrder, patID)
	}
	a.discoveredUsers[patID] = d.user
	for _, o := range d.orgs {
		login := jx.Str(o["login"])
		index := -1
		for i, existing := range a.allOrgs {
			if jx.Str(existing["login"]) == login {
				index = i
				break
			}
		}
		if index < 0 {
			a.allOrgs = append(a.allOrgs, o)
			a.orgToPat[login] = jx.Str(o["pat_id"])
		} else if jx.Truthy(a.allOrgs[index]["archived"]) && !jx.Truthy(o["archived"]) {
			a.allOrgs[index] = o
			a.orgToPat[login] = jx.Str(o["pat_id"])
		}
	}
	for _, e := range d.enterprises {
		slug := jx.Str(e["slug"])
		dup := false
		for _, existing := range a.allEnterprises {
			if jx.Str(existing["slug"]) == slug {
				dup = true
				break
			}
		}
		if !dup {
			a.allEnterprises = append(a.allEnterprises, e)
		}
	}
}

// Rebuild reloads all PATs and reruns discovery for each. If a PAT could not
// be discovered because GitHub was unreachable, discovery is retried in the
// background (see scheduleRecovery).
func (a *APIManager) Rebuild(ctx context.Context) {
	a.rebuildLocked(ctx)
	a.scheduleRecovery()
}

func (a *APIManager) rebuildLocked(ctx context.Context) {
	a.rebuildMu.Lock()
	defer a.rebuildMu.Unlock()

	a.mu.RLock()
	previousOrgs := append([]jx.M(nil), a.allOrgs...)
	previousUsers := make(map[string]jx.M, len(a.discoveredUsers))
	for k, v := range a.discoveredUsers {
		previousUsers[k] = v
	}
	previousEnterprises := append([]jx.M(nil), a.allEnterprises...)
	a.mu.RUnlock()

	pats := Pats.GetAll()
	instances := map[string]*ghapi.Client{}
	order := []string{}
	fresh := &APIManager{instances: instances, orgToPat: map[string]string{}, discoveredUsers: map[string]jx.M{}}
	if len(pats) == 0 {
		printf("[APIManager] No PATs configured, skipping discovery.")
	}
	for _, pat := range pats {
		patID := jx.Str(pat["id"])
		host := jx.OrStr(pat, "host", githost.DefaultHost)
		api := ghapi.New(jx.Str(pat["token"]), githost.APIBase(host))
		instances[patID] = api
		order = append(order, patID)
		d, err := discoverPAT(ctx, pat, api, previousOrgs, true)
		if err != nil {
			printf("[APIManager] Failed to discover for PAT '%s': %T: %v", jx.Str(pat["label"]), err, err)
			CredRecordFailure(patID, err)
			user, ok := previousUsers[patID]
			if !ok {
				continue
			}
			// Keep what this PAT discovered last time instead of dropping its orgs
			printf("[APIManager] PAT '%s' keeps its previously discovered orgs and enterprises", jx.Str(pat["label"]))
			d = &discovery{user: user}
			for _, o := range previousOrgs {
				if jx.Str(o["pat_id"]) == patID {
					d.orgs = append(d.orgs, o)
				}
			}
			for _, e := range previousEnterprises {
				if jx.Str(e["pat_id"]) == patID {
					d.enterprises = append(d.enterprises, e)
				}
			}
		}
		fresh.mergeLocked(patID, d)
	}

	a.mu.Lock()
	a.instances = instances
	a.instanceOrder = order
	a.orgToPat = fresh.orgToPat
	a.allOrgs = fresh.allOrgs
	a.discoveredUsers = fresh.discoveredUsers
	a.userOrder = fresh.userOrder
	a.allEnterprises = fresh.allEnterprises
	a.lastRebuild = time.Now()
	a.mu.Unlock()
}

// Refresh rediscovers orgs unless a rebuild finished within maxAge, so a sync
// archives deleted orgs instead of failing on them.
func (a *APIManager) Refresh(ctx context.Context, maxAge time.Duration) {
	a.mu.RLock()
	last := a.lastRebuild
	a.mu.RUnlock()
	if !last.IsZero() && time.Since(last) < maxAge {
		return
	}
	a.rebuildLocked(ctx)
}

// Discovery recovery: a PAT whose discovery failed only because GitHub could
// not be reached (a dropped connection at startup) contributes no organizations,
// so every dashboard would show no data until the next sync. Instead, discovery
// is retried in the background with a growing interval until it succeeds.

var recoveryDelays = []time.Duration{5 * time.Second, 10 * time.Second, 20 * time.Second,
	40 * time.Second, 80 * time.Second, 160 * time.Second, 5 * time.Minute}

// recoverable lists PATs that are not discovered and were not rejected by GitHub.
func (a *APIManager) recoverable() []string {
	discovered := a.DiscoveredUsers()
	out := []string{}
	for _, pat := range Pats.GetAll() {
		id := jx.Str(pat["id"])
		if discovered[id] != nil {
			continue
		}
		state := jx.Str(jx.GetMap(pat, "credential")["state"])
		if state == "invalid" || state == "forbidden" {
			continue // a rejected token is reported in the UI; retrying cannot fix it
		}
		out = append(out, jx.Str(pat["label"]))
	}
	return out
}

func (a *APIManager) scheduleRecovery() {
	if len(a.recoverable()) == 0 || !a.recovering.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer a.recovering.Store(false)
		for attempt := 0; attempt < 30; attempt++ {
			delay := recoveryDelays[len(recoveryDelays)-1]
			if attempt < len(recoveryDelays) {
				delay = recoveryDelays[attempt]
			}
			pending := a.recoverable()
			if len(pending) == 0 {
				return
			}
			printf("[APIManager] Discovery incomplete for PAT(s) %v (GitHub unreachable); retrying in %s", pending, delay)
			time.Sleep(delay)
			if len(a.recoverable()) == 0 {
				return // a sync or PAT change re-discovered in the meantime
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			a.rebuildLocked(ctx)
			cancel()
			if len(a.recoverable()) == 0 {
				// The outage left these PATs marked "unreachable"; re-check so the
				// UI's sync-failure banner reflects the real token state again.
				checkCtx, checkCancel := context.WithTimeout(context.Background(), time.Minute)
				CredCheckAll(checkCtx, nil)
				checkCancel()
				msg := fmt.Sprintf("GitHub was unreachable at startup; discovery recovered: %d organizations, %d enterprises",
					len(a.AllOrgLogins()), len(a.AllEnterprises()))
				printf("[APIManager] %s", msg)
				Syncs.NotifyDataChanged(msg) // open pages reload instead of showing "no data"
				return
			}
		}
	}()
}

// AddAndDiscover adds one PAT's client and runs discovery. Returns the user.
func (a *APIManager) AddAndDiscover(ctx context.Context, patID string) (jx.M, error) {
	pat := Pats.FindByID(patID)
	if pat == nil {
		return nil, fmt.Errorf("PAT %s not found", patID)
	}
	host := jx.OrStr(pat, "host", githost.DefaultHost)
	api := ghapi.New(jx.Str(pat["token"]), githost.APIBase(host))
	if _, err := api.DiscoverUser(ctx); err != nil {
		return nil, fmt.Errorf("Invalid token: could not authenticate with %s", host)
	}
	d, err := discoverPAT(ctx, pat, api, a.AllOrgs(), false)
	if err != nil {
		return nil, fmt.Errorf("Invalid token: could not authenticate with %s", host)
	}
	a.mu.Lock()
	if _, ok := a.instances[patID]; !ok {
		a.instanceOrder = append(a.instanceOrder, patID)
	}
	a.instances[patID] = api
	a.mergeLocked(patID, d)
	a.mu.Unlock()
	return d.user, nil
}

// RemoveAPI drops a PAT's client and everything discovered through it.
func (a *APIManager) RemoveAPI(patID string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.instances, patID)
	order := []string{}
	for _, id := range a.instanceOrder {
		if id != patID {
			order = append(order, id)
		}
	}
	a.instanceOrder = order
	delete(a.discoveredUsers, patID)
	users := []string{}
	for _, id := range a.userOrder {
		if id != patID {
			users = append(users, id)
		}
	}
	a.userOrder = users
	orgs := []jx.M{}
	for _, o := range a.allOrgs {
		if jx.Str(o["pat_id"]) != patID {
			orgs = append(orgs, o)
		}
	}
	a.allOrgs = orgs
	a.orgToPat = map[string]string{}
	for _, o := range a.allOrgs {
		a.orgToPat[jx.Str(o["login"])] = jx.Str(o["pat_id"])
	}
	ents := []jx.M{}
	for _, e := range a.allEnterprises {
		if jx.Str(e["pat_id"]) != patID {
			ents = append(ents, e)
		}
	}
	a.allEnterprises = ents
}

func (a *APIManager) firstInstanceLocked() *ghapi.Client {
	for _, id := range a.instanceOrder {
		if c, ok := a.instances[id]; ok {
			return c
		}
	}
	return nil
}

// APIForOrg returns the client with access to org (falls back to the first client).
func (a *APIManager) APIForOrg(org string) *ghapi.Client {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if patID, ok := a.orgToPat[org]; ok {
		return a.instances[patID]
	}
	return a.firstInstanceLocked()
}

// APIForEnterprise returns the client with access to an enterprise (falls back to the first client).
func (a *APIManager) APIForEnterprise(slug string) *ghapi.Client {
	a.mu.RLock()
	defer a.mu.RUnlock()
	for _, e := range a.allEnterprises {
		if jx.Str(e["slug"]) == slug {
			if c, ok := a.instances[jx.Str(e["pat_id"])]; ok {
				return c
			}
		}
	}
	return a.firstInstanceLocked()
}

// AllOrgs returns discovered orgs (copies).
func (a *APIManager) AllOrgs() []jx.M {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]jx.M, len(a.allOrgs))
	for i, o := range a.allOrgs {
		out[i] = jx.Copy(o)
	}
	return out
}

// AllEnterprises returns discovered enterprises (copies).
func (a *APIManager) AllEnterprises() []jx.M {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]jx.M, len(a.allEnterprises))
	for i, e := range a.allEnterprises {
		out[i] = jx.Copy(e)
	}
	return out
}

// EnterprisePseudoOrgs returns enterprises whose PAT discovered no orgs — those
// get enterprise-level usage aggregation.
func (a *APIManager) EnterprisePseudoOrgs() []jx.M {
	a.mu.RLock()
	defer a.mu.RUnlock()
	perPat := map[string]int{}
	for _, o := range a.allOrgs {
		if id := jx.Str(o["pat_id"]); id != "" && !jx.Truthy(o["archived"]) {
			perPat[id]++
		}
	}
	out := []jx.M{}
	for _, e := range a.allEnterprises {
		if perPat[jx.Str(e["pat_id"])] == 0 {
			out = append(out, jx.Copy(e))
		}
	}
	return out
}

// HostForOrg returns the GitHub host an org was discovered on.
func (a *APIManager) HostForOrg(org string) string {
	a.mu.RLock()
	for _, o := range a.allOrgs {
		if jx.Str(o["login"]) == org {
			h := jx.OrStr(o, "host", githost.DefaultHost)
			a.mu.RUnlock()
			return h
		}
	}
	a.mu.RUnlock()
	if strings.HasSuffix(org, "-enterprise") {
		return a.HostForEnterprise(strings.TrimSuffix(org, "-enterprise"))
	}
	return defaultHost()
}

// HostForEnterprise returns the GitHub host an enterprise belongs to.
func (a *APIManager) HostForEnterprise(slug string) string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	for _, e := range a.allEnterprises {
		if jx.Str(e["slug"]) == slug {
			return jx.OrStr(e, "host", githost.DefaultHost)
		}
	}
	return defaultHost()
}

// WebBaseForOrg is the web URL base for an org's host.
func (a *APIManager) WebBaseForOrg(org string) string { return githost.WebBase(a.HostForOrg(org)) }

// WebBaseForEnterprise is the web URL base for an enterprise's host.
func (a *APIManager) WebBaseForEnterprise(slug string) string {
	return githost.WebBase(a.HostForEnterprise(slug))
}

func defaultHost() string {
	pats := Pats.GetAll()
	if len(pats) > 0 {
		return jx.OrStr(pats[0], "host", githost.DefaultHost)
	}
	return githost.DefaultHost
}

// DiscoveredUsers returns pat_id -> user.
func (a *APIManager) DiscoveredUsers() map[string]jx.M {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make(map[string]jx.M, len(a.discoveredUsers))
	for k, v := range a.discoveredUsers {
		out[k] = v
	}
	return out
}

// DiscoveredLogins returns the logins of discovered PAT users in discovery order.
func (a *APIManager) DiscoveredLogins() []string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := []string{}
	for _, id := range a.userOrder {
		if u, ok := a.discoveredUsers[id]; ok {
			out = append(out, jx.GetStr(u, "login"))
		}
	}
	return out
}

// AllOrgLogins returns all discovered org logins, archived ones included.
func (a *APIManager) AllOrgLogins() []string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := []string{}
	for _, o := range a.allOrgs {
		out = append(out, jx.Str(o["login"]))
	}
	return out
}

// LiveOrgs returns the orgs the PATs can still access — the ones a sync refreshes.
func (a *APIManager) LiveOrgs() []jx.M {
	out := []jx.M{}
	for _, o := range a.AllOrgs() {
		if !jx.Truthy(o["archived"]) {
			out = append(out, o)
		}
	}
	return out
}

// LiveOrgLogins returns the logins of LiveOrgs.
func (a *APIManager) LiveOrgLogins() []string {
	out := []string{}
	for _, o := range a.LiveOrgs() {
		out = append(out, jx.Str(o["login"]))
	}
	return out
}

// ArchivedOrgLogins returns orgs no longer accessible whose data is kept as history.
func (a *APIManager) ArchivedOrgLogins() []string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := []string{}
	for _, o := range a.allOrgs {
		if jx.Truthy(o["archived"]) {
			out = append(out, jx.Str(o["login"]))
		}
	}
	return out
}

// IsOrgArchived reports whether org is an archived (history-only) org.
func (a *APIManager) IsOrgArchived(org string) bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	for _, o := range a.allOrgs {
		if jx.Str(o["login"]) == org {
			return jx.Truthy(o["archived"])
		}
	}
	return false
}

// HasInstances reports whether any client exists.
func (a *APIManager) HasInstances() bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return len(a.instances) > 0
}
