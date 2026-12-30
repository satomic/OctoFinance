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

func TestOrgManagersReviewBudgetRequestsOfTheirMembers(t *testing.T) {
	prevDir := DataDir
	DataDir = t.TempDir()
	t.Cleanup(func() { DataDir = prevDir })

	created := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "/memberships/"):
			role := "member"
			if strings.HasSuffix(r.URL.Path, "/olga") {
				role = "admin"
			}
			_, _ = w.Write([]byte(`{"state":"active","role":"` + role + `"}`))
		case r.Method == http.MethodPost:
			body, _ := io.ReadAll(r.Body)
			created = string(body)
			_, _ = w.Write([]byte(`{"budget":{"id":"new"}}`))
		default:
			_, _ = w.Write([]byte(`{"budgets":[{"id":"o","budget_type":"BundlePricing","budget_scope":"organization","budget_product_sku":"ai_credits","budget_entity_name":"Acme","budget_amount":100}],"has_next_page":false}`))
		}
	}))
	defer srv.Close()
	APIs.mu.Lock()
	prevInstances, prevOrder, prevEnts, prevOrgs := APIs.instances, APIs.instanceOrder, APIs.allEnterprises, APIs.orgToPat
	APIs.instances = map[string]*ghapi.Client{"p": ghapi.New("t", srv.URL)}
	APIs.instanceOrder = []string{"p"}
	APIs.allEnterprises = []jx.M{{"slug": "ent", "pat_id": "p"}}
	APIs.orgToPat = map[string]string{"Acme": "p"}
	APIs.mu.Unlock()
	t.Cleanup(func() {
		APIs.mu.Lock()
		APIs.instances, APIs.instanceOrder, APIs.allEnterprises, APIs.orgToPat = prevInstances, prevOrder, prevEnts, prevOrgs
		APIs.mu.Unlock()
	})
	if err := jx.WriteJSON(dataPath("org_owners/Acme_latest.json"), jx.M{"org": "Acme", "enterprise": "ent",
		"admins": jx.L{jx.M{"login": "olga"}}, "members": jx.L{jx.M{"login": "bob"}}}); err != nil {
		t.Fatal(err)
	}
	SetOrgOwnerEnabled("Acme", true, "admin")
	request := func(id, login, kind string) jx.M {
		return jx.M{"id": id, "request_type": kind, "user_login": login, "requested_amount": 50.0, "status": "pending", "created_at": id}
	}
	SaveBudgetRequests([]jx.M{request("a", "Bob", "budget"), request("b", "mallory", "budget"), request("c", "bob", "cost_center")})

	handler := NewHandler()
	call := func(user, method, path, body string) (int, jx.M) {
		authType := "github"
		if user == "admin" {
			authType = "local"
		}
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: Auth.CreateSession(user, user, "", authType, user == "admin", nil)})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		m, _ := jx.Parse(rec.Body.Bytes())
		return rec.Code, jx.Map(m)
	}
	const review = "/api/me/owned-org/budget-request-review"

	if _, owned := call("olga", "GET", "/api/me/owned-orgs", ""); owned["pending_requests"] != 1.0 {
		t.Fatalf("owned orgs = %v, want one pending request", owned)
	}
	if code, _ := call("bob", "GET", "/api/me/owned-org/budget-requests?org=Acme", ""); code != 403 {
		t.Errorf("member may list requests: %d", code)
	}
	for body, want := range map[string]string{
		`{"org":"Acme","request_id":"a","decision":"approve","amount":101}`: "exceeds_budget_limit",
		`{"org":"Acme","request_id":"b","decision":"approve"}`:              "request_not_found",
		`{"org":"Acme","request_id":"c","decision":"approve"}`:              "request_not_found",
	} {
		if _, got := call("olga", "POST", review, body); jx.GetMap(got, "detail")["code"] != want {
			t.Errorf("%s: %v, want %s", body, got, want)
		}
	}
	if created != "" || brFind(LoadBudgetRequests(), "a")["status"] != brStatusPending {
		t.Fatalf("a refused approval changed something: %s", created)
	}
	if code, got := call("olga", "POST", review, `{"org":"Acme","request_id":"a","decision":"approve","amount":80}`); code != 200 {
		t.Fatalf("approve: %d %v", code, got)
	}
	stored := brFind(LoadBudgetRequests(), "a")
	if stored["status"] != brStatusApproved || stored["reviewed_by"] != "olga" || !strings.Contains(created, `"budget_amount":80`) {
		t.Errorf("stored = %v, written = %s", stored, created)
	}
	if code, _ := call("admin", "POST", "/api/budget-requests/review", `{"request_id":"a","decision":"reject"}`); code != 409 {
		t.Errorf("second decision = %d, want 409", code)
	}
}
