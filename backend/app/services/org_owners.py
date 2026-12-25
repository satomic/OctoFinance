"""Organization owners as OctoFinance owners.

Org owners (GitHub ``admin`` role) come from the synced ``org_owners`` dataset.
They only act as owners for an org after an administrator enables it in
``data/org_owner_settings.json``, which also holds the global ceiling for the
individual budgets that owners set (see ``LIMIT_MODES``):

    {"member_budget_limit": "org_budget",
     "orgs": {org_lower: {"enabled": bool, "updated_by": str, "updated_at": str,
                          "org_budget_editable": bool}}}

``org_budget_editable`` also lets the org's owners and its budget manager
accounts change the org budget itself, which is the ceiling of member budgets.

GitHub counts a user budget against everything the user consumes, included
credits and paid usage alike, while an org budget only covers paid usage after
the included credits run out. ``LIMIT_ORG_AND_POOL`` therefore adds the included
credits of the member's cost center to the org budget.
"""

import fcntl
import json
import os
import tempfile
from datetime import datetime, timezone

from ..config import DATA_DIR
from .budget_provisioner import AI_CREDITS_SKU
from .data_collector import data_collector

SETTINGS_FILE = DATA_DIR / "org_owner_settings.json"
SCOPE_ORGANIZATION = "organization"

LIMIT_NONE = "none"
LIMIT_ORG = "org_budget"
LIMIT_ORG_AND_POOL = "org_budget_and_pool"
LIMIT_MODES = (LIMIT_NONE, LIMIT_ORG, LIMIT_ORG_AND_POOL)

USD_PER_AI_CREDIT = 0.01

# A user listed directly in a cost center is billed there, before team or org matches.
_MEMBERSHIP_RANK = {"User": 0, "Team": 1, "Org": 2}


def load_settings() -> dict:
    settings = {}
    if SETTINGS_FILE.exists():
        with SETTINGS_FILE.open(encoding="utf-8") as stream:
            settings = json.load(stream)
    mode = settings.get("member_budget_limit")
    if mode not in LIMIT_MODES:
        # Files written before the three-way setting hold an on/off switch.
        mode = LIMIT_NONE if settings.get("limit_to_org_budget") is False else LIMIT_ORG
    return {
        "member_budget_limit": mode,
        "orgs": settings.get("orgs") or {},
    }


def _update_settings(change) -> dict:
    SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    with SETTINGS_FILE.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        settings = load_settings()
        change(settings)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=SETTINGS_FILE.parent, delete=False) as stream:
            temporary_path = stream.name
            json.dump(settings, stream, indent=2)
        try:
            os.replace(temporary_path, SETTINGS_FILE)
        finally:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)
        return settings


def set_org_enabled(org: str, enabled: bool, actor: str) -> dict:
    def change(settings: dict) -> None:
        settings["orgs"].setdefault(org.lower(), {}).update({
            "enabled": enabled,
            "updated_by": actor,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        })
    return _update_settings(change)


def set_org_budget_editable(org: str, editable: bool) -> dict:
    def change(settings: dict) -> None:
        settings["orgs"].setdefault(org.lower(), {})["org_budget_editable"] = editable
    return _update_settings(change)


def org_budget_editable(org: str) -> bool:
    return load_settings()["orgs"].get(org.lower(), {}).get("org_budget_editable") is True


def set_member_budget_limit(mode: str) -> dict:
    def change(settings: dict) -> None:
        settings["member_budget_limit"] = mode
    return _update_settings(change)


def org_enabled(org: str) -> bool:
    return load_settings()["orgs"].get(org.lower(), {}).get("enabled") is True


def org_snapshot(org: str) -> dict | None:
    """The synced owners/members of an org, looked up case-insensitively."""
    snapshot = data_collector.load_latest("org_owners", org)
    if snapshot:
        return snapshot
    for name, data in data_collector.load_all_latest("org_owners").items():
        if name.lower() == org.lower():
            return data
    return None


def org_budgets(budgets: list[dict], org: str) -> list[dict]:
    """The org-scope AI credit budgets that target ``org``."""
    matches = []
    for budget in budgets:
        skus = budget.get("budget_product_skus") or [budget.get("budget_product_sku")]
        if (budget.get("budget_scope") == SCOPE_ORGANIZATION
                and AI_CREDITS_SKU in skus
                and str(budget.get("budget_entity_name") or "").lower() == org.lower()):
            matches.append(budget)
    return matches


def org_budget_limit(budgets: list[dict]) -> float | None:
    """The tightest org budget amount, the ceiling for one member's budget."""
    amounts = []
    for budget in budgets:
        try:
            amounts.append(float(budget.get("budget_amount")))
        except (TypeError, ValueError):
            continue
    return min(amounts) if amounts else None


def billing_cost_center(centers: list[dict], login: str) -> dict | None:
    """The active cost center that ``login``'s usage is billed to."""
    matches = []
    for center in centers:
        if str(center.get("state") or "active").lower() != "active":
            continue
        for member in center.get("members") or []:
            if str(member.get("login") or "").lower() == login.lower():
                rank = _MEMBERSHIP_RANK.get(member.get("source_type"), len(_MEMBERSHIP_RANK))
                matches.append((rank, pool_amount(center), center))
                break
    return min(matches, key=lambda match: match[:2])[2] if matches else None


def pool_amount(center: dict | None) -> float:
    """Included credits of a cost center in USD; 0 unless its AI Credit Cap is on."""
    if not center or center.get("ai_credit_pool_enabled") is not True:
        return 0.0
    try:
        credits = float((center.get("ai_credit_pool_state") or {}).get("target_amount"))
    except (TypeError, ValueError):
        return 0.0
    return round(max(0.0, credits) * USD_PER_AI_CREDIT, 2)


def member_budget_limit(mode: str, org_amount: float | None, center: dict | None = None) -> dict | None:
    """The ceiling for one member's individual budget with its parts, None when unlimited.

    ``pool_amount`` is None when the mode does not count the credit pool at all.
    """
    if mode == LIMIT_NONE:
        return None
    pool = pool_amount(center) if mode == LIMIT_ORG_AND_POOL else None
    return {
        "amount": round((org_amount or 0.0) + (pool or 0.0), 2),
        "org_budget": org_amount,
        "pool_amount": pool,
        "cost_center": center.get("name") if center and pool else None,
    }


def seat_orgs() -> dict[str, set[str]]:
    """Lowercase login -> the orgs that grant the user a Copilot seat (and so bill it)."""
    result: dict[str, set[str]] = {}
    for scope, snapshot in data_collector.load_all_latest("seats").items():
        for seat in snapshot.get("seats") or []:
            login = str((seat.get("assignee") or {}).get("login") or "").lower()
            org = (seat.get("organization") or {}).get("login") if snapshot.get("_enterprise_slug") else scope
            if login and org:
                result.setdefault(login, set()).add(org.lower())
    return result


def seat_org_budget(budgets: list[dict], login: str, orgs_by_login: dict[str, set[str]]) -> float | None:
    """The tightest budget among the orgs that bill ``login``'s seat."""
    return org_budget_limit([
        budget for org in orgs_by_login.get(login.lower(), ()) for budget in org_budgets(budgets, org)
    ])


def is_cached_admin(snapshot: dict | None, login: str) -> bool:
    return any(admin.get("login", "").lower() == login.lower() for admin in (snapshot or {}).get("admins", []))


def owned_orgs(login: str) -> list[dict]:
    """Enabled orgs (inside an enterprise) where ``login`` is a synced org owner."""
    enabled = {org for org, entry in load_settings()["orgs"].items() if entry.get("enabled") is True}
    result = []
    for name, snapshot in data_collector.load_all_latest("org_owners").items():
        org = snapshot.get("org") or name
        if org.lower() not in enabled or not snapshot.get("enterprise"):
            continue
        if is_cached_admin(snapshot, login):
            result.append({"org": org, "enterprise": snapshot["enterprise"]})
    return sorted(result, key=lambda entry: entry["org"].lower())
