import { useCallback, useEffect, useMemo, useState } from "react";
import type { BudgetSchedule, ScheduleDefinition, ScheduledChange } from "../types";

export interface ScheduleFailure {
  code?: string;
  limit?: unknown;
}

/** Where plans are kept: all budgets of an enterprise (administrators) or those of one organization. */
export interface ScheduleSource {
  enterprise?: string;
  org?: string;
}

export interface ScheduleApi {
  schedules: BudgetSchedule[];
  failed: boolean;
  reload: () => Promise<void>;
  preview: (definition: ScheduleDefinition, scheduleId: string, signal: AbortSignal) => Promise<ScheduledChange[] | ScheduleFailure>;
  /** The write calls return null on success. */
  create: (definition: ScheduleDefinition, target: { login?: string; budget_id?: string }) => Promise<ScheduleFailure | null>;
  update: (id: string, definition: ScheduleDefinition) => Promise<ScheduleFailure | null>;
  setPaused: (id: string, paused: boolean) => Promise<ScheduleFailure | null>;
  remove: (id: string, restore: boolean) => Promise<ScheduleFailure | null>;
}

const POLL_MS = 60_000;

async function send(url: string, method: string, body?: object, signal?: AbortSignal): Promise<{ ok: boolean; data: unknown }> {
  const response = await fetch(url, {
    method, signal,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: response.ok, data: await response.json().catch(() => ({})) };
}

function failureOf(data: unknown): ScheduleFailure {
  const detail = (data as { detail?: unknown })?.detail;
  return detail && typeof detail === "object" && !Array.isArray(detail) ? detail as ScheduleFailure : {};
}

/** Scheduled budget changes. `refreshKey` reloads them; `onChanged` runs after every accepted change. */
export function useBudgetSchedules({ enterprise, org }: ScheduleSource, refreshKey: unknown, onChanged: () => void): ScheduleApi {
  const [schedules, setSchedules] = useState<BudgetSchedule[]>([]);
  const [failed, setFailed] = useState(false);
  const base = org ? "/api/me/owned-org/budget-schedules" : "/api/data/budget-schedules";
  const query = org ? `?${new URLSearchParams({ org })}` : enterprise ? `?${new URLSearchParams({ enterprise })}` : "";

  const reload = useCallback(async () => {
    if (!query) return;
    try {
      const { ok, data } = await send(base + query, "GET");
      if (ok) setSchedules((data as { schedules: BudgetSchedule[] }).schedules);
      setFailed(!ok);
    } catch {
      setFailed(true);
    }
  }, [base, query]);

  useEffect(() => {
    const first = window.setTimeout(reload);
    const timer = window.setInterval(reload, POLL_MS);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [reload, refreshKey]);

  return useMemo(() => {
    const write = async (url: string, method: string, body?: object): Promise<ScheduleFailure | null> => {
      const { ok, data } = await send(url, method, body).catch(() => ({ ok: false, data: {} }));
      await reload();
      if (!ok) return failureOf(data);
      onChanged();
      return null;
    };
    const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
    return {
      schedules, failed, reload,
      preview: async (definition, scheduleId, signal) => {
        const { ok, data } = await send(`${base}/preview${query}`, "POST", { ...definition, schedule_id: scheduleId }, signal);
        return ok ? (data as { upcoming: ScheduledChange[] }).upcoming : failureOf(data);
      },
      create: (definition, target) => write(base, "POST", { ...definition, ...target, ...(org ? { org } : { enterprise }) }),
      update: (id, definition) => write(one(id) + query, "PUT", definition),
      setPaused: (id, paused) => write(`${one(id)}/pause${query}`, "POST", { paused }),
      remove: (id, restore) => write(`${one(id)}${query}${query ? "&" : "?"}restore=${restore}`, "DELETE"),
    };
  }, [base, query, enterprise, org, schedules, failed, reload, onChanged]);
}
