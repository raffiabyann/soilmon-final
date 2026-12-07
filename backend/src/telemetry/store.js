import pg from "pg";
import { ACCESS, canReadNode, findNodeAccess } from "../auth/access.js";
import { createQuery } from "../db/query.js";
import { isDatabaseUnavailable } from "../db/errors.js";
import { ApiError } from "../middleware/errors.js";

// Every value is passed as a parameter; the SQL text never contains request data.
//
// Reads take the caller as user = { id, role } and filter by ownership inside SQL (canReadNode).
// Single-node reads first resolve access (404 / 403, see auth/access.js) and then run a data
// query that repeats the ownership condition, so it returns nothing to a caller without access
// even if the first check were skipped.

// Registers are stored as r1..r7 (migration 004) but read and written as one array, so the API
// keeps its rawRegisters shape.
const RECORD_COLUMNS = `
  id, received_at, measured_at, ARRAY[r1, r2, r3, r4, r5, r6, r7] AS raw_registers,
  battery_voltage, seq`;

// Inserts only when the node is registered: an unknown nodeCode inserts nothing.
const INSERT_RECORD = `
  INSERT INTO telemetry_records
    (node_id, measured_at, r1, r2, r3, r4, r5, r6, r7, battery_voltage, seq)
  SELECT id, $2::timestamptz,
    ($3::integer[])[1], ($3::integer[])[2], ($3::integer[])[3], ($3::integer[])[4],
    ($3::integer[])[5], ($3::integer[])[6], ($3::integer[])[7],
    $4::double precision, $5::integer
  FROM nodes
  WHERE code = $1::text
  RETURNING ${RECORD_COLUMNS}`;

// Two-key form, so it cannot collide with the migration runner's single-key lock.
export const SEQ_LOCK_CLASS = 7391002;
// A retry carries identical registers and arrives within seconds. A node restarts seq at 1 on
// reboot, so the same seq with other registers, or after the window, is a new packet.
export const DUPLICATE_WINDOW_MINUTES = 2;

const FIND_NODE_ID = "SELECT id FROM nodes WHERE code = $1::text";
// Folding the id into int4 can only make two nodes share a lock, never skip one.
const LOCK_NODE = `SELECT pg_advisory_xact_lock(${SEQ_LOCK_CLASS}, ($1::bigint % 2147483647)::integer)`;
const FIND_DUPLICATE = `
  SELECT ${RECORD_COLUMNS}
  FROM telemetry_records
  WHERE node_id = $1 AND seq = $2::integer
    AND ARRAY[r1, r2, r3, r4, r5, r6, r7] = $3::integer[]
    AND received_at > now() - interval '${DUPLICATE_WINDOW_MINUTES} minutes'
  ORDER BY received_at DESC, id DESC
  LIMIT 1`;

// The table is named in full: inside canReadNode's subquery an unqualified node_id would
// resolve to user_nodes.node_id.
const LIST_RECORDS = `
  SELECT ${RECORD_COLUMNS}
  FROM telemetry_records
  WHERE node_id = $1
    AND ${canReadNode({ nodeId: "telemetry_records.node_id", role: "$5", userId: "$6" })}
    AND ($2::timestamptz IS NULL OR received_at >= $2::timestamptz)
    AND ($3::timestamptz IS NULL OR received_at < $3::timestamptz)
  ORDER BY received_at DESC, id DESC
  LIMIT $4`;

// GET /nodes/:nodeCode/telemetry/series (07 OD-22). One row per bucket from the bucket that
// holds `from` up to the one that holds the last instant before `to`, including empty buckets, so
// a gap in the data is a gap in the chart. Buckets start at whole multiples of the width since the
// Unix epoch; WIB is UTC+7, so 15-minute and 1-hour buckets also start on WIB quarter hours.
//
// A failed read (r1, r2 and r4 all 0) is counted in `failed` and left out of every aggregate.
// This mirrors isSensorReadFailure in shared/src/registers.ts (07 OD-18); the backend does not
// import shared/ (07 OD-19). r2 is read as int16 (07 OD-20), so it is aggregated signed; the
// other registers stay uint16. Values are register units, not converted.
const SERIES_VALUES = [
  "t.r1",
  "CASE WHEN t.r2 >= 32768 THEN t.r2 - 65536 ELSE t.r2 END",
  "t.r3",
  "t.r4",
  "t.r5",
  "t.r6",
  "t.r7",
];
const REGISTER_NUMBERS = SERIES_VALUES.map((_, i) => i + 1);
const BUCKET_OF = (column) =>
  `to_timestamp(floor(extract(epoch FROM ${column}) / $4::integer) * $4::integer)`;

const LIST_SERIES = `
  WITH buckets AS (
    SELECT generate_series(
      ${BUCKET_OF("$2::timestamptz")},
      $3::timestamptz - interval '1 microsecond',
      make_interval(secs => $4::integer)) AS bucket_start
  ),
  readings AS (
    SELECT ${BUCKET_OF("t.received_at")} AS bucket_start,
      (t.r1 = 0 AND t.r2 = 0 AND t.r4 = 0) AS failed,
      ${SERIES_VALUES.map((expr, i) => `${expr} AS v${i + 1}`).join(", ")}
    FROM telemetry_records t
    WHERE t.node_id = $1
      AND ${canReadNode({ nodeId: "t.node_id", role: "$5", userId: "$6" })}
      AND t.received_at >= $2::timestamptz
      AND t.received_at < $3::timestamptz
  )
  SELECT b.bucket_start,
    (count(r.v1) FILTER (WHERE NOT r.failed))::integer AS count,
    (count(r.v1) FILTER (WHERE r.failed))::integer AS failed,
    ${REGISTER_NUMBERS.map(
      (n) => `(avg(r.v${n}) FILTER (WHERE NOT r.failed))::double precision AS avg${n},
    min(r.v${n}) FILTER (WHERE NOT r.failed) AS min${n},
    max(r.v${n}) FILTER (WHERE NOT r.failed) AS max${n}`,
    ).join(", ")}
  FROM buckets b
  LEFT JOIN readings r ON r.bucket_start = b.bucket_start
  GROUP BY b.bucket_start
  ORDER BY b.bucket_start`;

// avg, min and max are arrays of seven register values, or null when the bucket holds no reading.
function toPoint(row) {
  const values = (prefix) =>
    row.count > 0 ? REGISTER_NUMBERS.map((n) => row[`${prefix}${n}`]) : null;
  return {
    bucketStart: row.bucket_start.toISOString(),
    count: row.count,
    failed: row.failed,
    avg: values("avg"),
    min: values("min"),
    max: values("max"),
  };
}

// lastReceivedAt comes from the (node_id, received_at) index: one index lookup per node.
const NODE_COLUMNS = `
  n.code,
  (SELECT max(t.received_at) FROM telemetry_records t WHERE t.node_id = n.id) AS last_received_at`;

const LIST_NODES = `
  SELECT ${NODE_COLUMNS}
  FROM nodes n
  WHERE ${canReadNode({ nodeId: "n.id", role: "$1", userId: "$2" })}
  ORDER BY n.code`;

const GET_NODE = `
  SELECT ${NODE_COLUMNS}
  FROM nodes n
  WHERE n.id = $1
    AND ${canReadNode({ nodeId: "n.id", role: "$2", userId: "$3" })}`;

function toNode(row) {
  return {
    code: row.code,
    lastReceivedAt: row.last_received_at ? row.last_received_at.toISOString() : null,
  };
}

function toRecord(row, nodeCode) {
  return {
    id: String(row.id),
    nodeCode,
    receivedAt: row.received_at.toISOString(),
    measuredAt: row.measured_at ? row.measured_at.toISOString() : null,
    rawRegisters: row.raw_registers,
    batteryVoltage: row.battery_voltage,
    seq: row.seq ?? null,
  };
}

// The duplicate check and the insert must see each other across concurrent deliveries, so they
// run in one transaction behind a per-node lock. Given a Pool, a connection is checked out for
// it; given a single client (the tests), the caller's transaction is used.
async function withTransaction(db, work) {
  if (!(db instanceof pg.Pool)) return work(createQuery(db));
  let client;
  try {
    client = await db.connect();
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      throw new ApiError(503, "database_unavailable", "The database is not available.");
    }
    throw err;
  }
  const query = createQuery(client);
  try {
    await query("BEGIN");
    const result = await work(query);
    await query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// db is anything with pg's query(text, params) method: a Pool, a Client or a test double.
export function createTelemetryStore(db) {
  const query = createQuery(db);

  return {
    // The nodes the caller may read, ordered by code: every node for an admin.
    async listNodes(user) {
      const { rows } = await query(LIST_NODES, [user.role, user.id]);
      return rows.map(toNode);
    },

    // Returns { access, node }. node is set only when access is granted.
    async getNode(nodeCode, user) {
      const { access, nodeId } = await findNodeAccess(query, nodeCode, user);
      if (access !== ACCESS.GRANTED) return { access };
      const { rows } = await query(GET_NODE, [nodeId, user.role, user.id]);
      // No row: the assignment was removed between the two queries.
      if (rows.length === 0) return { access: ACCESS.DENIED };
      return { access, node: toNode(rows[0]) };
    },

    // Returns { record, duplicate }, or null when nodeCode is not a registered node.
    // With a seq, the same node, seq and registers within DUPLICATE_WINDOW_MINUTES is not stored
    // again: the earlier record is returned with duplicate: true.
    async insertRecord({ nodeCode, rawRegisters, batteryVoltage, measuredAt, seq = null }) {
      const params = [nodeCode, measuredAt, rawRegisters, batteryVoltage, seq];
      if (seq === null) {
        const { rows } = await query(INSERT_RECORD, params);
        return rows.length > 0 ? { record: toRecord(rows[0], nodeCode), duplicate: false } : null;
      }
      return withTransaction(db, async (tx) => {
        const node = await tx(FIND_NODE_ID, [nodeCode]);
        if (node.rows.length === 0) return null;
        const nodeId = node.rows[0].id;
        await tx(LOCK_NODE, [nodeId]);
        const earlier = await tx(FIND_DUPLICATE, [nodeId, seq, rawRegisters]);
        if (earlier.rows.length > 0) {
          return { record: toRecord(earlier.rows[0], nodeCode), duplicate: true };
        }
        const { rows } = await tx(INSERT_RECORD, params);
        return rows.length > 0 ? { record: toRecord(rows[0], nodeCode), duplicate: false } : null;
      });
    },

    // Returns { access, records }: the node's records, newest first, when access is granted.
    async listRecords(nodeCode, { limit, from, to }, user) {
      const { access, nodeId } = await findNodeAccess(query, nodeCode, user);
      if (access !== ACCESS.GRANTED) return { access };
      const { rows } = await query(LIST_RECORDS, [nodeId, from, to, limit, user.role, user.id]);
      return { access, records: rows.map((row) => toRecord(row, nodeCode)) };
    },

    // Returns { access, points }: the node's readings per bucket, oldest first, when access is
    // granted. See LIST_SERIES.
    async listSeries(nodeCode, { from, to, bucketSeconds }, user) {
      const { access, nodeId } = await findNodeAccess(query, nodeCode, user);
      if (access !== ACCESS.GRANTED) return { access };
      const { rows } = await query(LIST_SERIES, [
        nodeId,
        from,
        to,
        bucketSeconds,
        user.role,
        user.id,
      ]);
      return { access, points: rows.map(toPoint) };
    },
  };
}
