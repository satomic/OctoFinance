import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useBudgetLimitText } from "../hooks/useBudgetLimitText";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { notifyRequestsChanged } from "../hooks/usePendingRequests";
import { statusBadgeClass } from "../utils/budgetRequests";
import { budgetMessageKey } from "../utils/budgetMessages";
import { OwnerSection } from "./OwnerShared";
import type { BudgetRequest, OwnerUserBudget } from "../types";

interface Props {
  org: string;
  /** Current budgets and limits of the members. */
  budgets: OwnerUserBudget[];
  /** Changes when the portal noticed another number of pending requests. */
  pending: number;
  onReviewed: () => void;
}

interface Draft {
  amount: string;
  comment: string;
  hardLimit: boolean;
}

/** Budget requests of an organization's members, reviewed by whoever manages its budgets. */
export function OrgBudgetRequests({ org, budgets, pending, onReviewed }: Props) {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  const limitText = useBudgetLimitText();
  const [data, setData] = useState<{ requests: BudgetRequest[]; can_review: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`/api/me/owned-org/budget-requests?${new URLSearchParams({ org })}`, { signal });
      if (!response.ok) throw new Error(String(response.status));
      setData(await response.json());
      setFailed(false);
    } catch {
      if (!signal?.aborted) setFailed(true);
    }
  }, [org]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load, pending]);

  const budgetOf = (login: string) => budgets.find((entry) => entry.login.toLowerCase() === login.toLowerCase());
  const draftOf = (request: BudgetRequest): Draft =>
    drafts[request.id] ?? { amount: String(request.requested_amount ?? ""), comment: "", hardLimit: true };
  const change = (request: BudgetRequest, fields: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [request.id]: { ...draftOf(request), ...fields } }));

  const review = async (request: BudgetRequest, decision: "approve" | "reject") => {
    const draft = draftOf(request);
    const amount = Number(draft.amount);
    const fail = (message: string) => setErrors((current) => ({ ...current, [request.id]: message }));
    if (decision === "approve" && (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001)) {
      fail(t("budgetReq.invalidAmount"));
      return;
    }
    setBusy(request.id);
    setNotice("");
    fail("");
    try {
      const response = await fetch("/api/me/owned-org/budget-request-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          org, request_id: request.id, decision, comment: draft.comment,
          ...(decision === "approve" ? { amount, prevent_further_usage: draft.hardLimit } : {}),
        }),
      });
      if (response.ok) {
        setNotice(t(decision === "approve" ? "orgReq.approved" : "orgReq.rejected").replace("{user}", () => request.user_login));
        onReviewed();
      } else {
        const detail = (await response.json().catch(() => ({}))).detail;
        fail(detail?.code === "exceeds_budget_limit" ? limitText(detail.limit) : t(budgetMessageKey(detail?.code)));
      }
    } catch {
      fail(t("ccOwner.budgetWriteFailed"));
    }
    await load();
    setBusy("");
    notifyRequestsChanged();
  };

  const requests = (data?.requests ?? []).filter((request) => showAll || request.status === "pending");

  return (
    <OwnerSection title={t("orgReq.title")}>
      <p className="cc-owner-setting-description">{t("orgReq.description")}</p>
      {data && !data.can_review && <p className="cc-owner-budget-notice" role="status">{t("budgetManager.viewOnly")}</p>}
      <div className="view-toggle org-req-filter" role="group" aria-label={t("budgetReq.colStatus")}>
        {[false, true].map((all) => <button
          key={String(all)}
          type="button"
          className={`btn btn-small btn-toggle ${showAll === all ? "btn-toggle-active" : ""}`}
          aria-pressed={showAll === all}
          onClick={() => setShowAll(all)}
        >{t(all ? "budgetReq.filterAll" : "budgetReq.status.pending")}</button>)}
      </div>
      {notice && <p className="budget-req-success" role="status">{notice}</p>}
      {failed && <p className="settings-error" role="alert">{t("orgOwner.loadFailed")}</p>}
      {!data ? !failed && <div className="dashboard-loading">{t("loading")}</div>
        : requests.length === 0 ? <div className="dashboard-empty">{t("budgetReq.emptyAdmin")}</div>
        : <div className="cc-table-wrap"><table className="cc-table">
          <thead><tr>
            <th className="cc-th">{t("budgetReq.colDate")}</th>
            <th className="cc-th">{t("budgetReq.colUser")}</th>
            <th className="cc-th cc-th-num">{t("orgReq.currentBudget")}</th>
            <th className="cc-th cc-th-num">{t("budgetReq.colRequested")}</th>
            <th className="cc-th">{t("budgetReq.colReason")}</th>
            <th className="cc-th">{t("budgetReq.colStatus")}</th>
            <th className="cc-th">{t("budgetReq.colDecision")}</th>
          </tr></thead>
          <tbody>{requests.map((request) => {
            const member = budgetOf(request.user_login);
            const draft = draftOf(request);
            const working = busy === request.id;
            return <tr key={request.id} className="cc-table-row">
              <td className="cc-td">{request.created_at.slice(0, 10)}</td>
              <td className="cc-td"><div className="budget-req-user">
                {request.avatar_url && <img src={request.avatar_url} alt="" className="budget-req-avatar" />}
                <strong>{request.user_login}</strong>
              </div></td>
              <td className="cc-td cc-td-num">
                {member?.budgets.length ? money(member.budgets[0].amount) : t("ccOwner.noBudget")}
                {member?.limit && <div className="cc-user-muted" title={limitText(member.limit)}>{t("budgetLimit.column")}: {money(member.limit.amount)}</div>}
              </td>
              <td className="cc-td cc-td-num"><strong>{money(request.requested_amount)}</strong></td>
              <td className="cc-td org-req-reason">{request.reason || "—"}</td>
              <td className="cc-td">
                <span className={statusBadgeClass(request.status)}>{t(`budgetReq.status.${request.status}`)}</span>
                {request.reviewed_by && <div className="budget-req-reviewer">
                  {request.reviewed_by}{request.approved_amount != null && ` · ${money(request.approved_amount)}`}
                  {request.review_comment && <div>{request.review_comment}</div>}
                </div>}
              </td>
              <td className="cc-td">
                {request.status === "pending" && data.can_review ? <>
                  <div className="budget-req-actions">
                    <input type="number" min="0.01" step="0.01" className="budget-req-amount-input" aria-label={t("budgetReq.approvedAmountHint")} title={t("budgetReq.approvedAmountHint")} value={draft.amount} disabled={working} onChange={(event) => change(request, { amount: event.target.value })} />
                    <input type="text" maxLength={1000} className="budget-req-comment-input" placeholder={t("budgetReq.comment")} aria-label={t("budgetReq.comment")} value={draft.comment} disabled={working} onChange={(event) => change(request, { comment: event.target.value })} />
                    <label className="budget-req-inline-check"><input type="checkbox" checked={draft.hardLimit} disabled={working} onChange={(event) => change(request, { hardLimit: event.target.checked })} /><span>{t("budgetsDash.hardLimit")}</span></label>
                    <button type="button" className="btn btn-small btn-primary" disabled={!!busy} onClick={() => review(request, "approve")}>{t("budgetReq.approve")}</button>
                    <button type="button" className="btn btn-small btn-ghost" disabled={!!busy} onClick={() => review(request, "reject")}>{t("budgetReq.reject")}</button>
                  </div>
                  {errors[request.id] && <p className="settings-error" role="alert">{errors[request.id]}</p>}
                </> : errors[request.id] ? <span className="cc-user-muted">{errors[request.id]}</span> : "—"}
              </td>
            </tr>;
          })}</tbody>
        </table></div>}
    </OwnerSection>
  );
}
