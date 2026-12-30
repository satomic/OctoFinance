import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.routers import budget_schedules as routes
from backend.app.services import budget_schedules as schedules
from backend.app.services import org_owners


def moment(text):
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc)


def raw(repeat, steps, **overrides):
    return {"repeat": repeat, "timezone": "UTC", "steps": steps, "until": "", "start_now": False, "note": "", **overrides}


def monthly(*steps):
    return [{"at": "", "day": day, "time": time, "amount": amount} for day, time, amount in steps]


def once(*steps):
    return [{"at": at, "day": 0, "time": "", "amount": amount} for at, amount in steps]


MONTH_END = monthly((-5, "00:00", 200), (1, "00:00", None))


class ScheduleTestCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(schedules, "SCHEDULES_FILE", directory / "budget_schedules.json"))
        self.enterContext(patch.object(org_owners, "SETTINGS_FILE", directory / "settings.json"))
        self.audit = self.enterContext(patch.object(schedules.audit_log, "record"))
        self.now = self.enterContext(patch.object(schedules, "_utc_now", return_value=moment("2026-12-30T08:24:00")))

    def at(self, text):
        self.now.return_value = moment(text)


class TimeTests(ScheduleTestCase):
    def times(self, definition):
        return [(entry["at"][:16], entry["amount"]) for entry in schedules.preview(definition)[:4]]

    def refused(self, definition):
        with self.assertRaises(schedules.ScheduleError) as raised:
            schedules.preview(definition)
        return str(raised.exception)

    def test_month_end_cycle_spans_two_months(self):
        self.assertEqual(self.times(raw("monthly", MONTH_END)), [
            ("2027-01-27T00:00", 200), ("2027-02-01T00:00", None), ("2027-02-24T00:00", 200), ("2027-03-01T00:00", None)])
        # 30 December lies inside the current window, which may start right away.
        self.assertEqual(self.times(raw("monthly", MONTH_END, start_now=True))[:2], [("2026-12-27T00:00", 200), ("2027-01-01T00:00", None)])
        # The last cycle still puts the budget back after the end date.
        self.assertEqual(self.times(raw("monthly", MONTH_END, until="2027-01-31")), [("2027-01-27T00:00", 200), ("2027-02-01T00:00", None)])

    def test_times_follow_the_time_zone_and_short_months(self):
        self.assertEqual(self.times(raw("once", once(("2027-01-01T08:00", 5)), timezone="Asia/Taipei")), [("2027-01-01T00:00", 5)])
        self.assertEqual(self.times(raw("monthly", monthly((31, "12:00", 5)), timezone="America/New_York"))[2:],
                         [("2027-02-28T17:00", 5), ("2027-03-31T16:00", 5)])
        weekly = [{"at": "", "day": 4, "time": "18:00", "amount": 9}, {"at": "", "day": 0, "time": "09:00", "amount": None}]
        self.assertEqual(self.times(raw("weekly", weekly))[:3], [("2027-01-01T18:00", 9), ("2027-01-04T09:00", None), ("2027-01-08T18:00", 9)])

    def test_impossible_plans_are_refused(self):
        self.assertEqual(self.refused(raw("once", once(("2026-12-01T00:00", 5)))), "step_in_past")
        self.assertEqual(self.refused(raw("once", once(("2027-01-02T00:00", 5), ("2027-01-01T00:00", 6)))), "steps_order")
        self.assertEqual(self.refused(raw("once", once(("2027-01-02T00:00", None)))), "restore_first")
        self.assertEqual(self.refused(raw("once", once(("2027-02-30T00:00", 5)))), "invalid_step")
        self.assertEqual(self.refused(raw("monthly", monthly((20, "00:00", 5), (10, "00:00", 6), (25, "00:00", 7)))), "steps_overlap")
        self.assertEqual(self.refused(raw("monthly", monthly((0, "00:00", 5)))), "invalid_step")
        self.assertEqual(self.refused(raw("monthly", MONTH_END, until="2026-12-31")), "nothing_to_run")
        self.assertEqual(self.refused(raw("monthly", MONTH_END, timezone="Mars/Base")), "invalid_timezone")


class RunTests(ScheduleTestCase):
    def setUp(self):
        super().setUp()
        self.budget = {"id": "b", "budget_amount": 100}
        self.fail = None
        self.writes = []

        async def write(plan, current, amount):
            if self.fail:
                raise RuntimeError(self.fail)
            self.writes.append(amount)
            self.budget = None if amount is None else {"id": "b", "budget_amount": amount}
        self.check = AsyncMock()
        self.operations = schedules.Operations(read=AsyncMock(side_effect=lambda plan: self.budget), check=self.check, write=write)

    async def create(self, definition):
        plan = await schedules.create_schedule(definition, "ent", {"type": "user", "login": "bob"}, {"admin": True}, "admin")
        return plan["id"]

    async def run_at(self, text):
        self.at(text)
        await schedules.run_due(self.operations)

    def outcomes(self, plan_id):
        return [(entry["status"], entry.get("amount")) for entry in schedules.get_schedule(plan_id)["history"]]

    async def test_budget_is_raised_until_the_first_and_then_put_back_every_month(self):
        plan_id = await self.create(raw("monthly", MONTH_END, start_now=True))
        await self.run_at("2026-12-30T08:25:00")
        await self.run_at("2026-12-31T00:00:00")
        self.assertEqual(self.writes, [200])
        await self.run_at("2027-01-01T00:00:05")
        self.budget["budget_amount"] = 120  # changed by hand between two cycles
        await self.run_at("2027-01-27T00:00:05")
        await self.run_at("2027-02-01T00:00:05")
        self.assertEqual(self.writes, [200, 100, 200, 120])
        self.assertEqual(schedules.get_schedule(plan_id)["status"], "active")

    async def test_budget_created_by_the_plan_is_removed_again(self):
        self.budget = None
        plan_id = await self.create(raw("once", once(("", 50), ("2027-01-01T00:00", None)), start_now=True))
        await self.run_at("2026-12-30T08:24:10")
        await self.run_at("2027-01-01T00:00:00")
        self.assertEqual(self.writes, [50, None])
        self.assertEqual(schedules.get_schedule(plan_id)["status"], "completed")

    async def test_after_downtime_only_the_latest_step_runs(self):
        plan_id = await self.create(raw("once", once(("2027-01-01T00:00", 200), ("2027-01-05T00:00", 300), ("2027-01-10T00:00", None))))
        await self.run_at("2027-01-06T00:00:00")
        self.assertEqual(self.writes, [300])
        await self.run_at("2027-01-12T00:00:00")
        self.assertEqual(self.writes, [300, 100])
        self.assertEqual(self.outcomes(plan_id), [("missed", None), ("applied", 300), ("applied", 100)])
        whole = await self.create(raw("once", once(("2027-02-01T00:00", 200), ("2027-02-05T00:00", None))))
        await self.run_at("2027-02-06T00:00:00")
        self.assertEqual(self.writes, [300, 100])
        self.assertEqual(self.outcomes(whole), [("missed", None), ("skipped", None)])

    async def test_failed_step_is_retried_and_keeps_the_original_amount(self):
        plan_id = await self.create(raw("once", once(("2027-01-01T00:00", 200), ("2027-01-05T00:00", None))))
        self.fail = "budget_write_failed"
        await self.run_at("2027-01-01T00:00:00")
        self.assertEqual(schedules.get_schedule(plan_id)["retry"]["error"], "budget_write_failed")
        self.budget["budget_amount"] = 200  # GitHub did apply it although the answer was lost
        self.fail = None
        await self.run_at("2027-01-01T00:00:30")
        self.assertEqual(self.outcomes(plan_id), [])
        await self.run_at("2027-01-01T00:01:00")
        self.assertEqual(self.outcomes(plan_id), [("applied", 200)])
        self.fail = "budgets_unavailable"
        await self.run_at("2027-01-05T00:00:00")
        self.fail = None
        await self.run_at("2027-01-05T02:00:00")
        self.assertEqual(self.budget["budget_amount"], 100)

    async def test_refused_increase_is_skipped_but_lowering_needs_no_check(self):
        self.check.side_effect = schedules.Blocked("exceeds_budget_limit")
        plan_id = await self.create(raw("once", once(("2027-01-01T00:00", 200), ("2027-01-02T00:00", 80), ("2027-01-03T00:00", None))))
        for day in ("01", "02", "03"):
            await self.run_at(f"2027-01-{day}T00:00:00")
        self.assertEqual(self.outcomes(plan_id), [("blocked", None), ("applied", 80), ("applied", 100)])
        self.assertEqual(self.check.await_count, 1)

    async def test_plans_can_be_paused_changed_and_deleted_while_raised(self):
        definition = raw("once", once(("", 200), ("2027-01-01T00:00", None)), start_now=True)
        plan_id = await self.create(definition)
        await self.run_at("2026-12-30T08:24:10")
        with self.assertRaisesRegex(schedules.ScheduleError, "schedule_exists"):
            await self.create(definition)
        stored = schedules.get_schedule(plan_id)["steps"]
        steps = [stored[0], {"at": "2027-01-03T00:00", "amount": None}]
        await schedules.update_schedule(plan_id, raw("once", steps), {"admin": True}, "admin")
        await self.run_at("2027-01-01T00:00:00")
        self.assertEqual(self.writes, [200])
        await schedules.set_paused(plan_id, True, "admin")
        await self.run_at("2027-01-04T00:00:00")
        self.assertEqual(self.writes, [200])
        await schedules.delete_schedule(plan_id, True, self.operations, "admin")
        self.assertEqual((self.writes, schedules.load_schedules()), ([200, 100], []))


class ScheduleAPITests(ScheduleTestCase):
    def setUp(self):
        super().setUp()
        self.budgets = [
            {"id": "org-budget", "budget_type": "BundlePricing", "budget_scope": "organization",
             "budget_product_sku": "ai_credits", "budget_entity_name": "Acme", "budget_amount": 100},
            {"id": "bob-budget", "budget_type": "BundlePricing", "budget_scope": "user",
             "budget_product_sku": "ai_credits", "budget_entity_name": "Bob", "budget_amount": 10},
        ]
        snapshots = {"Acme": {"org": "Acme", "enterprise": "ent", "admins": [{"login": "olga"}], "members": [{"login": "bob"}, {"login": "olga"}]}}
        self.enterContext(patch.object(org_owners.data_collector, "load_all_latest", side_effect=lambda category: snapshots if category == "org_owners" else {}))
        self.enterContext(patch.object(org_owners.data_collector, "load_latest", side_effect=lambda category, name: snapshots.get(name) if category == "org_owners" else None))
        self.api = AsyncMock()
        self.api.get_all_budgets_paginated.side_effect = lambda *args, **kwargs: self.budgets
        self.api.get_org_membership.side_effect = lambda org, login: {"role": "admin" if login == "olga" else "member", "state": "active"}
        self.api.update_budget.return_value = {"budget": {}}
        self.enterContext(patch.object(routes.api_manager, "get_api_for_enterprise", return_value=self.api))
        self.enterContext(patch.object(routes.api_manager, "get_api_for_org", return_value=self.api))
        self.enterContext(patch.object(routes, "build_roster", return_value=[{"login": "bob"}]))
        self.user = {"login": "olga", "auth_type": "github", "is_admin": False}
        self.enterContext(patch("backend.app.routers.cost_center_owner.require_user", side_effect=lambda request: self.user))
        org_owners.set_org_enabled("Acme", True, "admin")
        app = FastAPI()
        app.include_router(routes.router, prefix="/api")
        self.client = TestClient(app)

    def body(self, amount=50, **fields):
        return {**raw("once", [{"amount": amount}, {"at": "2027-01-01T00:00"}], start_now=True), **fields}

    def test_owner_plans_stay_within_the_owners_rights(self):
        url = "/api/me/owned-org/budget-schedules"
        self.assertEqual(self.client.post(url, json=self.body(101, org="Acme", login="bob")).json()["detail"]["code"], "exceeds_budget_limit")
        self.assertEqual(self.client.post(url, json=self.body(org="Acme")).json()["detail"]["code"], "org_budget_admin_only")
        created = self.client.post(url, json=self.body(org="Acme", login="Bob"))
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.json()["history"][0]["status"], "applied")
        self.api.update_budget.assert_awaited_once_with(
            entity_type="enterprise", entity_name="ent", budget_id="bob-budget", budget_data={"budget_amount": 50.0})
        self.user = {**self.user, "login": "bob"}
        self.assertEqual(self.client.get(f"{url}?org=Acme").status_code, 403)
        self.assertEqual(self.client.get("/api/data/budget-schedules?enterprise=ent").status_code, 403)

    def test_owner_plan_no_longer_raises_a_budget_after_losing_the_role(self):
        self.client.post("/api/me/owned-org/budget-schedules", json={
            **raw("once", [{"at": "2026-12-31T00:00", "amount": 50}]), "org": "Acme", "login": "bob"})
        org_owners.set_org_enabled("Acme", False, "admin")
        self.at("2026-12-31T00:00:00")
        self.user = {"login": "admin", "is_admin": True}
        self.client.post("/api/data/budget-schedules", json=self.body(enterprise="ent", budget_id="org-budget"))
        plans = self.client.get("/api/data/budget-schedules?enterprise=ent").json()["schedules"]
        self.assertEqual((plans[0]["history"][0]["status"], plans[0]["history"][0]["error"]), ("blocked", "schedule_no_access"))
        self.assertEqual([call.args[2] for call in self.api.update_budget.await_args_list], ["org-budget"])

    def test_administrator_plan_is_read_only_for_owners(self):
        self.user = {"login": "admin", "is_admin": True}
        url = "/api/data/budget-schedules"
        self.assertEqual(self.client.post(url, json=self.body(enterprise="ent", login="ghost")).json()["detail"]["code"], "unknown_user")
        plan = self.client.post(url, json=self.body(500, enterprise="ent", budget_id="bob-budget")).json()
        self.assertEqual(plan["target"], {"type": "user", "login": "Bob"})
        self.user = {"login": "olga", "auth_type": "github", "is_admin": False}
        listed = self.client.get("/api/me/owned-org/budget-schedules?org=Acme").json()["schedules"]
        self.assertEqual([(item["id"], item["can_edit"]) for item in listed], [(plan["id"], False)])
        refused = self.client.delete(f"/api/me/owned-org/budget-schedules/{plan['id']}?org=Acme")
        self.assertEqual(refused.json()["detail"]["code"], "schedule_read_only")
        self.assertEqual(self.client.delete(f"{url}/{plan['id']}").status_code, 403)


if __name__ == "__main__":
    unittest.main()
