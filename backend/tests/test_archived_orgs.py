import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from backend.app.services.api_manager import APIManager
from backend.app.services.data_collector import DataCollector
from backend.app.services.pat_manager import PATManager

PAT = {"id": "p1", "label": "main", "token": "t", "include_organizations": True, "enterprise_slugs": ["ent"],
       "orgs": []}


class ArchivedOrgTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.pats = PATManager()
        self.pats._pats = [dict(PAT)]
        self.enterContext(patch.object(self.pats, "_save"))
        self.enterContext(patch("backend.app.services.api_manager.pat_manager", self.pats))
        self.api = MagicMock()
        self.api.discover_user = AsyncMock(return_value={"login": "admin"})
        self.api.get_org_memberships = AsyncMock(return_value={})
        self.api.get_org_detail = AsyncMock(return_value={"company": "Acme Corp"})
        self.enterContext(patch("backend.app.services.api_manager.GitHubAPI", return_value=self.api))
        self.manager = APIManager()

    async def discover(self, *logins):
        self.api.discover_orgs = AsyncMock(return_value=[{"login": login} for login in logins])
        await self.manager.rebuild()

    async def test_deleted_org_is_archived_kept_and_restored(self):
        await self.discover("alpha", "gone")
        await self.discover("alpha")

        gone = next(o for o in self.manager.get_all_orgs() if o["login"] == "gone")
        self.assertTrue(gone["archived"])
        self.assertEqual(gone["enterprise"], "Acme Corp")
        self.assertEqual(self.manager.get_live_org_logins(), ["alpha"])
        self.assertEqual(self.pats.find_by_id("p1")["orgs"], ["alpha"])

        # Survives a restart: only pats.json remembers the org then
        self.manager = APIManager()
        await self.discover("alpha")
        self.assertEqual(self.manager.get_archived_org_logins(), ["gone"])
        self.assertEqual(self.manager.get_all_orgs()[1]["enterprise"], "Acme Corp")

        await self.discover("alpha", "gone")
        self.assertEqual(self.manager.get_archived_org_logins(), [])
        self.assertEqual(self.pats.find_by_id("p1")["archived_orgs"], [])

    async def test_failed_org_discovery_archives_nothing(self):
        await self.discover("alpha")
        self.api.discover_orgs = AsyncMock(side_effect=RuntimeError("boom"))
        await self.manager.rebuild()
        self.assertEqual(self.manager.get_live_org_logins(), ["alpha"])
        self.assertEqual(self.pats.find_by_id("p1")["orgs"], ["alpha"])

    async def test_sync_skips_archived_orgs_without_errors(self):
        await self.discover("alpha", "gone")
        self.api.discover_orgs = AsyncMock(return_value=[{"login": "alpha"}])
        self.manager._last_rebuild_at = 0.0
        directory = self.enterContext(tempfile.TemporaryDirectory())
        collector = DataCollector(Path(directory), api_manager=self.manager)
        synced = []

        async def fake_sync_org(org, log_fn=None):
            synced.append(org)
            return {"org": org, "synced": [], "errors": []}

        empty = AsyncMock(return_value={"synced": [], "errors": []})
        logs = []
        with (
            patch.object(collector, "sync_org", side_effect=fake_sync_org),
            patch.object(collector, "sync_enterprises", empty),
            patch.object(collector, "_sync_org_owners", empty),
        ):
            results = await collector.sync_all(log_fn=lambda level, msg: logs.append((level, msg)))

        self.assertEqual(synced, ["alpha"])
        self.assertEqual(sum(len(r["errors"]) for r in results), 0)
        self.assertTrue(any(level == "warning" and "gone" in msg for level, msg in logs))

        self.api.get_copilot_billing = AsyncMock()
        summary = await DataCollector(Path(directory), api_manager=self.manager).sync_org("gone")
        self.assertEqual(summary["errors"], [])
        self.api.get_copilot_billing.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
