"""Copilot Fusion / Auto model routing and local BYOK aggregates.

Shared by the Usage Metrics dashboard (``/api/data/dashboard``) and the AI chat
tools ``get_model_routing`` / ``get_byok_usage``. Reports are read through a
``load(category, scope)`` callable (``DataCollector.load_latest``) so a session
collector works as well as the global one.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Callable, Container

Loader = Callable[[str, str], "dict | list | None"]


def in_range(day: str, date_from: str, date_to: str) -> bool:
    """Inclusive YYYY-MM-DD range test; empty bounds mean unbounded."""
    if not day:
        return False
    if date_from and day < date_from:
        return False
    if date_to and day > date_to:
        return False
    return True


# Billing names routed models as "Auto: GPT-6.1 Sol" or "Fusion (High): GPT-6.1 Terra".
ROUTED_MODEL_PREFIX = re.compile(r"^(auto|fusion\s*\(([^)]*)\))\s*:\s*", re.IGNORECASE)


def billing_route(model: str) -> tuple[str, str]:
    """Split a billing model name into (routing mode, underlying model name).

    The mode uses the usage metrics ``model_selection_mode`` values: "auto",
    "fusion_standard", "fusion_high", "fusion_max", "fusion_fast". A plain model
    name was requested specifically (by a user, or by code review / cloud agent)
    and is reported as "specific".
    """
    s = (model or "").strip()
    m = ROUTED_MODEL_PREFIX.match(s)
    if not m:
        return "specific", s
    if m.group(2) is None:
        mode = "auto"
    else:
        mode = "fusion_" + re.sub(r"\s+", "_", m.group(2).strip().lower())
    return mode, s[m.end():].strip()


def num(value) -> int | float:
    """A numeric report field, or 0 when it is missing, null or not a number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return value


def _new_token_counts() -> dict:
    return {"requests": 0, "prompt_tokens": 0, "output_tokens": 0}


class RoutingByokAgg:
    """Model routing and local BYOK aggregates of the Copilot usage metrics reports.

    ``totals_by_client[].totals_by_model[]`` counts successful model requests that
    went through GitHub, split by ``model_selection_mode`` (user_selected, auto,
    fusion_standard/high/max/fast, ...). ``totals_by_local_byok[]`` counts requests
    Copilot CLI and the Copilot app sent straight to a user-configured provider.
    Both arrays have the same shape on an org/enterprise ``day_totals`` entry and on
    a user-level record, so one accumulator serves the aggregated reports and the
    team/user-filtered rebuild.
    """

    def __init__(self):
        self.routing_available = False
        self.byok_available = False
        self.modes: dict[str, dict] = {}
        self.models: dict[tuple[str, str], dict] = {}
        self.clients: dict[str, dict] = {}
        self.routing_daily: dict[str, dict[str, int | float]] = {}
        self.kinds: dict[tuple[str, str], dict] = {}
        self.byok_daily: dict[str, dict] = {}
        self.cli_requests = 0
        self.app_requests = 0

    def add(self, src: dict, day: str, user_level: bool) -> None:
        clients = src.get("totals_by_client")
        if isinstance(clients, list):
            self.routing_available = True
            per_day = self.routing_daily.setdefault(day, {})
            for client in clients:
                if not isinstance(client, dict):
                    continue
                name = client.get("client") or "unknown"
                ce = self.clients.setdefault(name, {"requests": 0, "fusion_requests": 0})
                ce["requests"] += num(client.get("request_count"))
                for tm in client.get("totals_by_model") or []:
                    if not isinstance(tm, dict):
                        continue
                    mode = tm.get("model_selection_mode") or "unknown"
                    model = tm.get("model") or "unknown"
                    requests = num(tm.get("request_count"))
                    usage = tm.get("token_usage") or {}
                    prompt_tokens = num(usage.get("prompt_tokens_sum"))
                    output_tokens = num(usage.get("output_tokens_sum"))
                    for target in (self.modes.setdefault(mode, _new_token_counts()),
                                   self.models.setdefault((mode, model), {**_new_token_counts(), "custom_requests": 0})):
                        target["requests"] += requests
                        target["prompt_tokens"] += prompt_tokens
                        target["output_tokens"] += output_tokens
                    if tm.get("is_custom_enterprise_model") is True:
                        self.models[(mode, model)]["custom_requests"] += requests
                    if mode.startswith("fusion_"):
                        ce["fusion_requests"] += requests
                    per_day[mode] = per_day.get(mode, 0) + requests

        self.cli_requests += num((src.get("totals_by_cli") or {}).get("request_count"))
        self.app_requests += num((src.get("totals_by_copilot_app") or {}).get("request_count"))

        users_key = "used_local_byok" if user_level else "daily_active_local_byok_users"
        if users_key not in src and "totals_by_local_byok" not in src:
            return
        self.byok_available = True
        day_requests = 0
        for entry in src.get("totals_by_local_byok") or []:
            if not isinstance(entry, dict):
                continue
            key = (entry.get("byok_kind") or "unknown", entry.get("surface") or "unknown")
            ke = self.kinds.setdefault(key, {**_new_token_counts(), "prompts": 0})
            requests = num(entry.get("request_count"))
            usage = entry.get("token_usage") or {}
            ke["requests"] += requests
            ke["prompts"] += num(entry.get("prompt_count"))
            ke["prompt_tokens"] += num(usage.get("prompt_tokens_sum"))
            ke["output_tokens"] += num(usage.get("output_tokens_sum"))
            day_requests += requests
        if user_level:
            users = 1 if (src.get("used_local_byok") is True or day_requests > 0) else 0
        else:
            users = num(src.get("daily_active_local_byok_users"))
        dd = self.byok_daily.setdefault(day, {"day": day, "users": 0, "requests": 0})
        dd["users"] += users
        dd["requests"] += day_requests

    def routing_output(self, credits_by_mode: dict[str, float]) -> dict:
        """The ``model_routing`` dashboard section.

        ``credits_by_mode`` maps billing routing modes (see ``billing_route``) to AI
        credits. Specifically requested models are billed without a prefix, so their
        credits go to the ``user_selected`` row; modes without a billing counterpart
        (product_selected, unknown) have no credits.
        """
        rows = [{"mode": mode, **counts, "ai_credits": None}
                for mode, counts in sorted(self.modes.items(), key=lambda x: -x[1]["requests"])]
        remaining = dict(credits_by_mode)
        for row in rows:
            credit_mode = "specific" if row["mode"] == "user_selected" else row["mode"]
            if credit_mode in remaining:
                row["ai_credits"] = remaining.pop(credit_mode)
        for credit_mode, credits in remaining.items():
            rows.append({"mode": "user_selected" if credit_mode == "specific" else credit_mode,
                         **_new_token_counts(), "ai_credits": credits})
        total = sum(v["requests"] for v in self.modes.values())
        return {
            "available": self.routing_available,
            "total_requests": total,
            "fusion_requests": sum(v["requests"] for m, v in self.modes.items() if m.startswith("fusion_")),
            "auto_requests": self.modes.get("auto", {}).get("requests", 0),
            "custom_model_requests": sum(v["custom_requests"] for v in self.models.values()),
            "modes": rows,
            "models": [{"mode": mode, "model": model, **counts}
                       for (mode, model), counts in sorted(self.models.items(), key=lambda x: -x[1]["requests"])],
            "clients": [{"client": name, **counts}
                        for name, counts in sorted(self.clients.items(), key=lambda x: -x[1]["requests"])],
            "daily": [{"day": day, "requests": self.routing_daily[day]} for day in sorted(self.routing_daily)],
        }

    def hosted_requests_by_model(self) -> dict[str, int | float]:
        """GitHub-hosted model requests per model name, across every selection mode."""
        out: dict[str, int | float] = defaultdict(int)
        for (_mode, model), counts in self.models.items():
            out[model] += counts["requests"]
        return out

    def byok_output(self, users: list[dict]) -> dict:
        """The ``byok`` dashboard section (local BYOK in Copilot CLI and the Copilot app)."""
        return {
            "available": self.byok_available,
            "total_requests": sum(v["requests"] for v in self.kinds.values()),
            "cli_requests": self.cli_requests,
            "app_requests": self.app_requests,
            "active_users": len(users),
            "kinds": [{"byok_kind": kind, "surface": surface, **counts}
                      for (kind, surface), counts in sorted(self.kinds.items(), key=lambda x: -x[1]["requests"])],
            "daily": [self.byok_daily[day] for day in sorted(self.byok_daily)],
            "users": users,
        }


def byok_users(load: Loader, selected_orgs: list[str], member_filter: Container[str] | None,
               date_from: str = "", date_to: str = "") -> list[dict]:
    """Users with local BYOK activity in the range, from user-level records.

    ``cli_requests``/``app_requests`` are the user's whole Copilot CLI and Copilot
    app request counts, which the BYOK requests are a subset of.
    """
    agg: dict[str, dict] = {}
    seen: set[tuple[str, str]] = set()
    for org_name in selected_orgs:
        uu = load("usage_users", org_name)
        if not isinstance(uu, dict):
            continue
        for rec in uu.get("records", []) or []:
            login = rec.get("user_login", "")
            if not login or not in_range(rec.get("day", ""), date_from, date_to):
                continue
            if member_filter is not None and login.lower() not in member_filter:
                continue
            # A user in several orgs appears with the same activity in each org's
            # report; count every (user, day) once.
            key = (login.lower(), rec.get("day", ""))
            if key in seen:
                continue
            seen.add(key)
            entries = [e for e in rec.get("totals_by_local_byok") or [] if isinstance(e, dict)]
            requests = sum(num(e.get("request_count")) for e in entries)
            u = agg.setdefault(login.lower(), {"user": login, "byok_requests": 0, "byok_days": set(),
                                       "cli_requests": 0, "app_requests": 0, "kinds": set()})
            u["byok_requests"] += requests
            u["cli_requests"] += num((rec.get("totals_by_cli") or {}).get("request_count"))
            u["app_requests"] += num((rec.get("totals_by_copilot_app") or {}).get("request_count"))
            if rec.get("used_local_byok") is True or requests > 0:
                u["byok_days"].add(rec.get("day", ""))
            u["kinds"].update(e.get("byok_kind") or "unknown" for e in entries)
    users = [{**u, "byok_days": len(u["byok_days"]), "kinds": sorted(u["kinds"])}
             for u in agg.values() if u["byok_days"]]
    return sorted(users, key=lambda u: -u["byok_requests"])


def aggregate(load: Loader, scopes: list[str], member_filter: Container[str] | None,
              date_from: str = "", date_to: str = "") -> RoutingByokAgg:
    """Aggregate routing and BYOK over org/enterprise scopes, without double counting.

    A user who belongs to several organizations appears, with the same activity,
    in every one of those organizations' user-level reports, and the aggregated
    org reports add that activity up once per organization. So:

    * one scope and no member filter: the aggregated ``usage`` report (exact);
    * otherwise: user-level ``usage_users`` records, each (user, day) counted once
      across all scopes. A scope without a user-level report falls back to its
      aggregated report when no member filter is set.
    """
    agg = RoutingByokAgg()
    if member_filter is None and len(scopes) == 1:
        _add_aggregated(agg, load(USAGE, scopes[0]), date_from, date_to)
        return agg
    seen: set[tuple[str, str]] = set()
    for scope in scopes:
        report = load(USAGE_USERS, scope)
        records = report.get("records") if isinstance(report, dict) else None
        if not records:
            if member_filter is None:
                _add_aggregated(agg, load(USAGE, scope), date_from, date_to)
            continue
        for rec in records:
            login = (rec.get("user_login") or "").lower()
            day = rec.get("day", "")
            if not login or not in_range(day, date_from, date_to):
                continue
            if member_filter is not None and login not in member_filter:
                continue
            if (login, day) in seen:
                continue
            seen.add((login, day))
            agg.add(rec, day, user_level=True)
    return agg


USAGE, USAGE_USERS = "usage", "usage_users"


def _add_aggregated(agg: RoutingByokAgg, report, date_from: str, date_to: str) -> None:
    if not isinstance(report, dict):
        return
    for rec in report.get("records", []) or []:
        for dt in rec.get("day_totals", []) or []:
            day = dt.get("day", "")
            if in_range(day, date_from, date_to):
                agg.add(dt, day, user_level=False)


def credits_by_mode(load: Loader, scopes: list[str], date_from: str = "",
                    date_to: str = "") -> tuple[dict[str, float], str]:
    """AI credits per routing mode from the cached billing API data, and its period.

    Billing is per calendar month with no day dimension, so a month is either
    wholly in or wholly out of the range (as on the dashboard).
    """
    out: dict[str, float] = defaultdict(float)
    period = ""
    for scope in scopes:
        pr = load("ai_credits", scope)
        if not isinstance(pr, dict):
            continue
        tp = pr.get("timePeriod") or {}
        if not (tp.get("year") and tp.get("month")):
            continue
        label = f"{tp['year']}-{int(tp['month']):02d}"
        if (date_from and label < date_from[:7]) or (date_to and label > date_to[:7]):
            continue
        period = label
        for item in pr.get("usageItems", []) or []:
            out[billing_route(item.get("model", "unknown"))[0]] += item.get("grossQuantity", 0)
    return dict(out), period
