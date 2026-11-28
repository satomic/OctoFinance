"""Copilot Fusion / Auto routing and local BYOK in the Usage Metrics dashboard.

Fixtures follow the shape of real 2026-11 Copilot usage metrics reports:
``totals_by_client[].totals_by_model[]`` (server-side, GitHub-hosted requests with
``model_selection_mode``) and ``totals_by_local_byok[]`` (client telemetry of
requests sent straight to a user-configured provider).
"""
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend.app.routers import data
from backend.app.tools import usage_tools
from backend.app.services.api_manager import APIManager
from backend.app.services.data_collector import DataCollector


def _model(model, mode, requests, prompt=0, output=0, custom=False):
    return {"model": model, "model_selection_mode": mode, "is_custom_enterprise_model": custom,
            "request_count": requests,
            "token_usage": {"prompt_tokens_sum": prompt, "output_tokens_sum": output}}


def _byok(kind, requests, prompts, prompt_tokens=0, output_tokens=0, surface="copilot_cli"):
    return {"byok_kind": kind, "surface": surface, "session_count": prompts, "request_count": requests,
            "prompt_count": prompts,
            "token_usage": {"prompt_tokens_sum": prompt_tokens, "output_tokens_sum": output_tokens}}


DAY1 = {
    "day": "2026-11-26",
    "daily_active_local_byok_users": 0,
    "totals_by_cli": {"request_count": 10},
    "totals_by_model_feature": [
        {"model": "gpt-6-luna", "feature": "copilot_cli", "user_initiated_interaction_count": 4},
    ],
    "totals_by_client": [
        {"client": "vscode", "request_count": 12, "totals_by_model": [
            _model("gpt-6-luna", "fusion_standard", 8, 800, 80),
            _model("claude-opus-5.5", "user_selected", 4, 400, 40),
        ]},
    ],
}
DAY2 = {
    "day": "2026-11-27",
    "daily_active_local_byok_users": 1,
    "totals_by_cli": {"request_count": 130},
    "totals_by_model_feature": [
        {"model": "gpt-6-luna", "feature": "copilot_cli", "user_initiated_interaction_count": 16},
        {"model": "claude-sonnet-5.5", "feature": "copilot_cli", "user_initiated_interaction_count": 8},
        {"model": "claude-haiku-5.5", "feature": "copilot_cli", "user_initiated_interaction_count": 4},
    ],
    "totals_by_client": [
        {"client": "copilot_cli", "request_count": 71, "totals_by_model": [
            _model("gpt-6-luna", "fusion_standard", 18, 381694, 1820),
            _model("gpt-6.1-terra", "fusion_high", 13, 269795, 1398),
            _model("gpt-6.2-astra", "fusion_max", 10, 225622, 717),
            _model("claude-sonnet-5.5", "user_selected", 6, 189113, 461),
            _model("gpt-6.1-sol", "auto", 3, 3000, 30),
            _model("my-custom", "user_selected", 2, 200, 20, custom=True),
        ]},
    ],
    "totals_by_local_byok": [
        _byok("local_user", 13, 11, 218075, 3149),
        _byok("remote_user", 47, 21, 1027795, 7083),
    ],
}
AI_CREDITS = {
    "timePeriod": {"year": 2026, "month": 11},
    "usageItems": [
        {"model": "Fusion (Standard): GPT-6 Luna", "grossQuantity": 1.5},
        {"model": "Fusion (High): GPT-6.1 Terra", "grossQuantity": 8.5},
        {"model": "Fusion (Max): GPT-6.2 Astra", "grossQuantity": 45.0},
        {"model": "Fusion (Max): GPT-6 Astra", "grossQuantity": 35.0},
        {"model": "Auto: GPT-6.1 Sol", "grossQuantity": 2.0},
        {"model": "Claude Sonnet 5.5", "grossQuantity": 25.0},
        {"model": "Claude Opus 5.5", "grossQuantity": 100.0},
    ],
}


def _user(login, day, *, used_local_byok, cli, byok=None, client_models=None):
    rec = {"user_login": login, "day": day, "used_local_byok": used_local_byok,
           "user_initiated_interaction_count": 1,
           "totals_by_cli": {"request_count": cli} if cli is not None else None,
           "totals_by_client": [{"client": "copilot_cli", "request_count": sum(m["request_count"] for m in client_models or []),
                                 "totals_by_model": client_models or []}]}
    if byok is not None:
        rec["totals_by_local_byok"] = byok
    return rec


USERS = {"records": [
    _user("satomic", "2026-11-27", used_local_byok=True, cli=130,
          byok=[_byok("local_user", 13, 11), _byok("remote_user", 47, 21)],
          client_models=[_model("gpt-6.2-astra", "fusion_max", 10)]),
    _user("satomic", "2026-11-26", used_local_byok=False, cli=10,
          client_models=[_model("gpt-6-luna", "fusion_standard", 8)]),
    _user("alice", "2026-11-27", used_local_byok=None, cli=None,
          client_models=[_model("claude-opus-5.5", "user_selected", 4)]),
    _user("bob", "2026-11-27", used_local_byok=False, cli=5,
          byok=[_byok("local_user", 2, 1)], client_models=[]),
]}


class BillingRouteTests(unittest.TestCase):
    def test_billing_route_parses_auto_and_fusion_prefixes(self):
        self.assertEqual(data._billing_route("Fusion (High): GPT-6.1 Terra"), ("fusion_high", "GPT-6.1 Terra"))
        self.assertEqual(data._billing_route("Fusion (Standard): MAI Code 2 Flash"), ("fusion_standard", "MAI Code 2 Flash"))
        self.assertEqual(data._billing_route("fusion(max):GPT-6 Astra"), ("fusion_max", "GPT-6 Astra"))
        self.assertEqual(data._billing_route("Auto: GPT-6.1 Sol"), ("auto", "GPT-6.1 Sol"))
        self.assertEqual(data._billing_route("Claude Opus 5.5"), ("specific", "Claude Opus 5.5"))

    def test_model_key_joins_routed_billing_names_with_metric_slugs(self):
        for name in ("GPT-6 Luna", "Auto: GPT-6 Luna", "Fusion (Standard): GPT-6 Luna", "Fusion (Max):  GPT-6 Luna"):
            self.assertEqual(data._model_key(name), "gpt-6-luna")
        self.assertEqual(data._model_key("gpt-6.1-terra"), "gpt-6.1-terra")


class RoutingByokDashboardTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.manager = APIManager()
        self.manager._all_enterprises = []
        self.manager._all_orgs = [{"login": "org", "pat_id": "token"}]
        self.collector = DataCollector(Path(directory), api_manager=self.manager)
        self.enterContext(patch.object(data, "data_collector", self.collector))
        self.enterContext(patch.object(data, "api_manager", self.manager))
        self.collector._save_json("usage", "org", {"records": [{"day_totals": [DAY1, DAY2]}]})
        self.collector._save_json("usage_users", "org", USERS)
        self.collector._save_json("ai_credits", "org", AI_CREDITS)

    async def test_model_routing_section_splits_modes_with_credits(self):
        dash = await data.get_dashboard("", "", "", "", "")
        routing = dash["model_routing"]
        self.assertTrue(routing["available"])
        self.assertEqual(routing["total_requests"], 12 + 52)
        self.assertEqual(routing["fusion_requests"], 8 + 18 + 13 + 10)
        self.assertEqual(routing["auto_requests"], 3)
        self.assertEqual(routing["custom_model_requests"], 2)
        modes = {m["mode"]: m for m in routing["modes"]}
        self.assertEqual(modes["fusion_standard"]["requests"], 26)
        self.assertEqual(modes["fusion_standard"]["prompt_tokens"], 800 + 381694)
        self.assertEqual(modes["fusion_standard"]["ai_credits"], 1.5)
        self.assertEqual(modes["fusion_max"]["ai_credits"], 80.0)
        self.assertEqual(modes["auto"]["ai_credits"], 2.0)
        # Specifically requested models are billed without a prefix.
        self.assertEqual(modes["user_selected"]["ai_credits"], 125.0)
        self.assertEqual([m["mode"] for m in routing["modes"]][0], "fusion_standard")
        clients = {c["client"]: c for c in routing["clients"]}
        self.assertEqual(clients["copilot_cli"], {"client": "copilot_cli", "requests": 71, "fusion_requests": 41})
        self.assertEqual(clients["vscode"]["fusion_requests"], 8)
        self.assertEqual(routing["daily"][1], {"day": "2026-11-27", "requests": {
            "fusion_standard": 18, "fusion_high": 13, "fusion_max": 10, "user_selected": 8, "auto": 3}})
        custom = [m for m in routing["models"] if m["model"] == "my-custom"][0]
        self.assertEqual(custom["custom_requests"], 2)

    async def test_credits_for_a_mode_without_requests_get_their_own_row(self):
        credits = {**AI_CREDITS, "usageItems": AI_CREDITS["usageItems"] + [
            {"model": "Fusion (Fast): GPT-6 Luna", "grossQuantity": 0.25}]}
        self.collector._save_json("ai_credits", "org", credits)
        dash = await data.get_dashboard("", "", "", "", "")
        fast = [m for m in dash["model_routing"]["modes"] if m["mode"] == "fusion_fast"]
        self.assertEqual(fast, [{"mode": "fusion_fast", "requests": 0, "prompt_tokens": 0,
                                 "output_tokens": 0, "ai_credits": 0.25}])

    async def test_fusion_billing_rows_merge_into_model_usage(self):
        dash = await data.get_dashboard("", "", "", "", "")
        usage = {m["model"]: m for m in dash["model_usage"]}
        # Before the fix these stayed as separate "Fusion (...)" rows with no interactions.
        self.assertFalse(any(m.startswith("Fusion") for m in usage))
        self.assertEqual(usage["gpt-6-luna"]["ai_credits"], 1.5)
        self.assertEqual(usage["gpt-6-luna"]["hosted_requests"], 26)
        # BYOK-only model: telemetry interactions, but no GitHub-hosted requests.
        self.assertEqual(usage["claude-haiku-5.5"]["interactions"], 4)
        self.assertEqual(usage["claude-haiku-5.5"]["hosted_requests"], 0)
        self.assertEqual(usage["claude-sonnet-5.5"]["hosted_requests"], 6)
        # Billing-only rows are still appended under the plain model name, with zero
        # hosted requests; every routing of the model is summed.
        self.assertEqual(usage["Claude Opus 5.5"]["hosted_requests"], 0)
        self.assertEqual(usage["GPT-6 Astra"]["ai_credits"], 35.0)

    async def test_byok_section_from_aggregated_report(self):
        byok = (await data.get_dashboard("", "", "", "", ""))["byok"]
        self.assertTrue(byok["available"])
        self.assertEqual(byok["total_requests"], 60)
        self.assertEqual(byok["cli_requests"], 140)
        self.assertEqual([(k["byok_kind"], k["requests"], k["prompts"]) for k in byok["kinds"]],
                         [("remote_user", 47, 21), ("local_user", 13, 11)])
        self.assertEqual(byok["daily"], [{"day": "2026-11-26", "users": 0, "requests": 0},
                                         {"day": "2026-11-27", "users": 1, "requests": 60}])
        self.assertEqual(byok["active_users"], 2)
        self.assertEqual(byok["users"][0], {"user": "satomic", "byok_requests": 60, "byok_days": 1,
                                            "cli_requests": 140, "app_requests": 0,
                                            "kinds": ["local_user", "remote_user"]})
        self.assertEqual(byok["users"][1]["user"], "bob")

    async def test_user_filter_rebuilds_routing_and_byok_from_user_records(self):
        dash = await data.get_dashboard("", "", "satomic", "", "")
        routing, byok = dash["model_routing"], dash["byok"]
        self.assertEqual(routing["total_requests"], 18)
        self.assertEqual({m["mode"] for m in routing["modes"]}, {"fusion_max", "fusion_standard"})
        # Billing has no user dimension, so no credits under a user/team filter.
        self.assertTrue(all(m["ai_credits"] is None for m in routing["modes"]))
        self.assertEqual(byok["total_requests"], 60)
        self.assertEqual(byok["daily"], [{"day": "2026-11-26", "users": 0, "requests": 0},
                                         {"day": "2026-11-27", "users": 1, "requests": 60}])
        self.assertEqual([u["user"] for u in byok["users"]], ["satomic"])

    async def test_byok_days_count_once_when_a_user_is_in_several_orgs(self):
        self.manager._all_orgs.append({"login": "org2", "pat_id": "token"})
        self.collector._save_json("usage_users", "org2", {"records": [USERS["records"][0]]})
        dash = await data.get_dashboard("", "", "", "", "")
        satomic = [u for u in dash["byok"]["users"] if u["user"] == "satomic"][0]
        # Each org report carries the user's full activity; every (user, day) counts once.
        self.assertEqual((satomic["byok_requests"], satomic["byok_days"], satomic["cli_requests"]), (60, 1, 140))
        # With several scopes, routing and BYOK come from the deduplicated user-level records.
        self.assertEqual(dash["byok"]["total_requests"], 62)
        self.assertEqual(dash["byok"]["daily"], [{"day": "2026-11-26", "users": 0, "requests": 0},
                                                 {"day": "2026-11-27", "users": 2, "requests": 62}])
        self.assertEqual(dash["model_routing"]["total_requests"], 10 + 8 + 4)

    async def test_scope_without_user_report_falls_back_to_aggregated_report(self):
        self.manager._all_orgs.append({"login": "org3", "pat_id": "token"})
        self.collector._save_json("usage", "org3", {"records": [{"day_totals": [{
            "day": "2026-11-27", "daily_active_local_byok_users": 1,
            "totals_by_client": [{"client": "vscode", "request_count": 5, "totals_by_model": [
                _model("gpt-6-luna", "fusion_high", 5)]}],
            "totals_by_local_byok": [_byok("local_user", 3, 3)],
        }]}]})
        dash = await data.get_dashboard("", "", "", "", "")
        self.assertEqual(dash["model_routing"]["total_requests"], 22 + 5)
        self.assertEqual(dash["byok"]["total_requests"], 62 + 3)

    async def test_date_range_applies(self):
        dash = await data.get_dashboard("", "", "", "2026-11-26", "2026-11-26")
        self.assertEqual(dash["model_routing"]["total_requests"], 12)
        self.assertEqual(dash["byok"]["total_requests"], 0)
        self.assertEqual(dash["byok"]["users"], [])

    async def test_reports_without_the_new_fields(self):
        self.collector._save_json("usage", "org", {"records": [{"day_totals": [
            {"day": "2026-10-01", "user_initiated_interaction_count": 3}]}]})
        self.collector._save_json("usage_users", "org", {"records": [
            {"user_login": "old", "day": "2026-10-01", "user_initiated_interaction_count": 3}]})
        # Saving merges with the fixture days, so look at the old day only.
        dash = await data.get_dashboard("", "", "", "2026-10-01", "2026-10-01")
        self.assertFalse(dash["model_routing"]["available"])
        self.assertFalse(dash["byok"]["available"])
        self.assertEqual(dash["byok"]["users"], [])
        self.assertEqual(dash["byok"]["daily"], [])


class RoutingByokToolTests(RoutingByokDashboardTests):
    """The AI chat tools get_model_routing / get_byok_usage agree with the dashboard."""

    def _params(self, **kw):
        return usage_tools.RoutingQueryParams(**kw)

    async def test_model_routing_tool_matches_dashboard(self):
        dash = (await data.get_dashboard("", "", "", "", ""))["model_routing"]
        r = usage_tools.model_routing_result(self.collector, self.manager, self._params())
        self.assertEqual(r["scopes"], ["org"])
        self.assertEqual(r["total_requests"], dash["total_requests"])
        self.assertEqual(r["fusion_share_pct"], round(49 / 64 * 100, 1))
        self.assertEqual(r["ai_credit_period"], "2026-11")
        self.assertEqual([m["mode"] for m in r["modes"]], [m["mode"] for m in dash["modes"]])
        fmax = [m for m in r["modes"] if m["mode"] == "fusion_max"][0]
        self.assertEqual((fmax["ai_credits"], fmax["share_pct"]), (80.0, round(10 / 64 * 100, 1)))
        self.assertNotIn("error", r)
        self.assertEqual(len(r["notes"]), 4)

    async def test_model_routing_tool_user_filter_has_no_credits(self):
        r = usage_tools.model_routing_result(self.collector, self.manager, self._params(user="Satomic"))
        self.assertEqual(r["total_requests"], 18)
        self.assertIsNone(r["ai_credit_period"])
        self.assertTrue(all(m["ai_credits"] is None for m in r["modes"]))

    async def test_byok_tool(self):
        b = usage_tools.byok_usage_result(self.collector, self.manager, self._params())
        self.assertEqual(b["total_requests"], 60)
        self.assertEqual(b["byok_share_of_cli_app_pct"], round(60 / 140 * 100, 1))
        self.assertEqual(b["daily"], [{"day": "2026-11-27", "users": 1, "requests": 60}])
        self.assertEqual(b["users"][0]["user"], "satomic")
        self.assertEqual(b["users"][0]["byok_share_pct"], round(60 / 140 * 100, 1))

    async def test_tools_explain_missing_data(self):
        p = self._params(date_from="2026-10-01", date_to="2026-10-01")
        self.assertIn("run sync_data", usage_tools.model_routing_result(self.collector, self.manager, p)["error"])
        self.assertIn("run sync_data", usage_tools.byok_usage_result(self.collector, self.manager, p)["error"])

    def test_tools_are_registered(self):
        names = [t.name for t in usage_tools.create_usage_tools(self.collector)]
        self.assertEqual(names[5:7], ["get_model_routing", "get_byok_usage"])


class StaleHistoryErrorTests(unittest.TestCase):
    def test_detects_history_from_another_cli_connection(self):
        from backend.app.services.copilot_engine import _is_stale_history_error
        self.assertTrue(_is_stale_history_error(
            "Execution failed: 400 input item ID does not belong to this connection (Request ID: x)"))
        self.assertFalse(_is_stale_history_error("Execution failed: 429 rate limited"))
        self.assertFalse(_is_stale_history_error(""))


if __name__ == "__main__":
    unittest.main()
