"""Organization owners: admin enablement and owner-scoped org views and budgets."""

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from ..services.api_manager import api_manager
from ..services.budget_managers import AUTH_TYPE, assigned_orgs
from ..services.budget_provisioner import AI_CREDITS_SKU, BUDGET_TYPE, SCOPE_USER, _normalize, cached_budgets
from ..services.csv_store import (
    CSV_TYPE_AI,
    CSV_TYPE_USAGE,
    csv_columns,
    export_csv,
    export_headers,
    load_all_csv_records,
)
from ..services.data_collector import data_collector
from ..services.org_owners import (
    LIMIT_ORG_AND_POOL,
    billing_cost_center,
    load_settings,
    member_budget_limit,
    org_budget_editable,
    org_budget_limit,
    org_budgets,
    org_snapshot,
    owned_orgs,
    set_member_budget_limit,
    set_org_budget_editable,
    set_org_enabled,
)
from ..services.report_generator import _build_ai_usage_section, _build_usage_section
from .budget_requests import (
    STATUS_PENDING,
    ReviewRefused,
    member_budget_requests,
    record_review,
    review_claim,
)
from .cost_center_owner import (
    current_user,
    individual_credit_budgets,
    is_view_only,
    live_center,
    lowercase_logins,
    owner_period,
    require_edit_access,
)
from .data import _append_audit_log, _cached_budget

router = APIRouter(tags=["org-owner"])


class OrgOwnerSetting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    org: str = Field(min_length=1)
    enabled: bool


class OrgBudgetUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    org: str = Field(min_length=1)
    amount: float = Field(ge=0, multiple_of=0.01, allow_inf_nan=False)


class OrgBudgetLimitSetting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["none", "org_budget", "org_budget_and_pool"]


class OrgOwnerUserBudget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    org: str = Field(min_length=1)
    login: str = Field(min_length=1)
    amount: float = Field(gt=0, multiple_of=0.01, allow_inf_nan=False)
    prevent_further_usage: bool = True


class OrgBudgetRequestReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    org: str = Field(min_length=1)
    request_id: str = Field(min_length=1)
    decision: Literal["approve", "reject"]
    amount: float | None = Field(default=None, gt=0, multiple_of=0.01, allow_inf_nan=False)
    prevent_further_usage: bool = True
    comment: str = Field(default="", max_length=1000)


def _code(status: int, code: str, **extra) -> HTTPException:
    return HTTPException(status, detail={"code": code, **extra})


async def _live_budgets(enterprise: str) -> list[dict]:
    """Every budget of the enterprise, read live (org and individual scopes alike)."""
    api = api_manager.get_api_for_enterprise(enterprise)
    if api is None:
        raise _code(503, "budgets_unavailable")
    try:
        return await api.get_all_budgets_paginated("enterprise", enterprise, strict=True)
    except Exception:
        raise _code(502, "budgets_unavailable") from None


def _cached_centers(enterprise: str) -> list[dict]:
    return (data_collector.load_latest("cost_centers", enterprise) or {}).get("cost_centers") or []


async def _centers_with_live_pools(enterprise: str) -> list[dict]:
    """Synced cost centers (they carry the members) with their current credit pools."""
    centers = _cached_centers(enterprise)
    api = api_manager.get_api_for_enterprise(enterprise)
    if not centers or api is None:
        return centers
    try:
        latest = {str(center.get("id")): center for center in await api.get_enterprise_cost_centers(enterprise)}
    except Exception:
        return centers
    keys = ("state", "ai_credit_pool_enabled", "ai_credit_pool_state")
    return [
        {**center, **{key: latest[str(center.get("id"))].get(key) for key in keys}}
        if str(center.get("id")) in latest else center
        for center in centers
    ]


def _org_entry(org: str, snapshot: dict | None, settings: dict) -> dict:
    enterprise = (snapshot or {}).get("enterprise")
    budgets = org_budgets(cached_budgets(enterprise), org) if enterprise else []
    entry = settings["orgs"].get(org.lower(), {})
    return {
        "org": org,
        "enterprise": enterprise,
        "synced": snapshot is not None,
        "synced_at": (snapshot or {}).get("synced_at"),
        "owners": (snapshot or {}).get("admins", []),
        "member_count": len((snapshot or {}).get("members", [])),
        "enabled": entry.get("enabled") is True,
        "org_budget_editable": entry.get("org_budget_editable") is True,
        "updated_by": entry.get("updated_by"),
        "updated_at": entry.get("updated_at"),
        "org_budgets": [_normalize(budget, "enterprise", enterprise) for budget in budgets],
    }


def orgs_of(user: dict) -> list[dict]:
    """Orgs a GitHub org owner was allowed to manage, or a budget manager account was assigned."""
    return assigned_orgs(user["login"]) if user.get("auth_type") == AUTH_TYPE else owned_orgs(user["login"])


def require_org_owner(request: Request, org: str) -> tuple[dict, dict]:
    user = current_user(request)
    entry = next((item for item in orgs_of(user) if item["org"].lower() == org.lower()), None)
    if entry is None:
        raise HTTPException(403, "You are not an enabled owner of this organization")
    return user, entry


async def verify_org_editor(request: Request, org: str) -> tuple[dict, dict]:
    """The org owner role, checked live on GitHub.

    A budget manager account has no GitHub role; its assignment and access level count instead.
    """
    user, entry = require_org_owner(request, org)
    require_edit_access(user)
    if user.get("auth_type") != AUTH_TYPE:
        own = await _live_membership(entry["org"], user["login"])
        if not own or own.get("role") != "admin" or own.get("state") != "active":
            raise _code(403, "org_owner_only")
    return user, entry


async def _live_membership(org: str, login: str) -> dict | None:
    api = api_manager.get_api_for_org(org)
    if api is None:
        raise _code(503, "membership_unverified")
    try:
        return await api.get_org_membership(org, login)
    except Exception:
        raise _code(503, "membership_unverified") from None


async def verify_org_budget_write(request: Request, org: str, login: str) -> tuple[dict, dict]:
    """The editor's role and the target's membership, both checked live on GitHub."""
    user, entry = await verify_org_editor(request, org)
    await verify_org_member(entry["org"], login)
    return user, entry


async def verify_org_member(org: str, login: str) -> None:
    target = await _live_membership(org, login)
    if not target or target.get("state") != "active":
        raise _code(403, "org_member_only")


async def checked_member_budget(entry: dict, login: str, amount: float) -> dict | None:
    """The member's current individual budget (None without one), once ``amount`` is within the limit."""
    org, enterprise = entry["org"], entry["enterprise"]
    budgets = await _live_budgets(enterprise)
    matched_org_budgets = org_budgets(budgets, org)
    if not matched_org_budgets:
        raise _code(403, "org_budget_missing")
    limit_mode = load_settings()["member_budget_limit"]
    center = None
    if limit_mode == LIMIT_ORG_AND_POOL:
        center = billing_cost_center(_cached_centers(enterprise), login)
        if center:
            try:
                center = {"name": center.get("name"), **await live_center(enterprise, str(center.get("id")))}
            except HTTPException:
                raise _code(503, "pool_unverified") from None
            if center.get("state", "active") != "active":
                center = None
    limit = member_budget_limit(limit_mode, org_budget_limit(matched_org_budgets), center)
    if limit and amount > limit["amount"]:
        raise _code(400, "exceeds_budget_limit", limit=limit)
    return member_budget(budgets, login)


def member_budget(budgets: list[dict], login: str) -> dict | None:
    matches = individual_credit_budgets(budgets, login)
    if len(matches) > 1 or (matches and not matches[0].get("id")):
        raise _code(409, "budget_ambiguous")
    return matches[0] if matches else None


async def write_member_budget(enterprise: str, login: str, amount: float, current: dict | None,
                              prevent_further_usage: bool | None = None) -> tuple[str, str | None]:
    """Update ``current`` or create the budget on GitHub. Returns what happened and the budget ID.

    Without ``prevent_further_usage`` an existing budget keeps its hard limit setting.
    """
    api = api_manager.get_api_for_enterprise(enterprise)
    if api is None:
        raise _code(503, "budgets_unavailable")
    fields: dict = {"budget_amount": amount}
    if prevent_further_usage is not None or not current:
        fields["prevent_further_usage"] = prevent_further_usage is not False
    try:
        if current:
            result = await api.update_budget(
                entity_type="enterprise", entity_name=enterprise,
                budget_id=current["id"], budget_data=fields,
            )
        else:
            result = await api.create_budget(
                entity_type="enterprise", entity_name=enterprise,
                budget_data={
                    **fields, "budget_type": BUDGET_TYPE, "budget_product_sku": AI_CREDITS_SKU,
                    "budget_scope": SCOPE_USER, "budget_entity_name": login, "user": login,
                    "consumed_amount": 0, "budget_alerting": {"will_alert": False, "alert_recipients": []},
                },
            )
        if not isinstance(result, dict) or result.get("error"):
            raise ValueError("Budget write failed")
    except Exception:
        raise _code(502, "budget_write_failed") from None
    if current:
        return "updated", current["id"]
    return "created", (result.get("budget") or result).get("id")


async def editable_org_budget(entry: dict) -> dict:
    """The org's single AI credits budget, when an administrator allows changing it."""
    matches = org_budgets(await _live_budgets(entry["enterprise"]), entry["org"])
    if not matches:
        raise _code(403, "org_budget_missing")
    if len(matches) > 1 or not matches[0].get("id"):
        raise _code(409, "org_budget_ambiguous")
    if not org_budget_editable(entry["org"]):
        raise _code(403, "org_budget_admin_only")
    return matches[0]


def in_org_scope(record: dict, enterprise: str, org: str, start: str, end: str,
                 members: set[str] | None = None) -> bool:
    """Whether a record is billed to ``org``, or, given ``members``, belongs to one of those users."""
    if members is not None:
        if str(record.get("username") or "").lower() not in members:
            return False
    elif str(record.get("organization") or "").lower() != org.lower():
        return False
    record_enterprise = record.get("enterprise") or record.get("enterprise_slug")
    if record_enterprise and record_enterprise.lower() != enterprise.lower():
        return False
    day = record.get("date", "")
    return not ((start and day < start) or (end and day > end))


def scoped_org_records(records: list[dict], enterprise: str, org: str, start: str, end: str,
                       members: set[str] | None = None) -> list[dict]:
    return [record for record in records if in_org_scope(record, enterprise, org, start, end, members)]


def _member_logins(snapshot: dict) -> set[str]:
    return {member.get("login", "").lower() for member in snapshot.get("members", []) if member.get("login")}


# ---------------------------------------------------------------------------
# Administrator endpoints
# ---------------------------------------------------------------------------

@router.get("/data/org-owners")
async def list_org_owners(request: Request):
    current_user(request, admin=True)
    settings = load_settings()
    snapshots = {
        (snapshot.get("org") or name).lower(): (snapshot.get("org") or name, snapshot)
        for name, snapshot in data_collector.load_all_latest("org_owners").items()
    }
    for org in api_manager.get_all_orgs():
        snapshots.setdefault(org["login"].lower(), (org["login"], None))
    orgs = [_org_entry(org, snapshot, settings) for org, snapshot in snapshots.values()]
    return {
        "member_budget_limit": settings["member_budget_limit"],
        "orgs": sorted(orgs, key=lambda entry: entry["org"].lower()),
    }


async def _checked_snapshot(params: OrgOwnerSetting) -> tuple[str, dict]:
    """The synced org; turning a permission on needs an org budget that exists on GitHub now."""
    snapshot = org_snapshot(params.org)
    if snapshot is None:
        raise _code(404, "org_not_synced")
    org = snapshot.get("org") or params.org
    if params.enabled:
        enterprise = snapshot.get("enterprise")
        if not enterprise:
            raise _code(400, "org_no_enterprise")
        try:
            budgets = await _live_budgets(enterprise)
        except HTTPException:
            raise _code(503, "org_budget_unknown") from None
        if not org_budgets(budgets, org):
            raise _code(400, "org_budget_missing")
    return org, snapshot


@router.put("/data/org-owner-setting")
async def update_org_owner_setting(params: OrgOwnerSetting, request: Request):
    user = current_user(request, admin=True)
    org, snapshot = await _checked_snapshot(params)
    settings = set_org_enabled(org, params.enabled, user["login"])
    _append_audit_log({
        "timestamp": datetime.now(timezone.utc).isoformat(), "action": "set_org_owner_budget_access",
        "actor": user["login"], "org": org, "enabled": params.enabled,
    })
    return _org_entry(org, snapshot, settings)


@router.put("/data/org-owner-org-budget")
async def update_org_budget_access(params: OrgOwnerSetting, request: Request):
    """Whether the org's owners and budget manager accounts may change the org budget itself."""
    user = current_user(request, admin=True)
    org, snapshot = await _checked_snapshot(params)
    settings = set_org_budget_editable(org, params.enabled)
    _append_audit_log({
        "timestamp": datetime.now(timezone.utc).isoformat(), "action": "set_org_budget_edit_access",
        "actor": user["login"], "org": org, "enabled": params.enabled,
    })
    return _org_entry(org, snapshot, settings)


@router.put("/data/org-owner-budget-limit")
async def update_org_budget_limit(params: OrgBudgetLimitSetting, request: Request):
    user = current_user(request, admin=True)
    settings = set_member_budget_limit(params.mode)
    _append_audit_log({
        "timestamp": datetime.now(timezone.utc).isoformat(), "action": "set_org_owner_budget_limit",
        "actor": user["login"], "budget_limit": params.mode,
    })
    return {"member_budget_limit": settings["member_budget_limit"]}


# ---------------------------------------------------------------------------
# Org owner endpoints
# ---------------------------------------------------------------------------

@router.get("/me/owned-orgs")
async def my_owned_orgs(request: Request):
    """The orgs with their pending budget requests; the total counts a member of several orgs once."""
    user = current_user(request)
    orgs = []
    pending = set()
    for entry in orgs_of(user):
        ids = set() if is_view_only(user) else {
            item["id"] for item in _org_requests(entry["org"]) if item.get("status") == STATUS_PENDING
        }
        pending |= ids
        orgs.append({**entry, "pending_requests": len(ids)})
    return {"orgs": orgs, "pending_requests": len(pending)}


def _org_requests(org: str) -> list[dict]:
    """Budget requests of the org's synced members."""
    return member_budget_requests(_member_logins(org_snapshot(org) or {}))


@router.get("/me/owned-org/budget-requests")
async def org_budget_requests(request: Request, org: str):
    user, entry = require_org_owner(request, org)
    return {"requests": _org_requests(entry["org"]), "can_review": not is_view_only(user)}


@router.post("/me/owned-org/budget-request-review")
async def review_org_budget_request(params: OrgBudgetRequestReview, request: Request):
    """Approve or reject a member's budget request, under the same checks as setting the budget directly.

    A budget that cannot be written leaves the request pending.
    """
    user, entry = await verify_org_editor(request, params.org)
    org = entry["org"]
    if not any(item["id"] == params.request_id for item in _org_requests(org)):
        raise _code(404, "request_not_found")
    approved = params.decision == "approve"
    amount = github_result = None
    try:
        with review_claim(params.request_id) as target:
            if approved:
                login = target["user_login"].lower()
                amount = params.amount or float(target.get("requested_amount") or 0)
                await verify_org_member(org, login)
                current = await checked_member_budget(entry, login, amount)
                require_org_owner(request, org)
                status, budget_id = await write_member_budget(
                    entry["enterprise"], login, amount, current, params.prevent_further_usage)
                github_result = {
                    "status": status, "entity_type": "enterprise", "entity_name": entry["enterprise"],
                    "budget_id": budget_id, "amount": amount, "scope": SCOPE_USER,
                    "synced_at": datetime.now(timezone.utc).isoformat(),
                }
            reviewed = record_review(params.request_id, user["login"], approved, params.comment.strip(),
                                     amount=amount, github_result=github_result, org=org)
    except ReviewRefused as refused:
        raise _code(404 if refused.code == "request_not_found" else 409, refused.code) from None
    return {"ok": True, "request": reviewed}


@router.get("/me/owned-org")
async def org_owner_dashboard(request: Request, org: str, period: str = "all", scope: str = "billed",
                              date_from: str = "", date_to: str = ""):
    user, entry = require_org_owner(request, org)
    mode, start, end = owner_period(period, date_from, date_to)
    org, enterprise = entry["org"], entry["enterprise"]
    snapshot = org_snapshot(org) or {}
    settings = load_settings()
    usage_scope = "members" if scope == "members" else "billed"
    member_logins = _member_logins(snapshot) if usage_scope == "members" else None
    budget_status = "live"
    checked_at = None
    try:
        budgets = await _live_budgets(enterprise)
        checked_at = datetime.now(timezone.utc).isoformat()
    except HTTPException:
        budgets = cached_budgets(enterprise)
        budget_status = "unavailable"
    matched_org_budgets = org_budgets(budgets, org)
    limit_mode = settings["member_budget_limit"]
    org_amount = org_budget_limit(matched_org_budgets)
    centers = await _centers_with_live_pools(enterprise) if limit_mode == LIMIT_ORG_AND_POOL else []
    read_only_reason = (
        "view_only" if is_view_only(user)
        else "budgets_unavailable" if budget_status != "live"
        else "org_budget_missing" if not matched_org_budgets
        else None
    )
    user_budgets = []
    seen = set()
    for member in snapshot.get("members", []):
        login = member.get("login", "")
        if not login or login.lower() in seen:
            continue
        seen.add(login.lower())
        matches = individual_credit_budgets(budgets, login)
        user_budgets.append({
            "login": login,
            "budgets": [_normalize(budget, "enterprise", enterprise) for budget in matches],
            "can_edit": read_only_reason is None and len(matches) <= 1,
            "limit": member_budget_limit(limit_mode, org_amount, billing_cost_center(centers, login)) if matched_org_budgets else None,
        })
    require_org_owner(request, org)
    return {
        "org": org,
        "enterprise": enterprise,
        "owners": snapshot.get("admins", []),
        "members": snapshot.get("members", []),
        "member_count": len(snapshot.get("members", [])),
        "synced_at": snapshot.get("synced_at"),
        "period": {"mode": mode, "start": start, "end": end},
        "usage_scope": usage_scope,
        "ai_usage": _build_ai_usage_section(lowercase_logins(scoped_org_records(load_all_csv_records(CSV_TYPE_AI), enterprise, org, start, end, member_logins))),
        "usage": _build_usage_section(lowercase_logins(scoped_org_records(load_all_csv_records(CSV_TYPE_USAGE), enterprise, org, start, end, member_logins))),
        "org_budgets": [_normalize(budget, "enterprise", enterprise) for budget in matched_org_budgets],
        "can_edit_org_budget": (
            org_budget_editable(org) and budget_status == "live" and len(matched_org_budgets) == 1 and not is_view_only(user)
        ),
        "member_budget_limit": limit_mode,
        "budget_status": budget_status,
        "budget_checked_at": checked_at,
        "budget_read_only_reason": read_only_reason,
        "user_budgets": user_budgets,
    }


@router.put("/me/owned-org/org-budget")
async def save_org_budget(params: OrgBudgetUpdate, request: Request):
    """Change the amount of the org's existing AI credits budget, when an administrator allows it."""
    user, entry = await verify_org_editor(request, params.org)
    org, enterprise = entry["org"], entry["enterprise"]
    current = await editable_org_budget(entry)
    require_org_owner(request, org)
    api = api_manager.get_api_for_enterprise(enterprise)
    if api is None:
        raise _code(503, "budgets_unavailable")
    budget_id = str(current["id"])
    try:
        result = await api.update_budget("enterprise", enterprise, budget_id, {"budget_amount": params.amount})
        if not isinstance(result, dict) or result.get("error"):
            raise ValueError("Budget write failed")
    except Exception:
        raise _code(502, "budget_write_failed") from None
    snapshot, cached = _cached_budget(enterprise, budget_id)
    if snapshot is not None and cached is not None:
        cached["budget_amount"] = params.amount
        data_collector._save_json("budgets", enterprise, snapshot)
    _append_audit_log({
        "timestamp": datetime.now(timezone.utc).isoformat(), "action": "owner_set_org_budget",
        "actor": user["login"], "org": org, "enterprise": enterprise, "amount": params.amount,
        "previous_amount": current.get("budget_amount"), "budget_id": budget_id,
    })
    return {"ok": True}


@router.get("/me/owned-org/ai-credits.csv")
async def download_org_ai_credits(request: Request, org: list[str] = Query(), period: str = "all", scope: str = "billed",
                                  date_from: str = "", date_to: str = ""):
    """The AI credit rows behind the org owner view, in GitHub's report format.

    ``org`` may be repeated: the rows of all these orgs are merged into one file, each row once.
    """
    entries = {entry["org"].lower(): entry for _, entry in (require_org_owner(request, name) for name in org)}
    _, start, end = owner_period(period, date_from, date_to)
    by_members = scope == "members"
    scopes = [
        (entry["enterprise"], entry["org"], start, end,
         _member_logins(org_snapshot(entry["org"]) or {}) if by_members else None)
        for entry in entries.values()
    ]
    # Usage billed to other orgs may name repositories this owner cannot see.
    records = [
        record if str(record.get("organization") or "").lower() in entries else {**record, "repository": ""}
        for record in load_all_csv_records(CSV_TYPE_AI)
        if any(in_org_scope(record, *org_scope) for org_scope in scopes)
    ]
    if not records:
        raise _code(404, "no_usage_data")
    source = next(iter(entries.values()))["org"] if len(entries) == 1 else f"{len(entries)}-organizations"
    name = ["ai-credits", source, *(["all-member-usage"] if by_members else [])]
    return Response(export_csv(csv_columns(CSV_TYPE_AI), records), media_type="text/csv; charset=utf-8", headers=export_headers(name, records))


@router.put("/me/owned-org/user-budget")
async def save_org_owner_user_budget(params: OrgOwnerUserBudget, request: Request):
    login = params.login.strip().lower()
    user, entry = await verify_org_budget_write(request, params.org, login)
    org, enterprise = entry["org"], entry["enterprise"]
    current = await checked_member_budget(entry, login, params.amount)
    require_org_owner(request, org)
    action, budget_id = await write_member_budget(enterprise, login, params.amount, current, params.prevent_further_usage)
    _append_audit_log({
        "timestamp": datetime.now(timezone.utc).isoformat(), "action": "org_owner_set_individual_budget",
        "actor": user["login"], "org": org, "enterprise": enterprise, "login": login,
        "amount": params.amount, "prevent_further_usage": params.prevent_further_usage, "result": action,
        "budget_id": budget_id,
    })
    return {"ok": True, "status": action}
