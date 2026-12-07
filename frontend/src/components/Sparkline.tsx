import { formatRegisterValue, REGISTER_SPECS } from "@soilmon/shared";
import { Line, LineChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { summarize, type ChartRow } from "../lib/series";
import { CHART_COLORS, isolatedDot } from "./chartColors";

/**
 * Garis tren kecil tanpa sumbu di kartu node. Garisnya terputus di bucket tanpa bacaan.
 * Pembaca layar mendapat ringkasannya sebagai teks, bukan grafiknya.
 */
export function Sparkline({ rows, index }: { rows: ChartRow[] | null; index: number }) {
  const spec = REGISTER_SPECS[index];
  if (rows === null || !spec) {
    return <div className="h-10" aria-hidden />;
  }
  const summary = summarize(rows);
  if (summary.readings === 0) {
    return (
      <p className="flex h-10 items-end text-[11px] text-ink-muted">Tidak ada bacaan 24 jam</p>
    );
  }
  const low = formatRegisterValue(index, summary.min);
  const high = formatRegisterValue(index, summary.max);
  return (
    <div className="h-10">
      <p className="sr-only">
        {spec.label} 24 jam terakhir: terendah {low}, tertinggi {high} {spec.unit}.
      </p>
      <div className="h-full" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 4, right: 2, bottom: 4, left: 2 }}>
            <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} hide />
            <YAxis hide domain={["dataMin", "dataMax"]} />
            <Line
              type="monotone"
              dataKey="avg"
              stroke={CHART_COLORS.line}
              strokeWidth={1.5}
              dot={isolatedDot(rows, 2)}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
