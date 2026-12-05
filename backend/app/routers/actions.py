"""
Actions router - execute or manage AI-recommended operations.
"""

from fastapi import APIRouter, Request
from pydantic import BaseModel

from ..services import audit_log
from ..services.ops_executor import ops_executor

router = APIRouter(tags=["actions"])


@router.get("/actions/pending")
async def get_pending_actions():
    """Get all pending AI recommendations awaiting admin approval."""
    recs = ops_executor.get_pending_recommendations()
    return {"recommendations": recs, "count": len(recs)}


class ExecuteRequest(BaseModel):
    recommendation_id: str


@router.post("/actions/execute")
async def execute_action(request: ExecuteRequest, http: Request):
    """Execute a pending recommendation."""
    result = await ops_executor.execute_recommendation(request.recommendation_id)
    _record("execute_recommendation", http, request.recommendation_id, result)
    return result


@router.post("/actions/approve")
async def approve_action(request: ExecuteRequest, http: Request):
    """Approve a pending recommendation (mark as approved without executing)."""
    result = await ops_executor.approve_recommendation(request.recommendation_id)
    _record("approve_recommendation", http, request.recommendation_id, result)
    return result


@router.post("/actions/reject")
async def reject_action(request: ExecuteRequest, http: Request):
    """Reject a pending recommendation."""
    result = await ops_executor.reject_recommendation(request.recommendation_id)
    _record("reject_recommendation", http, request.recommendation_id, result)
    return result


def _record(action: str, http: Request, recommendation_id: str, result) -> None:
    failed = isinstance(result, dict) and bool(result.get("error"))
    audit_log.record(action, audit_log.actor_of(http), recommendation_id=recommendation_id,
                     success=not failed, error=result.get("error") if failed else None)
