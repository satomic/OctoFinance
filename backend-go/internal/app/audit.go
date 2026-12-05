package app

// Audit log: who changed what, kept in data/audit_log.json (Python
// services/audit_log.py). Only administrators can read it.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func init() { registerRoutes(registerAuditRoutes) }

func registerAuditRoutes(r *Router) {
	r.Handle("GET /api/data/audit-log", auditLogRoute)
}

var auditMu sync.Mutex

var auditSecretMarkers = []string{"token", "password", "secret", "authorization", "cookie"}

// AIWriteTools are the AI chat tools that change GitHub or OctoFinance state.
// batch_remove_seats is left out because it writes its own, more detailed entry.
var AIWriteTools = jx.StrSet{}

func init() {
	for _, name := range []string{
		"remove_user_seat", "add_team_member", "record_recommendation",
		"create_cost_center", "update_cost_center", "delete_cost_center",
		"add_cost_center_resources", "remove_cost_center_resources",
		"create_user_budget", "create_cost_center_budget", "update_budget", "delete_budget",
		"batch_create_user_budgets",
		"create_enterprise_team", "update_enterprise_team", "delete_enterprise_team",
		"add_enterprise_team_organizations", "remove_enterprise_team_organizations",
		"add_enterprise_team_members", "remove_enterprise_team_members",
		"sync_data",
	} {
		AIWriteTools.Add(name)
	}
}

const auditResultPreviewChars = 500

func auditFile() string { return filepath.Join(Collector.DataDir(), "audit_log.json") }

func auditIsSecretKey(key string) bool {
	lowered := strings.ToLower(key)
	for _, marker := range auditSecretMarkers {
		if strings.Contains(lowered, marker) {
			return true
		}
	}
	return false
}

// AuditRedact returns a copy of v with secret-looking keys masked.
func AuditRedact(v any) any {
	switch t := v.(type) {
	case jx.M:
		out := jx.M{}
		for k, item := range t {
			if s, isText := item.(string); auditIsSecretKey(k) && isText && s != "" {
				out[k] = "***"
			} else {
				out[k] = AuditRedact(item)
			}
		}
		return out
	case jx.L:
		out := make(jx.L, len(t))
		for i, item := range t {
			out[i] = AuditRedact(item)
		}
		return out
	}
	return v
}

// AuditActor is the login of the signed-in user behind a request.
func AuditActor(c *Ctx) string {
	if login := jx.Str(jx.GetOr(c.User, "login", "")); login != "" {
		return login
	}
	return "anonymous"
}

func loadAuditEntries() jx.L {
	logs := jx.List(jx.ReadJSONOr(auditFile(), jx.L{}))
	if logs == nil {
		return jx.L{}
	}
	return logs
}

// AppendAuditLog appends an entry (secrets masked) under the same lock as Python.
func AppendAuditLog(entry jx.M) {
	auditMu.Lock()
	defer auditMu.Unlock()
	path := auditFile()
	_ = os.MkdirAll(filepath.Dir(path), 0o755)
	redacted := jx.Map(AuditRedact(entry))
	if _, ok := redacted["timestamp"]; !ok {
		redacted["timestamp"] = jx.NowISO()
	}
	withFlock(strings.TrimSuffix(path, ".json")+".lock", func() {
		_ = jx.WriteJSON(path, append(loadAuditEntries(), redacted))
	})
}

// AuditRecord records an action by actor with extra detail fields.
func AuditRecord(action, actor string, details jx.M) {
	if actor == "" {
		actor = "anonymous"
	}
	AppendAuditLog(jx.Merge(jx.M{"timestamp": jx.NowISO(), "action": action, "actor": actor}, details))
}

func auditParseJSON(v any) any {
	if s, ok := v.(string); ok {
		var parsed any
		if json.Unmarshal([]byte(s), &parsed) == nil {
			return parsed
		}
	}
	return v
}

// AuditAITool records a write performed by an AI chat tool for the chatting user.
func AuditAITool(actor, sessionID, tool string, arguments, result any) {
	if !AIWriteTools.Has(tool) {
		return
	}
	parsed := auditParseJSON(result)
	failed := false
	if m := jx.Map(parsed); m != nil && jx.Truthy(m["error"]) {
		failed = true
	}
	text, ok := result.(string)
	if !ok {
		raw, _ := json.Marshal(result)
		text = string(raw)
	}
	if r := []rune(text); len(r) > auditResultPreviewChars {
		text = string(r[:auditResultPreviewChars])
	}
	AuditRecord("ai_tool_write", actor, jx.M{
		"tool": tool, "session_id": sessionID, "arguments": auditParseJSON(arguments),
		"success": !failed, "result": text,
	})
}

// auditWithCostCenterName fills in the cost center name for display when only its ID was recorded.
func auditWithCostCenterName(entry jx.M) jx.M {
	id, ent := jx.Str(entry["cost_center_id"]), jx.Str(entry["enterprise"])
	if jx.Str(entry["cost_center_name"]) != "" || id == "" || ent == "" {
		return entry
	}
	for _, center := range jx.GetMaps(Collector.LoadLatestMap("cost_centers", ent), "cost_centers") {
		if shareIDStr(center["id"]) == id && jx.Str(center["name"]) != "" {
			return jx.Merge(jx.Copy(entry), jx.M{"cost_center_name": center["name"]})
		}
	}
	return entry
}

func auditLogRoute(c *Ctx) any {
	if c.User == nil || !c.IsAdmin() {
		return JSONStatus(403, jx.M{"error": "Administrator access required"})
	}
	action, actor := c.Query("action"), c.Query("actor")
	search := strings.ToLower(strings.TrimSpace(c.Query("q")))
	since, until := c.Query("since"), c.Query("until")
	limit, offset := 100, 0
	if v, ok := jx.FloatOK(c.Query("limit", "100")); ok && v >= 1 && v <= 1000 {
		limit = int(v)
	}
	if v, ok := jx.FloatOK(c.Query("offset", "0")); ok && v >= 0 {
		offset = int(v)
	}
	wanted := jx.StrSet{}
	for _, name := range strings.Split(action, ",") {
		if name != "" {
			wanted.Add(name)
		}
	}
	entries := loadAuditEntries()
	actions, actors := jx.StrSet{}, map[string]bool{}
	for _, e := range entries {
		m := jx.Map(e)
		if a := jx.Str(m["action"]); a != "" {
			actions.Add(a)
		}
		if a := jx.Str(m["actor"]); a != "" {
			actors[a] = true
		}
	}
	matched := jx.L{}
	for i := len(entries) - 1; i >= 0; i-- {
		m := jx.Map(entries[i])
		if m == nil {
			continue
		}
		day := jx.Str(m["timestamp"])
		if len(day) > 10 {
			day = day[:10]
		}
		if len(wanted) > 0 && !wanted.Has(jx.Str(m["action"])) {
			continue
		}
		if actor != "" && !strings.EqualFold(jx.Str(m["actor"]), actor) {
			continue
		}
		if (since != "" && day < since) || (until != "" && day > until) {
			continue
		}
		if search != "" {
			raw, _ := json.Marshal(m)
			if !strings.Contains(strings.ToLower(string(raw)), search) {
				continue
			}
		}
		matched = append(matched, m)
	}
	page := jx.L{}
	if offset < len(matched) {
		end := offset + limit
		if end > len(matched) {
			end = len(matched)
		}
		for _, e := range matched[offset:end] {
			page = append(page, auditWithCostCenterName(jx.Map(e)))
		}
	}
	actionList := make([]string, 0, len(actions))
	for a := range actions {
		actionList = append(actionList, a)
	}
	sort.Strings(actionList)
	actorList := make([]string, 0, len(actors))
	for a := range actors {
		actorList = append(actorList, a)
	}
	sort.Slice(actorList, func(i, j int) bool { return strings.ToLower(actorList[i]) < strings.ToLower(actorList[j]) })
	return jx.M{"entries": page, "total": len(matched), "actions": actionList, "actors": actorList}
}
