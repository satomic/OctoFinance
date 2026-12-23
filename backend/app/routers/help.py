"""
Help assistant router - the floating "how do I use OctoFinance" chat.

Reachable by every signed-in user (admins and the personal portal). Conversations
are not stored in the session list; only the Copilot SDK keeps their context.
"""

import json
import shutil

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

from ..services.copilot_engine import copilot_engine
from ..services.help_assistant import (
    HELP_SESSION_PREFIX,
    HELP_SESSIONS_DIR,
    build_help_prompt,
    valid_help_id,
)
from .auth import get_current_user

router = APIRouter(tags=["help"])

# The help chat only needs the reply text; tool/usage events never occur here.
_FORWARDED_EVENTS = {"delta", "message", "error"}
_MAX_MESSAGE_CHARS = 4000


class HelpChatRequest(BaseModel):
    message: str
    session_id: str
    model: str = ""
    page: str = ""
    lang: str = ""


@router.post("/help/chat")
async def help_chat(body: HelpChatRequest, request: Request):
    """Stream an answer from the help assistant over SSE."""
    if not valid_help_id(body.session_id):
        return JSONResponse(status_code=400, content={"error": "Invalid session id"})
    message = body.message.strip()
    if not message:
        return JSONResponse(status_code=400, content={"error": "Message is required"})
    if len(message) > _MAX_MESSAGE_CHARS:
        return JSONResponse(status_code=400, content={"error": "Message is too long"})

    user = get_current_user(request.cookies.get("octofinance_session")) or {}
    prompt = build_help_prompt(
        message, is_admin=bool(user.get("is_admin")), is_budget_manager=user.get("auth_type") == "account",
        page=body.page, lang=body.lang,
    )
    work_dir = HELP_SESSIONS_DIR / body.session_id
    work_dir.mkdir(parents=True, exist_ok=True)

    async def event_generator():
        try:
            async for event in copilot_engine.chat(
                prompt,
                HELP_SESSION_PREFIX + body.session_id,
                working_directory=str(work_dir),
                model=body.model or None,
            ):
                if event["type"] in _FORWARDED_EVENTS:
                    yield {"event": event["type"], "data": json.dumps(event)}
        except Exception as e:
            yield {"event": "error", "data": json.dumps({"type": "error", "content": str(e)})}

    return EventSourceResponse(event_generator())


@router.delete("/help/sessions/{session_id}")
async def delete_help_session(session_id: str):
    """End a help conversation (the "New conversation" button)."""
    if not valid_help_id(session_id):
        return JSONResponse(status_code=400, content={"error": "Invalid session id"})
    await copilot_engine.destroy_session(HELP_SESSION_PREFIX + session_id)
    shutil.rmtree(HELP_SESSIONS_DIR / session_id, ignore_errors=True)
    return {"status": "deleted"}
