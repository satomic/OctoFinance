import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "../contexts/I18nContext";
import { OwnerSection } from "./OwnerShared";
import type { BudgetManagerAccount, OwnedCostCenter, OwnedOrg } from "../types";

interface Listing {
  accounts: BudgetManagerAccount[];
  orgs: (OwnedOrg & { has_budget: boolean })[];
  cost_centers: OwnedCostCenter[];
}

type Dialog =
  | { kind: "form"; account: BudgetManagerAccount | null }
  | { kind: "reset" | "delete"; account: BudgetManagerAccount }
  | { kind: "password"; username: string; password: string };

const ERROR_MESSAGES = {
  invalid_username: "budgetManager.usernameHint",
  username_taken: "budgetManager.usernameTaken",
  unknown_scope: "budgetManager.unknownScope",
  not_found: "budgetManager.notFound",
} as const;

const API = "/api/data/budget-managers";
const centerKey = (center: { enterprise: string; id: string }) => JSON.stringify([center.enterprise, center.id]);

/** Administrator section: accounts for people who manage budgets without a GitHub account. */
export function BudgetManagers({ refreshKey }: { refreshKey: number }) {
  const { t } = useI18n();
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(API, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setData(await response.json());
        setError("");
      })
      .catch(() => { if (!controller.signal.aborted) setError(t("budgetManager.failed")); });
    return () => controller.abort();
  }, [refreshKey, reload, t]);

  const send = useCallback(async (method: string, path: string, body?: object) => {
    const response = await fetch(API + path, {
      method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
    }).catch(() => null);
    const result = await response?.json().catch(() => ({}));
    if (!response?.ok) {
      const code = result?.detail?.code as keyof typeof ERROR_MESSAGES | undefined;
      throw new Error(t(code && code in ERROR_MESSAGES ? ERROR_MESSAGES[code] : "budgetManager.failed"));
    }
    setReload((value) => value + 1);
    return result;
  }, [t]);

  const centerNames = new Map((data?.cost_centers ?? []).map((center) => [centerKey(center), center.name]));

  return (
    <OwnerSection title={t("budgetManager.title")}>
      <div className="budget-manager-intro">
        <p className="cc-owner-setting-description">{t("budgetManager.description")}</p>
        <button className="btn btn-small btn-primary" disabled={!data} onClick={() => setDialog({ kind: "form", account: null })}>+ {t("budgetManager.add")}</button>
      </div>
      {error && <p className="settings-error" role="alert">{error}</p>}
      {data && (!data.accounts.length ? <div className="dashboard-empty">{t("budgetManager.empty")}</div>
        : <div className="cc-table-wrap"><table className="cc-table budget-manager-table">
          <thead><tr>
            <th className="cc-th">{t("budgetManager.account")}</th>
            <th className="cc-th">{t("budgetManager.access")}</th>
            <th className="cc-th">{t("budgetManager.assigned")}</th>
            <th className="cc-th">{t("budgetManager.status")}</th>
            <th className="cc-th" aria-label={t("budgetManager.edit")} />
          </tr></thead>
          <tbody>{data.accounts.map((account) => <tr key={account.username} className="cc-table-row">
            <td className="cc-td"><strong>{account.display_name}</strong>{account.display_name !== account.username && <div className="cc-user-muted">{account.username}</div>}</td>
            <td className="cc-td">{t(account.access === "edit" ? "budgetManager.accessEdit" : "budgetManager.accessView")}</td>
            <td className="cc-td"><div className="cc-resource-tags">
              {account.orgs.map((org) => <span key={org} className="cc-resource-tag">Org: {org}</span>)}
              {account.cost_centers.map((center) => <span key={centerKey(center)} className="cc-resource-tag" title={center.enterprise}>{t("csvDash.costCenter")}: {centerNames.get(centerKey(center)) ?? center.id}</span>)}
              {!account.orgs.length && !account.cost_centers.length && <span className="cc-muted">{t("budgetManager.none")}</span>}
            </div></td>
            <td className="cc-td">
              <span className={`dash-badge ${account.enabled ? "dash-badge-success" : "dash-badge-muted"}`}>{t(account.enabled ? "ccOwner.enabled" : "ccOwner.disabled")}</span>
              {account.enabled && account.must_change_password && <div className="cc-user-muted">{t("budgetManager.initialPassword")}</div>}
            </td>
            <td className="cc-td"><div className="budget-manager-actions">
              <button className="btn btn-small" onClick={() => setDialog({ kind: "form", account })}>{t("budgetManager.edit")}</button>
              <button className="btn btn-small" onClick={() => setDialog({ kind: "reset", account })}>{t("budgetManager.reset")}</button>
              <button className="btn btn-small btn-danger" onClick={() => setDialog({ kind: "delete", account })}>{t("budgetManager.delete")}</button>
            </div></td>
          </tr>)}</tbody>
        </table></div>)}
      {data && dialog?.kind === "form" && <AccountForm
        account={dialog.account} listing={data} onClose={() => setDialog(null)}
        onSubmit={async (username, body) => {
          if (dialog.account) {
            await send("PUT", `/${encodeURIComponent(username)}`, body);
            setDialog(null);
          } else {
            const { display_name, access, orgs, cost_centers } = body;
            const result = await send("POST", "", { username, display_name, access, orgs, cost_centers });
            setDialog({ kind: "password", username: result.account.username, password: result.password });
          }
        }}
      />}
      {(dialog?.kind === "reset" || dialog?.kind === "delete") && <ConfirmDialog
        title={t(dialog.kind === "reset" ? "budgetManager.reset" : "budgetManager.delete")}
        text={t(dialog.kind === "reset" ? "budgetManager.confirmReset" : "budgetManager.confirmDelete").replace("{user}", () => dialog.account.username)}
        danger={dialog.kind === "delete"} onClose={() => setDialog(null)}
        onConfirm={async () => {
          const path = `/${encodeURIComponent(dialog.account.username)}`;
          if (dialog.kind === "delete") {
            await send("DELETE", path);
            setDialog(null);
          } else {
            const result = await send("POST", `${path}/reset-password`);
            setDialog({ kind: "password", username: result.account.username, password: result.password });
          }
        }}
      />}
      {dialog?.kind === "password" && <PasswordDialog username={dialog.username} password={dialog.password} onClose={() => setDialog(null)} />}
    </OwnerSection>
  );
}

function Modal({ title, onClose, children, footer }: { title: string; onClose?: () => void; children: ReactNode; footer: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="settings-modal-overlay" onKeyDown={(event) => { if (event.key === "Escape") onClose?.(); }}>
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="settings-modal-header">
          <h2>{title}</h2>
          {onClose && <button type="button" className="settings-close-btn" aria-label={t("ccUnassigned.cancel")} onClick={onClose}>&times;</button>}
        </div>
        <div className="settings-modal-body">{children}</div>
        <div className="cc-owner-budget-footer">{footer}</div>
      </div>
    </div>
  );
}

interface AccountBody {
  display_name: string;
  access: BudgetManagerAccount["access"];
  enabled: boolean;
  orgs: string[];
  cost_centers: { enterprise: string; id: string }[];
}

function AccountForm({ account, listing, onClose, onSubmit }: {
  account: BudgetManagerAccount | null;
  listing: Listing;
  onClose: () => void;
  onSubmit: (username: string, body: AccountBody) => Promise<void>;
}) {
  const { t } = useI18n();
  const [username, setUsername] = useState(account?.username ?? "");
  const [displayName, setDisplayName] = useState(account?.display_name ?? "");
  const [access, setAccess] = useState<AccountBody["access"]>(account?.access ?? "edit");
  const [enabled, setEnabled] = useState(account?.enabled ?? true);
  const [orgs, setOrgs] = useState(new Set(account?.orgs));
  const [centers, setCenters] = useState(new Set(account?.cost_centers.map(centerKey)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = (selected: Set<string>, key: string) => {
    const next = new Set(selected);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await onSubmit(username.trim(), {
        display_name: displayName, access, enabled, orgs: [...orgs],
        cost_centers: [...centers].map((key) => { const [enterprise, id] = JSON.parse(key); return { enterprise, id }; }),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSaving(false);
    }
  };

  const scopes = [
    { title: t("orgOwnerAdmin.title"), selected: orgs, set: setOrgs,
      options: listing.orgs.map((org) => ({ key: org.org, label: org.org, note: org.has_budget ? org.enterprise : `${org.enterprise} · ${t("budgetManager.noOrgBudget")}` })) },
    { title: t("budgetManager.costCenters"), selected: centers, set: setCenters,
      options: listing.cost_centers.map((center) => ({ key: centerKey(center), label: center.name, note: center.enterprise })) },
  ];

  return (
    <form onSubmit={submit}>
      <Modal title={account ? `${t("budgetManager.edit")}: ${account.username}` : t("budgetManager.add")} onClose={saving ? undefined : onClose} footer={<>
        <button type="button" className="btn" disabled={saving} onClick={onClose}>{t("ccUnassigned.cancel")}</button>
        <button type="submit" className="btn btn-primary" disabled={saving || !username.trim()}>{saving ? t("loading") : t("budgetManager.save")}</button>
      </>}>
        {error && <p className="settings-error" role="alert">{error}</p>}
        {!account && <label className="budget-req-field">
          <span>{t("auth.username")}</span>
          <input type="text" name="new-account-username" autoComplete="off" value={username} autoFocus required maxLength={64} onChange={(event) => setUsername(event.target.value)} />
          <small className="pat-form-hint">{t("budgetManager.usernameHint")}</small>
        </label>}
        <label className="budget-req-field">
          <span>{t("budgetManager.displayName")}</span>
          <input type="text" name="new-account-name" autoComplete="off" value={displayName} maxLength={100} placeholder={username} onChange={(event) => setDisplayName(event.target.value)} />
        </label>
        <div className="budget-limit-options" role="radiogroup" aria-label={t("budgetManager.access")}>
          {(["edit", "view"] as const).map((level) => <label key={level} className="budget-limit-option">
            <input type="radio" name="account-access" checked={access === level} onChange={() => setAccess(level)} />
            <span><strong>{t(level === "edit" ? "budgetManager.accessEdit" : "budgetManager.accessView")}</strong><span className="cc-owner-setting-description">{t(level === "edit" ? "budgetManager.accessEditHint" : "budgetManager.accessViewHint")}</span></span>
          </label>)}
        </div>
        {scopes.map((scope) => <fieldset key={scope.title} className="budget-manager-scopes">
          <legend>{scope.title}</legend>
          {!scope.options.length && <span className="cc-muted">{t("budgetManager.none")}</span>}
          {scope.options.map((option) => <label key={option.key}>
            <input type="checkbox" checked={scope.selected.has(option.key)} onChange={() => scope.set(toggle(scope.selected, option.key))} />
            <span>{option.label} <span className="cc-user-muted">{option.note}</span></span>
          </label>)}
        </fieldset>)}
        {account && <label className="cc-owner-hard-limit">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>{t("budgetManager.enabledLabel")}</span>
        </label>}
      </Modal>
    </form>
  );
}

function ConfirmDialog({ title, text, danger, onClose, onConfirm }: { title: string; text: string; danger: boolean; onClose: () => void; onConfirm: () => Promise<void> }) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal title={title} onClose={pending ? undefined : onClose} footer={<>
      <button type="button" className="btn" disabled={pending} autoFocus onClick={onClose}>{t("ccUnassigned.cancel")}</button>
      <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={pending} onClick={async () => {
        setPending(true);
        try {
          await onConfirm();
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure));
          setPending(false);
        }
      }}>{title}</button>
    </>}>
      {error && <p className="settings-error" role="alert">{error}</p>}
      <p className="cc-confirm-text">{text}</p>
    </Modal>
  );
}

function PasswordDialog({ username, password, onClose }: { username: string; password: string; onClose: () => void }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <Modal title={t("budgetManager.passwordTitle")} footer={<button type="button" className="btn btn-primary" onClick={onClose}>{t("budgetManager.done")}</button>}>
      <dl className="budget-manager-password">
        <dt>{t("auth.username")}</dt><dd><code>{username}</code></dd>
        <dt>{t("auth.password")}</dt><dd><code>{password}</code>
          <button type="button" className="btn btn-small" onClick={async () => {
            try {
              await navigator.clipboard.writeText(password);
              setCopied(true);
            } catch { /* clipboard needs HTTPS; the password can still be selected */ }
          }}>{t(copied ? "budgetManager.copied" : "budgetManager.copy")}</button></dd>
      </dl>
      <p className="cc-owner-budget-notice">{t("budgetManager.passwordHint")}</p>
    </Modal>
  );
}
