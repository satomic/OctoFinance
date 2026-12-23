"""
In-app help assistant: answers "where is / how do I" questions about OctoFinance itself.

It runs on the same Copilot engine as the FinOps chat, but in its own sessions
(ids prefixed with ``help:``) that carry the product guide as their system prompt
and no tools at all, so it cannot read Copilot data, call GitHub or run commands.
The guide lives in docs/assistant/octofinance-help-guide.md and is shared with
the Go backend.
"""

from __future__ import annotations

import logging
import re

from ..config import DATA_DIR, PROJECT_ROOT

logger = logging.getLogger(__name__)

HELP_SESSION_PREFIX = "help:"
HELP_SESSIONS_DIR = DATA_DIR / "help_sessions"
HELP_GUIDE_PATH = PROJECT_ROOT / "docs" / "assistant" / "octofinance-help-guide.md"

# Client-generated conversation id: kept short and path-safe
_HELP_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")

_FALLBACK_PROMPT = """You are the OctoFinance in-app help assistant. Answer questions about how to use
OctoFinance (where features are, how to configure them). The detailed product guide could not be loaded,
so answer only what you are sure about and suggest the docs at https://github.com/satomic/OctoFinance.
Respond in the same language as the user's message."""


def is_help_session(session_id: str) -> bool:
    return session_id.startswith(HELP_SESSION_PREFIX)


def valid_help_id(help_id: str) -> bool:
    return bool(_HELP_ID_RE.match(help_id or ""))


def help_system_prompt() -> str:
    """The product guide, read on every session start so edits apply without a restart."""
    try:
        return HELP_GUIDE_PATH.read_text(encoding="utf-8")
    except OSError:
        logger.warning("Help assistant guide not found at %s; using the fallback prompt", HELP_GUIDE_PATH)
        return _FALLBACK_PROMPT


def _clip(value: str, limit: int) -> str:
    return re.sub(r"[\r\n\[\]]+", " ", value or "").strip()[:limit]


def build_help_prompt(message: str, *, is_admin: bool, is_budget_manager: bool = False, page: str = "", lang: str = "") -> str:
    """Prefix the question with where the user is. The role comes from the server session, never the client."""
    role = (
        "administrator" if is_admin
        else "budget manager account (no GitHub account; only assigned organizations and cost centers)" if is_budget_manager
        else "regular user (personal portal; may also own cost centers)"
    )
    lines = [
        "[Context from the OctoFinance UI, not written by the user]",
        f"Signed-in role: {role}",
    ]
    if page:
        lines.append(f"Current screen: {_clip(page, 120)}")
    if lang:
        lines.append(f"UI language: {_clip(lang, 16)}")
    lines.append("[End of context]")
    return "\n".join(lines) + "\n\n" + message
