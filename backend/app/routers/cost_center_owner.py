"""Admin ownership assignment and authenticated, center-scoped owner views."""

from datetime import date, datetime, timezone

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ..services.api_manager import api_manager
from ..services.budget_managers import ACCESS_VIEW, AUTH_TYPE, assigned_cost_centers
from ..services.budget_provisioner import AI_CREDITS_SKU, BUDGET_TYPE, SCOPE_USER, _normalize, cached_budgets
from ..services.cost_center_owners import load_owners, owned_cost_centers, owner_logins, set_owner
from ..services.csv_store import (
    CSV_TYPE_AI,
    CSV_TYPE_USAGE,
    csv_columns,
    export_csv,
    export_headers,
    load_all_csv_records,
)
from ..services.data_collector import data_collector
from ..services.org_owners import LIMIT_ORG_AND_POOL, load_settings, member_budget_limit, seat_org_budget, seat_orgs
from ..services.report_generator import _build_ai_usage_section, _build_usage_section
from .auth import require_user
from .data import _append_audit_log
from .me import resolve_period

router = APIRouter(tags=["cost-center-owner"])


class OwnerAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enterprise: str
    cost_center_id: str
    login: str
    enabled: bool


class OwnerSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enterprise: str
    cost_center_id: str
    ai_credit_pool_enabled: bool


class OwnerUserBudget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enterprise: str
    cost_center_id: str
    login: str = Field(min_length=1)
    amount: float = Field(gt=0, multiple_of=0.01, allow_inf_nan=False)
    prevent_further_usage: bool = True


def individual_credit_budgets(budgets: list[dict], login: str) -> list[dict]:
    matches = []
    for budget in budgets:
        skus = budget.get("budget_product_skus") or [budget.get("budget_product_sku")]
        if (budget.get("budget_scope") == SCOPE_USER
                and budget.get("budget_type") == BUDGET_TYPE
                and set(skus) == {AI_CREDITS_SKU}
                and str(budget.get("user") or budget.get("budget_entity_name") or "").lower() == login.lower()):
            matches.append(budget)
    return matches


def pool_limit_enabled() -> bool:
    """Cost center owners only have a ceiling when it counts the credit pool."""
    return load_settings()["member_budget_limit"] == LIMIT_ORG_AND_POOL


async def read_budgets(enterprise: str, scope: str | None = SCOPE_USER) -> list[dict]:
    api = api_manager.get_api_for_enterprise(enterprise)
    if api is None:
        raise HTTPException(503, detail={"code": "budgets_unavailable"})
    try:
        return await api.get_all_budgets_paginated("enterprise", enterprise, scope=scope, strict=True)
    except Exception:
        raise HTTPException(502, detail={"code": "budgets_unavailable"}) from None


async def verify_budget_write(request: Request, enterprise: str, cost_center_id: str, login: str) -> tuple[dict, dict]:
    user = require_owner(request, enterprise, cost_center_id)
    require_edit_access(user)
    center = get_center(enterprise, cost_center_id)
    if not any(member.get("login", "").lower() == login.lower() for member in center.get("members", [])):
        raise HTTPException(403, detail={"code": "budget_member_only"})
    try:
        latest = await live_center(enterprise, cost_center_id)
    except HTTPException:
        raise HTTPException(503, detail={"code": "cap_unknown"}) from None
    if latest.get("state") != "active":
        raise HTTPException(403, detail={"code": "budget_member_only"})
    if latest.get("ai_credit_pool_enabled") is not True:
        code = "cap_off" if latest.get("ai_credit_pool_enabled") is False else "cap_unknown"
        raise HTTPException(403, detail={"code": code})
    api = api_manager.get_api_for_enterprise(enterprise)
    if api is None:
        raise HTTPException(503, detail={"code": "budget_member_unverified"})
    members = set()
    try:
        for resource in latest.get("resources", []):
            name = resource.get("name", "")
            resource_type = resource.get("type")
            if resource_type == "User":
                members.add(name.lower())
            elif resource_type == "Team":
                if "/" in name:
                    org, team = name.split("/", 1)
                    roster = await api.get_team_members(org, team)
                else:
                    roster = await api.get_enterprise_team_members(enterprise, name)
                members.update(member.get("login", "").lower() for member in roster)
            elif resource_type == "Org":
                roster = await api.get_org_members(name)
                members.update(member.get("login", "").lower() for member in roster)
    except Exception:
        raise HTTPException(503, detail={"code": "budget_member_unverified"}) from None
    if login.lower() not in members or (user.get("auth_type") != AUTH_TYPE and user["login"].lower() not in members):
        raise HTTPException(403, detail={"code": "budget_member_only"})
    require_owner(request, enterprise, cost_center_id)
    return user, {"name": center.get("name"), **latest}


def current_user(request: Request, admin: bool = False) -> dict:
    user = require_user(request)
    if not user:
        raise HTTPException(401, "Authentication required")
    if admin and not user.get("is_admin"):
        raise HTTPException(403, "Administrator access required")
    return user


def is_view_only(user: dict) -> bool:
    return user.get("auth_type") == AUTH_TYPE and user.get("access") == ACCESS_VIEW


def require_edit_access(user: dict) -> None:
    if is_view_only(user):
        raise HTTPException(403, detail={"code": "view_only"})


def centers_of(user: dict) -> list[dict]:
    """Centers a member was made owner of, or a budget manager account was assigned."""
    if user.get("auth_type") == AUTH_TYPE:
        return assigned_cost_centers(user["login"])
    return owned_cost_centers(user["login"])


def get_center(enterprise: str, cost_center_id: str) -> dict:
    snapshot = data_collector.load_latest("cost_centers", enterprise) or {}
    center = next((center for center in snapshot.get("cost_centers", []) if str(center.get("id")) == cost_center_id), None)
    if center is None:
        raise HTTPException(404, "Cost center not found")
    return center


def require_owner(request: Request, enterprise: str, cost_center_id: str) -> dict:
    user = current_user(request)
    if not any(center["enterprise"] == enterprise and center["id"] == cost_center_id for center in centers_of(user)):
        raise HTTPException(403, "You do not own this cost center")
    return user


def has_ambiguous_name(center: dict) -> bool:
    """Whether several enterprises have a cost center of this name."""
    matching_enterprises = {
        slug for slug, snapshot in data_collector.load_all_latest("cost_centers").items()
        if any(item.get("name") == center["name"] for item in snapshot.get("cost_centers", []))
    }
    return len(matching_enterprises) > 1


def in_center_scope(record: dict, enterprise: str, center: dict, ambiguous: bool, start: str, end: str) -> bool:
    record_enterprise = record.get("enterprise") or record.get("enterprise_slug")
    if record_enterprise and record_enterprise.lower() != enterprise.lower():
        return False
    if not record_enterprise and ambiguous:
        return False
    if record.get("cost_center_id"):
        if str(record["cost_center_id"]) != str(center["id"]):
            return False
    elif record.get("cost_center_name") != center["name"]:
        return False
    day = record.get("date", "")
    return not ((start and day < start) or (end and day > end))


def scoped_records(records: list[dict], enterprise: str, center: dict, start: str, end: str) -> tuple[list[dict], bool]:
    ambiguous = has_ambiguous_name(center)
    return [record for record in records if in_center_scope(record, enterprise, center, ambiguous, start, end)], ambiguous


def owner_period(period: str, date_from: str, date_to: str) -> tuple[str, str, str]:
    """The period of an owner view, refusing dates that would silently match nothing."""
    mode, start, end = resolve_period(period, date_from, date_to)
    try:
        valid = all(date.fromisoformat(day).isoformat() == day for day in (start, end) if day)
    except ValueError:
        valid = False
    if not valid or (start and end and start > end):
        raise HTTPException(422, detail={"code": "invalid_date_range"})
    return mode, start, end


def lowercase_logins(records: list[dict]) -> list[dict]:
    """GitHub reports a login in varying case; the views group by the lowercase one."""
    return [{**record, "username": record.get("username", "").lower()} for record in records]


async def live_center(enterprise: str, cost_center_id: str) -> dict:
    api = api_manager.get_api_for_enterprise(enterprise)
    if api is None:
        raise HTTPException(503, "No GitHub API client available")
    try:
        return await api.get_cost_center(enterprise, cost_center_id)
    except Exception:
        raise HTTPException(502, "Unable to read current credit state from GitHub") from None


@router.get("/data/cost-center-owners")
async def list_owners(request: Request, enterprise: str):
    current_user(request, admin=True)
    return {"owners": {center_id: sorted(members) for center_id, members in load_owners().get(enterprise, {}).items()}}


@router.put("/data/cost-center-owner")
async def assign_owner(params: OwnerAssignment, request: Request):
    user = current_user(request, admin=True)
    center = get_center(params.enterprise, params.cost_center_id)
    login = params.login.strip().lower()
    if params.enabled and (center.get("state", "active") != "active" or not any(member.get("login", "").lower() == login for member in center.get("members", []))):
        raise HTTPException(400, "Owner must be a member of this active cost center")
    set_owner(params.enterprise, params.cost_center_id, login, params.enabled, user["login"])
    _append_audit_log({"timestamp": datetime.now(timezone.utc).isoformat(), "action": "set_cost_center_owner", "actor": user["login"], **params.model_dump()})
    return {"owners": owner_logins(params.enterprise, params.cost_center_id)}


@router.get("/me/owned-cost-centers")
async def my_owned_centers(request: Request):
    user = current_user(request)
    return {"cost_centers": centers_of(user)}


@router.get("/me/owned-cost-center")
async def owner_dashboard(request: Request, enterprise: str, cost_center_id: str, period: str = "all",
                          date_from: str = "", date_to: str = "", live: bool = True):
    user = require_owner(request, enterprise, cost_center_id)
    mode, start, end = owner_period(period, date_from, date_to)
    center = dict(get_center(enterprise, cost_center_id))
    credit_status = "cached"
    credit_error = None
    checked_at = None
    cap_verified = False
    if live:
        try:
            latest = await live_center(enterprise, cost_center_id)
            if latest.get("state", "active") != "active":
                raise HTTPException(403, "Cost center is no longer active")
            center.update({key: latest[key] for key in ("ai_credit_pool_enabled", "ai_credit_pool_state") if key in latest})
            cap_verified = isinstance(latest.get("ai_credit_pool_enabled"), bool)
            credit_status = "live"
            checked_at = datetime.now(timezone.utc).isoformat()
        except HTTPException as error:
            if error.status_code == 403:
                raise
            credit_status = "unavailable"
            credit_error = error.detail
    ai_records, ambiguous = scoped_records(load_all_csv_records(CSV_TYPE_AI), enterprise, center, start, end)
    usage_records, usage_ambiguous = scoped_records(load_all_csv_records(CSV_TYPE_USAGE), enterprise, center, start, end)
    budget_status = "live"
    limited = pool_limit_enabled()
    try:
        budgets = await read_budgets(enterprise, None if limited else SCOPE_USER)
    except HTTPException:
        budgets = cached_budgets(enterprise)
        budget_status = "unavailable"
    read_only_reason = (
        "view_only" if is_view_only(user)
        else "cap_unknown" if not cap_verified
        else "cap_off" if center.get("ai_credit_pool_enabled") is not True
        else "budgets_unavailable" if budget_status != "live"
        else None
    )
    orgs_by_login = seat_orgs() if limited else {}
    user_budgets = []
    seen = set()
    for member in center.get("members", []):
        login = member.get("login", "")
        if not login or login.lower() in seen:
            continue
        seen.add(login.lower())
        matches = individual_credit_budgets(budgets, login)
        user_budgets.append({
            "login": login,
            "budgets": [_normalize(budget, "enterprise", enterprise) for budget in matches],
            "can_edit": read_only_reason is None and len(matches) <= 1,
            "limit": member_budget_limit(
                LIMIT_ORG_AND_POOL, seat_org_budget(budgets, login, orgs_by_login), center,
            ) if limited and read_only_reason is None else None,
        })
    require_owner(request, enterprise, cost_center_id)
    return {
        "enterprise": enterprise,
        "cost_center": center,
        "period": {"mode": mode, "start": start, "end": end},
        "ai_usage": _build_ai_usage_section(lowercase_logins(ai_records)),
        "usage": _build_usage_section(lowercase_logins(usage_records)),
        "ambiguous_billing_scope": ambiguous or usage_ambiguous,
        "credit_status": credit_status,
        "credit_error": credit_error,
        "credit_checked_at": checked_at,
        "cap_verified": cap_verified,
        "budget_status": budget_status,
        "budget_read_only_reason": read_only_reason,
        "user_budgets": user_budgets,
    }


@router.get("/me/owned-cost-center/ai-credits.csv")
async def download_center_ai_credits(request: Request, enterprise: list[str] = Query(), cost_center_id: list[str] = Query(),
                                     period: str = "all", date_from: str = "", date_to: str = ""):
    """The AI credit rows behind the cost center owner view, in GitHub's report format.

    ``enterprise`` and ``cost_center_id`` may be repeated in pairs: the rows of all these
    centers are merged into one file, each row once.
    """
    if len(enterprise) != len(cost_center_id):
        raise HTTPException(422, detail={"code": "invalid_cost_centers"})
    selected = list(dict.fromkeys(zip(enterprise, cost_center_id)))
    for slug, center_id in selected:
        require_owner(request, slug, center_id)
    centers = [(slug, get_center(slug, center_id)) for slug, center_id in selected]
    _, start, end = owner_period(period, date_from, date_to)
    scopes = [(slug, center, has_ambiguous_name(center), start, end) for slug, center in centers]
    records = [
        record for record in load_all_csv_records(CSV_TYPE_AI)
        if any(in_center_scope(record, *scope) for scope in scopes)
    ]
    if not records:
        raise HTTPException(404, detail={"code": "no_usage_data"})
    source = centers[0][1]["name"] if len(centers) == 1 else f"{len(centers)}-cost-centers"
    return Response(
        export_csv(csv_columns(CSV_TYPE_AI), records), media_type="text/csv; charset=utf-8",
        headers=export_headers(["ai-credits", source], records),
    )


@router.put("/me/owned-cost-center/user-budget")
async def save_owner_user_budget(params: OwnerUserBudget, request: Request):
    login = params.login.strip().lower()
    await verify_budget_write(request, params.enterprise, params.cost_center_id, login)
    limited = pool_limit_enabled()
    budgets = await read_budgets(params.enterprise, None if limited else SCOPE_USER)
    matches = individual_credit_budgets(budgets, login)
    if len(matches) > 1 or (matches and not matches[0].get("id")):
        raise HTTPException(409, detail={"code": "budget_ambiguous"})
    user, center = await verify_budget_write(request, params.enterprise, params.cost_center_id, login)
    if limited:
        limit = member_budget_limit(LIMIT_ORG_AND_POOL, seat_org_budget(budgets, login, seat_orgs()), center)
        if params.amount > limit["amount"]:
            raise HTTPException(400, detail={"code": "exceeds_budget_limit", "limit": limit})
    api = api_manager.get_api_for_enterprise(params.enterprise)
    if api is None:
        raise HTTPException(503, detail={"code": "budgets_unavailable"})
    fields = {"budget_amount": params.amount, "prevent_further_usage": params.prevent_further_usage}
    try:
        if matches:
            result = await api.update_budget(
                entity_type="enterprise", entity_name=params.enterprise,
                budget_id=matches[0]["id"], budget_data=fields,
            )
        else:
            result = await api.create_budget(
                entity_type="enterprise", entity_name=params.enterprise,
                budget_data={
                    **fields, "budget_type": BUDGET_TYPE, "budget_product_sku": AI_CREDITS_SKU,
                    "budget_scope": SCOPE_USER, "budget_entity_name": login, "user": login,
                    "consumed_amount": 0, "budget_alerting": {"will_alert": False, "alert_recipients": []},
                },
            )
        if not isinstance(result, dict) or result.get("error"):
            raise ValueError("Budget write failed")
    except Exception:
        raise HTTPException(502, detail={"code": "budget_write_failed"}) from None
    action = "updated" if matches else "created"
    _append_audit_log({
        "timestamp": datetime.now(timezone.utc).isoformat(), "action": "owner_set_individual_budget",
        "actor": user["login"], **params.model_dump(), "login": login, "result": action,
        "budget_id": matches[0]["id"] if matches else (result.get("budget") or result).get("id"),
    })
    return {"ok": True, "status": action}


@router.put("/me/owned-cost-center/settings")
async def update_owner_settings(params: OwnerSettings, request: Request):
    current_user(request)
    raise HTTPException(403, detail={"code": "cap_admin_only"})