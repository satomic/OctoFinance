package app

import (
	"reflect"
	"testing"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func TestDataBillingRouteParsesAutoAndFusion(t *testing.T) {
	cases := map[string][2]string{
		"Fusion (High): GPT-6.1 Terra":        {"fusion_high", "GPT-6.1 Terra"},
		"Fusion (Standard): MAI Code 2 Flash": {"fusion_standard", "MAI Code 2 Flash"},
		"fusion(max):GPT-6 Astra":             {"fusion_max", "GPT-6 Astra"},
		"Auto: GPT-6.1 Sol":                   {"auto", "GPT-6.1 Sol"},
		"Claude Opus 5.5":                     {"specific", "Claude Opus 5.5"},
	}
	for in, want := range cases {
		mode, plain := dataBillingRoute(in)
		if mode != want[0] || plain != want[1] {
			t.Errorf("dataBillingRoute(%q) = (%q, %q), want %v", in, mode, plain, want)
		}
	}
}

func TestDataModelKeyJoinsRoutedBillingNames(t *testing.T) {
	for _, name := range []string{"GPT-6 Luna", "Auto: GPT-6 Luna", "Fusion (Standard): GPT-6 Luna", "Fusion (Max):  GPT-6 Luna"} {
		if got := dataModelKey(name); got != "gpt-6-luna" {
			t.Errorf("dataModelKey(%q) = %q", name, got)
		}
	}
}

func routingModel(model, mode string, requests float64, custom bool) jx.M {
	return jx.M{"model": model, "model_selection_mode": mode, "is_custom_enterprise_model": custom,
		"request_count": requests, "token_usage": jx.M{"prompt_tokens_sum": requests * 100, "output_tokens_sum": requests}}
}

func TestDataRoutingAggSplitsModesAndByok(t *testing.T) {
	agg := newDataRoutingAgg()
	agg.add(jx.M{
		"daily_active_local_byok_users": 1.0,
		"totals_by_cli":                 jx.M{"request_count": 130.0},
		"totals_by_client": []any{jx.M{"client": "copilot_cli", "request_count": 41.0, "totals_by_model": []any{
			routingModel("gpt-6-luna", "fusion_standard", 18, false),
			routingModel("gpt-6.1-terra", "fusion_high", 13, false),
			routingModel("my-custom", "user_selected", 10, true),
		}}},
		"totals_by_local_byok": []any{
			jx.M{"byok_kind": "local_user", "surface": "copilot_cli", "request_count": 13.0, "prompt_count": 11.0},
			jx.M{"byok_kind": "remote_user", "surface": "copilot_cli", "request_count": 47.0, "prompt_count": 21.0},
		},
	}, "2026-11-27", false)
	// A user-level record from an older report: no routing or BYOK fields.
	agg.add(jx.M{"user_initiated_interaction_count": 3.0}, "2026-10-01", true)

	credits := newDataCreditsByMode()
	credits.add("fusion_high", 8.5)
	credits.add("specific", 25)
	credits.add("fusion_max", 80)
	r := agg.routingOutput(credits)
	if r["total_requests"] != 41.0 || r["fusion_requests"] != 31.0 || r["custom_model_requests"] != 10.0 {
		t.Fatalf("totals = %v %v %v", r["total_requests"], r["fusion_requests"], r["custom_model_requests"])
	}
	var got []any
	for _, m := range r["modes"].(jx.L) {
		row := m.(jx.M)
		got = append(got, row["mode"], row["requests"], row["ai_credits"])
	}
	want := []any{"fusion_standard", 18.0, nil, "fusion_high", 13.0, 8.5, "user_selected", 10.0, 25.0, "fusion_max", 0.0, 80.0}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("modes = %v, want %v", got, want)
	}
	if hosted := agg.hostedRequestsByModel(); hosted["gpt-6-luna"] != 18 || hosted["claude-haiku-5.5"] != 0 {
		t.Errorf("hosted = %v", hosted)
	}

	b := agg.byokOutput(jx.L{})
	if b["available"] != true || b["total_requests"] != 47.0+13.0 || b["cli_requests"] != 130.0 {
		t.Fatalf("byok = %v", b)
	}
	first := b["kinds"].(jx.L)[0].(jx.M)
	if first["byok_kind"] != "remote_user" || first["prompts"] != 21.0 {
		t.Errorf("first kind = %v", first)
	}
	if daily := b["daily"].(jx.L); len(daily) != 1 || daily[0].(jx.M)["users"] != 1.0 {
		t.Errorf("daily = %v", daily)
	}
}

func TestRoutingToolsRegisteredAfterUserAiUsage(t *testing.T) {
	names := ToolNames()
	for i, n := range names {
		if n == "get_user_ai_usage" {
			if i+2 >= len(names) || names[i+1] != "get_model_routing" || names[i+2] != "get_byok_usage" {
				t.Fatalf("tools after get_user_ai_usage: %v", names[i+1:min(i+3, len(names))])
			}
			return
		}
	}
	t.Fatal("get_user_ai_usage not registered")
}
