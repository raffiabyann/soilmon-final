import { scaleRegister } from "@soilmon/shared";
import type { Series, SeriesBucket } from "./api";
import { DAY_MS, HOUR_MS } from "./time";

/** Rentang di pemilih grafik Dashboard. */
export type TrendRange = "24h" | "7d";

export const TREND_RANGES: Record<TrendRange, { label: string; ms: number; bucket: SeriesBucket }> =
  {
    "24h": { label: "24 jam", ms: DAY_MS, bucket: "15m" },
    "7d": { label: "7 hari", ms: 7 * DAY_MS, bucket: "1h" },
  };

/** Batas backend untuk satu permintaan series (05 §7.2). */
export const SERIES_MAX_MS = 31 * DAY_MS;

/** 15 menit sampai 2 hari (paling banyak 192 titik), 1 jam di atasnya (paling banyak 744). */
export function bucketFor(spanMs: number): SeriesBucket {
  return spanMs <= 2 * DAY_MS ? "15m" : "1h";
}

/** `ms` terakhir sampai sekarang, untuk fetchNodeSeries. */
export function lastWindow(ms: number): { from: string; to: string } {
  const to = Date.now();
  return { from: new Date(to - ms).toISOString(), to: new Date(to).toISOString() };
}

/** Satu titik grafik untuk satu register, sudah bersatuan. null = tidak ada bacaan di bucket itu. */
export interface ChartRow {
  t: number;
  avg: number | null;
  /** [min, max] untuk pita rentang; null kalau bucket kosong. */
  range: [number, number] | null;
  count: number;
  failed: number;
}

export function chartRows(series: Series, index: number): ChartRow[] {
  return series.points.map((p) => {
    const avg = scaleRegister(index, p.avg?.[index] ?? null);
    const min = scaleRegister(index, p.min?.[index] ?? null);
    const max = scaleRegister(index, p.max?.[index] ?? null);
    return {
      t: new Date(p.bucketStart).getTime(),
      avg,
      range: min !== null && max !== null ? [min, max] : null,
      count: p.count,
      failed: p.failed,
    };
  });
}

/** Titik tanpa tetangga berbacaan: garis tidak tergambar di sana, jadi titiknya perlu dot. */
export function isIsolated(rows: ChartRow[], i: number): boolean {
  return rows[i]?.avg != null && rows[i - 1]?.avg == null && rows[i + 1]?.avg == null;
}

export interface ChartSummary {
  /** Titik dengan bacaan. 0 berarti tidak ada bacaan sama sekali di rentang ini. */
  readings: number;
  failed: number;
  min: number | null;
  max: number | null;
  avg: number | null;
}

/** Terendah dan tertinggi dari min/max bucket; rata-rata ditimbang jumlah paket per bucket. */
export function summarize(rows: ChartRow[]): ChartSummary {
  let readings = 0;
  let failed = 0;
  let weighted = 0;
  let packets = 0;
  let min: number | null = null;
  let max: number | null = null;
  for (const r of rows) {
    failed += r.failed;
    if (r.avg === null || r.range === null) continue;
    readings += 1;
    weighted += r.avg * r.count;
    packets += r.count;
    min = min === null ? r.range[0] : Math.min(min, r.range[0]);
    max = max === null ? r.range[1] : Math.max(max, r.range[1]);
  }
  return { readings, failed, min, max, avg: packets > 0 ? weighted / packets : null };
}

const WIB_OFFSET_MS = 7 * HOUR_MS;
const TICK_STEPS = [
  HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  DAY_MS,
  2 * DAY_MS,
  7 * DAY_MS,
];

/**
 * Label sumbu waktu pada jam atau tengah malam WIB yang bulat, paling banyak sekitar 8 label.
 * `daily` true berarti labelnya tanggal, bukan jam.
 */
export function timeTicks(fromMs: number, toMs: number): { ticks: number[]; daily: boolean } {
  const span = toMs - fromMs;
  const step = TICK_STEPS.find((s) => span / s <= 8) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
  const first = Math.ceil((fromMs + WIB_OFFSET_MS) / step) * step - WIB_OFFSET_MS;
  const ticks: number[] = [];
  for (let t = first; t <= toMs; t += step) ticks.push(t);
  return { ticks, daily: step >= DAY_MS };
}
