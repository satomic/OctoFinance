import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from backend.app import main
from backend.app.routers import cost_center_owner, org_owner
from backend.app.services import auth_store as auth_module
from backend.app.services import budget_managers, org_owners
from backend.app.services.audit_log import data_collector


class BudgetManagerTests(unittest.TestCase):
    def setUp(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(budget_managers, "ACCOUNTS_FILE", directory / "accounts.json"))
        self.enterContext(patch.object(org_owners, "SETTINGS_FILE", directory / "settings.json"))
        for name in ("AUTH_FILE", "SESSIONS_FILE", "OAUTH_FILE"):
            self.enterContext(patch.object(auth_module, name, directory / f"{name}.json"))
        self.enterContext(patch.dict(auth_module.auth_store._sessions, clear=True))
        self.enterContext(patch.dict(budget_managers._attempts, clear=True))
        self.audit = self.enterContext(patch("backend.app.services.audit_log.append_entry"))
        self.enterContext(patch.object(org_owner, "_append_audit_log"))
        members = [{"login": "bob"}, {"login": "amy"}]
        self.data = {
            "org_owners": {
                "Acme": {"org": "Acme", "enterprise": "ent", "admins": [{"login": "amy"}], "members": members},
                "Other": {"org": "Other", "enterprise": "ent", "admins": [], "members": members},
                "Solo": {"org": "Solo", "enterprise": None, "admins": [], "members": []},
            },
            "cost_centers": {"ent": {"cost_centers": [
                {"id": "one", "name": "One", "state": "active", "members": [{"login": "bob"}]},
                {"id": "two", "name": "Two", "state": "active", "members": [{"login": "bob"}]},
            ]}},
        }
        self.enterContext(patch.object(data_collector, "load_all_latest", side_effect=lambda category: self.data.get(category, {})))
        self.enterContext(patch.object(data_collector, "load_latest", side_effect=lambda category, name: self.data.get(category, {}).get(name)))
        self.api = AsyncMock()
        self.api.get_all_budgets_paginated.return_value = [{
            "id": "b", "budget_type": "BundlePricing", "budget_scope": "organization", "budget_product_sku": "ai_credits",
            "budget_entity_name": "Acme", "budget_amount": 100,
        }]
        self.api.get_org_membership.side_effect = lambda org, login: {"role": "member", "state": "active"} if login == "bob" else None
        self.api.get_cost_center.return_value = {"state": "active", "ai_credit_pool_enabled": True, "resources": [{"type": "User", "name": "bob"}]}
        self.api.create_budget.return_value = {"budget": {"id": "created"}}
        for module in (org_owner, cost_center_owner):
            self.enterContext(patch.object(module.api_manager, "get_api_for_enterprise", return_value=self.api))
        self.enterContext(patch.object(org_owner.api_manager, "get_api_for_org", return_value=self.api))
        auth_module.auth_store.save_credentials("admin", "admin-password")
        self.admin = self.sign_in("admin", "admin-password")

    def sign_in(self, username, password, expect_ok=True):
        client = TestClient(main.app)
        result = client.post("/api/auth/login", json={"username": username, "password": password}).json()
        self.assertEqual(result.get("ok", False), expect_ok, result)
        return client if expect_ok else result["code"]

    def create(self, **overrides):
        body = {"username": "amy", "display_name": "Amy", "access": "edit", "orgs": ["acme"],
                "cost_centers": [{"enterprise": "ent", "id": "one"}], **overrides}
        response = self.admin.post("/api/data/budget-managers", json=body)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["password"]

    def ready(self, **overrides):
        """A signed-in account that has already replaced its initial password."""
        password = self.create(**overrides)
        client = self.sign_in("amy", password)
        response = client.post("/api/auth/change-password", json={"current_password": password, "new_password": "a-better-password"})
        self.assertEqual(response.status_code, 200)
        return client

    def test_initial_password_must_be_replaced_first(self):
        password = self.create()
        client = self.sign_in("AMY", password)
        self.assertTrue(client.get("/api/auth/status").json()["user"]["must_change_password"])
        self.assertEqual(client.get("/api/me/owned-orgs").status_code, 403)
        change = {"current_password": password, "new_password": "short"}
        self.assertEqual(client.post("/api/auth/change-password", json=change).json()["code"], "weak_password")
        self.assertEqual(client.post("/api/auth/change-password", json={**change, "new_password": password}).json()["code"], "same_password")
        other = self.sign_in("amy", password)
        self.assertEqual(client.post("/api/auth/change-password", json={**change, "new_password": "a-better-password"}).status_code, 200)
        self.assertEqual(client.get("/api/me/owned-orgs").json()["orgs"], [{"org": "Acme", "enterprise": "ent", "pending_requests": 0}])
        self.assertEqual(other.get("/api/me/owned-orgs").status_code, 401)
        self.assertEqual(self.sign_in("amy", password, expect_ok=False), "invalid_credentials")

    def test_account_only_reaches_its_assigned_scopes(self):
        client = self.ready()
        self.assertEqual(client.get("/api/me/owned-cost-centers").json()["cost_centers"], [{"enterprise": "ent", "id": "one", "name": "One"}])
        self.assertEqual(client.get("/api/me/owned-org?org=Other").status_code, 403)
        self.assertEqual(client.get("/api/me/owned-cost-center?enterprise=ent&cost_center_id=two").status_code, 403)
        for path in ("/api/me/dashboard", "/api/me/budget", "/api/budget-requests", "/api/data/budget-managers", "/api/pats"):
            self.assertEqual(client.get(path).status_code, 403, path)

    def test_same_named_github_owner_and_account_stay_separate(self):
        org_owners.set_org_enabled("Other", True, "admin")
        self.data["org_owners"]["Other"]["admins"] = [{"login": "amy"}]
        client = self.ready()
        self.assertEqual([entry["org"] for entry in client.get("/api/me/owned-orgs").json()["orgs"]], ["Acme"])
        token = auth_module.auth_store.create_session(login="amy", auth_type="github")
        github = TestClient(main.app, cookies={"octofinance_session": token})
        self.assertEqual([entry["org"] for entry in github.get("/api/me/owned-orgs").json()["orgs"]], ["Other"])

    def test_edit_and_view_access(self):
        client = self.ready()
        org_budget = {"org": "Acme", "login": "bob", "amount": 50}
        center_budget = {"enterprise": "ent", "cost_center_id": "one", "login": "bob", "amount": 50}
        self.assertEqual(client.put("/api/me/owned-org/user-budget", json=org_budget).status_code, 200)
        self.assertEqual(client.put("/api/me/owned-cost-center/user-budget", json=center_budget).status_code, 200)
        self.assertEqual(client.put("/api/me/owned-org/user-budget", json={**org_budget, "amount": 101}).json()["detail"]["code"], "exceeds_budget_limit")
        self.assertEqual(client.put("/api/me/owned-org/user-budget", json={**org_budget, "login": "ghost"}).json()["detail"]["code"], "org_member_only")
        self.assertEqual(self.api.create_budget.await_count, 2)
        self.api.update_budget.return_value = {"budget": {"id": "b"}}
        total = {"org": "Acme", "amount": 500}
        self.assertEqual(client.put("/api/me/owned-org/org-budget", json=total).json()["detail"]["code"], "org_budget_admin_only")
        org_owners.set_org_budget_editable("Acme", True)
        self.assertEqual(client.put("/api/me/owned-org/org-budget", json=total).status_code, 200)
        self.assertEqual(client.put("/api/me/owned-org/org-budget", json={**total, "org": "Other"}).status_code, 403)
        update = {"display_name": "Amy", "access": "view", "enabled": True, "orgs": ["Acme"], "cost_centers": [{"enterprise": "ent", "id": "one"}]}
        self.assertEqual(self.admin.put("/api/data/budget-managers/amy", json=update).status_code, 200)
        self.assertEqual(client.put("/api/me/owned-org/user-budget", json=org_budget).json()["detail"]["code"], "view_only")
        self.assertEqual(client.put("/api/me/owned-cost-center/user-budget", json=center_budget).json()["detail"]["code"], "view_only")
        self.assertEqual(client.get("/api/me/owned-org?org=Acme").json()["budget_read_only_reason"], "view_only")
        self.assertFalse(client.get("/api/me/owned-org?org=Acme").json()["can_edit_org_budget"])
        self.assertEqual(client.put("/api/me/owned-org/org-budget", json=total).json()["detail"]["code"], "view_only")
        self.assertEqual(self.api.create_budget.await_count, 2)

    def test_disable_reset_and_delete_end_sessions(self):
        client = self.ready()
        update = {"display_name": "", "access": "edit", "enabled": False, "orgs": [], "cost_centers": []}
        self.admin.put("/api/data/budget-managers/amy", json=update)
        self.assertEqual(client.get("/api/me/owned-orgs").status_code, 401)
        self.assertEqual(self.sign_in("amy", "a-better-password", expect_ok=False), "account_disabled")
        self.admin.put("/api/data/budget-managers/amy", json={**update, "enabled": True})
        client = self.sign_in("amy", "a-better-password")
        self.assertEqual(client.get("/api/me/owned-orgs").json()["orgs"], [])
        self.admin.delete("/api/data/budget-managers/amy")
        self.assertEqual(client.get("/api/me/owned-orgs").status_code, 401)

    def test_repeated_failures_lock_the_username_but_never_the_admin(self):
        password = self.create()
        for name in ("amy", "nobody"):
            codes = [self.sign_in(name, "wrong", expect_ok=False) for _ in range(6)]
            self.assertEqual(codes, ["invalid_credentials"] * 5 + ["too_many_attempts"])
        self.assertEqual(self.sign_in("amy", password, expect_ok=False), "too_many_attempts")
        self.sign_in("amy", self.admin.post("/api/data/budget-managers/amy/reset-password").json()["password"])
        for _ in range(8):
            TestClient(main.app).post("/api/auth/login", json={"username": "admin", "password": "wrong"})
        self.sign_in("admin", "admin-password")

    def test_creation_rules_and_nothing_secret_leaves_the_store(self):
        def code(**overrides):
            body = {"username": "amy", "access": "edit", **overrides}
            return self.admin.post("/api/data/budget-managers", json=body).json()["detail"]["code"]
        self.assertEqual(code(username="a:b"), "invalid_username")
        self.assertEqual(code(username="Admin"), "username_taken")
        self.assertEqual(code(orgs=["Solo"]), "unknown_scope")
        self.assertEqual(code(cost_centers=[{"enterprise": "ent", "id": "nope"}]), "unknown_scope")
        password = self.create()
        self.assertEqual(code(username="AMY"), "username_taken")
        listing = self.admin.get("/api/data/budget-managers").text
        for secret in (password, "password_hash", "salt"):
            self.assertNotIn(secret, listing)
        self.assertNotIn(password, repr(self.audit.call_args_list))


if __name__ == "__main__":
    unittest.main()
