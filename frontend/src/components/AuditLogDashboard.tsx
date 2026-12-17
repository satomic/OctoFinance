import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../contexts/I18nContext";
import {
  CATEGORY_COLORS, CATEGORY_ORDER, DETAIL_FIELDS, HIDDEN_FIELDS,
  categoryOf, describe, humanize, isFailure, type AuditCategory, type AuditEntry,
} from "../utils/auditLog";

interface Props {
  refreshKey: number;
}

interface AuditResponse {
  entries: AuditEntry[];
  total: number;
  actions: string[];
  actors: string[];
}

const PAGE_SIZE = 100;
const BUDGET_SCOPES = ["enterprise", "organization", "repository", "cost_center", "multi_user_customer", "user"];

/** Administrator page: who changed what, as readable sentences. Reads /api/data/audit-log. */
export function AuditLogDashboard({ refreshKey }: Props) {
  const { t, lang } = useI18n();
  const tr = t as (key: string) => string;
  const [category, setCategory] = useState<AuditCategory | "">("");
  const [actor, setActor] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [data, setData] = useState<AuditResponse | null>(null);
  const [knownActions, setKnownActions] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loadedAt, setLoadedAt] = useState(0);
  const actionFilter = category ? knownActions.filter((name) => categoryOf(name) === category).join(",") || "__none__" : "";
  const requestKey = JSON.stringify([actionFilter, actor, since, until, search, offset, reload, refreshKey]);
  const [loadedKey, setLoadedKey] = useState("");
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ action: actionFilter, actor, since, until, q: search, limit: String(PAGE_SIZE), offset: String(offset) });
    fetch(`/api/data/audit-log?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(t("auditLog.loadFailed"));
        const result: AuditResponse = await response.json();
        setData(result);
        setKnownActions(result.actions);
        setLoadedAt(Date.now());
        setError("");
      })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoadedKey(requestKey); });
    return () => controller.abort();
  }, [actionFilter, actor, since, until, search, offset, requestKey, t]);

  const filter = (apply: () => void) => { apply(); setOffset(0); setExpanded(null); };
  const money = (value: number) => new Intl.NumberFormat(lang, { style: "currency", currency: "USD" }).format(value);
  const relative = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  const ago = (date: Date) => {
    const seconds = (date.getTime() - loadedAt) / 1000;
    const units: [Intl.RelativeTimeFormatUnit, number][] = [["day", 86400], ["hour", 3600], ["minute", 60]];
    for (const [unit, size] of units) if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
    return relative.format(0, "minute");
  };
  const dayLabel = (date: Date) => date.toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric", weekday: "short" });

  // Fill a sentence template, showing placeholder values in bold.
  const budgetScopeLabel = (scope: string) =>
    BUDGET_SCOPES.includes(scope) ? tr(`budgetsDash.scope.${scope}`) : scope;
  const sentence = (entry: AuditEntry): ReactNode => {
    const { key, params } = describe(entry, money, budgetScopeLabel);
    if (!key) return humanize(entry.action);
    return tr(key).split(/(\{\w+\})/).map((part, index) => {
      const name = part.match(/^\{(\w+)\}$/)?.[1];
      return name ? <strong key={index}>{params[name] || "—"}</strong> : <Fragment key={index}>{part}</Fragment>;
    });
  };

  const fieldValue = (value: unknown): string => {
    if (typeof value === "boolean") return t(value ? "auditLog.yes" : "auditLog.no");
    if (Array.isArray(value)) return value.map((item) => (typeof item === "object" ? JSON.stringify(item) : String(item))).join(", ");
    if (value && typeof value === "object") return JSON.stringify(value);
    return String(value);
  };

  const detailRows = (entry: AuditEntry) => {
    const known = DETAIL_FIELDS.filter((field) => entry[field] !== undefined && entry[field] !== null && entry[field] !== "")
      .map((field) => [tr(`auditLog.field.${field}`), field === "amount" && typeof entry.amount === "number" ? money(entry.amount) : fieldValue(entry[field])]);
    const others = Object.entries(entry)
      .filter(([key, value]) => !HIDDEN_FIELDS.has(key) && !(DETAIL_FIELDS as readonly string[]).includes(key) && value !== null && value !== undefined && value !== "")
      .map(([key, value]) => [humanize(key), fieldValue(value)]);
    return [...known, ...others];
  };

  const entries = data?.entries ?? [];
  const total = data?.total ?? 0;

  return (
    <div className="csv-dashboard">
      <div className="csv-filters">
        <div className="org-dropdown" style={{ minWidth: 170 }}>
          <select className="cc-native-select" aria-label={t("auditLog.colCategory")} value={category} onChange={(event) => filter(() => setCategory(event.target.value as AuditCategory | ""))}>
            <option value="">{t("auditLog.allCategories")}</option>
            {CATEGORY_ORDER.map((name) => <option key={name} value={name}>{tr(`auditLog.cat.${name}`)}</option>)}
          </select>
        </div>
        <div className="org-dropdown" style={{ minWidth: 160 }}>
          <select className="cc-native-select" aria-label={t("auditLog.colActor")} value={actor} onChange={(event) => filter(() => setActor(event.target.value))}>
            <option value="">{t("auditLog.allActors")}</option>
            {(data?.actors ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </div>
        <div className="dashboard-filter-group">
          <input type="date" className="dashboard-date-input" aria-label={t("auditLog.since")} value={since} onChange={(event) => filter(() => setSince(event.target.value))} />
          <span className="dashboard-date-sep">—</span>
          <input type="date" className="dashboard-date-input" aria-label={t("auditLog.until")} value={until} onChange={(event) => filter(() => setUntil(event.target.value))} />
        </div>
        <input
          type="text"
          className="cc-search-input"
          placeholder={t("auditLog.search")}
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          onBlur={() => filter(() => setSearch(searchInput.trim()))}
          onKeyDown={(event) => { if (event.key === "Enter") filter(() => setSearch(searchInput.trim())); }}
        />
        <button className="btn btn-small" style={{ marginLeft: "auto" }} disabled={loading} onClick={() => setReload((value) => value + 1)}>
          {loading ? t("loading") : `⟳ ${t("ccOwner.refresh")}`}
        </button>
      </div>
      <p className="cc-owner-setting-description">{t("auditLog.description")}</p>
      {error && <div className="settings-error" role="alert">{error}</div>}
      {data && !entries.length ? <div className="dashboard-empty">{t("auditLog.empty")}</div> : data && (
        <div className="cc-table-wrap"><table className="cc-table">
          <thead><tr>
            <th className="cc-th" style={{ width: 110 }}>{t("auditLog.colTime")}</th>
            <th className="cc-th" style={{ width: 170 }}>{t("auditLog.colActor")}</th>
            <th className="cc-th" style={{ width: 120 }}>{t("auditLog.colCategory")}</th>
            <th className="cc-th">{t("auditLog.colEvent")}</th>
          </tr></thead>
          <tbody>{entries.map((entry, index) => {
            const date = new Date(entry.timestamp);
            const previous = index > 0 ? new Date(entries[index - 1].timestamp) : null;
            const newDay = !previous || previous.toDateString() !== date.toDateString();
            const cat = categoryOf(entry.action);
            const failed = isFailure(entry);
            const isOpen = expanded === index;
            return <Fragment key={`${entry.timestamp}-${index}`}>
              {newDay && <tr><td colSpan={4} className="cc-td" style={{ background: "var(--bg-tertiary)", fontWeight: 600, fontSize: 12, color: "var(--text-secondary)" }}>{dayLabel(date)}</td></tr>}
              <tr className="cc-table-row" style={{ cursor: "pointer" }} onClick={() => setExpanded(isOpen ? null : index)} aria-expanded={isOpen}>
                <td className="cc-td" title={date.toLocaleString(lang)}>
                  <div>{date.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })}</div>
                  <div className="cc-user-muted" style={{ fontSize: 11 }}>{ago(date)}</div>
                </td>
                <td className="cc-td">
                  {entry.actor
                    ? <div className="cc-member-info"><span className="cc-member-avatar" aria-hidden="true" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, background: "var(--bg-tertiary)" }}>{entry.actor.slice(0, 2).toUpperCase()}</span><strong>{entry.actor}</strong></div>
                    : <span className="cc-muted">{t("auditLog.notRecorded")}</span>}
                </td>
                <td className="cc-td">
                  <span className="dash-badge" style={{ color: CATEGORY_COLORS[cat], borderColor: CATEGORY_COLORS[cat], background: "transparent" }}>{tr(`auditLog.cat.${cat}`)}</span>
                </td>
                <td className="cc-td">
                  <span style={{ marginRight: 8 }}>{isOpen ? "▾" : "▸"}</span>
                  {sentence(entry)}
                  {failed && <span className="dash-badge" style={{ marginLeft: 8, color: "var(--danger, #f85149)", borderColor: "var(--danger, #f85149)", background: "transparent" }}>{t("auditLog.failed")}</span>}
                </td>
              </tr>
              {isOpen && <tr><td className="cc-td" colSpan={4} style={{ background: "var(--bg-secondary)" }}>
                <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "6px 16px", margin: "4px 0 8px 28px", fontSize: 13 }}>
                  {detailRows(entry).map(([label, value]) => <Fragment key={label}>
                    <dt className="cc-user-muted">{label}</dt>
                    <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{value}</dd>
                  </Fragment>)}
                  <dt className="cc-user-muted">{t("auditLog.colTime")}</dt>
                  <dd style={{ margin: 0 }}>{date.toLocaleString(lang)}</dd>
                </dl>
                <details style={{ marginLeft: 28 }}>
                  <summary className="cc-user-muted" style={{ cursor: "pointer", fontSize: 12 }}>{t("auditLog.rawData")}</summary>
                  <pre style={{ margin: "6px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12 }}>{JSON.stringify(entry, null, 2)}</pre>
                </details>
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table></div>
      )}
      {total > PAGE_SIZE && <div className="csv-filters">
        <span className="cc-user-muted">{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} / {total}</span>
        <button className="btn btn-small" disabled={loading || offset === 0} onClick={() => { setOffset(Math.max(0, offset - PAGE_SIZE)); setExpanded(null); }}>{t("auditLog.previous")}</button>
        <button className="btn btn-small" disabled={loading || offset + PAGE_SIZE >= total} onClick={() => { setOffset(offset + PAGE_SIZE); setExpanded(null); }}>{t("auditLog.next")}</button>
      </div>}
    </div>
  );
}
