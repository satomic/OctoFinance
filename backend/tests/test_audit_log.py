import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.services import audit_log


class AuditLogTests(unittest.TestCase):
    def setUp(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(audit_log.data_collector, "_data_dir", directory))

    def test_secrets_are_never_stored(self):
        audit_log.record("update_sso_config", "admin", client_id="abc", client_secret="s3cret", token_replaced=True,
                         nested={"token": "ghp_x", "access_token": "", "label": "ok"})
        entry = audit_log.load_entries()[0]
        self.assertIs(entry["token_replaced"], True)
        self.assertEqual(entry["client_secret"], "***")
        self.assertEqual(entry["nested"], {"token": "***", "access_token": "", "label": "ok"})
        self.assertEqual(entry["client_id"], "abc")

    def test_query_filters_newest_first(self):
        audit_log.append_entry({"timestamp": "2026-12-01T00:00:00+00:00", "action": "login", "actor": "Alice"})
        audit_log.append_entry({"timestamp": "2026-12-03T00:00:00+00:00", "action": "add_pat", "actor": "bob", "label": "prod"})
        audit_log.append_entry({"timestamp": "2026-12-04T00:00:00+00:00", "action": "login", "actor": "bob"})
        result = audit_log.query()
        self.assertEqual([entry["timestamp"][:10] for entry in result["entries"]], ["2026-12-04", "2026-12-03", "2026-12-01"])
        self.assertEqual(result["actions"], ["add_pat", "login"])
        self.assertEqual(audit_log.query(actor="alice")["total"], 1)
        self.assertEqual(audit_log.query(action="login", since="2026-12-02")["total"], 1)
        self.assertEqual(audit_log.query(action="login,add_pat")["total"], 3)
        self.assertEqual(audit_log.query(search="PROD")["entries"][0]["action"], "add_pat")
        self.assertEqual(len(audit_log.query(limit=1, offset=1)["entries"]), 1)

    def test_only_ai_write_tools_are_recorded(self):
        audit_log.record_ai_tool("alice", "s1", "get_all_seats", "{}", "[]")
        audit_log.record_ai_tool("alice", "s1", "delete_budget", '{"budget_id": "b1"}', '{"error": "denied"}')
        entries = audit_log.load_entries()
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["tool"], "delete_budget")
        self.assertEqual(entries[0]["arguments"], {"budget_id": "b1"})
        self.assertFalse(entries[0]["success"])

    def test_endpoint_is_admin_only(self):
        from backend.app import main

        user = {"login": "alice", "is_admin": False}
        audit_log.record("login", "alice")
        with patch.object(main, "get_current_user", side_effect=lambda token: user), \
                patch("backend.app.routers.auth.require_user", side_effect=lambda request: user):
            client = TestClient(main.app)
            self.assertEqual(client.get("/api/data/audit-log").status_code, 403)
            user["is_admin"] = True
            self.assertEqual(client.get("/api/data/audit-log").json()["total"], 1)
