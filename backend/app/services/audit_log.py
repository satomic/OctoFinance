"""Audit log: who changed what, kept in ``data/audit_log.json`` (a JSON list).

Every entry has ``timestamp``, ``action`` and ``actor``; the remaining fields
describe the change. Values under secret-looking keys are never stored. Only
administrators can read the log (``GET /api/data/audit-log``).
"""

from __future__ import annotations

import fcntl
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .data_collector import data_collector

SESSION_COOKIE = "octofinance_session"
SECRET_MARKERS = ("token", "password", "secret", "authorization", "cookie")
REDACTED = "***"


def _audit_file() -> Path:
    return data_collector.data_dir / "audit_log.json"


def _is_secret_key(key: str) -> bool:
    lowered = key.lower()
    return any(marker in lowered for marker in SECRET_MARKERS)


def redact(value: Any) -> Any:
    """Copy of ``value`` with text under secret-looking keys masked (flags such as ``token_replaced`` stay)."""
    if isinstance(value, dict):
        return {key: REDACTED if _is_secret_key(str(key)) and isinstance(item, str) and item else redact(item)
                for key, item in value.items()}
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def actor_of(request) -> str:
    """Login of the signed-in user behind a request (``anonymous`` when none)."""
    from .auth_store import auth_store
    session = auth_store.get_session(request.cookies.get(SESSION_COOKIE)) if request is not None else None
    return (session or {}).get("login") or "anonymous"


def load_entries() -> list[dict]:
    path = _audit_file()
    if not path.exists():
        return []
    try:
        entries = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return entries if isinstance(entries, list) else []


def append_entry(entry: dict) -> None:
    """Append one entry atomically (lock + temp file + replace)."""
    path = _audit_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    entry = redact(entry)
    entry.setdefault("timestamp", datetime.now(timezone.utc).isoformat())
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        entries = load_entries()
        entries.append(entry)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as stream:
            temporary_path = stream.name
            json.dump(entries, stream, indent=2, default=str)
        try:
            os.replace(temporary_path, path)
        finally:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)


def record(action: str, actor: str, **details: Any) -> None:
    """Record an action. Never raises: a broken audit file must not block the change."""
    try:
        append_entry({"timestamp": datetime.now(timezone.utc).isoformat(), "action": action, "actor": actor or "anonymous", **details})
    except Exception:  # noqa: BLE001
        import logging
        logging.getLogger(__name__).exception("Could not write audit log entry %s", action)


def _with_cost_center_name(entry: dict) -> dict:
    """Fill in the cost center name for display when only its ID was recorded."""
    if entry.get("cost_center_name") or not entry.get("cost_center_id") or not entry.get("enterprise"):
        return entry
    snapshot = data_collector.load_latest("cost_centers", str(entry["enterprise"])) or {}
    center = next((c for c in snapshot.get("cost_centers", []) if str(c.get("id")) == str(entry["cost_center_id"])), None)
    return {**entry, "cost_center_name": center["name"]} if center and center.get("name") else entry


def query(action: str = "", actor: str = "", search: str = "", since: str = "", until: str = "",
          limit: int = 100, offset: int = 0) -> dict:
    """Newest-first page of entries matching the filters, plus filter choices."""
    entries = load_entries()
    actions = sorted({str(entry.get("action", "")) for entry in entries if entry.get("action")})
    actors = sorted({str(entry.get("actor", "")) for entry in entries if entry.get("actor")}, key=str.lower)
    needle = search.strip().lower()
    wanted = {name for name in action.split(",") if name}
    matched = []
    for entry in reversed(entries):
        timestamp = str(entry.get("timestamp", ""))
        if wanted and entry.get("action") not in wanted:
            continue
        if actor and str(entry.get("actor", "")).lower() != actor.lower():
            continue
        if since and timestamp[:10] < since:
            continue
        if until and timestamp[:10] > until:
            continue
        if needle and needle not in json.dumps(entry, ensure_ascii=False, default=str).lower():
            continue
        matched.append(entry)
    return {
        "entries": [_with_cost_center_name(entry) for entry in matched[offset:offset + limit]],
        "total": len(matched),
        "actions": actions,
        "actors": actors,
    }


# AI chat tools that change GitHub or OctoFinance state. batch_remove_seats is
# left out because it writes its own, more detailed entry.
AI_WRITE_TOOLS = frozenset({
    "remove_user_seat", "add_team_member", "record_recommendation",
    "create_cost_center", "update_cost_center", "delete_cost_center",
    "add_cost_center_resources", "remove_cost_center_resources",
    "create_user_budget", "create_cost_center_budget", "update_budget", "delete_budget",
    "batch_create_user_budgets",
    "create_enterprise_team", "update_enterprise_team", "delete_enterprise_team",
    "add_enterprise_team_organizations", "remove_enterprise_team_organizations",
    "add_enterprise_team_members", "remove_enterprise_team_members",
    "sync_data",
})
RESULT_PREVIEW_CHARS = 500


def _parse_json(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return value
    return value


def record_ai_tool(actor: str, session_id: str, tool: str, arguments: Any, result: Any) -> None:
    """Record a write performed by an AI chat tool for the user driving the chat."""
    if tool not in AI_WRITE_TOOLS:
        return
    parsed = _parse_json(result)
    failed = isinstance(parsed, dict) and bool(parsed.get("error"))
    text = result if isinstance(result, str) else json.dumps(result, default=str)
    record(
        "ai_tool_write", actor, tool=tool, session_id=session_id,
        arguments=_parse_json(arguments), success=not failed,
        result=(text or "")[:RESULT_PREVIEW_CHARS],
    )
