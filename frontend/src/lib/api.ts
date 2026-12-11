import { endSession, getAccessToken, isAuthRole, saveSession, type AuthRole } from "./auth";
import { withBase } from "./basePath";

/**
 * Klien kecil untuk REST API backend (05 §6–7). Path ditulis "/api/v1/..." lalu diberi sub-path
 * deploy: dev lewat proxy Vite di /api, produksi lewat nginx di /soilmon/api.
 * Nilai register adalah data mentah. Konversi ke satuan hanya di shared/src/registers.ts (07 OD-20),
 * jadi klien ini tidak mengonversinya.
 *
 * Setiap permintaan (kecuali login) membawa Authorization: Bearer. Kalau backend menjawab 401,
 * sesi dihapus di sini dan RequireAuth mengarahkan pengguna ke halaman login.
 */

/** Satu record telemetry seperti dikirim backend. */
export interface TelemetryRecord {
  id: string;
  nodeCode: string;
  /** Waktu server menerima record (ISO 8601 UTC). Selalu ada. */
  receivedAt: string;
  /** Waktu pengukuran dari pengirim, kalau dikirim. */
  measuredAt: string | null;
  /** Tujuh register Modbus 0x0000–0x0006, urutan asli, uint16 mentah. */
  rawRegisters: number[];
  batteryVoltage: number | null;
}

/** Satu field yang ditolak backend (error.details). */
export interface ApiErrorDetail {
  field: string;
  message: string;
}

/** Kegagalan permintaan API. status 0 berarti tidak ada respons HTTP sama sekali. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: ApiErrorDetail[];

  constructor(status: number, code: string, message: string, details: ApiErrorDetail[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isApiErrorDetail(value: unknown): value is ApiErrorDetail {
  return isObject(value) && typeof value.field === "string" && typeof value.message === "string";
}

/** Bentuk error backend: { error: { code, message, details? } }. */
function readApiError(
  body: unknown,
): { code: string; message: string; details: ApiErrorDetail[] } | null {
  if (!isObject(body) || !isObject(body.error)) return null;
  const { code, message, details } = body.error;
  if (typeof code !== "string" || typeof message !== "string") return null;
  return { code, message, details: Array.isArray(details) ? details.filter(isApiErrorDetail) : [] };
}

function isTelemetryRecord(value: unknown): value is TelemetryRecord {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.nodeCode === "string" &&
    typeof value.receivedAt === "string" &&
    (value.measuredAt === null || typeof value.measuredAt === "string") &&
    Array.isArray(value.rawRegisters) &&
    value.rawRegisters.every((r) => typeof r === "number") &&
    (value.batteryVoltage === null || typeof value.batteryVoltage === "number")
  );
}

interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
  /** false hanya untuk login: belum ada token, dan 401-nya berarti "email atau password salah". */
  authenticated?: boolean;
}

async function request(
  method: string,
  path: string,
  { body: payload, signal, authenticated = true }: RequestOptions = {},
): Promise<unknown> {
  const token = authenticated ? getAccessToken() : null;
  const headers: Record<string, string> = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (payload !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(withBase(path), {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError(0, "network_error", "Tidak ada respons dari server.");
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch (err) {
    if (signal?.aborted) throw err;
    // Bukan JSON: misalnya proxy Vite yang menjawab sendiri karena backend mati.
  }

  if (!response.ok) {
    // Hanya jika token yang ditolak masih token yang sedang dipakai: jawaban 401 yang terlambat
    // untuk token lama tidak boleh mengeluarkan pengguna yang baru saja masuk lagi.
    if (response.status === 401 && token !== null && token === getAccessToken()) {
      endSession("expired");
    }
    const apiError = readApiError(body);
    if (apiError) {
      throw new ApiError(response.status, apiError.code, apiError.message, apiError.details);
    }
    const code = response.status >= 500 ? "backend_unreachable" : "http_error";
    throw new ApiError(response.status, code, `Permintaan gagal (HTTP ${response.status}).`);
  }
  return body;
}

/**
 * Riwayat telemetry satu node, terbaru dulu (GET /api/v1/nodes/{nodeCode}/telemetry).
 * `limit` 1 sampai 500 (backend memakai 50 kalau kosong). `from` (termasuk) dan `to` (tidak
 * termasuk) berlaku untuk waktu terima server, format ISO 8601 dengan zona waktu.
 */
export async function fetchNodeTelemetry(
  nodeCode: string,
  options: { limit?: number; from?: string; to?: string; signal?: AbortSignal } = {},
): Promise<TelemetryRecord[]> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.from !== undefined) params.set("from", options.from);
  if (options.to !== undefined) params.set("to", options.to);
  const query = params.size > 0 ? `?${params}` : "";
  const body = await request(
    "GET",
    `/api/v1/nodes/${encodeURIComponent(nodeCode)}/telemetry${query}`,
    { signal: options.signal },
  );
  if (!isObject(body) || !Array.isArray(body.data) || !body.data.every(isTelemetryRecord)) {
    throw new ApiError(200, "invalid_response", "Respons API tidak sesuai format telemetry.");
  }
  return body.data;
}

/** Lebar bucket yang diterima GET .../telemetry/series. */
export type SeriesBucket = "15m" | "1h";

/** Satu bucket waktu dari GET .../telemetry/series (05 §7.2). */
export interface SeriesPoint {
  /** Awal bucket (ISO 8601 UTC). */
  bucketStart: string;
  /** Paket yang dipakai untuk avg, min, dan max. */
  count: number;
  /** Paket gagal baca yang tidak dipakai (07 OD-18). */
  failed: number;
  /** Tujuh nilai per register dalam satuan register (R2 sudah int16), null kalau count 0. */
  avg: number[] | null;
  min: number[] | null;
  max: number[] | null;
}

export interface Series {
  nodeCode: string;
  from: string;
  to: string;
  bucket: SeriesBucket;
  bucketSeconds: number;
  points: SeriesPoint[];
}

function isRegisterValues(value: unknown): value is number[] | null {
  return (
    value === null ||
    (Array.isArray(value) && value.length === 7 && value.every((v) => typeof v === "number"))
  );
}

function isSeriesPoint(value: unknown): value is SeriesPoint {
  return (
    isObject(value) &&
    typeof value.bucketStart === "string" &&
    typeof value.count === "number" &&
    typeof value.failed === "number" &&
    isRegisterValues(value.avg) &&
    isRegisterValues(value.min) &&
    isRegisterValues(value.max)
  );
}

function isSeries(value: unknown): value is Series {
  return (
    isObject(value) &&
    typeof value.nodeCode === "string" &&
    typeof value.from === "string" &&
    typeof value.to === "string" &&
    (value.bucket === "15m" || value.bucket === "1h") &&
    typeof value.bucketSeconds === "number" &&
    Array.isArray(value.points) &&
    value.points.every(isSeriesPoint)
  );
}

/**
 * Bacaan satu node dirata-rata per bucket (GET /api/v1/nodes/{nodeCode}/telemetry/series).
 * Semua bucket di rentang ikut, juga yang kosong. Rentang paling panjang 31 hari.
 */
export async function fetchNodeSeries(
  nodeCode: string,
  options: { from: string; to: string; bucket: SeriesBucket; signal?: AbortSignal },
): Promise<Series> {
  const params = new URLSearchParams({
    from: options.from,
    to: options.to,
    bucket: options.bucket,
  });
  const body = await request(
    "GET",
    `/api/v1/nodes/${encodeURIComponent(nodeCode)}/telemetry/series?${params}`,
    { signal: options.signal },
  );
  if (!isObject(body) || !isSeries(body.data)) {
    throw new ApiError(200, "invalid_response", "Respons API tidak sesuai format seri telemetry.");
  }
  return body.data;
}

/** Node terdaftar seperti dikirim backend. */
export interface ApiNode {
  code: string;
  /** Waktu record terakhir node diterima server, null kalau belum pernah mengirim. */
  lastReceivedAt: string | null;
}

function isApiNode(value: unknown): value is ApiNode {
  return (
    isObject(value) &&
    typeof value.code === "string" &&
    (value.lastReceivedAt === null || typeof value.lastReceivedAt === "string")
  );
}

/** Semua node terdaftar, urut kode (GET /api/v1/nodes). */
export async function fetchNodes(signal?: AbortSignal): Promise<ApiNode[]> {
  const body = await request("GET", "/api/v1/nodes", { signal });
  if (!isObject(body) || !Array.isArray(body.data) || !body.data.every(isApiNode)) {
    throw new ApiError(200, "invalid_response", "Respons API tidak sesuai format daftar node.");
  }
  return body.data;
}

/** Pengguna yang sedang masuk, seperti dikirim POST /api/v1/auth/login. */
export interface AuthUser {
  id: string;
  email: string;
  role: AuthRole;
}

/** Masuk dengan email dan password; kalau berhasil, sesi disimpan dan dikembalikan. */
export async function login(email: string, password: string): Promise<AuthUser> {
  const body = await request("POST", "/api/v1/auth/login", {
    body: { email, password },
    authenticated: false,
  });
  const data = isObject(body) ? body.data : null;
  const user = isObject(data) ? data.user : null;
  if (
    !isObject(data) ||
    typeof data.accessToken !== "string" ||
    !isObject(user) ||
    typeof user.id !== "string" ||
    typeof user.email !== "string" ||
    !isAuthRole(user.role)
  ) {
    throw new ApiError(200, "invalid_response", "Respons API tidak sesuai format login.");
  }
  saveSession({ accessToken: data.accessToken, email: user.email, role: user.role });
  return { id: user.id, email: user.email, role: user.role };
}

/** Konfigurasi satu node (GET/PATCH /api/v1/nodes/{nodeCode}/config). null = belum diatur. */
export interface NodeConfig {
  nodeCode: string;
  /** Satuannya belum ditetapkan (arti register belum diverifikasi). */
  moistureThreshold: number | null;
  pumpDurationSec: number | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** Field yang dikirim ke PATCH; field yang tidak ada tidak diubah, null mengosongkan nilainya. */
export type NodeConfigChanges = Partial<Pick<NodeConfig, "moistureThreshold" | "pumpDurationSec">>;

function isNodeConfig(value: unknown): value is NodeConfig {
  return (
    isObject(value) &&
    typeof value.nodeCode === "string" &&
    (value.moistureThreshold === null || typeof value.moistureThreshold === "number") &&
    (value.pumpDurationSec === null || typeof value.pumpDurationSec === "number") &&
    (value.updatedBy === null || typeof value.updatedBy === "string") &&
    (value.updatedAt === null || typeof value.updatedAt === "string")
  );
}

function readNodeConfig(body: unknown): NodeConfig {
  if (!isObject(body) || !isNodeConfig(body.data)) {
    throw new ApiError(200, "invalid_response", "Respons API tidak sesuai format konfigurasi.");
  }
  return body.data;
}

/** Konfigurasi node. Admin dan viewer pemilik node boleh membaca. */
export async function fetchNodeConfig(nodeCode: string, signal?: AbortSignal): Promise<NodeConfig> {
  const path = `/api/v1/nodes/${encodeURIComponent(nodeCode)}/config`;
  return readNodeConfig(await request("GET", path, { signal }));
}

/** Ubah konfigurasi node. Hanya admin yang diterima backend; viewer mendapat 403. */
export async function patchNodeConfig(
  nodeCode: string,
  changes: NodeConfigChanges,
): Promise<NodeConfig> {
  const path = `/api/v1/nodes/${encodeURIComponent(nodeCode)}/config`;
  return readNodeConfig(await request("PATCH", path, { body: changes }));
}

export type IrrigationStatus = "pending" | "sent" | "running" | "done" | "expired" | "rejected";

const IRRIGATION_STATUSES: readonly string[] = [
  "pending",
  "sent",
  "running",
  "done",
  "expired",
  "rejected",
];

/** Satu perintah siram (GET/POST /api/v1/irrigation, 05 §17). */
export interface IrrigationCommand {
  id: string;
  relay: number;
  durationSec: number;
  status: IrrigationStatus;
  actualSec: number | null;
  message: string | null;
  createdAt: string;
}

/** Kapan gateway terakhir terlihat. serverTime adalah jam server saat jawaban dibuat. */
export interface GatewayStatus {
  nodeCode: string;
  lastPollAt: string | null;
  lastTelemetryAt: string | null;
  serverTime: string;
}

export function isActiveCommand(command: IrrigationCommand): boolean {
  return ["pending", "sent", "running"].includes(command.status);
}

function isIrrigationCommand(value: unknown): value is IrrigationCommand {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.relay === "number" &&
    typeof value.durationSec === "number" &&
    typeof value.status === "string" &&
    IRRIGATION_STATUSES.includes(value.status) &&
    (value.actualSec === null || typeof value.actualSec === "number") &&
    (value.message === null || typeof value.message === "string") &&
    typeof value.createdAt === "string"
  );
}

function isGatewayStatus(value: unknown): value is GatewayStatus {
  return (
    isObject(value) &&
    typeof value.nodeCode === "string" &&
    (value.lastPollAt === null || typeof value.lastPollAt === "string") &&
    (value.lastTelemetryAt === null || typeof value.lastTelemetryAt === "string") &&
    typeof value.serverTime === "string"
  );
}

/** Perintah terbaru dulu, beserta keadaan gateway. Hanya admin. */
export async function fetchIrrigation(
  signal?: AbortSignal,
): Promise<{ commands: IrrigationCommand[]; gateway: GatewayStatus }> {
  const body = await request("GET", "/api/v1/irrigation?limit=20", { signal });
  if (
    !isObject(body) ||
    !Array.isArray(body.data) ||
    !body.data.every(isIrrigationCommand) ||
    !isGatewayStatus(body.gateway)
  ) {
    throw new ApiError(200, "invalid_response", "Respons API tidak sesuai format irigasi.");
  }
  return { commands: body.data, gateway: body.gateway };
}

/** Buat perintah siram. 409 kalau masih ada perintah aktif. */
export async function createIrrigationCommand(command: {
  relay: number;
  durationSec: number;
}): Promise<IrrigationCommand> {
  const body = await request("POST", "/api/v1/irrigation", { body: command });
  if (!isObject(body) || !isIrrigationCommand(body.data)) {
    throw new ApiError(200, "invalid_response", "Respons API tidak sesuai format irigasi.");
  }
  return body.data;
}

/** Rincian per field dari error.details, satu string per field (kosong kalau tidak ada). */
export function describeErrorDetails(error: ApiError): string[] {
  return error.details.map((d) => `${d.field}: ${d.message}`);
}

/** Penjelasan error untuk pengguna, dalam bahasa Indonesia. Tidak pernah memuat detail server. */
export function describeApiError(error: ApiError, nodeCode: string): string {
  switch (error.code) {
    case "network_error":
    case "backend_unreachable":
      return "Backend tidak dapat dihubungi. Pastikan backend berjalan di port 3000.";
    case "database_unavailable":
      return "Backend berjalan, tetapi database PostgreSQL tidak tersedia.";
    case "not_found":
      return `Node ${nodeCode} belum terdaftar di database.`;
    case "auth_unavailable":
      return "Backend belum dikonfigurasi untuk login. Isi JWT_SECRET di backend/.env, lalu jalankan ulang backend.";
    case "validation_failed":
      return "Parameter permintaan ditolak backend.";
    case "invalid_response":
      return "Respons backend tidak sesuai format yang diharapkan.";
    default:
      return error.message;
  }
}
