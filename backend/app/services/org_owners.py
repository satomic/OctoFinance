"""Organization owners as OctoFinance owners.

Org owners (GitHub ``admin`` role) come from the synced ``org_owners`` dataset.
They only act as owners for an org after an administrator enables it in
``data/org_owner_settings.json``, which also holds the global rule that keeps
an individual budget at or below the org's own budget:

    {"limit_to_org_budget": true,
     "orgs": {org_lower: {"enabled": bool, "updated_by": str, "updated_at": str}}}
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


def load_settings() -> dict:
    settings = {}
    if SETTINGS_FILE.exists():
        with SETTINGS_FILE.open(encoding="utf-8") as stream:
            settings = json.load(stream)
    return {
        "limit_to_org_budget": settings.get("limit_to_org_budget", True) is not False,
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
        settings["orgs"][org.lower()] = {
            "enabled": enabled,
            "updated_by": actor,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
    return _update_settings(change)


def set_limit_to_org_budget(enabled: bool) -> dict:
    def change(settings: dict) -> None:
        settings["limit_to_org_budget"] = enabled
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
