import { Droplets, History, Radio, TriangleAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Badge, type BadgeTone } from "../components/Badge";
import { Card } from "../components/Card";
import { LoadError } from "../components/LoadError";
import { PageHeader } from "../components/PageHeader";
import { SectionHeader } from "../components/SectionHeader";
import { Segmented } from "../components/Segmented";
import { TextField } from "../components/TextField";
import {
  ApiError,
  createIrrigationCommand,
  describeApiError,
  describeErrorDetails,
  fetchIrrigation,
  isActiveCommand,
  type GatewayStatus,
  type IrrigationCommand,
  type IrrigationStatus,
} from "../lib/api";
import { useAuthState } from "../lib/auth";
import { GATEWAY_SILENT_MS, PUMP_MAX_SEC, RELAYS } from "../lib/pump";
import { formatAgo, formatDateTimeWib } from "../lib/time";
import { useNow } from "../lib/useNow";
import { usePolling, type Polled } from "../lib/usePolling";

const ACTIVE_REFRESH_MS = 3_000;
const IDLE_REFRESH_MS = 15_000;

const STATUS: Record<IrrigationStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: "Menunggu gateway", tone: "neutral" },
  sent: { label: "Diterima gateway", tone: "water" },
  running: { label: "Menyiram", tone: "water" },
  done: { label: "Selesai", tone: "ok" },
  expired: { label: "Hangus", tone: "warning" },
  rejected: { label: "Ditolak", tone: "danger" },
};

interface IrrigationData {
  commands: IrrigationCommand[];
  gateway: GatewayStatus;
}

/** Siram manual: formulir, keadaan gateway, dan riwayat perintah. Hanya untuk admin. */
export function PumpPage() {
  const { session } = useAuthState();
  // Menu ini tidak tampil untuk viewer; kalau alamatnya diketik, kembali ke beranda.
  // Yang benar-benar menolak viewer adalah backend (403).
  if (session?.role !== "admin") return <Navigate to="/" replace />;
  return <PumpControl />;
}

function PumpControl() {
  const [hasActive, setHasActive] = useState(false);
  const irrigation = usePolling<IrrigationData>(
    async (signal) => {
      const data = await fetchIrrigation(signal);
      setHasActive(data.commands.some(isActiveCommand));
      return data;
    },
    "irrigation",
    hasActive ? ACTIVE_REFRESH_MS : IDLE_REFRESH_MS,
  );

  return (
    <div className="space-y-8">
      <PageHeader
        title="Pompa"
        description="Siram manual lewat gateway. Gateway memeriksa perintah baru tiap 5 detik."
      />
      {irrigation.data === null ? (
        irrigation.error ? (
          <LoadError error={irrigation.error} nodeCode="" onRetry={irrigation.refresh} />
        ) : (
          <Card>
            <p role="status" className="text-sm text-ink-muted">
              Memuat data pompa…
            </p>
          </Card>
        )
      ) : (
        <Loaded data={irrigation.data} polled={irrigation} />
      )}
    </div>
  );
}

function Loaded({ data, polled }: { data: IrrigationData; polled: Polled<IrrigationData> }) {
  return (
    <>
      {polled.error && (
        <p role="alert" className="text-xs text-danger-ink">
          Gagal memperbarui: {describeApiError(polled.error, "")} Data di bawah bisa sudah lama.
        </p>
      )}

      <section className="space-y-3">
        <SectionHeader icon={Radio} title="Gateway" />
        <GatewayCard data={data} fetchedAt={polled.lastSuccessAt} />
      </section>

      <section className="space-y-3">
        <SectionHeader icon={Droplets} title="Siram sekarang" />
        <PumpForm commands={data.commands} onSent={polled.refresh} />
      </section>

      <section className="space-y-3">
        <SectionHeader icon={History} title="Riwayat perintah" />
        <CommandHistory commands={data.commands} />
      </section>
    </>
  );
}

/** Jam server saat ini, supaya umur data tidak ikut meleset kalau jam perangkat salah. */
function useServerNow(serverTime: string, fetchedAt: Date | null): Date {
  const now = useNow(ACTIVE_REFRESH_MS);
  const elapsed = fetchedAt ? Math.max(0, now.getTime() - fetchedAt.getTime()) : 0;
  return new Date(new Date(serverTime).getTime() + elapsed);
}

function GatewayCard({ data, fetchedAt }: { data: IrrigationData; fetchedAt: Date | null }) {
  const { gateway, commands } = data;
  const now = useServerNow(gateway.serverTime, fetchedAt);
  const silent = (at: string | null) =>
    at === null || now.getTime() - new Date(at).getTime() > GATEWAY_SILENT_MS;

  const seen = [gateway.lastPollAt, gateway.lastTelemetryAt]
    .filter((at): at is string => at !== null)
    .sort()
    .at(-1);
  const offline = silent(seen ?? null);
  // Selama pompa menyala gateway tidak memeriksa perintah, jadi ini hanya dinilai saat menganggur.
  const notPolling = !offline && silent(gateway.lastPollAt) && !commands.some(isActiveCommand);

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={offline ? "danger" : "ok"} dot>
          {offline ? "Tidak terlihat" : "Terlihat"}
        </Badge>
        <p className="text-sm text-ink">
          {seen ? `Terakhir terlihat ${formatAgo(seen, now)}` : "Belum pernah terlihat"}
        </p>
      </div>
      <dl className="grid gap-3 text-xs sm:grid-cols-2">
        <Contact label="Memeriksa perintah" at={gateway.lastPollAt} now={now} />
        <Contact
          label={`Kirim telemetri ${gateway.nodeCode}`}
          at={gateway.lastTelemetryAt}
          now={now}
        />
      </dl>
      {offline && (
        <Warning>
          Gateway tidak terlihat lebih dari 2 menit. Perintah siram baru akan hangus setelah 2 menit
          tanpa dijalankan. Periksa daya dan WiFi gateway.
        </Warning>
      )}
      {notPolling && (
        <Warning>
          Telemetri masuk, tetapi gateway tidak memeriksa perintah. Perintah siram akan hangus.
          Periksa versi firmware dan API key gateway.
        </Warning>
      )}
    </Card>
  );
}

function Contact({ label, at, now }: { label: string; at: string | null; now: Date }) {
  return (
    <div>
      <dt className="font-semibold text-ink-muted">{label}</dt>
      <dd className="mt-1 text-ink">
        {at ? (
          <>
            {formatAgo(at, now)}
            <span className="block font-mono text-ink-muted">{formatDateTimeWib(at)}</span>
          </>
        ) : (
          "Belum pernah"
        )}
      </dd>
    </div>
  );
}

function Warning({ children }: { children: string | string[] }) {
  return (
    <p
      role="status"
      className="flex gap-2 rounded-xl border border-danger-line bg-danger-soft px-4 py-2.5 text-sm text-danger-ink"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

function sendErrorText(error: ApiError): string {
  switch (error.status) {
    case 403:
      return "Ditolak: hanya admin yang boleh menyiram.";
    case 409:
      return "Masih ada perintah aktif. Tunggu sampai selesai atau hangus, lalu coba lagi.";
    case 422:
      return `Ditolak backend: ${error.message}`;
    case 0:
      return "Tidak ada respons dari server. Cek riwayat di bawah sebelum menekan Siram lagi.";
    default:
      // 401 tidak sampai ke sini sebagai pesan: lib/api mengakhiri sesi dan membuka halaman login.
      return describeApiError(error, "");
  }
}

function PumpForm({ commands, onSent }: { commands: IrrigationCommand[]; onSent: () => void }) {
  const [relay, setRelay] = useState("1");
  const [duration, setDuration] = useState("");
  const [durationError, setDurationError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);

  const active = commands.find(isActiveCommand);
  // Perintah yang baru dibuat belum ada di riwayat sampai pemuatan ulang selesai.
  const waitingForList = sentId !== null && !commands.some((c) => c.id === sentId);
  const blocked = submitting || active !== undefined || waitingForList;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (blocked) return;
    setError(null);

    const durationSec = Number(duration);
    if (!Number.isInteger(durationSec) || durationSec < 1 || durationSec > PUMP_MAX_SEC) {
      setDurationError(`Isi bilangan bulat 1 sampai ${PUMP_MAX_SEC}.`);
      return;
    }
    setDurationError(undefined);

    setSubmitting(true);
    try {
      const command = await createIrrigationCommand({ relay: Number(relay), durationSec });
      setSentId(command.id);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err
          : new ApiError(0, "unexpected_error", "Terjadi kesalahan yang tidak terduga."),
      );
    } finally {
      setSubmitting(false);
      onSent();
    }
  }

  const details = error ? describeErrorDetails(error) : [];
  return (
    <Card>
      <form onSubmit={onSubmit} noValidate className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <p className="label-mono mb-1.5">Relay</p>
            <Segmented
              ariaLabel="Pilih relay"
              value={relay}
              onChange={setRelay}
              options={RELAYS.map((n) => ({ value: String(n), label: `Relay ${n}` }))}
            />
          </div>
          <TextField
            label="Durasi (detik)"
            type="number"
            inputMode="numeric"
            step={1}
            min={1}
            max={PUMP_MAX_SEC}
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            error={durationError}
            hint={`1 sampai ${PUMP_MAX_SEC} detik.`}
          />
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <button
            type="submit"
            disabled={blocked}
            className="inline-flex items-center gap-2 rounded-full bg-brand px-6 py-2.5 text-sm font-semibold text-on-accent hover:bg-brand-strong focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none disabled:opacity-50 pointer-coarse:min-h-11"
          >
            <Droplets className="size-4" aria-hidden />
            {submitting ? "Mengirim…" : "Siram"}
          </button>
          {active && (
            <p role="status" className="text-xs text-ink-muted">
              Perintah #{active.id} ({STATUS[active.status].label.toLowerCase()}) masih aktif.
            </p>
          )}
        </div>

        {error && (
          <div role="alert" className="text-xs text-danger-ink">
            <p>{sendErrorText(error)}</p>
            {details.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {details.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </form>
    </Card>
  );
}

function CommandHistory({ commands }: { commands: IrrigationCommand[] }) {
  const note =
    "Hanya perintah dari web. Siram otomatis dan tes lewat Serial di gateway tidak tercatat di sini.";
  if (commands.length === 0) {
    return (
      <Card>
        <p className="text-sm text-ink-muted">Belum ada perintah siram.</p>
        <p className="mt-2 text-xs text-ink-muted">{note}</p>
      </Card>
    );
  }
  return (
    <>
      <Card padded={false} className="relative overflow-x-auto p-2">
        <table className="w-full min-w-[560px] text-left text-sm">
          <caption className="sr-only">Perintah siram, terbaru di atas.</caption>
          <thead>
            <tr className="label-mono [&>th]:bg-canvas [&>th]:px-3 [&>th]:py-3 [&>th]:font-medium">
              <th scope="col" className="rounded-l-xl">
                Waktu
              </th>
              <th scope="col">Status</th>
              <th scope="col" className="text-right">
                Relay
              </th>
              <th scope="col" className="text-right">
                Diminta
              </th>
              <th scope="col" className="rounded-r-xl text-right">
                Aktual
              </th>
            </tr>
          </thead>
          <tbody>
            {commands.map((c) => (
              <tr
                key={c.id}
                className="border-b border-line-soft last:border-0 [&>td]:px-3 [&>td]:py-3"
              >
                <td className="font-mono text-xs text-ink">{formatDateTimeWib(c.createdAt)}</td>
                <td>
                  <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                  {c.message && (
                    <span className="mt-1 block text-xs text-ink-muted">{c.message}</span>
                  )}
                </td>
                <td className="text-right font-mono text-xs text-ink tabular-nums">{c.relay}</td>
                <td className="text-right font-mono text-xs text-ink tabular-nums">
                  {c.durationSec} dtk
                </td>
                <td className="text-right font-mono text-xs text-ink tabular-nums">
                  {c.actualSec === null || c.status === "running" ? (
                    <>
                      <span aria-hidden>-</span>
                      <span className="sr-only">belum ada</span>
                    </>
                  ) : (
                    `${c.actualSec} dtk`
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="px-2 text-xs text-ink-muted">{note}</p>
    </>
  );
}
