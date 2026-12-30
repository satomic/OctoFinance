"""
OctoFinance V2 - GitHub Copilot AI FinOps Platform
FastAPI application entry point.
"""

import asyncio
from contextlib import asynccontextmanager

from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .routers import actions, auth, budget_managers, budget_requests, budget_schedules, chat, cost_center_owner, data, help, me, org_owner, pats, prompts, sessions, share, sync
from .routers.auth import (
    ADMIN_ONLY_PATHS,
    AUTH_PUBLIC_PATHS,
    ACCOUNT_PATH_PREFIXES,
    NON_ADMIN_PATH_PREFIXES,
    get_current_user,
)
from .config import APP_VERSION
from .services.api_manager import api_manager
from .services import credential_health
from .services.budget_schedules import run_forever as run_schedules_forever
from .services.copilot_engine import copilot_engine
from .services.data_collector import data_collector
from .services.ops_executor import ops_executor
from .services.pat_manager import pat_manager
from .services.session_manager import session_manager
from .services.sync_jobs import run_full_sync
from .services.sync_manager import sync_manager
from .services.update_checker import update_checker


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application startup/shutdown lifecycle."""
    print("[OctoFinance] Starting up...")

    # Initialize logging first
    try:
        from .logging_config import setup_logging
        setup_logging()
    except Exception as e:
        print(f"[OctoFinance] Warning: Failed to setup logging: {e}")

    # Load PATs from file (data-sync PATs are configured via the web UI only)
    pats_list = pat_manager.load()
    print(f"[OctoFinance] Loaded {len(pats_list)} PAT(s)")

    # Wire up api_manager and data_collector to services that need them
    data_collector.set_api_manager(api_manager)
    copilot_engine.set_api_manager(api_manager)
    ops_executor.set_api_manager(api_manager)
    ops_executor.set_data_collector(data_collector)

    # Drop legacy per-sync snapshot files; only `_latest.json` is ever read
    try:
        removed = data_collector.purge_snapshots()
        if removed:
            print(f"[OctoFinance] Removed {removed} legacy data snapshot file(s)")
    except Exception as e:
        print(f"[OctoFinance] Snapshot cleanup warning: {e}")

    # Name any session still stuck on the "New Session" placeholder
    try:
        renamed = session_manager.backfill_titles()
        if renamed:
            print(f"[OctoFinance] Named {renamed} untitled chat session(s) from their first message")
    except Exception as e:
        print(f"[OctoFinance] Session title backfill warning: {e}")

    # Fold any pre-`_latest` per-upload CSVs into the single merged file
    try:
        from .services.csv_store import CSV_TYPE_AI, CSV_TYPE_USAGE, ensure_migrated
        folded = sum(ensure_migrated(t) for t in (CSV_TYPE_AI, CSV_TYPE_USAGE))
        if folded:
            print(f"[OctoFinance] Merged {folded} legacy CSV file(s) into the latest snapshots")
    except Exception as e:
        print(f"[OctoFinance] CSV migration warning: {e}")

    # Every sync first checks the PATs, so an expired or revoked token is
    # reported in the UI instead of leaving the data silently stale
    sync_manager.set_preflight(credential_health.preflight)

    # Read settings
    settings = pat_manager.get_settings()

    # Discover orgs for all PATs
    if pats_list:
        print("[OctoFinance] Auto-discovering GitHub resources...")
        try:
            await asyncio.wait_for(api_manager.rebuild(), timeout=30)
            all_orgs = api_manager.get_all_orgs()
            org_names = [o["login"] for o in all_orgs]
            print(f"[OctoFinance] Discovered {len(all_orgs)} organizations: {org_names}")
        except asyncio.TimeoutError:
            print("[OctoFinance] Startup discovery warning: timed out; continue startup and retry from Settings/Sync.")
        except Exception as e:
            print(f"[OctoFinance] Startup discovery warning: {e}")

        # Initial data collection (controlled by settings). Runs even when
        # discovery failed: its credential check reports why and retries discovery.
        if settings.get("auto_sync_on_startup", True):
            print("[OctoFinance] Starting initial data sync (background)...")
            sync_manager.run_in_background(run_full_sync, trigger="startup")
        else:
            print("[OctoFinance] Auto sync on startup is disabled, skipping initial sync.")
            # Still check the tokens so an expired PAT is reported right away
            asyncio.create_task(credential_health.check_all(sync_manager.log))

        # Start the cron scheduler independently of discovery, which may time out
        cron_expr = settings.get("sync_cron", "").strip()
        if cron_expr:
            sync_manager.start_cron_scheduler(cron_expr, run_full_sync)
    else:
        print("[OctoFinance] No PATs configured. Add a PAT via Settings to get started.")

    # Scheduled budget changes, including those that fell due while the server was down
    schedules_task = asyncio.create_task(run_schedules_forever(budget_schedules.OPERATIONS))

    # Start Copilot AI engine
    print("[OctoFinance] Starting Copilot AI engine...")
    try:
        await asyncio.wait_for(copilot_engine.start(), timeout=30)
        print("[OctoFinance] Copilot AI engine ready.")
    except asyncio.TimeoutError:
        print("[OctoFinance] Copilot engine startup warning: timed out; chat will retry when used.")
    except Exception as e:
        print(f"[OctoFinance] Copilot engine startup warning: {e}")

    print("[OctoFinance] Ready!")
    yield

    # Shutdown
    print("[OctoFinance] Shutting down...")
    schedules_task.cancel()
    sync_manager.stop_cron_scheduler()
    await copilot_engine.stop()
    await api_manager.close_all()


app = FastAPI(
    title="OctoFinance",
    description="GitHub Copilot AI FinOps Platform",
    version=APP_VERSION,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router, prefix="/api")
app.include_router(me.router, prefix="/api")
app.include_router(cost_center_owner.router, prefix="/api")
app.include_router(org_owner.router, prefix="/api")
app.include_router(budget_schedules.router, prefix="/api")
app.include_router(budget_managers.router, prefix="/api")
app.include_router(budget_requests.router, prefix="/api")
app.include_router(chat.router, prefix="/api")
app.include_router(help.router, prefix="/api")
app.include_router(sessions.router, prefix="/api")
app.include_router(prompts.router, prefix="/api")
app.include_router(sync.router, prefix="/api")
app.include_router(data.router, prefix="/api")
app.include_router(actions.router, prefix="/api")
app.include_router(pats.router, prefix="/api")
app.include_router(share.admin_router, prefix="/api")
# Public share pages (no OctoFinance auth) — must register before the SPA catch-all
app.include_router(share.public_router)


# NOTE: must be registered BEFORE the SPA catch-all route below, otherwise the
# catch-all swallows /api/health and returns index.html instead of JSON.
@app.get("/api/health")
async def health():
    users = api_manager.get_discovered_users()
    user_logins = [u.get("login", "") for u in users.values()]
    all_orgs = api_manager.get_all_orgs()
    pat_count = len(pat_manager.get_all())

    return {
        "status": "ok",
        "version": APP_VERSION,
        "users": user_logins,
        "user": user_logins[0] if user_logins else None,
        "orgs": [o["login"] for o in all_orgs],
        "pat_count": pat_count,
        "copilot_engine": copilot_engine.is_ready(),
        "is_syncing": sync_manager.is_syncing,
        "sync": sync_manager.status,
        "credential_problems": credential_health.problems(),
        "update": update_checker.state,
    }


# Serve frontend static files
_dist = Path(__file__).parent.parent.parent / "frontend" / "dist"
if _dist.exists():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_frontend(full_path: str):
        # index.html must never be cached, otherwise browsers keep loading
        # stale hashed asset bundles after a redeploy
        return FileResponse(
            _dist / "index.html",
            headers={"Cache-Control": "no-cache, must-revalidate"},
        )


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    """Authentication + role gate for /api/* routes.

    - Public auth endpoints are always reachable.
    - Any logged-in user may reach their own data (/api/me/*) and the budget
      request workflow (/api/budget-requests).
    - Budget manager accounts have no GitHub identity: they only reach the owner
      views, and nothing but /api/auth/* until they replaced their initial password.
    - Everything else requires an administrator session.
    """
    path = request.url.path
    if path.startswith("/api") and path not in AUTH_PUBLIC_PATHS:
        user = get_current_user(request.cookies.get("octofinance_session"))
        if user is None:
            return JSONResponse(status_code=401, content={"error": "Authentication required"})

        if not user.get("is_admin"):
            allowed = (
                path not in ADMIN_ONLY_PATHS
                and any(path.startswith(prefix) for prefix in NON_ADMIN_PATH_PREFIXES)
            )
            if not allowed:
                return JSONResponse(
                    status_code=403, content={"error": "Administrator access required"}
                )
            if user.get("auth_type") == "account":
                if user["must_change_password"] and not path.startswith("/api/auth/"):
                    return JSONResponse(status_code=403, content={"error": "Password change required"})
                if not any(path.startswith(prefix) for prefix in ACCOUNT_PATH_PREFIXES):
                    return JSONResponse(status_code=403, content={"error": "Not available for this account"})
    return await call_next(request)
