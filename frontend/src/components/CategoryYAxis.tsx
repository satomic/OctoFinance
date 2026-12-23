import { YAxis, useChartWidth, type YAxisTickContentProps } from "recharts";

const FONT_SIZE = 11;
const TICK_GAP = 10;
const MIN_WIDTH = 60;
/** Leave the larger part of the chart to the bars, whatever the label length. */
const MAX_SHARE = 0.45;

let context: CanvasRenderingContext2D | null = null;

function measure(text: string): number {
  context ??= document.createElement("canvas").getContext("2d");
  if (!context) return text.length * FONT_SIZE * 0.6;
  context.font = `${FONT_SIZE}px ${getComputedStyle(document.body).fontFamily}`;
  return context.measureText(text).width;
}

/** Shortens in the middle: names often share a prefix and differ only at the end. */
function fit(text: string, maxWidth: number): string {
  if (measure(text) <= maxWidth) return text;
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length - 1;
  const shorten = (keep: number) => {
    const tail = Math.ceil(keep / 2);
    return `${chars.slice(0, keep - tail).join("")}…${chars.slice(chars.length - tail).join("")}`;
  };
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(shorten(middle)) <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return low > 0 ? shorten(low) : "…";
}

/** Category axis of a horizontal bar chart, sized to its labels so none is cut off. */
export function CategoryYAxis({ dataKey, labels }: { dataKey: string; labels: string[] }) {
  const chartWidth = useChartWidth() ?? 0;
  const wanted = Math.ceil(Math.max(0, ...labels.map(measure))) + TICK_GAP;
  const width = Math.max(MIN_WIDTH, Math.min(wanted, Math.floor(chartWidth * MAX_SHARE)));

  return (
    <YAxis
      dataKey={dataKey}
      type="category"
      width={width}
      interval={0}
      tick={({ x, y, payload }: YAxisTickContentProps) => {
        const label = String(payload.value ?? "");
        return (
          <text x={x} y={y} dy="0.355em" textAnchor="end" fontSize={FONT_SIZE} fill="var(--text-muted)">
            <title>{label}</title>
            {fit(label, width - TICK_GAP)}
          </text>
        );
      }}
    />
  );
}
