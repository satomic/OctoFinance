package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/satomic/octofinance/backend-go/internal/ghapi"
	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func TestDeletedOrgIsArchivedKeptAndRestored(t *testing.T) {
	prevDir := DataDir
	DataDir = t.TempDir()
	t.Cleanup(func() { DataDir = prevDir })

	orgs := `[{"login":"alpha"},{"login":"gone"}]`
	failOrgs := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/user":
			_, _ = w.Write([]byte(`{"login":"admin"}`))
		case r.URL.Path == "/user/orgs":
			if failOrgs {
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"message":"denied"}`))
			} else if r.URL.Query().Get("page") == "1" {
				_, _ = w.Write([]byte(orgs))
			} else {
				_, _ = w.Write([]byte(`[]`))
			}
		case r.URL.Path == "/user/memberships/orgs":
			_, _ = w.Write([]byte(`[]`))
		case strings.HasPrefix(r.URL.Path, "/orgs/"):
			_, _ = w.Write([]byte(`{"company":"Acme Corp"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	added, err := Pats.Add("main", "archive-test-token", []string{"ent"}, true, "")
	if err != nil {
		t.Fatal(err)
	}
	patID := jx.Str(added["id"])
	t.Cleanup(func() { Pats.Remove(patID) })
	api := ghapi.New("t", srv.URL)
	ctx := context.Background()
	discover := func(previous []jx.M) []jx.M {
		d, err := discoverPAT(ctx, Pats.FindByID(patID), api, previous, false)
		if err != nil {
			t.Fatal(err)
		}
		return d.orgs
	}
	manager := func(entries []jx.M) *APIManager {
		m := &APIManager{instances: map[string]*ghapi.Client{}, orgToPat: map[string]string{}, discoveredUsers: map[string]jx.M{}}
		m.mergeLocked(patID, &discovery{user: jx.M{"login": "admin"}, orgs: entries})
		return m
	}

	first := discover(nil)
	orgs = `[{"login":"alpha"}]`
	second := manager(discover(first))
	if got := second.LiveOrgLogins(); len(got) != 1 || got[0] != "alpha" {
		t.Fatalf("live orgs = %v", got)
	}
	if !second.IsOrgArchived("gone") || second.AllOrgs()[1]["enterprise"] != "Acme Corp" {
		t.Fatalf("gone not archived with its enterprise: %v", second.AllOrgs())
	}

	// A failed org listing neither drops nor archives anything
	failOrgs = true
	kept := manager(discover(second.AllOrgs()))
	if len(kept.LiveOrgLogins()) != 1 || !kept.IsOrgArchived("gone") {
		t.Fatalf("orgs after failed discovery = %v", kept.AllOrgs())
	}
	if got := jx.Strings(Pats.FindByID(patID)["orgs"]); len(got) != 1 || got[0] != "alpha" {
		t.Fatalf("persisted orgs = %v", got)
	}

	// Restart: only pats.json remembers the archived org; it is restored when visible again
	failOrgs = false
	if restarted := manager(discover(nil)); !restarted.IsOrgArchived("gone") {
		t.Fatalf("archived org lost on restart: %v", restarted.AllOrgs())
	}
	orgs = `[{"login":"alpha"},{"login":"gone"}]`
	if restored := manager(discover(nil)); len(restored.ArchivedOrgLogins()) != 0 || len(restored.LiveOrgLogins()) != 2 {
		t.Fatalf("org not restored: %v", restored.AllOrgs())
	}
}
