import { ChartLine } from "lucide-react";
import { useState } from "react";
import { describeApiError, fetchNodeSeries, type ApiNode } from "../lib/api";
import { CHART_REGISTERS, registerLabel } from "../lib/metricGroups";
import { TREND_RANGES, lastWindow, type TrendRange } from "../lib/series";
import { CHART_REFRESH_MS, usePolling, type Polled } from "../lib/usePolling";
import { Card } from "./Card";
import { SectionHeader } from "./SectionHeader";
import { Segmented } from "./Segmented";
import { TrendChart } from "./TrendChart";

const RANGE_OPTIONS = (Object.keys(TREND_RANGES) as TrendRange[]).map((value) => ({
  value,
  label: TREND_RANGES[value].label,
}));

const METRIC_OPTIONS = CHART_REGISTERS.map((i) => ({ value: String(i), label: registerLabel(i) }));

/** Grafik tren di Dashboard: pilih node, metrik, dan rentang. Data dari GET .../telemetry/series. */
export function TrendSection({ nodes }: { nodes: Polled<ApiNode[]> }) {
  const [requested, setRequested] = useState<string | null>(null);
  const [metric, setMetric] = useState(String(CHART_REGISTERS[0]));
  const [range, setRange] = useState<TrendRange>("24h");

  const list = nodes.data ?? [];
  // Node yang mengirim paling akhir lebih berguna sebagai pilihan awal daripada urutan kode.
  const fallback =
    [...list]
      .filter((n) => n.lastReceivedAt !== null)
      .sort((a, b) => (b.lastReceivedAt ?? "").localeCompare(a.lastReceivedAt ?? ""))[0] ?? list[0];
  const node = list.find((n) => n.code === requested) ?? fallback ?? null;

  // Tanpa daftar node, Status sistem dan kartu node sudah menjelaskan sebabnya.
  if (node === null) return null;

  return (
    <section className="space-y-3">
      <SectionHeader icon={ChartLine} title="Tren" />
      <Card className="space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          {list.length > 1 && (
            <Segmented
              ariaLabel="Pilih node"
              value={node.code}
              onChange={setRequested}
              options={list.map((n) => ({ value: n.code, label: n.code }))}
            />
          )}
          <Segmented
            ariaLabel="Pilih metrik"
            value={metric}
            onChange={setMetric}
            options={METRIC_OPTIONS}
          />
          <Segmented
            ariaLabel="Pilih rentang"
            value={range}
            onChange={setRange}
            options={RANGE_OPTIONS}
          />
        </div>
        <TrendBody
          key={`${node.code}|${range}`}
          nodeCode={node.code}
          range={range}
          index={Number(metric)}
        />
      </Card>
    </section>
  );
}

function TrendBody({
  nodeCode,
  range,
  index,
}: {
  nodeCode: string;
  range: TrendRange;
  index: number;
}) {
  const { ms, bucket } = TREND_RANGES[range];
  // Jendela dihitung ulang di setiap pemuatan, jadi grafik ikut bergeser ke waktu sekarang.
  const series = usePolling(
    (signal) => fetchNodeSeries(nodeCode, { ...lastWindow(ms), bucket, signal }),
    `${nodeCode}|${range}`,
    CHART_REFRESH_MS,
  );

  if (series.data === null) {
    if (series.error) {
      return (
        <div role="alert" className="text-sm text-danger-ink">
          <p>{describeApiError(series.error, nodeCode)}</p>
          <button
            type="button"
            onClick={series.refresh}
            className="mt-2 rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink-soft hover:bg-line-soft pointer-coarse:min-h-11"
          >
            Coba lagi
          </button>
        </div>
      );
    }
    return (
      <p role="status" className="flex h-64 items-center justify-center text-sm text-ink-muted">
        Memuat grafik {nodeCode}…
      </p>
    );
  }
  return (
    <>
      <TrendChart series={series.data} index={index} />
      {series.error && (
        <p role="alert" className="text-xs text-danger-ink">
          Gagal memperbarui grafik. Menampilkan data yang terakhir berhasil dimuat.
        </p>
      )}
    </>
  );
}
