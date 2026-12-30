import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { ScheduleNotice } from "./ScheduleNotice";
import type { Budget, BudgetSchedule } from "../types";

/* ---------- "⋮" row action menu ---------- */
export function BudgetRowMenu({ budget, onEdit, onSchedule, onDelete }: {
  budget: Budget;
  onEdit: (budget: Budget) => void;
  onSchedule: (budget: Budget) => void;
  onDelete: (budget: Budget) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // The table sits in a scroll container, so the menu is positioned against the viewport
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const width = menuRef.current?.offsetWidth ?? 140;
    const height = menuRef.current?.offsetHeight ?? 80;
    const below = rect.bottom + 4 + height <= window.innerHeight;
    setPos({ top: below ? rect.bottom + 4 : rect.top - height - 4, left: Math.max(8, rect.right - width) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event.target instanceof Node && (menuRef.current?.contains(event.target) || buttonRef.current?.contains(event.target))) return;
      setOpen(false);
    };
    const closeNow = () => setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("scroll", closeNow, true);
    window.addEventListener("resize", closeNow);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("scroll", closeNow, true);
      window.removeEventListener("resize", closeNow);
    };
  }, [open]);

  const choose = (action: (budget: Budget) => void) => {
    setOpen(false);
    action(budget);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="row-menu-btn"
        aria-label={t("budgetsDash.moreActions")}
        title={t("budgetsDash.moreActions")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        ⋮
      </button>
      {open && (
        <div
          ref={menuRef}
          className="row-menu"
          role="menu"
          style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
        >
          <button type="button" role="menuitem" className="row-menu-item" onClick={() => choose(onEdit)}>
            ✎ {t("budgetsDash.edit")}
          </button>
          <button type="button" role="menuitem" className="row-menu-item" onClick={() => choose(onSchedule)}>
            ⏱ {t("schedule.action.schedule")}
          </button>
          <button type="button" role="menuitem" className="row-menu-item row-menu-item-danger" onClick={() => choose(onDelete)}>
            🗑 {t("budgetsDash.delete")}
          </button>
        </div>
      )}
    </>
  );
}

async function sendBudgetRequest(method: "PATCH" | "DELETE", enterprise: string, budgetId: string, body?: object): Promise<string | null> {
  try {
    const res = await fetch(`/api/data/budgets/${encodeURIComponent(enterprise)}/${encodeURIComponent(budgetId)}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return null;
    const json = await res.json().catch(() => ({}));
    return String(json.error || json.detail || `HTTP ${res.status}`);
  } catch (e) {
    return String(e);
  }
}

function BudgetIdentity({ budget, scopeLabel }: { budget: Budget; scopeLabel: (s: string) => string }) {
  const { t } = useI18n();
  return (
    <dl className="cc-owner-budget-summary">
      <div><dt>{t("budgetsDash.colScope")}</dt><dd>{scopeLabel(budget.scope)}</dd></div>
      <div><dt>{t("budgetsDash.colEntity")}</dt><dd>{budget.entity_name || "—"}</dd></div>
      <div><dt>{t("budgetsDash.colSkus")}</dt><dd>{budget.skus.join(", ") || "—"}</dd></div>
      <div><dt>{t("budgetsDash.colConsumed")}</dt><dd>{budget.consumed_amount != null ? `$${budget.consumed_amount.toFixed(2)}` : "—"}</dd></div>
    </dl>
  );
}

function Modal({ title, busy, onClose, children }: {
  title: string; busy: boolean; onClose: () => void; children: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="settings-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div
        className="settings-modal cc-owner-budget-modal"
        role="dialog"
        aria-modal="true"
        onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } }}
      >
        <div className="settings-modal-header">
          <h2>{title}</h2>
          <button type="button" className="settings-close-btn" aria-label={t("budgetsDash.cancel")} disabled={busy} onClick={onClose}>&times;</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ---------- Edit modal ---------- */
export function BudgetEditModal({ enterprise, budget, plan, scopeLabel, onClose, onSaved }: {
  enterprise: string;
  budget: Budget;
  plan: BudgetSchedule | undefined;
  scopeLabel: (s: string) => string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [amount, setAmount] = useState(String(budget.amount));
  const [hardLimit, setHardLimit] = useState(budget.prevent_further_usage);
  const [willAlert, setWillAlert] = useState(budget.will_alert);
  const [recipients, setRecipients] = useState(budget.alert_recipients.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 0) {
      setError(t("budgetsDash.invalidAmount"));
      return;
    }
    setSaving(true);
    setError("");
    const err = await sendBudgetRequest("PATCH", enterprise, budget.id, {
      budget_amount: value,
      prevent_further_usage: hardLimit,
      will_alert: willAlert,
      alert_recipients: recipients.split(/[,\s]+/).map((r) => r.trim()).filter(Boolean),
    });
    setSaving(false);
    if (err) setError(err);
    else onSaved();
  };

  return (
    <Modal title={t("budgetsDash.editTitle")} busy={saving} onClose={onClose}>
      <form className="cc-owner-budget-form" onSubmit={save}>
        <div className="settings-modal-body">
          <BudgetIdentity budget={budget} scopeLabel={scopeLabel} />
          <label className="budget-req-field">
            <span>{t("budgetsDash.amountLabel")}</span>
            <input type="number" min="0" step="0.01" required value={amount} disabled={saving} onChange={(e) => setAmount(e.target.value)} autoFocus />
          </label>
          <label className="cc-owner-hard-limit">
            <input type="checkbox" checked={hardLimit} disabled={saving} onChange={(e) => setHardLimit(e.target.checked)} />
            <span>{t("budgetsDash.hardLimitLabel")}</span>
          </label>
          <label className="cc-owner-hard-limit">
            <input type="checkbox" checked={willAlert} disabled={saving} onChange={(e) => setWillAlert(e.target.checked)} />
            <span>{t("budgetsDash.alertLabel")}</span>
          </label>
          {willAlert && (
            <label className="budget-req-field">
              <span>{t("budgetsDash.recipientsLabel")}</span>
              <input type="text" value={recipients} disabled={saving} placeholder="octocat, monalisa" onChange={(e) => setRecipients(e.target.value)} />
            </label>
          )}
          <p className="pat-form-hint">{t("budgetsDash.githubNote")}</p>
          <ScheduleNotice plan={plan} />
          {error && <p className="settings-error" role="alert">{error}</p>}
        </div>
        <div className="cc-owner-budget-footer">
          <button type="button" className="btn" disabled={saving} onClick={onClose}>{t("budgetsDash.cancel")}</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? t("budgetsDash.saving") : t("budgetsDash.save")}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Delete confirmation ---------- */
export function BudgetDeleteModal({ enterprise, budget, scopeLabel, onClose, onDeleted }: {
  enterprise: string;
  budget: Budget;
  scopeLabel: (s: string) => string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t } = useI18n();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");

  const confirm = async () => {
    setDeleting(true);
    setError("");
    const err = await sendBudgetRequest("DELETE", enterprise, budget.id);
    setDeleting(false);
    if (err) setError(err);
    else onDeleted();
  };

  return (
    <Modal title={t("budgetsDash.deleteTitle")} busy={deleting} onClose={onClose}>
      <div className="cc-owner-budget-form">
        <div className="settings-modal-body">
          <BudgetIdentity budget={budget} scopeLabel={scopeLabel} />
          <p className="cc-confirm-text" style={{ margin: 0 }}>{t("budgetsDash.deleteConfirm").replace("{amount}", `$${budget.amount.toLocaleString()}`)}</p>
          {budget.scope === "multi_user_customer" && <p className="cc-owner-budget-notice">{t("budgetsDash.deleteUniversalWarn")}</p>}
          {error && <p className="settings-error" role="alert">{error}</p>}
        </div>
        <div className="cc-owner-budget-footer">
          <button type="button" className="btn" disabled={deleting} onClick={onClose}>{t("budgetsDash.cancel")}</button>
          <button type="button" className="btn btn-danger" disabled={deleting} onClick={confirm} autoFocus>
            {deleting ? t("budgetsDash.deleting") : t("budgetsDash.delete")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
