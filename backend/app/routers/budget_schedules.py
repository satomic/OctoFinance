"""Scheduled budget changes: administrators for every enterprise budget, organization
owners and budget managers for the budgets of their organizations."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from ..services import budget_schedules as schedules
from ..services.api_manager import api_manager
from ..services.budget_managers import ACCESS_EDIT, AUTH_TYPE, get_account
from ..services.budget_provisioner import SCOPE_USER
from ..services.budget_schedules import Blocked, Operations, ScheduleError
from ..services.data_collector import data_collector
from ..services.org_owners import SCOPE_ORGANIZATION, org_budget_editable, org_snapshot
from ..services.user_roster import build_roster
from .cost_center_owner import current_user, individual_credit_budgets, is_view_only
from .data import _cached_budget
from .org_owner import (
    _code,
    _live_budgets,
    _live_membership,
    _member_logins,
    checked_member_budget,
    editable_org_budget,
    member_budget,
    orgs_of,
    require_org_owner,
    verify_org_budget_write,
    verify_org_editor,
    verify_org_member,
    write_member_budget,
)

router = APIRouter(tags=["budget-schedules"])


class Step(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # None puts back the amount the budget had before the plan changed it.
    amount: float | None = Field(default=None, ge=0, multiple_of=0.01, allow_inf_nan=False)
    at: str = Field(default="", max_length=16)
    day: int = 0
    time: str = Field(default="", max_length=5)


class Definition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repeat: Literal["once", "weekly", "monthly"]
    timezone: str = Field(min_length=1, max_length=64)
    steps: list[Step]
    until: str = Field(default="", max_length=10)
    start_now: bool = False
    note: str = Field(default="", max_length=200)

    def raw(self) -> dict:
        return self.model_dump(include=set(Definition.model_fields))


class AdminSchedule(Definition):
    """``budget_id`` names an existing budget, ``login`` a user's individual one, which may not exist yet."""

    enterprise: str = Field(min_length=1)
    budget_id: str = ""
    login: str = ""


class OrgSchedule(Definition):
    """Without ``login`` the plan is for the organization budget itself."""

    org: str = Field(min_length=1)
    login: str = ""


class Preview(Definition):
    schedule_id: str = ""


class Pause(BaseModel):
    model_config = ConfigDict(extra="forbid")
    paused: bool


def _refused(error: ScheduleError) -> HTTPException:
    code = str(error)
    return _code({"schedule_not_found": 404, "schedule_exists": 409, "schedule_completed": 409}.get(code, 400), code)


# ---------------------------------------------------------------------------
# GitHub access while a plan runs
# ---------------------------------------------------------------------------

async def _github(call):
    """Turn the HTTP errors of the owner checks into the outcomes a plan knows."""
    try:
        return await call
    except HTTPException as error:
        code = error.detail["code"] if isinstance(error.detail, dict) else str(error.detail)
        if error.status_code < 500:
            raise Blocked(code) from None
        raise RuntimeError(code) from None


async def _read(plan: dict) -> dict | None:
    budgets = await _github(_live_budgets(plan["enterprise"]))
    target = plan["target"]
    if target["type"] == "user":
        try:
            return member_budget(budgets, target["login"])
        except HTTPException as error:
            raise RuntimeError(error.detail["code"]) from None
    budget = next((item for item in budgets if str(item.get("id")) == target["budget_id"]), None)
    if budget is None:
        raise RuntimeError("budget_not_found")
    return budget


async def _check(plan: dict, amount: float) -> None:
    """Whether the person whose plan it is may still set this amount."""
    authority, target = plan["authority"], plan["target"]
    if authority["admin"]:
        return
    entry = next((item for item in orgs_of(authority) if item["org"].lower() == authority["org"].lower()), None)
    if entry is None:
        raise Blocked("schedule_no_access")
    if authority["auth_type"] == AUTH_TYPE:
        account = get_account(authority["login"])
        if not account["enabled"] or account["access"] != ACCESS_EDIT:
            raise Blocked("schedule_no_access")
    else:
        own = await _github(_live_membership(entry["org"], authority["login"]))
        if not own or own.get("role") != "admin" or own.get("state") != "active":
            raise Blocked("schedule_no_access")
    if target["type"] == "user":
        await _github(verify_org_member(entry["org"], target["login"]))
        await _github(checked_member_budget(entry, target["login"], amount))
    elif not org_budget_editable(entry["org"]):
        raise Blocked("org_budget_admin_only")


async def _write(plan: dict, current: dict | None, amount: float | None) -> None:
    enterprise, target = plan["enterprise"], plan["target"]
    if target["type"] == "user" and amount is not None:
        await _github(write_member_budget(enterprise, target["login"], amount, current))
    else:
        api = api_manager.get_api_for_enterprise(enterprise)
        if api is None:
            raise RuntimeError("budgets_unavailable")
        budget_id = str(current["id"])
        result = (await api.delete_budget("enterprise", enterprise, budget_id) if amount is None
                  else await api.update_budget("enterprise", enterprise, budget_id, {"budget_amount": amount}))
        if not isinstance(result, dict) or result.get("error"):
            raise RuntimeError("budget_write_failed")
    snapshot, cached = _cached_budget(enterprise, str(current["id"])) if current else (None, None)
    if snapshot is None or cached is None:
        return
    if amount is None:
        snapshot["budgets"].remove(cached)
        snapshot["total"] = len(snapshot["budgets"])
    else:
        cached["budget_amount"] = amount
    data_collector._save_json("budgets", enterprise, snapshot)


OPERATIONS = Operations(read=_read, check=_check, write=_write)


async def _saved(plan: dict) -> dict:
    """The plan after running what is already due, so "starting now" shows its result."""
    await schedules.run_due(OPERATIONS)
    return schedules.describe(schedules.get_schedule(plan["id"]) or plan)


async def _delete(schedule_id: str, restore: bool, actor: str) -> dict:
    try:
        await schedules.delete_schedule(schedule_id, restore, OPERATIONS, actor)
    except ScheduleError as error:
        raise _refused(error) from None
    except (Blocked, RuntimeError) as error:
        raise _code(502, "schedule_restore_failed", error=str(error)) from None
    return {"deleted": True}


def _preview(params: Preview, existing: dict | None) -> dict:
    try:
        return {"upcoming": schedules.preview(params.raw(), existing)}
    except ScheduleError as error:
        raise _refused(error) from None


# ---------------------------------------------------------------------------
# Administrator endpoints
# ---------------------------------------------------------------------------

def _admin_authority(user: dict) -> dict:
    return {"admin": True, "login": user["login"], "auth_type": user.get("auth_type", ""), "org": ""}


@router.get("/data/budget-schedules")
async def list_schedules(request: Request, enterprise: str):
    current_user(request, admin=True)
    return {"schedules": [
        {**schedules.describe(plan), "can_edit": True}
        for plan in schedules.load_schedules() if plan["enterprise"] == enterprise
    ]}


@router.post("/data/budget-schedules/preview")
async def preview_schedule(params: Preview, request: Request):
    current_user(request, admin=True)
    return _preview(params, schedules.get_schedule(params.schedule_id))


@router.post("/data/budget-schedules")
async def create_schedule(params: AdminSchedule, request: Request):
    user = current_user(request, admin=True)
    budgets = await _live_budgets(params.enterprise)
    login = params.login.strip()
    if params.budget_id:
        budget = next((item for item in budgets if str(item.get("id")) == params.budget_id), None)
        if budget is None:
            raise _code(404, "budget_not_found")
        name = str(budget.get("budget_entity_name") or budget.get("user") or "")
        target = {"type": "budget", "budget_id": params.budget_id, "scope": budget.get("budget_scope") or "", "name": name}
        if budget.get("budget_scope") == SCOPE_USER and individual_credit_budgets([budget], name):
            login = name
    elif not any(user["login"].lower() == login.lower() for user in build_roster()):
        raise _code(400, "unknown_user")
    if login:
        member_budget(budgets, login)
        target = {"type": "user", "login": login}
    try:
        plan = await schedules.create_schedule(params.raw(), params.enterprise, target, _admin_authority(user), user["login"])
    except ScheduleError as error:
        raise _refused(error) from None
    return await _saved(plan)


@router.put("/data/budget-schedules/{schedule_id}")
async def update_schedule(schedule_id: str, params: Definition, request: Request):
    user = current_user(request, admin=True)
    try:
        plan = await schedules.update_schedule(schedule_id, params.raw(), _admin_authority(user), user["login"])
    except ScheduleError as error:
        raise _refused(error) from None
    return await _saved(plan)


@router.post("/data/budget-schedules/{schedule_id}/pause")
async def pause_schedule(schedule_id: str, params: Pause, request: Request):
    user = current_user(request, admin=True)
    try:
        plan = await schedules.set_paused(schedule_id, params.paused, user["login"])
    except ScheduleError as error:
        raise _refused(error) from None
    return await _saved(plan)


@router.delete("/data/budget-schedules/{schedule_id}")
async def delete_schedule(schedule_id: str, request: Request, restore: bool = False):
    user = current_user(request, admin=True)
    return await _delete(schedule_id, restore, user["login"])


# ---------------------------------------------------------------------------
# Organization owner endpoints
# ---------------------------------------------------------------------------

def _concerns_org(plan: dict, entry: dict, members: set[str]) -> bool:
    target = plan["target"]
    if plan["enterprise"] != entry["enterprise"]:
        return False
    if target["type"] == "user":
        return target["login"].lower() in members
    return target["scope"] == SCOPE_ORGANIZATION and target["name"].lower() == entry["org"].lower()


def _org_can_edit(plan: dict, entry: dict) -> bool:
    """Plans of an administrator or another organization can only be seen."""
    if plan["authority"]["admin"] or plan["authority"]["org"].lower() != entry["org"].lower():
        return False
    return plan["target"]["type"] == "user" or org_budget_editable(entry["org"])


def _org_schedules(entry: dict) -> list[dict]:
    members = _member_logins(org_snapshot(entry["org"]) or {})
    return [plan for plan in schedules.load_schedules() if _concerns_org(plan, entry, members)]


async def _org_plan(request: Request, org: str, schedule_id: str) -> tuple[dict, dict, dict]:
    user, entry = await verify_org_editor(request, org)
    plan = next((item for item in _org_schedules(entry) if item["id"] == schedule_id), None)
    if plan is None:
        raise _code(404, "schedule_not_found")
    if not _org_can_edit(plan, entry):
        raise _code(403, "schedule_read_only")
    return user, entry, plan


def _org_authority(user: dict, entry: dict) -> dict:
    return {"admin": False, "login": user["login"], "auth_type": user.get("auth_type", ""), "org": entry["org"]}


async def _check_org_steps(entry: dict, login: str, steps: list[Step]) -> None:
    """Refuse amounts above the limit now rather than when the step runs."""
    amounts = [step.amount for step in steps if step.amount is not None]
    if any(amount <= 0 for amount in amounts):
        raise _code(400, "invalid_step")
    await checked_member_budget(entry, login, max(amounts, default=0))


@router.get("/me/owned-org/budget-schedules")
async def list_org_schedules(request: Request, org: str):
    user, entry = require_org_owner(request, org)
    return {"schedules": [
        {**schedules.describe(plan), "can_edit": not is_view_only(user) and _org_can_edit(plan, entry)}
        for plan in _org_schedules(entry)
    ]}


@router.post("/me/owned-org/budget-schedules/preview")
async def preview_org_schedule(params: Preview, request: Request, org: str):
    _, entry = require_org_owner(request, org)
    existing = next((plan for plan in _org_schedules(entry) if plan["id"] == params.schedule_id), None)
    return _preview(params, existing)


@router.post("/me/owned-org/budget-schedules")
async def create_org_schedule(params: OrgSchedule, request: Request):
    login = params.login.strip().lower()
    if login:
        user, entry = await verify_org_budget_write(request, params.org, login)
        await _check_org_steps(entry, login, params.steps)
        target = {"type": "user", "login": login}
    else:
        user, entry = await verify_org_editor(request, params.org)
        budget = await editable_org_budget(entry)
        target = {"type": "budget", "budget_id": str(budget["id"]), "scope": SCOPE_ORGANIZATION, "name": entry["org"]}
    require_org_owner(request, entry["org"])
    try:
        plan = await schedules.create_schedule(
            params.raw(), entry["enterprise"], target, _org_authority(user, entry), user["login"])
    except ScheduleError as error:
        raise _refused(error) from None
    return await _saved(plan)


@router.put("/me/owned-org/budget-schedules/{schedule_id}")
async def update_org_schedule(schedule_id: str, params: Definition, request: Request, org: str):
    user, entry, plan = await _org_plan(request, org, schedule_id)
    if plan["target"]["type"] == "user":
        await verify_org_member(entry["org"], plan["target"]["login"])
        await _check_org_steps(entry, plan["target"]["login"], params.steps)
    try:
        plan = await schedules.update_schedule(schedule_id, params.raw(), _org_authority(user, entry), user["login"])
    except ScheduleError as error:
        raise _refused(error) from None
    return await _saved(plan)


@router.post("/me/owned-org/budget-schedules/{schedule_id}/pause")
async def pause_org_schedule(schedule_id: str, params: Pause, request: Request, org: str):
    user, _, _ = await _org_plan(request, org, schedule_id)
    try:
        plan = await schedules.set_paused(schedule_id, params.paused, user["login"])
    except ScheduleError as error:
        raise _refused(error) from None
    return await _saved(plan)


@router.delete("/me/owned-org/budget-schedules/{schedule_id}")
async def delete_org_schedule(schedule_id: str, request: Request, org: str, restore: bool = False):
    user, _, _ = await _org_plan(request, org, schedule_id)
    return await _delete(schedule_id, restore, user["login"])
