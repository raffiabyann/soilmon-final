import type { ChartRow } from "../lib/series";
import { isIsolated } from "../lib/series";

/** Warna grafik lewat token CSS, jadi ikut mode gelap. */
export const CHART_COLORS = {
  line: "var(--color-brand)",
  band: "var(--color-brand)",
  axis: "var(--color-ink-muted)",
  grid: "var(--color-line-soft)",
  surface: "var(--color-surface)",
} as const;

/** Dot hanya untuk titik yang terpisah dari titik lain, supaya bacaan tunggal tetap terlihat. */
export function isolatedDot(rows: ChartRow[], radius: number) {
  return function IsolatedDot({ cx, cy, index }: { cx?: number; cy?: number; index?: number }) {
    if (cx === undefined || cy === undefined || index === undefined || !isIsolated(rows, index)) {
      return <g key={index} />;
    }
    return <circle key={index} cx={cx} cy={cy} r={radius} fill={CHART_COLORS.line} />;
  };
}
