import { useState, type FormEvent } from "react";
import { useI18n } from "../contexts/I18nContext";
import { useOwnerFormatters } from "../hooks/useOwnerFormatters";
import { ScheduleNotice } from "./ScheduleNotice";
import type { BudgetSchedule, OwnerOrgBudget } from "../types";

/** Changes the amount of the organization budget. `onSave` returns an error message, or null when GitHub accepted it. */
export function OrgBudgetDialog({ org, budget, plan, onClose, onSave }: {
  org: string;
  budget: OwnerOrgBudget;
  plan: BudgetSchedule | undefined;
  onClose: () => void;
  onSave: (amount: number) => Promise<string | null>;
}) {
  const { t } = useI18n();
  const { money } = useOwnerFormatters();
  const [amount, setAmount] = useState(String(budget.amount));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const value = Number(amount);
  const belowConsumed = budget.consumed_amount != null && amount.trim() !== "" && value < budget.consumed_amount;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (amount.trim() === "" || !Number.isFinite(value) || value < 0 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) {
      setError(t("orgOwner.orgBudgetInvalid"));
      return;
    }
    setSaving(true);
    setError("");
    const failure = await onSave(value);
    if (failure) {
      setError(failure);
      setSaving(false);
    }
  };

  return (
    <div className="settings-modal-overlay" onKeyDown={(event) => { if (event.key === "Escape" && !saving) onClose(); }}>
      <div className="settings-modal cc-owner-budget-modal" role="dialog" aria-modal="true" aria-label={t("orgOwner.editOrgBudget")}>
        <div className="settings-modal-header">
          <h2>{t("orgOwner.editOrgBudget")}: {org}</h2>
          <button type="button" className="settings-close-btn" aria-label={t("ccUnassigned.cancel")} disabled={saving} onClick={onClose}>&times;</button>
        </div>
        <form className="cc-owner-budget-form" onSubmit={submit}>
          <div className="settings-modal-body">
            <dl className="cc-owner-budget-summary">
              <div><dt>{t("budgetsDash.colAmount")}</dt><dd>{money(budget.amount)}</dd></div>
              <div><dt>{t("budgetsDash.colConsumed")}</dt><dd>{money(budget.consumed_amount)}</dd></div>
            </dl>
            <label className="budget-req-field">
              <span>{t("budgetReq.amount")} (USD / {t("budgetReq.perMonth")})</span>
              <input type="number" min="0" step="0.01" required value={amount} disabled={saving} autoFocus onChange={(event) => setAmount(event.target.value)} />
            </label>
            <p className="pat-form-hint">{t("orgOwner.orgBudgetHint")}</p>
            <ScheduleNotice plan={plan} />
            {belowConsumed && <p className="cc-owner-budget-notice" role="status">{t("orgOwner.orgBudgetBelowConsumed")}</p>}
            {error && <p className="settings-error" role="alert">{error}</p>}
          </div>
          <div className="cc-owner-budget-footer">
            <button type="button" className="btn" disabled={saving} onClick={onClose}>{t("ccUnassigned.cancel")}</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? t("loading") : t("ccOwner.confirmSave")}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
