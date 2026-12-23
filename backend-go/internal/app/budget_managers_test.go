package app

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func TestBudgetManagerAccountIsScopedAndRevocable(t *testing.T) {
	prevDir := DataDir
	DataDir = t.TempDir()
	t.Cleanup(func() { DataDir = prevDir })
	for name, content := range map[string]jx.M{
		"org_owners/Acme_latest.json":  {"org": "Acme", "enterprise": "ent", "admins": jx.L{}, "members": jx.L{}},
		"org_owners/Other_latest.json": {"org": "Other", "enterprise": "ent", "admins": jx.L{jx.M{"login": "amy"}}, "members": jx.L{}},
	} {
		if err := jx.WriteJSON(dataPath(name), content); err != nil {
			t.Fatal(err)
		}
	}
	if err := Auth.SaveCredentials("admin", "admin-password"); err != nil {
		t.Fatal(err)
	}
	SetOrgOwnerEnabled("Other", true, "admin")
	handler := NewHandler()
	call := func(token, method, path, body string) (int, jx.M, string) {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		for _, ck := range rec.Result().Cookies() {
			token = ck.Value
		}
		m, _ := jx.Parse(rec.Body.Bytes())
		return rec.Code, jx.Map(m), token
	}
	_, _, admin := call("", "POST", "/api/auth/login", `{"username":"admin","password":"admin-password"}`)
	_, created, _ := call(admin, "POST", "/api/data/budget-managers", `{"username":"amy","access":"view","orgs":["acme"]}`)
	password := jx.Str(created["password"])
	_, _, amy := call("", "POST", "/api/auth/login", `{"username":"Amy","password":"`+password+`"}`)
	if code, _, _ := call(amy, "GET", "/api/me/owned-orgs", ""); code != 403 {
		t.Fatalf("initial password must be replaced first, got %d", code)
	}
	code, _, changed := call(amy, "POST", "/api/auth/change-password", `{"current_password":"`+password+`","new_password":"a-better-password"}`)
	if code != 200 {
		t.Fatalf("change password: %d", code)
	}
	if code, _, _ := call(amy, "GET", "/api/me/owned-orgs", ""); code != 401 {
		t.Fatalf("old session must end, got %d", code)
	}
	// "amy" is also the GitHub owner of Other; the account must not inherit that.
	_, owned, _ := call(changed, "GET", "/api/me/owned-orgs", "")
	if orgs := jx.GetMaps(owned, "orgs"); len(orgs) != 1 || orgs[0]["org"] != "Acme" {
		t.Fatalf("orgs = %v, want only Acme", owned)
	}
	for _, path := range []string{"/api/me/dashboard", "/api/budget-requests", "/api/pats", "/api/me/owned-org?org=Other"} {
		if code, _, _ := call(changed, "GET", path, ""); code != 403 {
			t.Errorf("%s = %d, want 403", path, code)
		}
	}
	_, refused, _ := call(changed, "PUT", "/api/me/owned-org/user-budget", `{"org":"Acme","login":"bob","amount":5}`)
	if jx.GetMap(refused, "detail")["code"] != "view_only" {
		t.Errorf("view only write = %v", refused)
	}
	call(admin, "PUT", "/api/data/budget-managers/amy", `{"access":"view","enabled":false,"orgs":["Acme"]}`)
	if code, _, _ := call(changed, "GET", "/api/me/owned-orgs", ""); code != 401 {
		t.Errorf("disabled account still signed in: %d", code)
	}
	for i := 0; i < accountMaxAttempts; i++ {
		call("", "POST", "/api/auth/login", `{"username":"ghost","password":"x"}`)
	}
	if _, locked, _ := call("", "POST", "/api/auth/login", `{"username":"ghost","password":"x"}`); locked["code"] != "too_many_attempts" {
		t.Errorf("after %d failures: %v", accountMaxAttempts, locked)
	}
}
