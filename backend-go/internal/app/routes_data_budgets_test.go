package app

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/satomic/octofinance/backend-go/internal/ghapi"
	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func TestBudgetEditAndDeleteUpdateGitHubAndCache(t *testing.T) {
	prevDir := DataDir
	DataDir = t.TempDir()
	t.Cleanup(func() { DataDir = prevDir })

	var gotMethod, gotPath, gotBody string
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		gotMethod, gotPath, gotBody = r.Method, r.URL.Path, string(b)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		if status != http.StatusOK {
			_, _ = w.Write([]byte(`{"message":"Must be an enterprise admin"}`))
			return
		}
		_, _ = w.Write([]byte(`{"id":"b1"}`))
	}))
	defer srv.Close()

	APIs.mu.Lock()
	prevInstances, prevOrder, prevEnts := APIs.instances, APIs.instanceOrder, APIs.allEnterprises
	APIs.instances = map[string]*ghapi.Client{"p1": ghapi.New("t", srv.URL)}
	APIs.instanceOrder = []string{"p1"}
	APIs.allEnterprises = []jx.M{{"slug": "acme", "pat_id": "p1"}}
	APIs.mu.Unlock()
	t.Cleanup(func() {
		APIs.mu.Lock()
		APIs.instances, APIs.instanceOrder, APIs.allEnterprises = prevInstances, prevOrder, prevEnts
		APIs.mu.Unlock()
	})

	Collector.SaveJSON("budgets", "acme", jx.M{"enterprise": "acme", "total": 2, "budgets": jx.L{
		jx.M{"id": "b1", "budget_scope": "user", "budget_entity_name": "alice", "budget_amount": 10.0,
			"budget_alerting": jx.M{"will_alert": true, "alert_recipients": jx.L{"boss"}}},
		jx.M{"id": "b2", "budget_scope": "multi_user_customer", "budget_amount": 5.0},
	}})
	call := func(method, body string) (int, jx.M) {
		req := httptest.NewRequest(method, "/api/data/budgets/acme/b1", strings.NewReader(body))
		req.SetPathValue("enterprise", "acme")
		req.SetPathValue("budget_id", "b1")
		c := &Ctx{W: httptest.NewRecorder(), R: req, User: jx.M{"login": "admin"}}
		var out any
		if method == http.MethodPatch {
			out = dataUpdateBudget(c)
		} else {
			out = dataDeleteBudget(c)
		}
		if r, ok := out.(*Resp); ok {
			return r.Status, jx.Map(r.Body)
		}
		return 200, jx.Map(out)
	}
	cachedB1 := func() jx.M {
		_, b := cachedBudget("acme", "b1")
		return b
	}

	// Edit: only will_alert sent, so the cached recipients are kept
	if code, _ := call(http.MethodPatch, `{"budget_amount": 25, "prevent_further_usage": true, "will_alert": false}`); code != 200 {
		t.Fatalf("update status = %d", code)
	}
	if gotMethod != http.MethodPatch || gotPath != "/enterprises/acme/settings/billing/budgets/b1" {
		t.Fatalf("GitHub call = %s %s", gotMethod, gotPath)
	}
	if !strings.Contains(gotBody, `"budget_amount":25`) || !strings.Contains(gotBody, `"alert_recipients":["boss"]`) {
		t.Fatalf("GitHub body = %s", gotBody)
	}
	if b := cachedB1(); jx.Float(b["budget_amount"]) != 25 || b["prevent_further_usage"] != true {
		t.Fatalf("cache not updated: %v", b)
	}

	// A GitHub rejection is passed through and leaves the cache alone
	status = http.StatusForbidden
	code, body := call(http.MethodPatch, `{"budget_amount": 99}`)
	if code != 403 || body["error"] != "Must be an enterprise admin" || jx.Float(cachedB1()["budget_amount"]) != 25 {
		t.Fatalf("rejected update: %d %v cache=%v", code, body, cachedB1())
	}
	if code, _ := call(http.MethodPatch, `{}`); code != 400 {
		t.Fatalf("empty update status = %d", code)
	}

	status = http.StatusOK
	if code, _ := call(http.MethodDelete, ""); code != 200 || gotMethod != http.MethodDelete {
		t.Fatalf("delete status = %d (%s)", code, gotMethod)
	}
	snapshot, b := cachedBudget("acme", "b1")
	if b != nil || len(jx.GetMaps(snapshot, "budgets")) != 1 {
		t.Fatalf("budget not removed from cache: %v", snapshot)
	}

	actions := []string{}
	for _, e := range jx.Maps(loadAuditEntries()) {
		actions = append(actions, jx.Str(e["action"])+":"+jx.Str(e["success"]))
	}
	if strings.Join(actions, ",") != "update_budget:True,update_budget:False,delete_budget:True" {
		t.Fatalf("audit entries = %v", actions)
	}
}
