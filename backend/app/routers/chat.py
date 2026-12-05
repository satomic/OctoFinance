"""
Chat router - SSE endpoint for AI-powered FinOps conversations.
"""

import json
import time

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

from ..services import audit_log
from ..services.chat_auth_store import chat_auth_store, mask_token
from ..services.copilot_engine import copilot_engine
from ..services.session_manager import session_manager, SESSIONS_DIR

router = APIRouter(tags=["chat"])


class ChatRequest(BaseModel):
    message: str
    session_id: str = "default"
    model: str = ""


class ChatAuthUpdate(BaseModel):
    token: str | None = None  # blank/None keeps the stored token
    host: str | None = None  # "" = detect automatically; github.com or <sub>.ghe.com pins it
    clear_token: bool = False


def _chat_auth_config() -> dict:
    cfg = chat_auth_store.get()
    return {
        "token_set": bool(cfg["token"]),
        "token_masked": mask_token(cfg["token"]) if cfg["token"] else "",
        "host": cfg["host"],
    }


@router.get("/chat/auth")
async def get_chat_auth(refresh: bool = False):
    """AI chat credentials from Settings (masked) and the live connection status."""
    return {"config": _chat_auth_config(), "status": await copilot_engine.get_auth_status(refresh=refresh)}


@router.put("/chat/auth")
async def update_chat_auth(update: ChatAuthUpdate, http: Request):
    """Save the AI chat token/host and reconnect the chat engine with them."""
    try:
        chat_auth_store.save(token=update.token, host=update.host, clear_token=update.clear_token)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    audit_log.record("update_chat_auth", audit_log.actor_of(http), host=update.host,
                     chat_token_changed=bool(update.token), chat_token_cleared=update.clear_token)
    status = await copilot_engine.apply_auth_settings()
    return {"config": _chat_auth_config(), "status": status}


@router.get("/chat/models")
async def list_chat_models():
    """List models available for chat. An empty selection means Copilot auto-picks."""
    try:
        models = await copilot_engine.list_models()
    except Exception as e:
        return {"models": [], "error": str(e)}
    return {"models": models}


@router.post("/chat")
async def chat(request: ChatRequest, http: Request):
    """Send a message to the AI FinOps engine and receive streaming response via SSE."""

    sid = request.session_id
    actor = audit_log.actor_of(http)
    tool_calls: dict[str, tuple[str, object]] = {}

    # Auto-create session if it doesn't exist. The title is left blank so
    # append_message() names it from this first user message — the same path
    # sessions created via the sidebar "+" button take.
    if not session_manager.session_exists(sid):
        session_manager.create_session(session_id=sid, title="")

    # Persist user message
    user_msg = {
        "id": str(int(time.time() * 1000)),
        "role": "user",
        "content": request.message,
        "timestamp": int(time.time() * 1000),
    }
    session_manager.append_message(sid, user_msg)

    session_dir = str(SESSIONS_DIR / sid)

    async def event_generator():
        full_content = ""
        try:
            async for event in copilot_engine.chat(
                request.message, sid, working_directory=session_dir, model=request.model or None
            ):
                # Track assistant text
                if event["type"] == "delta":
                    full_content += event.get("content", "")
                elif event["type"] == "message":
                    if event.get("content"):
                        full_content = event["content"]

                # Persist tool call data
                if event["type"] == "tool_start":
                    tool_calls[str(event.get("tool_call_id"))] = (event.get("content"), event.get("detail"))
                    session_manager.append_tool_call(sid, {
                        "event": "tool_start",
                        "tool_name": event.get("content"),
                        "tool_call_id": event.get("tool_call_id"),
                        "arguments": event.get("detail"),
                        "timestamp": int(time.time() * 1000),
                    })
                elif event["type"] == "tool_complete":
                    started_name, arguments = tool_calls.pop(str(event.get("tool_call_id")), (None, None))
                    audit_log.record_ai_tool(actor, sid, event.get("content") or started_name or "",
                                             arguments, event.get("detail"))
                    session_manager.append_tool_call(sid, {
                        "event": "tool_complete",
                        "tool_name": event.get("content"),
                        "tool_call_id": event.get("tool_call_id"),
                        "result": event.get("detail"),
                        "timestamp": int(time.time() * 1000),
                    })

                yield {
                    "event": event["type"],
                    "data": json.dumps(event),
                }
        except Exception as e:
            yield {
                "event": "error",
                "data": json.dumps({"type": "error", "content": str(e)}),
            }
        finally:
            # Persist assistant message
            if full_content:
                assistant_msg = {
                    "id": str(int(time.time() * 1000) + 1),
                    "role": "assistant",
                    "content": full_content,
                    "timestamp": int(time.time() * 1000),
                }
                session_manager.append_message(sid, assistant_msg)

    return EventSourceResponse(event_generator())


@router.post("/chat/simple")
async def chat_simple(request: ChatRequest):
    """Send a message and get a simple text response (non-streaming)."""
    sid = request.session_id

    # Auto-create session if it doesn't exist. The title is left blank so
    # append_message() names it from this first user message — the same path
    # sessions created via the sidebar "+" button take.
    if not session_manager.session_exists(sid):
        session_manager.create_session(session_id=sid, title="")

    # Persist user message
    user_msg = {
        "id": str(int(time.time() * 1000)),
        "role": "user",
        "content": request.message,
        "timestamp": int(time.time() * 1000),
    }
    session_manager.append_message(sid, user_msg)

    session_dir = str(SESSIONS_DIR / sid)
    response = await copilot_engine.chat_simple(
        request.message, sid, working_directory=session_dir, model=request.model or None
    )

    # Persist assistant message
    if response:
        assistant_msg = {
            "id": str(int(time.time() * 1000) + 1),
            "role": "assistant",
            "content": response,
            "timestamp": int(time.time() * 1000),
        }
        session_manager.append_message(sid, assistant_msg)

    return {"response": response, "session_id": sid}
