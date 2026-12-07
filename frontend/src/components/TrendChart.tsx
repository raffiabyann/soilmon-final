import { formatRegisterValue, REGISTER_SPECS } from "@soilmon/shared";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Series } from "../lib/api";
import { chartRows, summarize, timeTicks, type ChartRow } from "../lib/series";
import { formatClockWib, formatShortDateWib } from "../lib/time";
import { CHART_COLORS, isolatedDot } from "./chartColors";

const BUCKET_TEXT: Record<Series["bucket"], string> = { "15m": "15 menit", "1h": "1 jam" };

/**
 * Grafik satu metrik dari GET .../telemetry/series: garis rata-rata per bucket dan pita min–max.
 * Bucket tanpa bacaan (termasuk yang isinya hanya paket gagal baca) membuat garis terputus.
 */
export function TrendChart({ series, index }: { series: Series; index: number }) {
  const spec = REGISTER_SPECS[index];
  if (!spec) return null;
  const rows = chartRows(series, index);
  const summary = summarize(rows);
  const fromMs = new Date(series.from).getTime();
  const toMs = new Date(series.to).getTime();
  const { ticks, daily } = timeTicks(fromMs, toMs);
  const format = (value: number | null) => formatRegisterValue(index, value) ?? "-";
  const unit = spec.unit ? ` ${spec.unit}` : "";

  return (
    <div>
      {summary.readings === 0 ? (
        <p className="flex h-64 items-center justify-center rounded-xl bg-line-soft px-4 text-center text-sm text-ink-muted">
          Tidak ada bacaan {spec.label.toLowerCase()} pada rentang ini.
        </p>
      ) : (
        <>
          <p className="sr-only">
            {spec.label}, rata-rata per {BUCKET_TEXT[series.bucket]}: terendah {format(summary.min)}
            , tertinggi {format(summary.max)}, rata-rata {format(summary.avg)}
            {unit}.
          </p>
          <div className="h-64" aria-hidden>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={CHART_COLORS.grid} vertical={false} />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={[fromMs, toMs]}
                  ticks={ticks}
                  tickFormatter={(t: number) =>
                    daily ? formatShortDateWib(new Date(t)) : formatClockWib(new Date(t))
                  }
                  stroke={CHART_COLORS.axis}
                  tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  width={44}
                  domain={["auto", "auto"]}
                  tickFormatter={(v: number) => format(v)}
                  stroke={CHART_COLORS.axis}
                  tick={{ fontSize: 10, fontFamily: "var(--font-mono)" }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip
                  cursor={{ stroke: CHART_COLORS.axis, strokeDasharray: "3 3" }}
                  content={({ active, payload }) => {
                    const row = payload?.[0]?.payload as ChartRow | undefined;
                    if (!active || !row) return null;
                    return <TooltipBox row={row} format={format} unit={unit} />;
                  }}
                />
                <Area
                  dataKey="range"
                  stroke="none"
                  fill={CHART_COLORS.band}
                  fillOpacity={0.12}
                  isAnimationActive={false}
                  activeDot={false}
                />
                <Line
                  type="monotone"
                  dataKey="avg"
                  stroke={CHART_COLORS.line}
                  strokeWidth={2}
                  dot={isolatedDot(rows, 3)}
                  activeDot={{ r: 4, stroke: CHART_COLORS.surface, strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-ink-muted">
        <span>
          Garis: rata-rata per {BUCKET_TEXT[series.bucket]}. Pita: terendah sampai tertinggi.
        </span>
        {summary.readings > 0 && (
          <span className="tabular-nums">
            {format(summary.min)} terendah · {format(summary.max)} tertinggi · {format(summary.avg)}{" "}
            rata-rata{unit}
          </span>
        )}
      </div>
      {summary.failed > 0 && (
        <p className="mt-1 text-xs text-ink-muted">
          {summary.failed} paket gagal baca (kelembapan, suhu, dan pH bernilai 0) tidak dipakai.
        </p>
      )}
    </div>
  );
}

function TooltipBox({
  row,
  format,
  unit,
}: {
  row: ChartRow;
  format: (value: number | null) => string;
  unit: string;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-sm">
      <p className="font-mono text-ink-muted">
        {formatShortDateWib(new Date(row.t))} {formatClockWib(new Date(row.t))} WIB
      </p>
      {row.avg === null || row.range === null ? (
        <p className="mt-1 text-ink-muted">Tidak ada bacaan</p>
      ) : (
        <>
          <p className="mt-1 font-semibold text-ink tabular-nums">
            {format(row.avg)}
            {unit}
          </p>
          <p className="text-ink-muted tabular-nums">
            {format(row.range[0])} sampai {format(row.range[1])} · {row.count} paket
          </p>
        </>
      )}
      {row.failed > 0 && <p className="text-ink-muted">{row.failed} gagal baca</p>}
    </div>
  );
}
