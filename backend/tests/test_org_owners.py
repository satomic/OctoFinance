import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.routers import org_owner as routes
from backend.app.services import org_owners
from backend.app.services.data_collector import DataCollector


def org_budget(amount=100, org="Acme", **overrides):
    return {
        "id": "org-budget", "budget_type": "BundlePricing", "budget_scope": "organization",
        "budget_product_sku": "ai_credits", "budget_entity_name": org, "budget_amount": amount,
        **overrides,
    }


class OrgOwnerAPITests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(org_owners, "SETTINGS_FILE", Path(directory) / "settings.json"))
        self.snapshots = {"Acme": {
            "org": "Acme", "enterprise": "ent",
            "admins": [{"login": "Alice"}],
            "members": [{"login": "Alice"}, {"login": "bob"}],
        }}
        self.enterContext(patch.object(org_owners.data_collector, "load_all_latest", side_effect=lambda category: self.snapshots if category == "org_owners" else {}))
        self.enterContext(patch.object(org_owners.data_collector, "load_latest", side_effect=lambda category, name: {
            "org_owners": self.snapshots.get(name), "cost_centers": {"cost_centers": self.centers},
        }.get(category)))
        self.centers = []
        self.enterContext(patch.object(routes, "cached_budgets", return_value=[]))
        self.enterContext(patch.object(routes, "_append_audit_log"))
        self.records = [
            {"organization": "acme", "username": "Bob", "date": "2026-09-01", "quantity": "10", "gross_amount": "1"},
            {"organization": "other", "username": "bob", "date": "2026-09-01", "quantity": "999"},
        ]
        self.enterContext(patch.object(routes, "load_all_csv_records", return_value=self.records))
        self.api = AsyncMock()
        self.api.get_all_budgets_paginated.return_value = [org_budget()]
        self.api.get_org_membership.side_effect = lambda org, login: {"role": "admin" if login.lower() == "alice" else "member", "state": "active"}
        self.api.create_budget.return_value = {"budget": {"id": "created"}}
        self.enterContext(patch.object(routes.api_manager, "get_api_for_enterprise", return_value=self.api))
        self.enterContext(patch.object(routes.api_manager, "get_api_for_org", return_value=self.api))
        self.enterContext(patch.object(routes.api_manager, "get_all_orgs", return_value=[]))
        self.user = {"login": "alice", "is_admin": False}
        self.enterContext(patch("backend.app.routers.cost_center_owner.require_user", side_effect=lambda request: self.user))
        app = FastAPI()
        app.include_router(routes.router, prefix="/api")
        self.client = TestClient(app)
        self.write = {"org": "acme", "login": "BOB", "amount": 50, "prevent_further_usage": True}

    def enable(self, enabled=True):
        org_owners.set_org_enabled("Acme", enabled, "admin")

    def test_enabling_is_admin_only_and_requires_org_budget(self):
        params = {"org": "acme", "enabled": True}
        self.assertEqual(self.client.put("/api/data/org-owner-setting", json=params).status_code, 403)
        self.user["is_admin"] = True
        self.api.get_all_budgets_paginated.return_value = [org_budget(org="other"), org_budget(budget_scope="enterprise")]
        response = self.client.put("/api/data/org-owner-setting", json=params)
        self.assertEqual(response.json()["detail"]["code"], "org_budget_missing")
        self.assertFalse(org_owners.org_enabled("Acme"))
        self.api.get_all_budgets_paginated.side_effect = RuntimeError("unavailable")
        self.assertEqual(self.client.put("/api/data/org-owner-setting", json=params).json()["detail"]["code"], "org_budget_unknown")
        self.api.get_all_budgets_paginated.side_effect = None
        self.api.get_all_budgets_paginated.return_value = [org_budget()]
        self.assertTrue(self.client.put("/api/data/org-owner-setting", json=params).json()["enabled"])
        self.api.get_all_budgets_paginated.return_value = []
        self.assertFalse(self.client.put("/api/data/org-owner-setting", json={**params, "enabled": False}).json()["enabled"])

    def test_org_without_enterprise_cannot_be_enabled(self):
        self.user["is_admin"] = True
        self.snapshots["Acme"]["enterprise"] = None
        response = self.client.put("/api/data/org-owner-setting", json={"org": "Acme", "enabled": True})
        self.assertEqual(response.json()["detail"]["code"], "org_no_enterprise")

    def test_owner_role_needs_enablement_and_cached_admin(self):
        self.assertEqual(self.client.get("/api/me/owned-orgs").json()["orgs"], [])
        self.enable()
        self.assertEqual(self.client.get("/api/me/owned-orgs").json()["orgs"], [{"org": "Acme", "enterprise": "ent", "pending_requests": 0}])
        self.user = {"login": "bob", "is_admin": False}
        self.assertEqual(self.client.get("/api/me/owned-orgs").json()["orgs"], [])
        self.assertEqual(self.client.get("/api/me/owned-org?org=Acme").status_code, 403)

    def test_dashboard_is_scoped_to_org_and_read_only_without_org_budget(self):
        self.enable()
        data = self.client.get("/api/me/owned-org?org=acme").json()
        self.assertEqual(data["ai_usage"]["kpi"]["total_requests"], 10)
        self.assertEqual(data["usage_scope"], "billed")
        members_view = self.client.get("/api/me/owned-org?org=acme&scope=members").json()
        self.assertEqual(members_view["usage_scope"], "members")
        self.assertEqual(members_view["ai_usage"]["kpi"]["total_requests"], 1009)
        self.assertEqual({entry["limit"]["amount"] for entry in data["user_budgets"]}, {100})
        self.assertIsNone(data["budget_read_only_reason"])
        self.assertEqual([entry["login"] for entry in data["user_budgets"]], ["Alice", "bob"])
        self.api.get_all_budgets_paginated.return_value = []
        data = self.client.get("/api/me/owned-org?org=acme").json()
        self.assertEqual(data["budget_read_only_reason"], "org_budget_missing")
        self.assertFalse(data["user_budgets"][0]["can_edit"])

    def test_ai_credits_download_matches_the_view_and_hides_other_orgs_repositories(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        source = Path(directory) / "ai_usage_latest.csv"
        source.write_text("date,username,organization,repository,cost_center_name,quantity\r\n", encoding="utf-8")
        self.records[:] = [
            {"date": "2026-09-01", "username": "Bob", "organization": "acme", "repository": "acme/app", "cost_center_name": "研發", "quantity": "10"},
            {"date": "2026-09-03", "username": "bob", "organization": "other", "repository": "other/secret", "cost_center_name": "", "quantity": "5"},
            {"date": "2026-09-02", "username": "mallory", "organization": "other", "repository": "", "cost_center_name": "", "quantity": "7"},
        ]
        url = "/api/me/owned-org/ai-credits.csv?org=acme"
        self.assertEqual(self.client.get(url).status_code, 403)
        self.enable()
        with patch("backend.app.services.csv_store.latest_csv_path", return_value=source):
            billed = self.client.get(url)
            members = self.client.get(url + "&scope=members")
        header = "date,username,organization,repository,cost_center_name,quantity\r\n"
        self.assertEqual(billed.content.decode("utf-8-sig"), header + "2026-09-01,Bob,acme,acme/app,研發,10\r\n")
        self.assertIn("ai-credits_Acme_2026-09-01_2026-09-01.csv", billed.headers["content-disposition"])
        self.assertEqual(members.content.decode("utf-8-sig"), header + "2026-09-01,Bob,acme,acme/app,研發,10\r\n2026-09-03,bob,other,,,5\r\n")
        self.records.clear()
        self.assertEqual(self.client.get(url).json()["detail"]["code"], "no_usage_data")
        self.user = {"login": "bob", "is_admin": False}
        self.assertEqual(self.client.get(url).status_code, 403)

    def test_download_merges_the_selected_orgs_into_one_file(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        source = Path(directory) / "ai_usage_latest.csv"
        source.write_text("date,username,organization,repository\r\n", encoding="utf-8")
        self.snapshots["Beta"] = {
            "org": "Beta", "enterprise": "ent",
            "admins": [{"login": "alice"}], "members": [{"login": "bob"}, {"login": "carol"}],
        }
        self.records[:] = [
            {"date": "2026-08-31", "username": "bob", "organization": "acme", "repository": "acme/old"},
            {"date": "2026-09-01", "username": "bob", "organization": "acme", "repository": "acme/app"},
            {"date": "2026-09-02", "username": "carol", "organization": "beta", "repository": "beta/app"},
            {"date": "2026-09-03", "username": "bob", "organization": "other", "repository": "other/secret"},
        ]
        url = "/api/me/owned-org/ai-credits.csv?org=acme&org=Beta&org=ACME&date_from=2026-09-01&date_to=2026-09-30"
        self.enable()
        self.assertEqual(self.client.get(url).status_code, 403)
        org_owners.set_org_enabled("Beta", True, "admin")
        with patch("backend.app.services.csv_store.latest_csv_path", return_value=source):
            billed = self.client.get(url)
            members = self.client.get(url + "&scope=members")
        rows = ["2026-09-01,bob,acme,acme/app", "2026-09-02,carol,beta,beta/app"]
        self.assertEqual(billed.content.decode("utf-8-sig").splitlines()[1:], rows)
        self.assertIn("ai-credits_2-organizations_2026-09-01_2026-09-02.csv", billed.headers["content-disposition"])
        # bob belongs to both orgs; his usage must not be listed twice.
        self.assertEqual(members.content.decode("utf-8-sig").splitlines()[1:], [*rows, "2026-09-03,bob,other,"])

    def test_view_follows_a_date_range_and_refuses_invalid_dates(self):
        self.enable()
        self.records.append({"organization": "acme", "username": "bob", "date": "2026-10-01", "quantity": "5", "gross_amount": "1"})
        url = "/api/me/owned-org?org=acme"
        data = self.client.get(url + "&date_from=2026-10-01&date_to=2026-10-31").json()
        self.assertEqual(data["ai_usage"]["kpi"]["total_requests"], 5)
        self.assertEqual((data["period"]["start"], data["period"]["end"]), ("2026-10-01", "2026-10-31"))
        for dates in ("date_from=2026-10-31&date_to=2026-10-01", "date_from=2026-02-30", "date_to=20261031"):
            response = self.client.get(f"{url}&{dates}")
            self.assertEqual(response.status_code, 422, dates)
            self.assertEqual(response.json()["detail"]["code"], "invalid_date_range")

    def test_budget_write_creates_enterprise_user_budget(self):
        self.enable()
        response = self.client.put("/api/me/owned-org/user-budget", json=self.write)
        self.assertEqual(response.status_code, 200)
        fields = self.api.create_budget.call_args.kwargs
        self.assertEqual((fields["entity_type"], fields["entity_name"]), ("enterprise", "ent"))
        self.assertEqual(fields["budget_data"]["user"], "bob")
        self.assertEqual(fields["budget_data"]["budget_scope"], "user")

    def set_limit(self, mode):
        self.user["is_admin"] = True
        response = self.client.put("/api/data/org-owner-budget-limit", json={"mode": mode})
        self.user["is_admin"] = False
        self.assertEqual(response.json(), {"member_budget_limit": mode})

    def test_budget_limit_is_a_global_setting(self):
        self.enable()
        over = {**self.write, "amount": 150}
        response = self.client.put("/api/me/owned-org/user-budget", json=over)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["detail"], {
            "code": "exceeds_budget_limit",
            "limit": {"amount": 100, "org_budget": 100, "pool_amount": None, "cost_center": None},
        })
        self.api.create_budget.assert_not_called()
        self.assertEqual(self.client.put("/api/data/org-owner-budget-limit", json={"mode": "none"}).status_code, 403)
        self.set_limit("none")
        self.assertIsNone(self.client.get("/api/me/owned-org?org=acme").json()["user_budgets"][0]["limit"])
        self.assertEqual(self.client.put("/api/me/owned-org/user-budget", json=over).status_code, 200)

    def test_on_off_switch_of_older_versions_is_kept(self):
        for stored, mode in ({}, "org_budget"), ({"limit_to_org_budget": True}, "org_budget"), ({"limit_to_org_budget": False}, "none"):
            org_owners.SETTINGS_FILE.write_text(json.dumps(stored))
            self.assertEqual(org_owners.load_settings()["member_budget_limit"], mode)
            self.enable()
            self.assertEqual(org_owners.load_settings()["member_budget_limit"], mode)

    def test_pool_limit_adds_the_members_live_cost_center_pool(self):
        self.enable()
        self.set_limit("org_budget_and_pool")
        self.centers = [
            {"id": "team", "name": "Team", "state": "active", "ai_credit_pool_enabled": True,
             "ai_credit_pool_state": {"target_amount": 1}, "members": [{"login": "BOB", "source_type": "Team"}]},
            {"id": "direct", "name": "Direct", "state": "active", "ai_credit_pool_enabled": True,
             "ai_credit_pool_state": {"target_amount": 999999}, "members": [{"login": "Bob", "source_type": "User"}]},
        ]
        live = {"id": "direct", "name": "Direct", "state": "active", "ai_credit_pool_enabled": True,
                "ai_credit_pool_state": {"target_amount": 11700, "current_amount": 5000}}
        self.api.get_enterprise_cost_centers.return_value = [live]
        self.api.get_cost_center.return_value = live
        limits = {entry["login"]: entry["limit"] for entry in self.client.get("/api/me/owned-org?org=acme").json()["user_budgets"]}
        self.assertEqual(limits["bob"], {"amount": 217, "org_budget": 100, "pool_amount": 117, "cost_center": "Direct"})
        self.assertEqual(limits["Alice"], {"amount": 100, "org_budget": 100, "pool_amount": 0, "cost_center": None})

        def save(amount):
            return self.client.put("/api/me/owned-org/user-budget", json={**self.write, "amount": amount})

        self.assertEqual(save(217).status_code, 200)
        self.assertEqual(save(217.01).json()["detail"], {"code": "exceeds_budget_limit", "limit": limits["bob"]})
        self.api.get_cost_center.return_value = {**live, "ai_credit_pool_enabled": False}
        self.assertEqual(save(217).json()["detail"]["limit"]["amount"], 100)
        self.api.get_cost_center.side_effect = RuntimeError("unavailable")
        self.assertEqual(save(50).json()["detail"]["code"], "pool_unverified")
        self.assertEqual(self.api.create_budget.await_count, 1)

    def allow_org_budget(self, enabled=True):
        self.user["is_admin"] = True
        response = self.client.put("/api/data/org-owner-org-budget", json={"org": "acme", "enabled": enabled})
        self.user["is_admin"] = False
        self.assertEqual(response.json()["org_budget_editable"], enabled)

    def test_org_budget_is_changed_only_while_an_administrator_allows_it(self):
        self.enable()
        self.api.update_budget.return_value = {"budget": {"id": "org-budget"}}
        body = {"org": "acme", "amount": 250.5}

        def save():
            return self.client.put("/api/me/owned-org/org-budget", json=body)

        def can_edit():
            return self.client.get("/api/me/owned-org?org=acme").json()["can_edit_org_budget"]

        self.assertEqual(self.client.put("/api/data/org-owner-org-budget", json={"org": "acme", "enabled": True}).status_code, 403)
        self.assertEqual((can_edit(), save().json()["detail"]["code"]), (False, "org_budget_admin_only"))
        self.allow_org_budget()
        self.enable()
        self.assertTrue(can_edit())
        self.assertEqual(save().status_code, 200)
        self.api.update_budget.assert_awaited_once_with("enterprise", "ent", "org-budget", {"budget_amount": 250.5})
        self.assertEqual(self.client.put("/api/me/owned-org/org-budget", json={**body, "amount": -1}).status_code, 422)
        self.api.get_all_budgets_paginated.return_value = [org_budget(), org_budget(id="second")]
        self.assertEqual((can_edit(), save().json()["detail"]["code"]), (False, "org_budget_ambiguous"))
        self.api.get_all_budgets_paginated.return_value = [org_budget()]
        self.api.get_org_membership.side_effect = lambda org, login: {"role": "member", "state": "active"}
        self.assertEqual(save().json()["detail"]["code"], "org_owner_only")
        self.allow_org_budget(False)
        self.assertFalse(can_edit())
        self.enable(False)
        self.assertEqual(save().status_code, 403)
        self.assertEqual(self.api.update_budget.await_count, 1)

    def test_live_checks_deny_writes(self):
        self.enable()
        self.api.get_all_budgets_paginated.return_value = []
        self.assertEqual(self.client.put("/api/me/owned-org/user-budget", json=self.write).json()["detail"]["code"], "org_budget_missing")
        self.api.get_all_budgets_paginated.return_value = [org_budget()]
        self.api.get_org_membership.side_effect = lambda org, login: None if login == "bob" else {"role": "admin", "state": "active"}
        self.assertEqual(self.client.put("/api/me/owned-org/user-budget", json=self.write).json()["detail"]["code"], "org_member_only")
        self.api.get_org_membership.side_effect = lambda org, login: {"role": "member", "state": "active"}
        self.assertEqual(self.client.put("/api/me/owned-org/user-budget", json=self.write).json()["detail"]["code"], "org_owner_only")
        self.api.get_org_membership.side_effect = RuntimeError("unavailable")
        self.assertEqual(self.client.put("/api/me/owned-org/user-budget", json=self.write).json()["detail"]["code"], "membership_unverified")
        self.enable(False)
        self.assertEqual(self.client.put("/api/me/owned-org/user-budget", json=self.write).status_code, 403)
        self.api.create_budget.assert_not_called()


class OrgOwnerSyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_sync_maps_enterprise_and_keeps_snapshot_on_failure(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        api = MagicMock()
        api.get_enterprise_orgs = AsyncMock(return_value=[{"login": "Acme"}])
        api.get_org_admins = AsyncMock(return_value=[{"login": "alice", "avatar_url": "a"}])
        api.get_org_members = AsyncMock(return_value=[{"login": "alice"}, {"login": "bob"}])
        api.consume_failure.return_value = None
        manager = MagicMock()
        manager.get_live_orgs.return_value = [{"login": "Acme", "pat_id": "p2"}, {"login": "Solo", "pat_id": "p3"}]
        manager.get_all_enterprises.return_value = [{"slug": "ent", "pat_id": "p1"}]
        manager.get_api_for_enterprise.return_value = api
        manager.get_api_for_org.return_value = api
        collector = DataCollector(data_dir=Path(directory), api_manager=manager)
        await collector._sync_org_owners()
        self.assertEqual(collector.load_latest("org_owners", "Acme")["enterprise"], "ent")
        self.assertEqual(len(collector.load_latest("org_owners", "Acme")["members"]), 2)
        self.assertIsNone(collector.load_latest("org_owners", "Solo")["enterprise"])
        api.get_org_admins.side_effect = RuntimeError("forbidden")
        summary = await collector._sync_org_owners()
        self.assertEqual(len(summary["errors"]), 2)
        self.assertEqual(collector.load_latest("org_owners", "Acme")["admins"][0]["login"], "alice")

    async def test_soft_failures_keep_members_and_enterprise(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        failures = []
        api = MagicMock()
        api.get_enterprise_orgs = AsyncMock(return_value=[{"login": "Acme"}])
        api.get_org_admins = AsyncMock(return_value=[{"login": "alice"}])
        api.get_org_members = AsyncMock(return_value=[{"login": "alice"}, {"login": "bob"}])
        api.consume_failure.side_effect = lambda: failures.pop() if failures else None
        manager = MagicMock()
        manager.get_live_orgs.return_value = [{"login": "Acme", "pat_id": "p2"}]
        manager.get_all_enterprises.return_value = [{"slug": "ent", "pat_id": "p1"}]
        manager.get_api_for_enterprise.return_value = api
        manager.get_api_for_org.return_value = api
        collector = DataCollector(data_dir=Path(directory), api_manager=manager)
        await collector._sync_org_owners()

        async def members_fail(org):
            failures.append({"status": 403})
            return []
        api.get_org_members.side_effect = members_fail
        summary = await collector._sync_org_owners()
        self.assertEqual(summary["errors"], ["org_owners/Acme: members unavailable"])
        self.assertEqual(len(collector.load_latest("org_owners", "Acme")["members"]), 2)

        async def enterprise_orgs_fail(slug):
            failures.append({"status": 403})
            return []
        api.get_org_members.side_effect = None
        api.get_enterprise_orgs.side_effect = enterprise_orgs_fail
        await collector._sync_org_owners()
        self.assertEqual(collector.load_latest("org_owners", "Acme")["enterprise"], "ent")
