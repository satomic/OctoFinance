import unittest
from unittest.mock import AsyncMock, MagicMock

from backend.app.services.data_collector import DataCollector


class CostCenterMemberTests(unittest.IsolatedAsyncioTestCase):
    async def test_enterprise_and_org_teams_are_expanded_and_failures_logged(self):
        failures, logs = [], []
        api = MagicMock(web_base="https://github.com")
        api.consume_failure.side_effect = lambda: failures.pop() if failures else None
        api.get_team_members = AsyncMock(return_value=[{"login": "org-dev"}])

        async def enterprise_team(enterprise, slug):
            if slug == "ent:locked":
                failures.append({"status": 403, "detail": "Forbidden"})
                return []
            return [{"login": f"{enterprise}-dev"}]
        api.get_enterprise_team_members = AsyncMock(side_effect=enterprise_team)
        resources = [{"type": "Team", "name": name} for name in ("ent:platform", "acme/web", "ent:locked")]
        members = await DataCollector.__new__(DataCollector)._expand_cost_center_members(
            {"resources": resources}, api, "ent", log_fn=lambda level, text: logs.append((level, text.strip())))
        self.assertEqual([(m["login"], m["source_type"], m["source_name"]) for m in members],
                         [("ent-dev", "Team", "ent:platform"), ("org-dev", "Team", "acme/web")])
        api.get_team_members.assert_awaited_once_with("acme", "web")
        self.assertIn(("error", "Team 'ent:locked' members unavailable: HTTP 403 Forbidden"), logs)


if __name__ == "__main__":
    unittest.main()
