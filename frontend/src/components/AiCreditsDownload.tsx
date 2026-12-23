import { useState } from "react";
import { useI18n } from "../contexts/I18nContext";
import { isDemoMode } from "../demo/demoMode";

/** Downloads the AI credit rows behind an owner view; the server decides which rows the owner may get. */
export function AiCreditsDownload({ url, hasData }: { url: string; hasData: boolean }) {
  const { t } = useI18n();
  const [downloading, setDownloading] = useState(false);
  const [failed, setFailed] = useState(false);
  const demo = isDemoMode();

  const download = async () => {
    setDownloading(true);
    setFailed(false);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const name = response.headers.get("Content-Disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = name ? decodeURIComponent(name) : "ai-credits.csv";
      link.click();
      URL.revokeObjectURL(link.href);
    } catch {
      setFailed(true);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="ai-credits-download">
      <button className="btn btn-small" disabled={!hasData || downloading || demo} onClick={download} title={demo ? t("ccDash.downloadDemoDisabled") : undefined}>
        {downloading ? t("ccDash.downloading") : `↓ ${t("ownerExport.download")}`}
      </button>
      <span className="cc-owner-setting-description">{t("ownerExport.hint")}</span>
      {failed && <p className="settings-error" role="alert">{t("ownerExport.failed")}</p>}
    </div>
  );
}
