import {
  OFFLINE_AFTER_MINUTES,
  REGISTER_SPECS,
  formatRegister,
  isOnline,
  isSensorReadFailure,
} from "@soilmon/shared";
import { Battery, Clock } from "lucide-react";
import type { ReactNode } from "react";
import {
  describeApiError,
  fetchNodeSeries,
  fetchNodeTelemetry,
  type ApiNode,
  type Series,
  type TelemetryRecord,
} from "../lib/api";
import { PRIMARY_REGISTERS, SECONDARY_REGISTERS } from "../lib/metricGroups";
import { TREND_RANGES, chartRows, lastWindow } from "../lib/series";
import { formatAgo, formatDateTimeWib } from "../lib/time";
import { useNow } from "../lib/useNow";
import { CHART_REFRESH_MS, DASHBOARD_REFRESH_MS, usePolling, type Polled } from "../lib/usePolling";
import { Badge } from "./Badge";
import { Card } from "./Card";
import { Sparkline } from "./Sparkline";

/**
 * Status dari GET /nodes; baterai dan nilai sensor dari paket terakhir (telemetry?limit=1);
 * sparkline dari GET .../telemetry/series 24 jam.
 */
export function NodeStatusCards({ nodes }: { nodes: Polled<ApiNode[]> }) {
  const now = useNow(DASHBOARD_REFRESH_MS);

  if (nodes.data === null) {
    // Penyebab error sudah tampil di Status sistem; di sini tidak diulang.
    if (nodes.error) {
      return (
        <Card>
          <p className="text-sm text-ink-muted">
            Daftar node belum bisa dimuat. Penyebabnya ada di Status sistem di atas.
          </p>
        </Card>
      );
    }
    return (
      <Card>
        <p role="status" className="text-sm text-ink-muted">
          Memuat daftar node…
        </p>
      </Card>
    );
  }
  if (nodes.data.length === 0) {
    return (
      <Card>
        <p className="text-sm text-ink-muted">Belum ada node yang bisa Anda akses.</p>
      </Card>
    );
  }
  const backendFailing = nodes.error !== null;
  return (
    <ul className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {nodes.data.map((node) => (
        <li key={node.code}>
          <NodeCard node={node} now={now} backendFailing={backendFailing} />
        </li>
      ))}
    </ul>
  );
}

function NodeCard({
  node,
  now,
  backendFailing,
}: {
  node: ApiNode;
  now: Date;
  backendFailing: boolean;
}) {
  const { lastReceivedAt } = node;
  const online = isOnline(lastReceivedAt, now);
  return (
    <Card className="h-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-mono text-sm font-semibold text-ink">{node.code}</h3>
        {lastReceivedAt === null ? (
          <Badge tone="neutral">Belum pernah mengirim</Badge>
        ) : (
          <Badge tone={online ? "ok" : "danger"}>{online ? "Online" : "Offline"}</Badge>
        )}
      </div>

      {lastReceivedAt === null ? (
        <p className="text-sm text-ink-muted">
          Belum ada paket dari node ini. Kartu terisi setelah gateway mengirim paket pertama.
        </p>
      ) : (
        <LatestPacket
          nodeCode={node.code}
          lastReceivedAt={lastReceivedAt}
          online={online}
          now={now}
          backendFailing={backendFailing}
        />
      )}
    </Card>
  );
}

/**
 * `backendFailing`: GET /nodes juga gagal, jadi penyebabnya backend dan sudah tampil di Status
 * sistem. Pesan per kartu hanya untuk telemetry satu node yang gagal sementara backend normal.
 */
function LatestPacket({
  nodeCode,
  lastReceivedAt,
  online,
  now,
  backendFailing,
}: {
  nodeCode: string;
  lastReceivedAt: string;
  online: boolean;
  now: Date;
  backendFailing: boolean;
}) {
  const latest = usePolling(
    (signal) => fetchNodeTelemetry(nodeCode, { limit: 1, signal }),
    nodeCode,
    DASHBOARD_REFRESH_MS,
  );
  const record = latest.data?.[0];
  // Sparkline 24 jam untuk keempat metrik utama: satu permintaan berisi ketujuh register.
  const trend = usePolling(
    (signal) =>
      fetchNodeSeries(nodeCode, { ...lastWindow(TREND_RANGES["24h"].ms), bucket: "15m", signal }),
    nodeCode,
    CHART_REFRESH_MS,
  );

  return (
    <>
      <div className="space-y-1 text-xs text-ink-muted">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <Clock className="size-3.5" aria-hidden /> Paket terakhir
            <span className="font-mono text-ink">{formatDateTimeWib(lastReceivedAt)}</span>
          </span>
          <span className={online ? undefined : "text-danger-ink"}>
            {formatAgo(lastReceivedAt, now)}
          </span>
          {record && (
            <span className="inline-flex items-center gap-1.5">
              <Battery className="size-3.5" aria-hidden /> Baterai
              <span className="font-mono text-ink tabular-nums">
                {record.batteryVoltage === null ? (
                  <Missing />
                ) : (
                  `${record.batteryVoltage.toFixed(2)} V`
                )}
              </span>
            </span>
          )}
        </p>
        {!online && (
          <p className="text-danger-ink">
            Tidak mengirim lebih dari {OFFLINE_AFTER_MINUTES} menit, nilai di bawah adalah kiriman
            terakhir.
          </p>
        )}
      </div>
      <PacketValues
        latest={latest}
        record={record}
        trend={trend.data}
        nodeCode={nodeCode}
        backendFailing={backendFailing}
      />
    </>
  );
}

function PacketValues({
  latest,
  record,
  trend,
  nodeCode,
  backendFailing,
}: {
  latest: Polled<TelemetryRecord[]>;
  record: TelemetryRecord | undefined;
  /** null selama sparkline belum termuat atau gagal dimuat; kartu tetap tampil tanpa sparkline. */
  trend: Series | null;
  nodeCode: string;
  backendFailing: boolean;
}) {
  if (latest.data === null) {
    if (latest.error && backendFailing) {
      return <p className="text-sm text-ink-muted">Paket terakhir belum termuat.</p>;
    }
    if (latest.error) {
      return (
        <div role="alert" className="text-xs text-danger-ink">
          <p>{describeApiError(latest.error, nodeCode)}</p>
          <button
            type="button"
            onClick={latest.refresh}
            className="mt-2 rounded-xl border border-line px-4 py-2 font-semibold text-ink-soft hover:bg-line-soft pointer-coarse:min-h-11"
          >
            Coba lagi
          </button>
        </div>
      );
    }
    return (
      <p role="status" className="text-sm text-ink-muted">
        Memuat paket terakhir…
      </p>
    );
  }
  if (!record) {
    return <p className="text-sm text-ink-muted">Paket terakhir tidak ditemukan.</p>;
  }

  const failed = isSensorReadFailure(record.rawRegisters);
  const valueOf = (i: number) => (failed ? null : formatRegister(i, record.rawRegisters[i]));
  // Semua metrik memakai paket yang sama, jadi kalau satu kosong, keempatnya kosong: cukup satu kalimat.
  const noReadings = trend !== null && trend.points.every((p) => p.avg === null);
  return (
    <>
      {failed && (
        <p role="status" className="rounded-xl bg-accent-soft px-4 py-2.5 text-sm text-ink">
          Sensor gagal membaca pada paket ini: kelembapan, suhu, dan pH bernilai 0. Nilainya tidak
          ditampilkan dan tidak dipakai di grafik.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-5">
        {PRIMARY_REGISTERS.map((i) => (
          <Reading key={i} index={i} value={valueOf(i)} size="lg">
            {!noReadings && <Sparkline rows={trend && chartRows(trend, i)} index={i} />}
          </Reading>
        ))}
      </dl>
      {noReadings && <p className="text-xs text-ink-muted">Tidak ada bacaan 24 jam terakhir.</p>}
      <dl className="grid grid-cols-3 gap-x-4 border-t border-line-soft pt-4">
        {SECONDARY_REGISTERS.map((i) => (
          <Reading key={i} index={i} value={valueOf(i)} size="sm" />
        ))}
      </dl>
      <details className="text-xs">
        <summary className="cursor-pointer font-semibold text-ink-soft select-none hover:text-ink pointer-coarse:py-2">
          Nilai mentah R1 sampai R7
        </summary>
        <dl className="mt-2 grid grid-cols-4 gap-x-3 gap-y-2 font-mono sm:grid-cols-7">
          {REGISTER_SPECS.map((spec, i) => (
            <div key={spec.raw}>
              <dt className="text-ink-muted">{spec.raw}</dt>
              <dd className="text-ink tabular-nums">{record.rawRegisters[i] ?? <Missing />}</dd>
            </div>
          ))}
        </dl>
      </details>
      {latest.error && !backendFailing && (
        <p role="alert" className="text-xs text-danger-ink">
          Gagal memperbarui. Menampilkan paket terakhir yang berhasil dimuat.
        </p>
      )}
    </>
  );
}

/** Satu nilai bersatuan. `lg` untuk metrik utama, `sm` untuk N, P, K. */
function Reading({
  index,
  value,
  size,
  children,
}: {
  index: number;
  value: string | null;
  size: "lg" | "sm";
  /** Sparkline di bawah nilai. */
  children?: ReactNode;
}) {
  const spec = REGISTER_SPECS[index];
  if (!spec) return null;
  return (
    <div className="min-w-0">
      <dt className="truncate text-xs font-semibold text-ink-muted">{spec.label}</dt>
      <dd className="mt-1 leading-none text-ink tabular-nums">
        {value === null ? (
          <span className={size === "lg" ? "text-2xl font-bold" : "text-base font-bold"}>
            <Missing />
          </span>
        ) : (
          <>
            <span
              className={
                size === "lg" ? "text-2xl font-bold tracking-tight" : "text-base font-bold"
              }
            >
              {value}
            </span>
            {spec.unit && (
              <span className="ml-1 text-xs font-semibold text-ink-muted">{spec.unit}</span>
            )}
          </>
        )}
      </dd>
      {children && <dd className="mt-2">{children}</dd>}
    </div>
  );
}

/** Nilai kosong: "-" untuk mata, dan teks untuk pembaca layar. */
function Missing() {
  return (
    <>
      <span aria-hidden>-</span>
      <span className="sr-only">tidak ada</span>
    </>
  );
}
