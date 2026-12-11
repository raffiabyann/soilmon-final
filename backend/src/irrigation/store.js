import { createQuery } from "../db/query.js";

// Every value is passed as a parameter; the SQL text never contains request data.

export const RELAY_MIN = 1;
export const RELAY_MAX = 4;
export const DURATION_MAX_SEC = 300; // sama dengan PUMP_MAX_SEC di firmware gateway
// Node tempat relay terpasang. Key node lain sah untuk telemetri, bukan untuk pompa.
export const GATEWAY_NODE_CODE = "node-01";

// Perintah yang tidak diambil gateway dalam waktu ini tidak dijalankan lagi, supaya pompa tidak
// tiba-tiba menyala lama setelah tombol ditekan (misalnya gateway baru online).
const PENDING_TTL_SEC = 120;
// Perintah yang sudah diambil/berjalan tapi tidak pernah dilaporkan selesai dianggap hilang
// setelah durasi + waktu ini, supaya slot "satu perintah aktif" tidak terkunci selamanya.
const REPORT_GRACE_SEC = 120;

const COLUMNS = `id, relay, duration_sec, status, actual_sec, message, requested_by,
  created_at, sent_at, started_at, finished_at`;

const EXPIRE_STALE = `
  UPDATE irrigation_commands SET status = 'expired', finished_at = now(),
         message = COALESCE(message, 'tidak ditanggapi gateway')
  WHERE (status = 'pending' AND created_at < now() - make_interval(secs => $1))
     OR (status IN ('sent', 'running')
         AND COALESCE(started_at, sent_at) < now() - make_interval(secs => duration_sec + $2))`;

// ON CONFLICT DO NOTHING tanpa target: bentrok dengan irrigation_one_active -> 0 baris -> 409.
const INSERT_COMMAND = `
  INSERT INTO irrigation_commands (relay, duration_sec, requested_by)
  VALUES ($1, $2, $3::bigint)
  ON CONFLICT DO NOTHING
  RETURNING ${COLUMNS}`;

const FIND_ACTIVE = `
  SELECT ${COLUMNS} FROM irrigation_commands
  WHERE status IN ('pending', 'sent', 'running')
  LIMIT 1`;

const LIST_COMMANDS = `
  SELECT ${COLUMNS} FROM irrigation_commands
  ORDER BY id DESC
  LIMIT $1`;

// SKIP LOCKED: dua request gateway bersamaan tidak pernah mengambil perintah yang sama.
const TAKE_NEXT = `
  UPDATE irrigation_commands SET status = 'sent', sent_at = now(), handled_by_node = $1::bigint
  WHERE id = (
    SELECT id FROM irrigation_commands
    WHERE status = 'pending'
    ORDER BY id
    LIMIT 1
    FOR UPDATE SKIP LOCKED)
  RETURNING id, relay, duration_sec`;

// Transisi yang boleh: sent -> running, sent/running -> done/rejected, hanya oleh pengambil perintah.
const REPORT_STATUS = `
  UPDATE irrigation_commands SET
    status = $2::text,
    actual_sec = COALESCE($3::integer, actual_sec),
    message = COALESCE($4::text, message),
    started_at  = CASE WHEN $2::text = 'running' THEN now() ELSE started_at END,
    finished_at = CASE WHEN $2::text IN ('done', 'rejected') THEN now() ELSE finished_at END
  WHERE id = $1::bigint
    AND handled_by_node = $5::bigint
    AND (($2::text = 'running' AND status = 'sent')
      OR ($2::text IN ('done', 'rejected') AND status IN ('sent', 'running')))
  RETURNING ${COLUMNS}`;

const MARK_GATEWAY_SEEN = "UPDATE nodes SET irrigation_seen_at = now() WHERE id = $1::bigint";

const GATEWAY_STATUS = `
  SELECT n.irrigation_seen_at,
         (SELECT t.received_at FROM telemetry_records t
          WHERE t.node_id = n.id ORDER BY t.received_at DESC LIMIT 1) AS last_telemetry_at,
         now() AS server_time
  FROM nodes n
  WHERE n.code = $1::text`;

function iso(value) {
  return value ? value.toISOString() : null;
}

function toCommand(row) {
  return {
    id: String(row.id),
    relay: row.relay,
    durationSec: row.duration_sec,
    status: row.status,
    actualSec: row.actual_sec,
    message: row.message,
    requestedBy: row.requested_by === null ? null : String(row.requested_by),
    createdAt: iso(row.created_at),
    sentAt: iso(row.sent_at),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

export function createIrrigationStore(db) {
  const query = createQuery(db);

  async function expireStale() {
    await query(EXPIRE_STALE, [PENDING_TTL_SEC, REPORT_GRACE_SEC]);
  }

  return {
    // Returns { command } or { conflict } when another command is still active.
    async createCommand({ relay, durationSec }, user) {
      await expireStale();
      const { rows } = await query(INSERT_COMMAND, [relay, durationSec, user.id]);
      if (rows.length > 0) return { command: toCommand(rows[0]) };
      const active = await query(FIND_ACTIVE, []);
      return { conflict: active.rows[0] ? toCommand(active.rows[0]) : null };
    },

    async listCommands(limit) {
      await expireStale();
      const { rows } = await query(LIST_COMMANDS, [limit]);
      return rows.map(toCommand);
    },

    // Returns { id, relay, durationSec } or null when nothing is pending.
    async takeNext(device) {
      await query(MARK_GATEWAY_SEEN, [device.nodeId]);
      await expireStale();
      const { rows } = await query(TAKE_NEXT, [device.nodeId]);
      if (rows.length === 0) return null;
      const r = rows[0];
      return { id: String(r.id), relay: r.relay, durationSec: r.duration_sec };
    },

    // Returns the updated command, or null when the id is unknown, was taken by another node, or
    // the transition is not allowed.
    async reportStatus(id, { status, actualSec, message }, device) {
      await query(MARK_GATEWAY_SEEN, [device.nodeId]);
      const { rows } = await query(REPORT_STATUS, [id, status, actualSec, message, device.nodeId]);
      return rows.length > 0 ? toCommand(rows[0]) : null;
    },

    // When the gateway was last heard from. serverTime lets the web app measure the age without
    // trusting the browser's clock. Every time is null while the gateway node is not registered.
    async gatewayStatus() {
      const { rows } = await query(GATEWAY_STATUS, [GATEWAY_NODE_CODE]);
      const row = rows[0];
      return {
        nodeCode: GATEWAY_NODE_CODE,
        lastPollAt: iso(row?.irrigation_seen_at ?? null),
        lastTelemetryAt: iso(row?.last_telemetry_at ?? null),
        serverTime: row ? iso(row.server_time) : new Date().toISOString(),
      };
    },
  };
}
