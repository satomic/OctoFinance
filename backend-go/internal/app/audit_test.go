package app

import (
	"testing"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func TestAuditRedactMasksSecretsOnly(t *testing.T) {
	got := jx.Map(AuditRedact(jx.M{
		"client_id": "abc", "client_secret": "s3cret", "token_replaced": true,
		"nested": jx.M{"token": "ghp_x", "access_token": "", "label": "ok"},
		"list":   jx.L{jx.M{"password": "p"}},
	}))
	if got["client_secret"] != "***" || got["client_id"] != "abc" || got["token_replaced"] != true {
		t.Fatalf("top level not redacted correctly: %v", got)
	}
	nested := jx.Map(got["nested"])
	if nested["token"] != "***" || nested["access_token"] != "" || nested["label"] != "ok" {
		t.Errorf("nested = %v", nested)
	}
	if jx.Map(jx.List(got["list"])[0])["password"] != "***" {
		t.Errorf("list entries not redacted: %v", got["list"])
	}
}
