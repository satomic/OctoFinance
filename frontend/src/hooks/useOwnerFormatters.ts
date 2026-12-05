import { useI18n } from "../contexts/I18nContext";
import { formatAiMetric } from "../utils/aiUsageMetrics";

/** Money, count and AI metric formatting used by the owner views. */
export function useOwnerFormatters() {
  const { t, lang } = useI18n();
  return {
    money: (value: number | null | undefined) => value == null ? t("ccOwner.unknown") : `$${value.toFixed(2)}`,
    number: (value: number | null | undefined) => value == null ? t("ccOwner.unknown") : value.toLocaleString(),
    metricValue: (value: number | null | undefined) => formatAiMetric(value, t("aiMetrics.notReported"), lang),
  };
}
