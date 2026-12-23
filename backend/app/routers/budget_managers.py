"""Administration of budget manager accounts (admin only, enforced by the app middleware too)."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from ..services import audit_log
from ..services import budget_managers as accounts
from ..services.org_owners import org_budgets
from ..services.budget_provisioner import cached_budgets
from .cost_center_owner import current_user

router = APIRouter(tags=["budget-managers"])


class CostCenterRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enterprise: str
    id: str


class AccountSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str = Field(default="", max_length=100)
    access: Literal["edit", "view"]
    orgs: list[str] = Field(default_factory=list)
    cost_centers: list[CostCenterRef] = Field(default_factory=list)


class NewAccount(AccountSettings):
    username: str


class AccountUpdate(AccountSettings):
    enabled: bool


def _refused(error: accounts.AccountError) -> HTTPException:
    code = str(error)
    return HTTPException({"not_found": 404, "username_taken": 409}.get(code, 400), detail={"code": code})


def _describe(account: dict) -> dict:
    names = {(center["enterprise"], center["id"]): center["name"] for center in accounts.assignable_cost_centers()}
    return {
        "username": account["username"], "display_name": account["display_name"], "access": account["access"],
        "account_enabled": account["enabled"], "orgs": account["orgs"],
        "cost_centers": [names.get((center["enterprise"], center["id"]), center["id"]) for center in account["cost_centers"]],
    }


@router.get("/data/budget-managers")
async def list_accounts(request: Request):
    current_user(request, admin=True)
    return {
        "accounts": [accounts.public_account(account) for _, account in sorted(accounts.load_accounts().items())],
        "orgs": [
            {**entry, "has_budget": bool(org_budgets(cached_budgets(entry["enterprise"]), entry["org"]))}
            for entry in accounts.assignable_orgs()
        ],
        "cost_centers": accounts.assignable_cost_centers(),
    }


@router.post("/data/budget-managers")
async def create_account(params: NewAccount, request: Request):
    user = current_user(request, admin=True)
    try:
        account, password = accounts.create_account(
            params.username, params.display_name, params.access, params.orgs,
            [center.model_dump() for center in params.cost_centers], user["login"],
        )
    except accounts.AccountError as error:
        raise _refused(error) from None
    audit_log.record("create_budget_manager", user["login"], **_describe(account))
    return {"account": accounts.public_account(account), "password": password}


@router.put("/data/budget-managers/{username}")
async def update_account(username: str, params: AccountUpdate, request: Request):
    user = current_user(request, admin=True)
    try:
        account = accounts.update_account(
            username, params.display_name, params.access, params.enabled, params.orgs,
            [center.model_dump() for center in params.cost_centers],
        )
    except accounts.AccountError as error:
        raise _refused(error) from None
    audit_log.record("update_budget_manager", user["login"], **_describe(account))
    return {"account": accounts.public_account(account)}


@router.post("/data/budget-managers/{username}/reset-password")
async def reset_password(username: str, request: Request):
    user = current_user(request, admin=True)
    try:
        account, password = accounts.reset_password(username)
    except accounts.AccountError as error:
        raise _refused(error) from None
    audit_log.record("reset_budget_manager_password", user["login"], username=account["username"])
    return {"account": accounts.public_account(account), "password": password}


@router.delete("/data/budget-managers/{username}")
async def delete_account(username: str, request: Request):
    user = current_user(request, admin=True)
    try:
        account = accounts.delete_account(username)
    except accounts.AccountError as error:
        raise _refused(error) from None
    audit_log.record("delete_budget_manager", user["login"], username=account["username"])
    return {"ok": True}
