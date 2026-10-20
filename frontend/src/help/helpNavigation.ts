import { useEffect, useRef } from "react";

/**
 * In-app navigation links, written as `#/<section>/<item>` (e.g. `#/dashboard/costcenter`).
 *
 * The help assistant puts them in its answers as Markdown links; the layout that is
 * on screen (admin workspace or personal portal) registers a handler that switches
 * to the page and highlights the element marked `data-help-anchor="<section>/<item>"`.
 * The same links also work as a URL hash, so they can be pasted into the address bar.
 *
 * The model learns the targets from docs/assistant/octofinance-help-guide.md
 * ("Navigation links"); keep the two in sync.
 */

const NAV_EVENT = "octofinance:navigate";
const FLASH_CLASS = "help-anchor-flash";

/** Returns true when the path was recognized and acted on. */
export type NavHandler = (path: string[]) => boolean;

interface NavDetail {
  path: string[];
  handled: boolean;
}

/** `#/dashboard/costcenter` -> ["dashboard", "costcenter"]; null when it is not an in-app link. */
export function parseNavTarget(href: string | undefined): string[] | null {
  const m = /^#\/([a-z0-9/_-]+)$/i.exec((href ?? "").trim());
  if (!m) return null;
  const path = m[1].toLowerCase().split("/").filter(Boolean);
  return path.length ? path : null;
}

/** Dispatches a link to the current layout. Returns false if no layout could open it. */
export function navigateTo(href: string): boolean {
  const path = parseNavTarget(href);
  if (!path) return false;
  const detail: NavDetail = { path, handled: false };
  window.dispatchEvent(new CustomEvent<NavDetail>(NAV_EVENT, { detail }));
  return detail.handled;
}

/** Registers the layout's handler for navigation links and for `#/...` URL hashes. */
export function useNavigationHandler(handler: NavHandler) {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    const onNavigate = (e: Event) => {
      const detail = (e as CustomEvent<NavDetail>).detail;
      if (!detail.handled && handlerRef.current(detail.path)) detail.handled = true;
    };
    const onHash = () => {
      const hash = window.location.hash;
      if (!parseNavTarget(hash)) return;
      // Consume the hash so the same link can be followed again later
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      navigateTo(hash);
    };
    window.addEventListener(NAV_EVENT, onNavigate);
    window.addEventListener("hashchange", onHash);
    onHash();
    return () => {
      window.removeEventListener(NAV_EVENT, onNavigate);
      window.removeEventListener("hashchange", onHash);
    };
  }, []);
}

/**
 * Scrolls to and briefly highlights `[data-help-anchor=anchor]`. The element may only
 * appear once the new view or panel has rendered, so it is polled for a moment.
 */
export function flashAnchor(anchor: string) {
  const deadline = Date.now() + 3000;
  const attempt = () => {
    const el = document.querySelector<HTMLElement>(`[data-help-anchor="${CSS.escape(anchor)}"]`);
    if (!el) {
      if (Date.now() < deadline) window.setTimeout(attempt, 100);
      return;
    }
    el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    el.classList.remove(FLASH_CLASS);
    void el.offsetWidth; // restart the animation when the same link is clicked twice
    el.classList.add(FLASH_CLASS);
    window.setTimeout(() => el.classList.remove(FLASH_CLASS), 2600);
  };
  window.setTimeout(attempt, 60);
}
