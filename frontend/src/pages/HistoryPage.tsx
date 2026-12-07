import {
  REGISTER_SPECS,
  formatRegister,
  isSensorReadFailure,
  type RegisterSpec,
} from "@soilmon/shared";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Badge } from "../components/Badge";
import { Card } from "../components/Card";
import { LoadError } from "../components/LoadError";
import { PageHeader } from "../components/PageHeader";
import { RawRegisterNote } from "../components/RawRegisterNote";
import { Segmented } from "../components/Segmented";
import { TextField } from "../components/TextField";
import { TrendChart } from "../components/TrendChart";
import {
  ApiError,
  describeApiError,
  fetchNodeSeries,
  fetchNodeTelemetry,
  fetchNodes,
  type ApiNode,
  type TelemetryRecord,
} from "../lib/api";
import { CHART_REGISTERS, registerLabel } from "../lib/metricGroups";
import { SERIES_MAX_MS, bucketFor } from "../lib/series";
import { DAY_MS, formatDateTimeWib, wibInputToIso } from "../lib/time";
import { useLoad } from "../lib/useLoad";

/** Paket per permintaan. Batas backend 500; 50 adalah nilai bawaannya. */
const PAGE_LIMIT = 50;
const REGISTER_COUNT = REGISTER_SPECS.length;

type ValueView = "unit" | "raw";
type Display = "table" | "chart";

const DISPLAY_OPTIONS = [
  { value: "table", label: "Tabel" },
  { value: "chart", label: "Grafik" },
] as const;

const METRIC_OPTIONS = CHART_REGISTERS.map((i) => ({ value: String(i), label: registerLabel(i) }));

const VIEW_OPTIONS = [
  { value: "unit", label: "Nilai bersatuan" },
  { value: "raw", label: "Tampilkan raw" },
] as const;

/** Simbol yang berubah arti bila dikapitalkan; judul lain tetap ikut label-mono. */
const KEEP_CASE_LABELS = new Set(["pH"]);

/**
 * label-mono mengapitalkan teks, sehingga "µS/cm" tampil "MS/CM" (terbaca milliSiemens).
 * Satuan dan simbol seperti pH memakai normal-case.
 */
function RegisterHeading({ spec }: { spec: RegisterSpec }) {
  return (
    <>
      <span className={KEEP_CASE_LABELS.has(spec.label) ? "normal-case" : undefined}>
        {spec.label}
      </span>
      {spec.unit && <span className="normal-case"> ({spec.unit})</span>}
    </>
  );
}

export function HistoryPage() {
  const [params, setParams] = useSearchParams();
  const [fromText, setFromText] = useState("");
  const [toText, setToText] = useState("");
  const [view, setView] = useState<ValueView>("unit");
  const [display, setDisplay] = useState<Display>("table");
  const [metric, setMetric] = useState(String(CHART_REGISTERS[0]));

  // GET /nodes hanya berisi node yang boleh dibaca pengguna ini; admin mendapat semuanya.
  const nodes = useLoad(fetchNodes, "nodes");
  const list = nodes.data ?? [];
  const requested = params.get("node");
  const node = list.find((n) => n.code === requested) ?? list[0] ?? null;

  const from = wibInputToIso(fromText);
  const to = wibInputToIso(toText);
  const reversed = from !== null && to !== null && from >= to;
  const filtered = fromText !== "" || toText !== "";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Data History"
        description={
          display === "table"
            ? "Satu baris = satu paket data dari node, terbaru di atas."
            : "Rata-rata bacaan per bucket waktu untuk satu metrik."
        }
      />

      {nodes.error ? (
        <LoadError error={nodes.error} nodeCode="" onRetry={nodes.reload} />
      ) : nodes.loading ? (
        <Card>
          <p role="status" className="text-sm text-ink-muted">
            Memuat daftar node…
          </p>
        </Card>
      ) : node === null ? (
        <Card>
          <p className="text-sm text-ink-muted">Belum ada node yang bisa Anda akses.</p>
        </Card>
      ) : (
        <>
          <Card padded={false} className="space-y-4 px-4 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Segmented
                ariaLabel="Pilih node"
                value={node.code}
                onChange={(code) => setParams({ node: code })}
                options={list.map((n) => ({ value: n.code, label: n.code }))}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Segmented
                  ariaLabel="Bentuk tampilan"
                  value={display}
                  onChange={setDisplay}
                  options={DISPLAY_OPTIONS}
                />
                {display === "table" ? (
                  <Segmented
                    ariaLabel="Tampilan nilai sensor"
                    value={view}
                    onChange={setView}
                    options={VIEW_OPTIONS}
                  />
                ) : (
                  <Segmented
                    ariaLabel="Pilih metrik"
                    value={metric}
                    onChange={setMetric}
                    options={METRIC_OPTIONS}
                  />
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <TextField
                className="min-w-0 flex-1 basis-56"
                label="Dari (WIB)"
                type="datetime-local"
                value={fromText}
                onChange={(e) => setFromText(e.target.value)}
                error={reversed ? "Harus lebih awal dari waktu Sampai." : undefined}
              />
              <TextField
                className="min-w-0 flex-1 basis-56"
                label="Sampai (WIB)"
                type="datetime-local"
                value={toText}
                onChange={(e) => setToText(e.target.value)}
                hint={
                  display === "chart" && !filtered
                    ? "Tanpa rentang, grafik menampilkan 24 jam terakhir."
                    : "Paket pada menit ini tidak ikut."
                }
              />
              <button
                type="button"
                disabled={!filtered}
                onClick={() => {
                  setFromText("");
                  setToText("");
                }}
                className="rounded-xl border border-line px-4 py-2.5 text-xs font-semibold text-ink-soft hover:bg-line-soft disabled:opacity-40 pointer-coarse:min-h-11"
              >
                Hapus rentang
              </button>
            </div>
          </Card>

          <RawRegisterNote />

          {reversed ? (
            <Card>
              <p role="alert" className="text-sm text-danger-ink">
                Rentang waktu terbalik. Ubah Dari atau Sampai agar riwayat bisa dimuat.
              </p>
            </Card>
          ) : display === "chart" ? (
            <HistoryChart
              key={`${node.code}|${from ?? ""}|${to ?? ""}`}
              nodeCode={node.code}
              from={from}
              to={to}
              index={Number(metric)}
            />
          ) : (
            <HistoryResults
              key={`${node.code}|${from ?? ""}|${to ?? ""}`}
              node={node}
              from={from}
              to={to}
              view={view}
              onClearRange={
                filtered
                  ? () => {
                      setFromText("");
                      setToText("");
                    }
                  : null
              }
            />
          )}
        </>
      )}
    </div>
  );
}

/**
 * Grafik riwayat. Tanpa Dari dan Sampai: 24 jam terakhir. Hanya Sampai: 24 jam sebelum Sampai.
 * Hanya Dari: dari Dari sampai sekarang. Bucket 15 menit sampai 2 hari, 1 jam di atasnya.
 * Dipasang ulang (key) tiap node atau rentang berubah, jadi "sekarang" dihitung saat itu.
 */
function HistoryChart({
  nodeCode,
  from,
  to,
  index,
}: {
  nodeCode: string;
  from: string | null;
  to: string | null;
  index: number;
}) {
  const [now] = useState(() => Date.now());
  const toMs = to === null ? now : new Date(to).getTime();
  const fromMs = from === null ? toMs - DAY_MS : new Date(from).getTime();

  if (fromMs >= toMs) {
    return (
      <Card>
        <p role="alert" className="text-sm text-danger-ink">
          Waktu Dari belum lewat. Pilih waktu sebelum sekarang, atau isi juga waktu Sampai.
        </p>
      </Card>
    );
  }
  if (toMs - fromMs > SERIES_MAX_MS) {
    return (
      <Card>
        <p role="alert" className="text-sm text-danger-ink">
          Grafik paling panjang 31 hari. Persempit rentang Dari dan Sampai, atau pakai Tabel.
        </p>
      </Card>
    );
  }
  return (
    <HistoryChartLoader
      nodeCode={nodeCode}
      from={new Date(fromMs).toISOString()}
      to={new Date(toMs).toISOString()}
      index={index}
    />
  );
}

function HistoryChartLoader({
  nodeCode,
  from,
  to,
  index,
}: {
  nodeCode: string;
  from: string;
  to: string;
  index: number;
}) {
  const bucket = bucketFor(new Date(to).getTime() - new Date(from).getTime());
  const series = useLoad(
    (signal) => fetchNodeSeries(nodeCode, { from, to, bucket, signal }),
    "series",
  );

  if (series.error) {
    return <LoadError error={series.error} nodeCode={nodeCode} onRetry={series.reload} />;
  }
  if (series.data === null) {
    return (
      <Card>
        <p role="status" className="text-sm text-ink-muted">
          Memuat grafik {nodeCode}…
        </p>
      </Card>
    );
  }
  return (
    <Card>
      <p className="mb-4 font-mono text-xs text-ink-muted">
        {formatDateTimeWib(from)} sampai {formatDateTimeWib(to)}
      </p>
      <TrendChart series={series.data} index={index} />
    </Card>
  );
}

/**
 * "Muat lebih lama" meminta halaman berikutnya dengan `to` tepat setelah paket paling lama yang
 * tampil (backend tidak punya kursor). Dipasang ulang (key) tiap node atau rentang berubah.
 */
function HistoryResults({
  node,
  from,
  to,
  view,
  onClearRange,
}: {
  node: ApiNode;
  from: string | null;
  to: string | null;
  view: ValueView;
  onClearRange: (() => void) | null;
}) {
  const nodeCode = node.code;
  const first = useLoad(
    (signal) =>
      fetchNodeTelemetry(nodeCode, {
        limit: PAGE_LIMIT,
        from: from ?? undefined,
        to: to ?? undefined,
        signal,
      }),
    "first",
  );
  const [older, setOlder] = useState<{ records: TelemetryRecord[]; lastCount: number | null }>({
    records: [],
    lastCount: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<ApiError | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  if (first.error) {
    return <LoadError error={first.error} nodeCode={nodeCode} onRetry={first.reload} />;
  }
  if (first.data === null) {
    return (
      <Card>
        <p role="status" className="text-sm text-ink-muted">
          Memuat riwayat {nodeCode}…
        </p>
      </Card>
    );
  }

  const records = [...first.data, ...older.records];
  // Halaman yang tidak penuh berarti sudah sampai paket paling lama.
  const hasMore = (older.lastCount ?? first.data.length) === PAGE_LIMIT;

  async function loadMore() {
    const oldest = records[records.length - 1];
    if (!oldest || loadingMore) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoadingMore(true);
    setMoreError(null);
    try {
      // `to` tidak termasuk, dan ISO hanya sampai milidetik sedangkan database menyimpan
      // mikrodetik. Tambah 1 ms supaya paket sesama milidetik tidak terlewat; duplikat dibuang lewat id.
      const before = new Date(new Date(oldest.receivedAt).getTime() + 1).toISOString();
      const page = await fetchNodeTelemetry(nodeCode, {
        limit: PAGE_LIMIT,
        from: from ?? undefined,
        to: before,
        signal: controller.signal,
      });
      const seen = new Set(records.map((r) => r.id));
      const fresh = page.filter((r) => !seen.has(r.id));
      // Tanpa paket baru, anggap habis supaya tombol tidak berputar di tempat.
      setOlder((prev) => ({
        records: [...prev.records, ...fresh],
        lastCount: fresh.length === 0 ? 0 : page.length,
      }));
    } catch (err) {
      if (controller.signal.aborted) return;
      setMoreError(
        err instanceof ApiError
          ? err
          : new ApiError(0, "unexpected_error", "Terjadi kesalahan yang tidak terduga."),
      );
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  if (records.length === 0) {
    return (
      <Card>
        {onClearRange ? (
          <>
            <p className="text-sm text-ink-muted">
              Tidak ada paket dari {nodeCode} pada rentang waktu ini.
              {node.lastReceivedAt &&
                ` Paket terakhir node ini diterima ${formatDateTimeWib(node.lastReceivedAt)}.`}
            </p>
            <button
              type="button"
              onClick={onClearRange}
              className="mt-4 rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink-soft hover:bg-line-soft pointer-coarse:min-h-11"
            >
              Hapus rentang waktu
            </button>
          </>
        ) : (
          <p className="text-sm text-ink-muted">
            Node {nodeCode} belum mengirim paket data. Paket muncul di sini setelah gateway
            mengirimnya ke backend.
          </p>
        )}
      </Card>
    );
  }

  return (
    <>
      <Card padded={false} className="overflow-x-auto p-2">
        <table className="w-full min-w-[920px] text-left text-sm">
          <caption className="sr-only">
            Paket telemetry node {nodeCode}, terbaru di atas.{" "}
            {view === "raw"
              ? "R1 sampai R7 adalah register mentah."
              : "Nilai sensor memakai mapping yang belum diverifikasi datasheet."}{" "}
            Baris bertanda Gagal baca adalah paket dengan kelembapan, suhu, dan pH bernilai 0; paket
            itu tidak dipakai di grafik.
          </caption>
          <thead>
            <tr className="label-mono [&>th]:bg-canvas [&>th]:px-4 [&>th]:py-3 [&>th]:font-medium">
              <th scope="col" className="sticky left-0 rounded-l-xl">
                Waktu diterima
              </th>
              <th scope="col">Waktu ukur</th>
              <th scope="col" className="text-right">
                Baterai (V)
              </th>
              {REGISTER_SPECS.map((spec, i) => (
                <th
                  key={spec.raw}
                  scope="col"
                  className={`text-right whitespace-nowrap ${i === REGISTER_COUNT - 1 ? "rounded-r-xl" : ""}`}
                >
                  {view === "raw" ? spec.raw : <RegisterHeading spec={spec} />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records.map((r) => {
              const failed = isSensorReadFailure(r.rawRegisters);
              return (
                <tr
                  key={r.id}
                  className={`border-b border-line-soft last:border-0 [&>td]:px-4 [&>td]:py-3 ${failed ? "[&>td]:text-ink-muted" : ""}`}
                >
                  <td className="sticky left-0 bg-surface font-mono text-xs whitespace-nowrap text-ink">
                    {formatDateTimeWib(r.receivedAt)}
                    {failed && (
                      <span className="ml-2 align-middle">
                        <Badge tone="warning">Gagal baca</Badge>
                      </span>
                    )}
                  </td>
                  <td className="font-mono text-xs whitespace-nowrap text-ink">
                    {r.measuredAt === null ? <Missing /> : formatDateTimeWib(r.measuredAt)}
                  </td>
                  <td className="text-right font-mono text-xs tabular-nums text-ink">
                    {r.batteryVoltage === null ? <Missing /> : r.batteryVoltage.toFixed(2)}
                  </td>
                  {REGISTER_SPECS.map((spec, i) => {
                    const raw = r.rawRegisters[i];
                    const shown = view === "raw" ? raw : formatRegister(i, raw);
                    return (
                      <td
                        key={spec.raw}
                        title={
                          view === "unit" && raw !== undefined
                            ? `${spec.raw} mentah: ${raw}`
                            : undefined
                        }
                        className="text-right font-mono text-xs tabular-nums text-ink"
                      >
                        {shown === undefined || shown === null ? <Missing /> : shown}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3 px-2">
        <p className="text-xs text-ink-muted">
          {hasMore
            ? `Menampilkan ${records.length} paket, terbaru di atas.`
            : `Semua ${records.length} paket pada rentang ini sudah ditampilkan.`}
        </p>
        {hasMore && (
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            aria-busy={loadingMore}
            className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink-soft hover:bg-line-soft disabled:opacity-50 pointer-coarse:min-h-11"
          >
            {loadingMore ? "Memuat…" : `Muat ${PAGE_LIMIT} paket lebih lama`}
          </button>
        )}
      </div>
      {moreError && (
        <p role="alert" className="px-2 text-xs text-danger-ink">
          {describeApiError(moreError, nodeCode)} Tekan tombol untuk mencoba lagi.
        </p>
      )}
    </>
  );
}

/** Sel tanpa nilai: "-" untuk mata, dan teks untuk pembaca layar. */
function Missing() {
  return (
    <>
      <span aria-hidden>-</span>
      <span className="sr-only">tidak ada</span>
    </>
  );
}
