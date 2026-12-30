import { useEffect, useState } from "react";

const CHANGED_EVENT = "octofinance:requests-changed";
const POLL_MS = 60_000;

/** Call after a request was submitted, reviewed or withdrawn, so the badges update at once. */
export function notifyRequestsChanged() {
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

/** Runs `check` now, every minute, when the window gets focus and after a request changed. */
export function useRequestPolling(check: () => void) {
  useEffect(() => {
    check();
    const timer = window.setInterval(check, POLL_MS);
    window.addEventListener("focus", check);
    window.addEventListener(CHANGED_EVENT, check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener(CHANGED_EVENT, check);
    };
  }, [check]);
}

async function fetchPendingCount(): Promise<number | null> {
  try {
    const response = await fetch("/api/budget-requests?status=pending");
    return response.ok ? (await response.json()).summary.pending : null;
  } catch {
    return null;
  }
}

/** Number of requests waiting for an administrator. */
export function usePendingRequestCount(): number {
  const [count, setCount] = useState(0);
  const [check] = useState(() => () => {
    fetchPendingCount().then((pending) => { if (pending !== null) setCount(pending); });
  });
  useRequestPolling(check);
  return count;
}
