"""Budget manager accounts: people without a GitHub account who manage budgets.

An administrator creates them in OctoFinance and assigns organizations and cost
centers. They sign in with a password and see only the owner views of what is
assigned; GitHub is called with the configured PATs, never as the person.

Stored in ``data/budget_managers.json``, keyed by lowercase username:

    {"username", "display_name", "password_hash", "salt", "enabled",
     "access": "edit" | "view", "orgs": [org], "cost_centers": [{"enterprise", "id"}],
     "must_change_password", "sessions_valid_after", "created_by", "created_at"}

The session login is ``local:<username>``. GitHub logins cannot contain a colon,
so an account can never be taken for the GitHub user of the same name.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import secrets
import tempfile
import threading
import time
from datetime import datetime, timezone

from ..config import DATA_DIR
from .auth_store import AuthStore, auth_store
from .data_collector import data_collector

ACCOUNTS_FILE = DATA_DIR / "budget_managers.json"
AUTH_TYPE = "account"
LOGIN_PREFIX = "local:"
ACCESS_EDIT = "edit"
ACCESS_VIEW = "view"

USERNAME_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._@+-]{2,63}")
MIN_PASSWORD_LENGTH = 10
# Without characters that are easily confused when read aloud or retyped.
_PASSWORD_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"

MAX_FAILED_ATTEMPTS = 5
LOCK_SECONDS = 300


class AccountError(ValueError):
    """A rejected change; the message is the code the UI translates."""


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def load_accounts() -> dict[str, dict]:
    if not ACCOUNTS_FILE.exists():
        return {}
    with ACCOUNTS_FILE.open(encoding="utf-8") as stream:
        return json.load(stream)


def _update_accounts(change):
    ACCOUNTS_FILE.parent.mkdir(parents=True, exist_ok=True)
    with ACCOUNTS_FILE.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        accounts = load_accounts()
        result = change(accounts)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=ACCOUNTS_FILE.parent, delete=False) as stream:
            temporary_path = stream.name
            json.dump(accounts, stream, indent=2, ensure_ascii=False)
        try:
            os.replace(temporary_path, ACCOUNTS_FILE)
        finally:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)
        return result


def session_login(username: str) -> str:
    return LOGIN_PREFIX + username


def get_account(login: str) -> dict | None:
    """The account behind a session login, None when it is not one."""
    if not login.startswith(LOGIN_PREFIX):
        return None
    return load_accounts().get(login[len(LOGIN_PREFIX):].lower())


def public_account(account: dict) -> dict:
    hidden = {"password_hash", "salt", "sessions_valid_after"}
    return {key: value for key, value in account.items() if key not in hidden}


# ---------------------------------------------------------------------------
# Assignable scopes
# ---------------------------------------------------------------------------

def assignable_orgs() -> list[dict]:
    """Synced organizations inside an enterprise; individual budgets exist only there."""
    result = [
        {"org": snapshot.get("org") or name, "enterprise": snapshot["enterprise"]}
        for name, snapshot in data_collector.load_all_latest("org_owners").items() if snapshot.get("enterprise")
    ]
    return sorted(result, key=lambda entry: entry["org"].lower())


def assignable_cost_centers() -> list[dict]:
    result = [
        {"enterprise": enterprise, "id": str(center["id"]), "name": center.get("name", "")}
        for enterprise, snapshot in data_collector.load_all_latest("cost_centers").items()
        for center in snapshot.get("cost_centers", []) if center.get("id") and center.get("state", "active") == "active"
    ]
    return sorted(result, key=lambda center: (center["enterprise"], center["name"].lower()))


def assigned_orgs(login: str) -> list[dict]:
    assigned = {org.lower() for org in (get_account(login) or {}).get("orgs", [])}
    return [entry for entry in assignable_orgs() if entry["org"].lower() in assigned]


def assigned_cost_centers(login: str) -> list[dict]:
    assigned = {(center["enterprise"], center["id"]) for center in (get_account(login) or {}).get("cost_centers", [])}
    return [center for center in assignable_cost_centers() if (center["enterprise"], center["id"]) in assigned]


def _checked_scopes(orgs: list[str], centers: list[dict], account: dict) -> tuple[list[str], list[dict]]:
    """Assignments may name what exists now, or what the account already had."""
    known_orgs = {entry["org"].lower(): entry["org"] for entry in assignable_orgs()}
    known_orgs.update({org.lower(): org for org in account.get("orgs", [])})
    known_centers = {(center["enterprise"], center["id"]) for center in [*assignable_cost_centers(), *account.get("cost_centers", [])]}
    wanted_orgs = {org.lower() for org in orgs}
    wanted_centers = {(center["enterprise"], center["id"]) for center in centers}
    if not wanted_orgs <= known_orgs.keys() or not wanted_centers <= known_centers:
        raise AccountError("unknown_scope")
    return (
        sorted(known_orgs[org] for org in wanted_orgs),
        [{"enterprise": enterprise, "id": center_id} for enterprise, center_id in sorted(wanted_centers)],
    )


# ---------------------------------------------------------------------------
# Administration
# ---------------------------------------------------------------------------

def _generate_password() -> str:
    return "".join(secrets.choice(_PASSWORD_ALPHABET) for _ in range(16))


def _set_password(account: dict, password: str, must_change: bool) -> None:
    salt = os.urandom(32)
    account.update({
        "password_hash": AuthStore.hash_password(password, salt),
        "salt": salt.hex(),
        "must_change_password": must_change,
        "sessions_valid_after": time.time(),
    })


def create_account(username: str, display_name: str, access: str, orgs: list[str], cost_centers: list[dict],
                   actor: str) -> tuple[dict, str]:
    username = username.strip()
    if not USERNAME_PATTERN.fullmatch(username):
        raise AccountError("invalid_username")
    if username.lower() == str((auth_store.load_credentials() or {}).get("username", "")).lower():
        raise AccountError("username_taken")
    password = _generate_password()

    def change(accounts: dict) -> dict:
        if username.lower() in accounts:
            raise AccountError("username_taken")
        checked_orgs, checked_centers = _checked_scopes(orgs, cost_centers, {})
        account = {
            "username": username, "display_name": display_name.strip() or username, "enabled": True, "access": access,
            "orgs": checked_orgs, "cost_centers": checked_centers,
            "created_by": actor, "created_at": datetime.now(timezone.utc).isoformat(),
        }
        _set_password(account, password, must_change=True)
        accounts[username.lower()] = account
        return account
    return _update_accounts(change), password


def _existing(accounts: dict, username: str) -> dict:
    account = accounts.get(username.lower())
    if account is None:
        raise AccountError("not_found")
    return account


def update_account(username: str, display_name: str, access: str, enabled: bool, orgs: list[str],
                   cost_centers: list[dict]) -> dict:
    def change(accounts: dict) -> dict:
        account = _existing(accounts, username)
        checked_orgs, checked_centers = _checked_scopes(orgs, cost_centers, account)
        if not enabled:
            account["sessions_valid_after"] = time.time()
        account.update({
            "display_name": display_name.strip() or account["username"], "access": access, "enabled": enabled,
            "orgs": checked_orgs, "cost_centers": checked_centers,
        })
        return account
    return _update_accounts(change)


def reset_password(username: str) -> tuple[dict, str]:
    password = _generate_password()

    def change(accounts: dict) -> dict:
        account = _existing(accounts, username)
        _set_password(account, password, must_change=True)
        return account
    account = _update_accounts(change)
    _clear_attempts(username.lower())
    return account, password


def delete_account(username: str) -> dict:
    def change(accounts: dict) -> dict:
        account = _existing(accounts, username)
        del accounts[username.lower()]
        return account
    return _update_accounts(change)


# ---------------------------------------------------------------------------
# Sign-in
# ---------------------------------------------------------------------------

_attempts: dict[str, tuple[int, float]] = {}
_attempts_lock = threading.Lock()


def _register_attempt(key: str) -> None:
    """Count an attempt before checking it, so parallel guesses cannot slip through."""
    now = time.monotonic()
    with _attempts_lock:
        for name in [name for name, (_, last) in _attempts.items() if now - last >= LOCK_SECONDS]:
            del _attempts[name]
        count, last = _attempts.get(key, (0, now))
        if count >= MAX_FAILED_ATTEMPTS:
            raise AccountError("too_many_attempts")
        _attempts[key] = (count + 1, now)


def _clear_attempts(key: str) -> None:
    with _attempts_lock:
        _attempts.pop(key, None)


def _verify(account: dict | None, password: str) -> bool:
    # Hash for unknown usernames too, so response times do not reveal which exist.
    salt = (account or {}).get("salt") or "00" * 32
    matches = auth_store.verify_password(password, (account or {}).get("password_hash", ""), salt)
    return account is not None and matches


def authenticate(username: str, password: str) -> dict:
    key = username.strip().lower()
    _register_attempt(key)
    account = load_accounts().get(key)
    if not _verify(account, password):
        raise AccountError("invalid_credentials")
    _clear_attempts(key)
    if not account["enabled"]:
        raise AccountError("account_disabled")
    return account


def change_password(login: str, current: str, new: str) -> dict:
    """The person's own change; signs out every session of the account."""
    account = get_account(login)
    if account is None:
        raise AccountError("not_found")
    key = account["username"].lower()
    _register_attempt(key)
    if not _verify(account, current):
        raise AccountError("wrong_password")
    _clear_attempts(key)
    if len(new) < MIN_PASSWORD_LENGTH or new.lower() == key:
        raise AccountError("weak_password")
    if new == current:
        raise AccountError("same_password")

    def change(accounts: dict) -> dict:
        stored = _existing(accounts, key)
        _set_password(stored, new, must_change=False)
        return stored
    return _update_accounts(change)


def resolve_session(session: dict) -> dict | None:
    """Current rights of an account session; None once disabled, deleted or given a new password."""
    account = get_account(session.get("login", ""))
    if not account or not account["enabled"] or float(session.get("created_at", 0)) < account["sessions_valid_after"]:
        return None
    return {
        **session, "name": account["display_name"], "is_admin": False,
        "access": account["access"], "must_change_password": account["must_change_password"],
    }
