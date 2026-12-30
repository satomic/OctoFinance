"""Scheduled budget changes: a plan sets a GitHub budget to other amounts at set times.

A plan belongs to one budget and has ordered steps. Each step sets an amount, or
puts back the amount the budget had before the plan first changed it
(``"amount": null``). The steps run once, or as a cycle every week or month; a
cycle starts with the first step and each later step runs at its next possible
time after the one before it, so "5 days before month end" followed by "day 1"
spans two months.

Stored in ``data/budget_schedules.json`` as ``{"schedules": [plan]}``:

    {"id", "enterprise", "note", "timezone", "repeat": "once" | "weekly" | "monthly",
     "target": {"type": "user", "login"} | {"type": "budget", "budget_id", "scope", "name"},
     "steps": [{"at": "YYYY-MM-DDTHH:MM", "amount"}]                       once
              [{"day": 0 to 6 (Monday first), "time": "HH:MM", "amount"}]  weekly
              [{"day": 1 to 31 or -1 (last day) to -10, "time", "amount"}] monthly
     "until": "YYYY-MM-DD" | "",        last day on which a cycle may start
     "authority": {"admin": bool, "login", "auth_type", "org"},   whose rights the plan uses
     "status": "active" | "paused" | "completed",
     "next": {"at": UTC ISO, "step": index} | null,
     "original": {"amount": number | null},   present while a changed budget may be put back
     "retry": {"attempts", "at", "error"},    present while a step keeps failing
     "history": [{"at", "scheduled_for", "step", "status", "amount", "previous_amount", "error"}],
     "created_by", "created_at", "updated_by", "updated_at"}

Times are wall-clock times in the plan's time zone. After downtime only the
latest overdue step runs; the ones it replaces are recorded as missed. A step
that fails is retried until the next one is due.
"""

from __future__ import annotations

import asyncio
import fcntl
import json
import logging
import os
import re
import tempfile
import uuid
from calendar import monthrange
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from itertools import islice
from zoneinfo import ZoneInfo

from ..config import DATA_DIR
from . import audit_log

logger = logging.getLogger(__name__)

SCHEDULES_FILE = DATA_DIR / "budget_schedules.json"

REPEAT_ONCE = "once"
REPEAT_WEEKLY = "weekly"
REPEAT_MONTHLY = "monthly"

ACTIVE = "active"
PAUSED = "paused"
COMPLETED = "completed"

MAX_STEPS = 12
MAX_HISTORY = 50
MAX_YEARS_AHEAD = 5
EARLIEST_MONTH_END_DAY = -10
CHECK_SECONDS = 20
RETRY_MINUTES = (1, 5, 15, 30, 60)

_CLOCK = re.compile(r"([01]\d|2[0-3]):[0-5]\d")

Occurrence = tuple[datetime, int]


class ScheduleError(ValueError):
    """A rejected plan; the message is the code the UI translates."""


class Blocked(Exception):
    """A step that must not run (rights or limit); it is skipped, not retried."""


@dataclass(frozen=True)
class Operations:
    """GitHub access for plans. Every function may raise; ``Blocked`` skips the step."""

    # The budget as GitHub reports it now, None when a user has no individual budget.
    read: Callable[[dict], Awaitable[dict | None]]
    # Refuses an amount the plan's authority may not set (only asked for increases).
    check: Callable[[dict, float], Awaitable[None]]
    # Writes the amount; None removes the individual budget the plan had created.
    write: Callable[[dict, dict | None, float | None], Awaitable[None]]


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def load_schedules() -> list[dict]:
    if not SCHEDULES_FILE.exists():
        return []
    with SCHEDULES_FILE.open(encoding="utf-8") as stream:
        return json.load(stream)["schedules"]


def get_schedule(schedule_id: str) -> dict | None:
    return next((plan for plan in load_schedules() if plan["id"] == schedule_id), None)


def _update(change):
    SCHEDULES_FILE.parent.mkdir(parents=True, exist_ok=True)
    with SCHEDULES_FILE.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        schedules = load_schedules()
        result = change(schedules)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=SCHEDULES_FILE.parent, delete=False) as stream:
            temporary_path = stream.name
            json.dump({"schedules": schedules}, stream, indent=2, ensure_ascii=False)
        try:
            os.replace(temporary_path, SCHEDULES_FILE)
        finally:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)
        return result


def _update_schedule(schedule_id: str, change) -> dict:
    def apply(schedules: list[dict]) -> dict:
        plan = next((item for item in schedules if item["id"] == schedule_id), None)
        if plan is None:
            raise ScheduleError("schedule_not_found")
        change(plan)
        return plan
    return _update(apply)


def target_key(plan: dict) -> tuple[str, str, str]:
    target = plan["target"]
    name = target["login"].lower() if target["type"] == "user" else str(target["budget_id"])
    return plan["enterprise"].lower(), target["type"], name


# ---------------------------------------------------------------------------
# Times
# ---------------------------------------------------------------------------

def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _to_utc(day: date, clock: str, zone: ZoneInfo) -> datetime:
    hour, minute = clock.split(":")
    return datetime(day.year, day.month, day.day, int(hour), int(minute), tzinfo=zone).astimezone(timezone.utc)


def _month_day(month_index: int, day: int) -> date:
    """``day`` of a month counted from year 0; short months use their last day."""
    year, month = month_index // 12, month_index % 12 + 1
    last = monthrange(year, month)[1]
    return date(year, month, min(day, last) if day > 0 else last + 1 + day)


def _cycles(plan: dict, around: datetime) -> Iterator[list[Occurrence]]:
    """The plan's cycles in order, from the one that can still be running at ``around``."""
    zone = ZoneInfo(plan["timezone"])
    steps = plan["steps"]
    if plan["repeat"] == REPEAT_ONCE:
        yield [(_to_utc(date.fromisoformat(step["at"][:10]), step["at"][11:], zone), index)
               for index, step in enumerate(steps)]
        return
    monthly = plan["repeat"] == REPEAT_MONTHLY
    today = around.astimezone(zone).date()
    monday = today - timedelta(days=today.weekday())

    def day_of(period: int, step: dict) -> date:
        return _month_day(period, step["day"]) if monthly else monday + timedelta(days=7 * period + step["day"])

    start = (today.year * 12 + today.month - 1 if monthly else 0) - 1
    while True:
        first_day = day_of(start, steps[0])
        if plan["until"] and first_day.isoformat() > plan["until"]:
            return
        cycle = [(_to_utc(first_day, steps[0]["time"], zone), 0)]
        period = start
        for index, step in enumerate(steps[1:], start=1):
            at = _to_utc(day_of(period, step), step["time"], zone)
            if at <= cycle[-1][0]:
                period += 1
                at = _to_utc(day_of(period, step), step["time"], zone)
            cycle.append((at, index))
        yield cycle
        start += 1


def occurrences_after(plan: dict, moment: datetime) -> Iterator[Occurrence]:
    for cycle in _cycles(plan, moment):
        yield from (occurrence for occurrence in cycle if occurrence[0] > moment)


def _first_run(plan: dict, now: datetime, start_now: bool) -> Occurrence | None:
    """The first step of the next cycle, or with ``start_now`` the step that applies at this moment."""
    for cycle in _cycles(plan, now):
        if cycle[0][0] > now:
            return cycle[0]
        if start_now and (plan["repeat"] == REPEAT_ONCE or cycle[-1][0] > now):
            return next(occurrence for occurrence in reversed(cycle) if occurrence[0] <= now)
    return None


def _in_order(cycle: list[Occurrence]) -> bool:
    return all(earlier[0] < later[0] for earlier, later in zip(cycle, cycle[1:]))


def _check_times(plan: dict, now: datetime) -> None:
    if plan["repeat"] == REPEAT_ONCE:
        cycle = next(_cycles(plan, now))
        if not _in_order(cycle):
            raise ScheduleError("steps_order")
        if cycle[-1][0].year > now.year + MAX_YEARS_AHEAD:
            raise ScheduleError("invalid_step")
        return
    # 14 months include every length of month there is in a year.
    cycles = list(islice(_cycles({**plan, "until": ""}, now), 14))
    if any(not _in_order(cycle) or cycle[-1][0] >= following[0][0] for cycle, following in zip(cycles, cycles[1:])):
        raise ScheduleError("steps_overlap")


def _checked_step(step: dict, repeat: str) -> dict:
    if repeat == REPEAT_ONCE:
        fields = {"at": step["at"]}
        clock = step["at"][11:]
        valid = step["at"][10:11] == "T" and _is_date(step["at"][:10])
    else:
        fields = {"day": step["day"], "time": step["time"]}
        clock, day = step["time"], step["day"]
        valid = (0 <= day <= 6 if repeat == REPEAT_WEEKLY
                 else 1 <= day <= 31 or EARLIEST_MONTH_END_DAY <= day <= -1)
    if not valid or not _CLOCK.fullmatch(clock):
        raise ScheduleError("invalid_step")
    return {**fields, "amount": step["amount"]}


def _is_date(text: str) -> bool:
    try:
        return date.fromisoformat(text).isoformat() == text
    except ValueError:
        return False


def build_definition(raw: dict, now: datetime, existing: dict | None = None) -> dict:
    """Validate what the user entered: when and how the budget changes.

    ``raw`` has repeat, timezone, steps, until, start_now and note. Steps of a
    one-time plan must lie ahead, except those an ``existing`` plan already has.
    """
    try:
        zone = ZoneInfo(raw["timezone"])
    except (KeyError, ValueError, OSError):
        raise ScheduleError("invalid_timezone") from None
    once = raw["repeat"] == REPEAT_ONCE
    if not 1 <= len(raw["steps"]) <= MAX_STEPS:
        raise ScheduleError("invalid_step")
    steps = [dict(step) for step in raw["steps"]]
    if once and raw["start_now"]:
        steps[0]["at"] = now.astimezone(zone).strftime("%Y-%m-%dT%H:%M")
    steps = [_checked_step(step, raw["repeat"]) for step in steps]
    if steps[0]["amount"] is None:
        raise ScheduleError("restore_first")
    until = "" if once else raw["until"]
    if until and not _is_date(until):
        raise ScheduleError("invalid_until")
    definition = {
        "repeat": raw["repeat"], "timezone": raw["timezone"], "steps": steps, "until": until, "note": raw["note"].strip(),
    }
    _check_times(definition, now)
    if once and not raw["start_now"]:
        known = existing["steps"] if existing and existing["timezone"] == raw["timezone"] else []
        if any(at <= now and steps[index] not in known for at, index in next(_cycles(definition, now))):
            raise ScheduleError("step_in_past")
    return definition


def _as_next(occurrence: Occurrence | None) -> dict | None:
    return {"at": occurrence[0].isoformat(), "step": occurrence[1]} if occurrence else None


def upcoming(definition: dict, following: dict | None, count: int = 6) -> list[dict]:
    if not following:
        return []
    first = (datetime.fromisoformat(following["at"]), following["step"])
    return [
        {"at": at.isoformat(), "step": index, "amount": definition["steps"][index]["amount"]}
        for at, index in [first, *islice(occurrences_after(definition, first[0]), count - 1)]
    ]


def _following(definition: dict, now: datetime, start_now: bool, existing: dict | None = None) -> dict:
    """What runs first. A cycle that already changed the budget goes on with its remaining steps."""
    if existing and "original" in existing and not start_now:
        first = next(occurrences_after(definition, now), None)
    else:
        first = _first_run(definition, now, start_now) or (existing and next(occurrences_after(definition, now), None))
    if not first:
        raise ScheduleError("nothing_to_run")
    return _as_next(first)


def preview(raw: dict, existing: dict | None = None) -> list[dict]:
    now = _utc_now()
    definition = build_definition(raw, now, existing)
    return upcoming(definition, _following(definition, now, raw["start_now"], existing))


def describe(plan: dict) -> dict:
    return {**plan, "upcoming": upcoming(plan, plan["next"]), "history": plan["history"][::-1]}


# ---------------------------------------------------------------------------
# Changing plans
# ---------------------------------------------------------------------------

# Held while a step runs, so a plan is never changed halfway through one.
_running = asyncio.Lock()


def _audit(action: str, actor: str, plan: dict, **details) -> None:
    target = plan["target"]
    described = {"login": target["login"]} if target["type"] == "user" else {
        "scope": target["scope"], "entity_name": target["name"], "budget_id": target["budget_id"],
    }
    audit_log.record(
        action, actor, schedule_id=plan["id"], enterprise=plan["enterprise"], **described,
        **{key: value for key, value in details.items() if value is not None},
    )


def _summary(plan: dict) -> dict:
    return {"repeat": plan["repeat"], "steps": plan["steps"], "timezone": plan["timezone"], "until": plan["until"] or None}


async def create_schedule(raw: dict, enterprise: str, target: dict, authority: dict, actor: str) -> dict:
    now = _utc_now()
    definition = build_definition(raw, now)
    plan = {
        "id": uuid.uuid4().hex[:12], "enterprise": enterprise, "target": target, **definition,
        "authority": authority, "status": ACTIVE, "next": _following(definition, now, raw["start_now"]), "history": [],
        "created_by": actor, "created_at": now.isoformat(), "updated_by": actor, "updated_at": now.isoformat(),
    }

    def change(schedules: list[dict]) -> None:
        if any(item["status"] != COMPLETED and target_key(item) == target_key(plan) for item in schedules):
            raise ScheduleError("schedule_exists")
        schedules.append(plan)
    async with _running:
        _update(change)
    _audit("budget_schedule_created", actor, plan, **_summary(plan))
    return plan


async def update_schedule(schedule_id: str, raw: dict, authority: dict, actor: str) -> dict:
    def change(plan: dict) -> None:
        now = _utc_now()
        if plan["status"] == COMPLETED:
            raise ScheduleError("schedule_completed")
        definition = build_definition(raw, now, plan)
        following = _following(definition, now, raw["start_now"], plan)
        plan.update({**definition, "authority": authority, "next": following,
                     "updated_by": actor, "updated_at": now.isoformat()})
        plan.pop("retry", None)
    async with _running:
        plan = _update_schedule(schedule_id, change)
    _audit("budget_schedule_updated", actor, plan, **_summary(plan))
    return plan


async def set_paused(schedule_id: str, paused: bool, actor: str) -> dict:
    """A resumed plan catches up: the step that should apply by then runs right away."""
    def change(plan: dict) -> None:
        if plan["status"] == COMPLETED:
            raise ScheduleError("schedule_completed")
        plan.update({"status": PAUSED if paused else ACTIVE, "updated_by": actor, "updated_at": _utc_now().isoformat()})
    async with _running:
        plan = _update_schedule(schedule_id, change)
    _audit("budget_schedule_paused" if paused else "budget_schedule_resumed", actor, plan)
    return plan


async def delete_schedule(schedule_id: str, restore: bool, operations: Operations, actor: str) -> None:
    """Delete a plan; with ``restore`` the budget first goes back to its amount before the plan."""
    async with _running:
        plan = get_schedule(schedule_id)
        if plan is None:
            raise ScheduleError("schedule_not_found")
        restored = None
        if restore and "original" in plan:
            current = await operations.read(plan)
            restored = plan["original"]["amount"]
            if _amount(current) != restored:
                await operations.write(plan, current, restored)

        def change(schedules: list[dict]) -> None:
            schedules[:] = [item for item in schedules if item["id"] != schedule_id]
        _update(change)
    _audit("budget_schedule_deleted", actor, plan, restored_amount=restored)


# ---------------------------------------------------------------------------
# Running plans
# ---------------------------------------------------------------------------

def _amount(budget: dict | None) -> float | None:
    return float(budget.get("budget_amount") or 0) if budget else None


async def _apply_step(plan: dict, step: dict, operations: Operations) -> dict:
    """Bring the budget to the step's amount. Returns the outcome for the history."""
    current = await operations.read(plan)
    previous = _amount(current)
    amount = step["amount"]
    if amount is None:
        if "original" not in plan:
            return {"status": "skipped", "error": "nothing_to_restore", "previous_amount": previous}
        amount = plan["original"]["amount"]
    else:
        if previous is None or amount > previous:
            await operations.check(plan, amount)
        if "original" not in plan:
            # Saved before writing: after a crash in between, the changed amount must not count as the original.
            _update_schedule(plan["id"], lambda stored: stored.update({"original": {"amount": previous}}))
    if amount != previous:
        await operations.write(plan, current, amount)
    return {"status": "applied", "amount": amount, "previous_amount": previous}


async def _run_plan(plan: dict, operations: Operations, now: datetime) -> None:
    due = [(datetime.fromisoformat(plan["next"]["at"]), plan["next"]["step"])]
    for occurrence in occurrences_after(plan, due[0][0]):
        if occurrence[0] > now:
            break
        due.append(occurrence)
    at, index = due[-1]
    attempts = 0
    try:
        outcome = await _apply_step(plan, plan["steps"][index], operations)
    except Blocked as blocked:
        outcome = {"status": "blocked", "error": str(blocked)}
    except Exception as error:  # noqa: BLE001 - whatever went wrong, the step is tried again
        logger.warning("[budget-schedule] %s failed: %s", plan["id"], error)
        attempts = 1 + (plan.get("retry", {}).get("attempts", 0) if len(due) == 1 else 0)
        outcome = {"status": "failed", "error": str(error) or type(error).__name__}

    def entry(occurrence: Occurrence, result: dict) -> dict:
        return {"at": now.isoformat(), "scheduled_for": occurrence[0].isoformat(), "step": occurrence[1], **result}

    def finish(stored: dict) -> None:
        retry = stored.pop("retry", None)
        for position, replaced in enumerate(due[:-1]):
            gave_up = position == 0 and retry
            stored["history"].append(entry(
                replaced, {"status": "failed", "error": retry["error"]} if gave_up else {"status": "missed"}))
        if attempts:
            wait = RETRY_MINUTES[min(attempts, len(RETRY_MINUTES)) - 1]
            stored["next"] = _as_next((at, index))
            stored["retry"] = {
                "attempts": attempts, "at": (now + timedelta(minutes=wait)).isoformat(), "error": outcome["error"]}
        else:
            stored["history"].append(entry((at, index), outcome))
            if plan["steps"][index]["amount"] is None or index == len(plan["steps"]) - 1:
                stored.pop("original", None)
            stored["next"] = _as_next(next(occurrences_after(plan, at), None))
            if stored["next"] is None:
                stored["status"] = COMPLETED
        stored["history"] = stored["history"][-MAX_HISTORY:]
    _update_schedule(plan["id"], finish)
    if attempts <= 1:
        _audit("budget_schedule_run", plan["updated_by"], plan, amount=outcome.get("amount"),
               previous_amount=outcome.get("previous_amount"), result=outcome["status"],
               success=outcome["status"] in ("applied", "skipped"), error=outcome.get("error"))


def _due_at(plan: dict) -> datetime:
    """A failed step waits for its next attempt, but not beyond the step after it."""
    following = datetime.fromisoformat(plan["next"]["at"])
    if "retry" not in plan:
        return following
    attempt = datetime.fromisoformat(plan["retry"]["at"])
    replacement = next(occurrences_after(plan, following), None)
    return min(attempt, replacement[0]) if replacement else attempt


@contextmanager
def _only_process():
    """Whether no other backend process on this data directory is running plans."""
    with SCHEDULES_FILE.with_name("budget_schedules_run.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            alone = True
        except OSError:
            alone = False
        yield alone


async def run_due(operations: Operations, now: datetime | None = None) -> None:
    if not SCHEDULES_FILE.exists():
        return
    async with _running:
        now = now or _utc_now()
        with _only_process() as alone:
            if not alone:
                return
            for plan in load_schedules():
                if plan["status"] == ACTIVE and _due_at(plan) <= now:
                    await _run_plan(plan, operations, now)


async def run_forever(operations: Operations) -> None:
    while True:
        try:
            await run_due(operations)
        except Exception:  # noqa: BLE001
            logger.exception("[budget-schedule] Run failed")
        await asyncio.sleep(CHECK_SECONDS)
