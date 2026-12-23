import { useState, type FormEvent } from "react";
import { useI18n } from "../contexts/I18nContext";

const ERROR_MESSAGES = {
  wrong_password: "accountPassword.wrong",
  weak_password: "accountPassword.rule",
  same_password: "accountPassword.same",
  too_many_attempts: "auth.tooManyAttempts",
} as const;

/** Budget manager accounts change their own password, voluntarily or at the first sign-in. */
export function ChangePasswordForm({ onChanged }: { onChanged: () => void }) {
  const { t } = useI18n();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next !== confirm) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current_password: current, new_password: next }),
      });
      if (response.ok) {
        onChanged();
        return;
      }
      const code = (await response.json().catch(() => ({}))).code as keyof typeof ERROR_MESSAGES | undefined;
      setError(t(code && code in ERROR_MESSAGES ? ERROR_MESSAGES[code] : "accountPassword.failed"));
    } catch {
      setError(t("accountPassword.failed"));
    } finally {
      setSaving(false);
    }
  };

  const fields = [
    { label: t("accountPassword.current"), value: current, set: setCurrent, complete: "current-password" },
    { label: t("accountPassword.new"), value: next, set: setNext, complete: "new-password" },
    { label: t("auth.confirmPassword"), value: confirm, set: setConfirm, complete: "new-password" },
  ];

  return (
    <form onSubmit={submit} className="login-form">
      {error && <div className="login-error" role="alert">{error}</div>}
      {fields.map((field, index) => <label className="login-field" key={field.label}>
        <span>{field.label}</span>
        <input type="password" value={field.value} autoComplete={field.complete} autoFocus={index === 0} onChange={(event) => field.set(event.target.value)} />
      </label>)}
      <p className="pat-form-hint">{t("accountPassword.rule")}</p>
      <button type="submit" className="btn btn-primary login-submit" disabled={saving || !current || !next || !confirm}>
        {saving ? "..." : t("accountPassword.submit")}
      </button>
    </form>
  );
}
