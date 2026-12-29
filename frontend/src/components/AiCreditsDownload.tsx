import { useState, type FormEvent } from "react";
import { useI18n } from "../contexts/I18nContext";
import { isDemoMode } from "../demo/demoMode";

interface DownloadScope {
  key: string;
  label: string;
  note?: string;
}

interface Props {
  kind: "org" | "cost_center";
  /** Download address for the scopes to merge into the file. */
  url: (keys: string[]) => string;
  hasData: boolean;
  /** Organizations or cost centers the user may choose from. With more than one, a dialog asks which to include. */
  scopes: DownloadScope[];
  current: string;
  periodLabel: string;
}

const TEXTS = {
  org: { title: "ownerExport.orgs", all: "ownerExport.allOrgs", hint: "ownerExport.mergedHint" },
  cost_center: { title: "ownerExport.centers", all: "ownerExport.allCenters", hint: "ownerExport.mergedCentersHint" },
} as const;

/** Downloads the AI credit rows behind an owner view; the server decides which rows the owner may get. */
export function AiCreditsDownload({ kind, url, hasData, scopes, current, periodLabel }: Props) {
  const { t } = useI18n();
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const [choosing, setChoosing] = useState(false);
  const demo = isDemoMode();
  const multiple = scopes.length > 1;
  // Another scope may have data even when the one shown has none.
  const available = hasData || multiple;

  const download = async (selected: string[]) => {
    setDownloading(true);
    setError("");
    try {
      const response = await fetch(url(selected));
      if (!response.ok) {
        const code = (await response.json().catch(() => ({})))?.detail?.code;
        setError(t(code === "no_usage_data" ? "ownerExport.noData" : "ownerExport.failed"));
        return;
      }
      const name = response.headers.get("Content-Disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = name ? decodeURIComponent(name) : "ai-credits.csv";
      link.click();
      URL.revokeObjectURL(link.href);
      setChoosing(false);
    } catch {
      setError(t("ownerExport.failed"));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <span className="ai-credits-download">
      {error && !choosing && <span className="ai-credits-download-error" role="alert">{error}</span>}
      <button
        className="btn btn-small btn-primary"
        disabled={!available || downloading || demo}
        onClick={() => { if (multiple) { setError(""); setChoosing(true); } else download([current]); }}
        title={t(demo ? "ccDash.downloadDemoDisabled" : available ? "ownerExport.hint" : "ownerExport.noData")}
      >
        {downloading ? t("ccDash.downloading") : `↓ ${t("ownerExport.download")}`}
      </button>
      {choosing && <ScopeDialog
        kind={kind}
        scopes={scopes}
        current={current}
        periodLabel={periodLabel}
        downloading={downloading}
        error={error}
        onClose={() => { setChoosing(false); setError(""); }}
        onDownload={download}
      />}
    </span>
  );
}

function ScopeDialog({ kind, scopes, current, periodLabel, downloading, error, onClose, onDownload }: Pick<Props, "kind" | "scopes" | "current" | "periodLabel"> & {
  downloading: boolean;
  error: string;
  onClose: () => void;
  onDownload: (keys: string[]) => void;
}) {
  const { t } = useI18n();
  const [checked, setChecked] = useState(() => new Set([current]));
  const texts = TEXTS[kind];
  const keys = scopes.map((scope) => scope.key);
  const selected = keys.filter((key) => checked.has(key));
  const all = selected.length === keys.length;

  const toggle = (key: string) => {
    const next = new Set(checked);
    if (!next.delete(key)) next.add(key);
    setChecked(next);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onDownload(selected);
  };

  return (
    <div className="settings-modal-overlay" onKeyDown={(event) => { if (event.key === "Escape" && !downloading) onClose(); }}>
      <div className="settings-modal cc-owner-budget-modal" role="dialog" aria-modal="true" aria-label={t("ownerExport.download")}>
        <div className="settings-modal-header">
          <h2>{t("ownerExport.download")}</h2>
          <button type="button" className="settings-close-btn" aria-label={t("ccUnassigned.cancel")} disabled={downloading} onClick={onClose}>&times;</button>
        </div>
        <form className="cc-owner-budget-form" onSubmit={submit}>
          <div className="settings-modal-body">
            <div>{t("csvDash.dateRange")}: <strong>{periodLabel}</strong></div>
            <fieldset className="budget-manager-scopes ai-credits-download-scopes" disabled={downloading}>
              <legend>{t(texts.title)} ({selected.length} / {keys.length})</legend>
              <label className="ai-credits-download-all">
                <input
                  type="checkbox"
                  autoFocus
                  checked={all}
                  ref={(input) => { if (input) input.indeterminate = !all && selected.length > 0; }}
                  onChange={() => setChecked(new Set(all ? [] : keys))}
                />
                <strong>{t(texts.all)}</strong>
              </label>
              {scopes.map((scope) => <label key={scope.key}>
                <input type="checkbox" checked={checked.has(scope.key)} onChange={() => toggle(scope.key)} />
                <span>{scope.label}{scope.note && <span className="cc-user-muted"> {scope.note}</span>}</span>
              </label>)}
            </fieldset>
            <p className="pat-form-hint">{t(texts.hint)}</p>
            {error && <p className="settings-error" role="alert">{error}</p>}
          </div>
          <div className="cc-owner-budget-footer">
            <button type="button" className="btn" disabled={downloading} onClick={onClose}>{t("ccUnassigned.cancel")}</button>
            <button type="submit" className="btn btn-primary" disabled={downloading || !selected.length}>{downloading ? t("ccDash.downloading") : t("ownerExport.confirm")}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
