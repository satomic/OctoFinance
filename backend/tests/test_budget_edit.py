import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.routers import data as data_routes
from backend.app.services.data_collector import DataCollector


class BudgetEditTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.collector = DataCollector(Path(directory))
        self.collector._save_json("budgets", "acme", {"enterprise": "acme", "total": 2, "budgets": [
            {"id": "b1", "budget_scope": "user", "budget_entity_name": "alice", "budget_amount": 10,
             "budget_alerting": {"will_alert": True, "alert_recipients": ["boss"]}},
            {"id": "b2", "budget_scope": "multi_user_customer", "budget_amount": 5},
        ]})
        self.api = MagicMock()
        self.api.update_budget = AsyncMock(return_value={"id": "b1"})
        self.api.delete_budget = AsyncMock(return_value={"message": "deleted", "id": "b1"})
        manager = MagicMock()
        manager.get_api_for_enterprise.return_value = self.api
        self.audit = self.enterContext(patch.object(data_routes.audit_log, "record"))
        self.enterContext(patch.object(data_routes, "data_collector", self.collector))
        self.enterContext(patch.object(data_routes, "api_manager", manager))
        app = FastAPI()
        app.include_router(data_routes.router, prefix="/api")
        self.client = TestClient(app)

    def cached(self, budget_id="b1"):
        budgets = self.collector.load_latest("budgets", "acme")["budgets"]
        return next((b for b in budgets if b["id"] == budget_id), None)

    def test_edit_updates_github_and_cache(self):
        response = self.client.patch("/api/data/budgets/acme/b1", json={
            "budget_amount": 25, "prevent_further_usage": True, "will_alert": False,
        })
        self.assertEqual(response.status_code, 200)
        # Only will_alert was sent, so the cached recipients are kept
        self.api.update_budget.assert_awaited_once_with("enterprise", "acme", "b1", {
            "budget_amount": 25, "prevent_further_usage": True,
            "budget_alerting": {"will_alert": False, "alert_recipients": ["boss"]},
        })
        self.assertEqual(self.cached()["budget_amount"], 25)
        self.assertTrue(self.cached()["prevent_further_usage"])
        self.assertEqual(self.audit.call_args.args[0], "update_budget")
        self.assertNotIn("error", self.audit.call_args.kwargs)

    def test_github_rejection_is_returned_and_cache_kept(self):
        self.api.update_budget.return_value = {
            "error": "403 Forbidden", "status_code": 403, "response": {"message": "Must be an enterprise admin"},
        }
        response = self.client.patch("/api/data/budgets/acme/b1", json={"budget_amount": 99})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["error"], "Must be an enterprise admin")
        self.assertEqual(self.cached()["budget_amount"], 10)
        self.assertFalse(self.audit.call_args.kwargs["success"])
        self.assertEqual(self.client.patch("/api/data/budgets/acme/b1", json={}).status_code, 400)

    def test_delete_removes_budget_from_cache(self):
        response = self.client.delete("/api/data/budgets/acme/b1")
        self.assertEqual(response.status_code, 200)
        self.api.delete_budget.assert_awaited_once_with("enterprise", "acme", "b1")
        self.assertIsNone(self.cached())
        self.assertIsNotNone(self.cached("b2"))
        self.assertEqual(self.audit.call_args.args[0], "delete_budget")


if __name__ == "__main__":
    unittest.main()
