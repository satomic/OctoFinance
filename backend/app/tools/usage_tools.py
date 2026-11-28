"""
Copilot usage analysis tools for the AI engine.
Provides tools to read cached usage data and fetch live usage metrics reports.
"""

from __future__ import annotations

import asyncio
import json
from typing import TYPE_CHECKING

from pydantic import BaseModel, Field

from copilot import define_tool

from ..services import routing_byok
from ..services.data_collector import DataCollector, enterprise_pseudo_org

if TYPE_CHECKING:
    from ..services.api_manager import APIManager


# ---------------------------------------------------------------------------
# Param models
# ---------------------------------------------------------------------------

class GetUsageReportParams(BaseModel):
    org: str = Field(default="", description="Organization name. Leave empty for all orgs.")


class GetUsersUsageReportParams(BaseModel):
    org: str = Field(default="", description="Organization name. Leave empty for all orgs.")


class GetMetricsDetailParams(BaseModel):
    org: str = Field(default="", description="Organization name. Leave empty for all orgs.")


class FetchOrgUsageReportParams(BaseModel):
    org: str = Field(description="Organization name (required).")
    day: str = Field(
        default="",
        description="Specific day in YYYY-MM-DD format. Leave empty to get latest 28-day report.",
    )


class FetchOrgUsersUsageReportParams(BaseModel):
    org: str = Field(description="Organization name (required).")
    day: str = Field(
        default="",
        description="Specific day in YYYY-MM-DD format. Leave empty to get latest 28-day report.",
    )


class GetUserAiUsageParams(BaseModel):
    user: str = Field(default="", description="Username to filter. Leave empty for all users.")
    org: str = Field(default="", description="Organization name to filter. Leave empty for all orgs.")


class GetAiCreditUsageParams(BaseModel):
    org: str = Field(default="", description="Organization name. Leave empty for all orgs.")


class FetchAiCreditUsageParams(BaseModel):
    org: str = Field(description="Organization name (required).")
    year: int = Field(default=0, description="Year (e.g. 2026). Leave 0 for current year.")
    month: int = Field(default=0, description="Month (1-12). Leave 0 for current month.")


class RoutingQueryParams(BaseModel):
    org: str = Field(default="", description="Organization (or enterprise scope) name. Leave empty for every scope on the Usage Metrics dashboard.")
    user: str = Field(default="", description="GitHub login to filter by. Leave empty for all users.")
    date_from: str = Field(default="", description="Inclusive start day (YYYY-MM-DD). Leave empty for all cached days.")
    date_to: str = Field(default="", description="Inclusive end day (YYYY-MM-DD). Leave empty for all cached days.")


ROUTING_NOTES = [
    "Requests are successful model calls that went through GitHub (one prompt can make several), not prompts.",
    "fusion_standard can include Auto Balance requests from clients without Fusion support. Copilot CLI reports Auto as Fusion (Balance -> fusion_standard, Intelligence -> fusion_high).",
    "ai_credits come from the billing API (billed as 'Fusion (High): <model>', 'Auto: <model>', or the plain model name for user_selected). They cover the billing month(s) in ai_credit_period, not the exact date range, and are null for modes with no billing counterpart and for every mode when a user filter is set (billing has no user dimension).",
    "Usage metrics measure activity, not charges; use AI credits for cost.",
]
BYOK_NOTES = [
    "Local BYOK is reported from client telemetry in Copilot CLI and the Copilot app only (IDEs are not covered), so values are a lower bound.",
    "No model names are reported for local BYOK.",
    "BYOK requests are a subset of the Copilot CLI / Copilot app totals, not additional usage, and have no GitHub AI credit cost (the provider may charge).",
    "Enterprise custom models go through GitHub and are counted in get_model_routing (custom_model_requests), not here.",
]
SCOPE_NOTE = ("Across several scopes each user-day is counted once: a user who belongs to several organizations "
              "appears in each of their reports, so user-level records are deduplicated. A scope without a "
              "user-level report adds its aggregated report as is.")


def _pct(part: float, whole: float) -> float:
    return round(part / whole * 100, 1) if whole else 0


def _routing_scopes(collector: DataCollector, api_manager: "APIManager | None", org: str) -> list[str]:
    """The scopes the dashboard aggregates: organizations plus enterprise pseudo-orgs."""
    if org:
        return [org]
    scopes: list[str] = []
    if api_manager is not None:
        scopes = [o["login"] for o in api_manager.get_all_orgs()] + [
            enterprise_pseudo_org(e["slug"]) for e in api_manager.get_enterprise_pseudo_orgs()]
    if not scopes:
        scopes = sorted(collector.load_all_latest("usage"))
    return scopes


def model_routing_result(collector: DataCollector, api_manager: "APIManager | None", params: RoutingQueryParams) -> dict:
    scopes = _routing_scopes(collector, api_manager, params.org)
    user = params.user.strip()
    member_filter = {user.lower()} if user else None
    agg = routing_byok.aggregate(collector.load_latest, scopes, member_filter, params.date_from, params.date_to)
    credits, period = ({}, "") if member_filter is not None else routing_byok.credits_by_mode(
        collector.load_latest, scopes, params.date_from, params.date_to)
    r = agg.routing_output(credits)
    total = r["total_requests"]
    result = {
        "scopes": scopes, "user": user or None,
        "date_range": {"from": params.date_from or None, "to": params.date_to or None},
        "ai_credit_period": period or None,
        "available": r["available"],
        "total_requests": total,
        "fusion_requests": r["fusion_requests"], "fusion_share_pct": _pct(r["fusion_requests"], total),
        "auto_requests": r["auto_requests"], "auto_share_pct": _pct(r["auto_requests"], total),
        "custom_model_requests": r["custom_model_requests"],
        "modes": [{**m, "share_pct": _pct(m["requests"], total)} for m in r["modes"]],
        "clients": [{**c, "fusion_share_pct": _pct(c["fusion_requests"], c["requests"])} for c in r["clients"]],
        "models": r["models"][:30],
        "daily": r["daily"][-31:],
        "notes": ROUTING_NOTES + ([SCOPE_NOTE] if len(scopes) > 1 else []),
    }
    if not r["available"]:
        result["error"] = ("No model routing data (totals_by_client) in the cached usage reports for this selection. "
                           "These fields appear in Copilot usage metrics reports from late 2026; run sync_data to refresh.")
    return result


def byok_usage_result(collector: DataCollector, api_manager: "APIManager | None", params: RoutingQueryParams) -> dict:
    scopes = _routing_scopes(collector, api_manager, params.org)
    user = params.user.strip()
    member_filter = {user.lower()} if user else None
    agg = routing_byok.aggregate(collector.load_latest, scopes, member_filter, params.date_from, params.date_to)
    users = routing_byok.byok_users(collector.load_latest, scopes, member_filter, params.date_from, params.date_to)
    b = agg.byok_output(users)
    client_total = b["cli_requests"] + b["app_requests"]
    result = {
        "scopes": scopes, "user": user or None,
        "date_range": {"from": params.date_from or None, "to": params.date_to or None},
        "available": b["available"],
        "total_requests": b["total_requests"],
        "cli_requests": b["cli_requests"], "app_requests": b["app_requests"],
        "byok_share_of_cli_app_pct": _pct(b["total_requests"], client_total),
        "active_users": b["active_users"],
        "kinds": b["kinds"],
        "daily": [d for d in b["daily"] if d["requests"] or d["users"]][-31:],
        "users": [{**u, "byok_share_pct": _pct(u["byok_requests"], u["cli_requests"] + u["app_requests"])}
                  for u in b["users"][:50]],
        "notes": BYOK_NOTES + ([SCOPE_NOTE] if len(scopes) > 1 else []),
    }
    if not b["available"]:
        result["error"] = ("No BYOK data (totals_by_local_byok) in the cached usage reports for this selection. "
                           "These fields appear in Copilot usage metrics reports from late 2026; run sync_data to refresh.")
    return result


# ---------------------------------------------------------------------------
# Tool factory
# ---------------------------------------------------------------------------

def create_usage_tools(
    collector: DataCollector,
    api_manager: APIManager | None = None,
) -> list:
    """Create usage tools bound to a DataCollector and optional APIManager for live fetches."""

    # --- Cached data tools ---

    @define_tool(
        description=(
            "Get the org-level Copilot usage report from cached data (synced during last Sync Data). "
            "Contains aggregated usage statistics, feature adoption metrics, and engagement data "
            "for the latest 28-day period."
        )
    )
    def get_usage_report(params: GetUsageReportParams) -> str:
        if params.org:
            data = collector.load_latest("usage", params.org)
            if not data:
                return json.dumps({"error": f"No usage report for org '{params.org}'. Try fetch_org_usage_report to get live data."})
            return json.dumps(data, default=str)
        else:
            all_data = collector.load_all_latest("usage")
            if not all_data:
                return json.dumps({"error": "No usage report data found. Try fetch_org_usage_report to get live data."})
            return json.dumps(all_data, default=str)

    @define_tool(
        description=(
            "Get the user-level Copilot usage report from cached data (synced during last Sync Data). "
            "Contains per-user engagement statistics, feature usage patterns, and adoption metrics "
            "for the latest 28-day period."
        )
    )
    def get_users_usage_report(params: GetUsersUsageReportParams) -> str:
        if params.org:
            data = collector.load_latest("usage_users", params.org)
            if not data:
                return json.dumps({"error": f"No user-level usage report for org '{params.org}'. Try fetch_org_users_usage_report to get live data."})
            return json.dumps(data, default=str)
        else:
            all_data = collector.load_all_latest("usage_users")
            if not all_data:
                return json.dumps({"error": "No user-level usage data found. Try fetch_org_users_usage_report to get live data."})
            return json.dumps(all_data, default=str)

    @define_tool(
        description=(
            "Get detailed Copilot metrics (legacy API) including IDE code completions, chat usage, "
            "PR summaries, and per-editor/model breakdown."
        )
    )
    def get_metrics_detail(params: GetMetricsDetailParams) -> str:
        if params.org:
            data = collector.load_latest("metrics", params.org)
            if not data:
                return json.dumps({"error": f"No metrics data for org '{params.org}'."})
            return json.dumps(data, default=str)
        else:
            all_data = collector.load_all_latest("metrics")
            if not all_data:
                return json.dumps({"error": "No metrics data found."})
            return json.dumps(all_data, default=str)

    @define_tool(
        description=(
            "Get Copilot AI credit usage from cached data (synced during last Sync Data). "
            "Under usage-based billing (UBB) each org consumes AI credits per model. "
            "Shows per-model breakdown of AI credit consumption including model names, "
            "credit quantities, pricing, gross/discount/net amounts. Essential for cost analysis."
        )
    )
    def get_ai_credit_usage(params: GetAiCreditUsageParams) -> str:
        if params.org:
            data = collector.load_latest("ai_credits", params.org)
            if not data:
                return json.dumps({"error": f"No AI credit data for org '{params.org}'. Try fetch_ai_credit_usage to get live data."})
            return json.dumps(data, default=str)
        else:
            all_data = collector.load_all_latest("ai_credits")
            if not all_data:
                return json.dumps({"error": "No AI credit data found. Try fetch_ai_credit_usage to get live data."})
            return json.dumps(all_data, default=str)

    @define_tool(
        description=(
            "Get per-user AI usage from the ingested AI Usage report CSV data. "
            "This data comes from the detailed billing report CSV, pulled from the GitHub billing "
            "reports API or uploaded by the admin. "
            "Under usage-based billing (UBB) each user consumes AI credits per AI model. "
            "Shows each user's daily AI credit consumption broken down by model, "
            "including credit amounts, costs, quota usage percentage, and active days. "
            "Can filter by username or organization. Use this to answer questions about "
            "individual user's AI spending and model preferences."
        )
    )
    def get_user_ai_usage(params: GetUserAiUsageParams) -> str:
        # CSVs are only ever ingested into the global data dir, so read them
        # through the shared store rather than the (possibly session) collector.
        from ..services.csv_store import CSV_TYPE_AI, load_all_csv_records
        records = load_all_csv_records(CSV_TYPE_AI)

        if not records:
            return json.dumps({"error": "No per-user AI usage CSV data found. Fetch it from the GitHub billing "
                                        "reports API or upload an AI Usage CSV from the Dashboard page."})

        # Filter
        if params.org:
            records = [r for r in records if r.get("organization", "") == params.org]
        if params.user:
            records = [r for r in records if r.get("username", "") == params.user]

        if not records:
            return json.dumps({"error": f"No records found matching user='{params.user}', org='{params.org}'."})

        # Aggregate per user
        from collections import defaultdict as dd
        user_map: dict[str, dict] = dd(lambda: {
            "total_credits": 0, "total_cost": 0.0,
            "models": dd(float), "days": set(), "org": "", "quota": 0,
        })
        for r in records:
            user = r.get("username", "")
            u = user_map[user]
            qty = float(r.get("quantity", 0))
            u["total_credits"] += qty
            u["total_cost"] += float(r.get("gross_amount", 0))
            u["models"][r.get("model", "unknown")] += qty
            u["days"].add(r.get("date", ""))
            u["org"] = r.get("organization", "")
            try:
                u["quota"] = int(r.get("total_monthly_quota", 0))
            except (ValueError, TypeError):
                pass

        result = []
        for username, info in sorted(user_map.items(), key=lambda x: -x[1]["total_credits"]):
            result.append({
                "user": username,
                "org": info["org"],
                "total_credits": round(info["total_credits"], 2),
                "total_cost": round(info["total_cost"], 4),
                "quota": info["quota"],
                "usage_pct": round(info["total_credits"] / info["quota"] * 100, 1) if info["quota"] > 0 else 0,
                "days_active": len(info["days"]),
                "date_range": {"start": min(info["days"]), "end": max(info["days"])} if info["days"] else None,
                "models": {m: round(q, 2) for m, q in sorted(info["models"].items(), key=lambda x: -x[1])},
            })

        return json.dumps({"users": result, "total_records": len(records)}, default=str)

    @define_tool(
        description=(
            "Get how GitHub-hosted Copilot model requests were routed, from cached usage metrics "
            "(synced during last Sync Data): manual model selection (user_selected), Auto, and the "
            "Copilot Fusion effort levels (fusion_standard, fusion_high, fusion_max, fusion_fast). "
            "Returns request and token counts and share per routing mode, AI credits per routing mode "
            "(from billing), per-client Fusion share, the underlying models Auto/Fusion used, enterprise "
            "custom model requests, and a daily trend. Use it for Copilot Fusion adoption, Fusion vs Auto "
            "vs manual selection, or the cost of Fusion High/Max. Filter by org, user and date range."
        )
    )
    def get_model_routing(params: RoutingQueryParams) -> str:
        return json.dumps(model_routing_result(collector, api_manager, params), default=str)

    @define_tool(
        description=(
            "Get local Bring Your Own Key (BYOK) usage from cached usage metrics: requests Copilot CLI "
            "and the Copilot app sent straight to a user-configured provider (a local model such as "
            "Ollama, a Copilot-managed local model, or the user's own key for a hosted provider). "
            "Returns BYOK request totals, the BYOK share of CLI + app requests, a breakdown by BYOK kind "
            "and surface, a daily trend and per-user BYOK usage. BYOK is not billed by GitHub. "
            "Filter by org, user and date range."
        )
    )
    def get_byok_usage(params: RoutingQueryParams) -> str:
        return json.dumps(byok_usage_result(collector, api_manager, params), default=str)

    tools = [get_usage_report, get_users_usage_report, get_metrics_detail, get_ai_credit_usage, get_user_ai_usage,
             get_model_routing, get_byok_usage]

    # --- Live fetch tools (require api_manager) ---

    if api_manager:
        @define_tool(
            description=(
                "Fetch LIVE org-level Copilot usage report directly from GitHub API. "
                "Provide a specific day (YYYY-MM-DD) to get a 1-day report, or leave day empty "
                "for the latest 28-day report. The report contains aggregated usage statistics "
                "for various Copilot features, user engagement data, and feature adoption metrics. "
                "Data available from Oct 10, 2025 onward."
            )
        )
        def fetch_org_usage_report(params: FetchOrgUsageReportParams) -> str:
            api = api_manager.get_api_for_org(params.org)
            if not api:
                return json.dumps({"error": f"No API client for org '{params.org}'."})

            loop = asyncio.get_event_loop()
            if params.day:
                result = loop.run_until_complete(
                    api.get_org_usage_report_1day(params.org, params.day)
                )
            else:
                result = loop.run_until_complete(
                    api.get_org_usage_report_28day(params.org)
                )

            if not result:
                return json.dumps({"error": f"No usage report available for org '{params.org}'.", "hint": "Ensure the org has the Copilot usage metrics policy enabled."})

            # Cache the result
            collector._save_json("usage", params.org, result)
            return json.dumps(result, default=str)

        @define_tool(
            description=(
                "Fetch LIVE user-level Copilot usage report directly from GitHub API. "
                "Provide a specific day (YYYY-MM-DD) to get a 1-day report, or leave day empty "
                "for the latest 28-day report. Contains per-user engagement statistics, "
                "individual feature usage patterns, and adoption metrics broken down by user. "
                "Data available from Oct 10, 2025 onward."
            )
        )
        def fetch_org_users_usage_report(params: FetchOrgUsersUsageReportParams) -> str:
            api = api_manager.get_api_for_org(params.org)
            if not api:
                return json.dumps({"error": f"No API client for org '{params.org}'."})

            loop = asyncio.get_event_loop()
            if params.day:
                result = loop.run_until_complete(
                    api.get_org_users_usage_report_1day(params.org, params.day)
                )
            else:
                result = loop.run_until_complete(
                    api.get_org_users_usage_report_28day(params.org)
                )

            if not result:
                return json.dumps({"error": f"No user-level usage report available for org '{params.org}'.", "hint": "Ensure the org has the Copilot usage metrics policy enabled."})

            # Cache the result
            collector._save_json("usage_users", params.org, result)
            return json.dumps(result, default=str)

        @define_tool(
            description=(
                "Fetch LIVE Copilot AI credit usage directly from GitHub API (UBB). "
                "Shows per-model breakdown of AI credit consumption including "
                "model names (GPT-5.4, Claude Opus 4.7, etc.), credit quantities, "
                "pricing ($0.01/credit), gross/discount/net amounts. "
                "Optionally specify year and month to query historical data (up to 24 months)."
            )
        )
        def fetch_ai_credit_usage(params: FetchAiCreditUsageParams) -> str:
            api = api_manager.get_api_for_org(params.org)
            if not api:
                return json.dumps({"error": f"No API client for org '{params.org}'."})

            loop = asyncio.get_event_loop()
            result = loop.run_until_complete(
                api.get_ai_credit_usage(
                    params.org,
                    year=params.year if params.year else None,
                    month=params.month if params.month else None,
                )
            )

            if not result:
                return json.dumps({"error": f"No AI credit data for org '{params.org}'.", "hint": "Ensure the PAT has 'Administration' org permission (read)."})

            # Cache the result
            collector._save_json("ai_credits", params.org, result)
            return json.dumps(result, default=str)

        tools.extend([fetch_org_usage_report, fetch_org_users_usage_report, fetch_ai_credit_usage])

    return tools
