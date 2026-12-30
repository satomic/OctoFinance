import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from backend.app import main
from backend.app.routers import budget_requests, org_owner
from backend.app.services import auth_store as auth_module
from backend.app.services import budget_managers, org_owners
from backend.app.services.audit_log import data_collector


def budget_request(request_id, login, **overrides):
    return {
        "id": request_id, "request_type": "budget", "user_login": login, "requested_amount": 50.0, "approved_amount": None,
        "org": "", "status": "pending", "created_at": f"2026-12-0{len(request_id)}", "history": [], **overrides,
    }


class OrgBudgetRequestTests(unittest.TestCase):
    def setUp(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.requests = directory / "budget_requests.json"
        self.requests.write_text(json.dumps({"requests": [
            budget_request("a", "Bob"), budget_request("bb", "carol"), budget_request("ccc", "bob", request_type="cost_center"),
        ]}))
        self.enterContext(patch.object(budget_requests, "REQUESTS_FILE", self.requests))
        self.enterContext(patch.object(budget_managers, "ACCOUNTS_FILE", directory / "accounts.json"))
        self.enterContext(patch.object(org_owners, "SETTINGS_FILE", directory / "settings.json"))
        for name in ("AUTH_FILE", "SESSIONS_FILE", "OAUTH_FILE"):
            self.enterContext(patch.object(auth_module, name, directory / f"{name}.json"))
        self.enterContext(patch.dict(auth_module.auth_store._sessions, clear=True))
        self.enterContext(patch("backend.app.services.audit_log.append_entry"))
        owners = {
            "Acme": {"org": "Acme", "enterprise": "ent", "admins": [{"login": "Olga"}], "members": [{"login": "bob"}, {"login": "olga"}]},
            "Beta": {"org": "Beta", "enterprise": "ent", "admins": [], "members": [{"login": "bob"}, {"login": "carol"}]},
        }
        self.enterContext(patch.object(data_collector, "load_all_latest", side_effect=lambda category: owners if category == "org_owners" else {}))
        self.enterContext(patch.object(data_collector, "load_latest", side_effect=lambda category, name: owners.get(name) if category == "org_owners" else None))
        self.api = AsyncMock()
        self.api.get_all_budgets_paginated.return_value = [{
            "id": "org-budget", "budget_type": "BundlePricing", "budget_scope": "organization",
            "budget_product_sku": "ai_credits", "budget_entity_name": "Acme", "budget_amount": 100,
        }]
        self.api.get_org_membership.side_effect = lambda org, login: {"role": "admin" if login == "olga" else "member", "state": "active"}
        self.api.create_budget.return_value = {"budget": {"id": "created"}}
        self.enterContext(patch.object(org_owner.api_manager, "get_api_for_enterprise", return_value=self.api))
        self.enterContext(patch.object(org_owner.api_manager, "get_api_for_org", return_value=self.api))
        org_owners.set_org_enabled("Acme", True, "admin")

    def client(self, login, **session):
        token = auth_module.auth_store.create_session(login=login, **{"auth_type": "github", **session})
        return TestClient(main.app, cookies={"octofinance_session": token})

    def account(self, access="edit", orgs=("Acme", "Beta")):
        budget_managers.create_account("amy", "Amy", access, list(orgs), [], "admin")
        budget_managers._update_accounts(lambda accounts: accounts["amy"].update({"must_change_password": False}))
        return self.client("local:amy", auth_type="account")

    def stored(self, request_id):
        return next(item for item in json.loads(self.requests.read_text())["requests"] if item["id"] == request_id)

    def review(self, client, request_id="a", decision="approve", org="Acme", **fields):
        return client.post("/api/me/owned-org/budget-request-review", json={"org": org, "request_id": request_id, "decision": decision, **fields})

    def test_owner_and_account_see_and_count_only_budget_requests_of_their_members(self):
        owned = self.client("olga").get("/api/me/owned-orgs").json()
        self.assertEqual((owned["pending_requests"], owned["orgs"][0]["pending_requests"]), (1, 1))
        amy = self.account()
        owned = amy.get("/api/me/owned-orgs").json()
        # Bob belongs to both orgs; his request is one request.
        self.assertEqual({entry["org"]: entry["pending_requests"] for entry in owned["orgs"]}, {"Acme": 1, "Beta": 2})
        self.assertEqual(owned["pending_requests"], 2)
        listed = amy.get("/api/me/owned-org/budget-requests?org=Beta").json()
        self.assertEqual([item["id"] for item in listed["requests"]], ["bb", "a"])
        self.assertTrue(listed["can_review"])
        bob = self.client("bob")
        self.assertEqual(bob.get("/api/me/owned-org/budget-requests?org=Acme").status_code, 403)
        self.assertEqual(self.review(bob).status_code, 403)
        self.assertEqual(self.client("olga").get("/api/me/owned-org/budget-requests?org=Beta").status_code, 403)

    def test_view_only_account_sees_requests_but_gets_no_badge_and_cannot_decide(self):
        amy = self.account(access="view")
        self.assertEqual(amy.get("/api/me/owned-orgs").json()["pending_requests"], 0)
        listed = amy.get("/api/me/owned-org/budget-requests?org=Acme").json()
        self.assertEqual((len(listed["requests"]), listed["can_review"]), (1, False))
        self.assertEqual(self.review(amy).json()["detail"]["code"], "view_only")

    def test_approval_writes_the_budget_and_is_final(self):
        response = self.review(self.account(), amount=80, comment=" ok ")
        self.assertEqual(response.status_code, 200, response.text)
        written = self.api.create_budget.call_args.kwargs["budget_data"]
        self.assertEqual((written["user"], written["budget_amount"], written["prevent_further_usage"]), ("bob", 80, True))
        stored = self.stored("a")
        self.assertEqual((stored["status"], stored["approved_amount"], stored["reviewed_by"], stored["review_comment"]), ("approved", 80, "local:amy", "ok"))
        self.assertEqual((stored["github_budget"]["budget_id"], stored["history"][-1]["org"]), ("created", "Acme"))
        self.assertEqual(self.review(self.client("olga"), decision="reject").json()["detail"]["code"], "request_reviewed")
        admin = self.client("admin", auth_type="local", is_admin=True)
        again = admin.post("/api/budget-requests/review", json={"request_id": "a", "decision": "reject"})
        self.assertEqual(again.status_code, 409)
        self.assertEqual(self.stored("a")["status"], "approved")

    def test_refused_or_failed_budget_leaves_the_request_pending(self):
        olga = self.client("olga")
        self.assertEqual(self.review(olga, amount=101).json()["detail"]["code"], "exceeds_budget_limit")
        self.api.create_budget.return_value = {"error": "403"}
        self.assertEqual(self.review(olga).json()["detail"]["code"], "budget_write_failed")
        self.assertEqual(self.stored("a")["status"], "pending")
        for request_id in ("bb", "ccc", "none"):
            self.assertEqual(self.review(olga, request_id).json()["detail"]["code"], "request_not_found")
        self.api.create_budget.reset_mock()
        self.assertEqual(self.review(olga, decision="reject", comment="no").status_code, 200)
        self.assertEqual((self.stored("a")["status"], self.stored("a")["review_comment"]), ("rejected", "no"))
        self.api.create_budget.assert_not_called()


if __name__ == "__main__":
    unittest.main()
