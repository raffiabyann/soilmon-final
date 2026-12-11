// Runs only when TEST_DATABASE_URL points at a dedicated, migrated PostgreSQL test database.
// Every test runs inside a transaction that is rolled back, so no data is kept.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config/env.js";
import { closePool, getPool } from "../src/db/pool.js";
import { createIrrigationStore } from "../src/irrigation/store.js";
import { refusalReason } from "./helpers/testDatabase.js";

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : "TEST_DATABASE_URL is not set";

describe("irrigation store against PostgreSQL", () => {
  let client;

  before(async () => {
    if (skip) return;
    const reason = refusalReason(url);
    if (reason) throw new Error(`Refusing to run integration tests: ${reason}`);
    client = await getPool(loadConfig({ DATABASE_URL: url })).connect();
  });

  after(async () => {
    client?.release();
    await closePool();
  });

  async function inRollback(fn) {
    await client.query("BEGIN");
    try {
      await client.query("DELETE FROM irrigation_commands");
      const user = await client.query(
        "INSERT INTO users (email, password_hash, role) VALUES ('irrigation@itest.local', 'x', 'admin') RETURNING id",
      );
      const node = async (code) => {
        await client.query("INSERT INTO nodes (code) VALUES ($1) ON CONFLICT (code) DO NOTHING", [code]);
        const { rows } = await client.query("SELECT id FROM nodes WHERE code = $1", [code]);
        return { nodeId: String(rows[0].id), nodeCode: code };
      };
      await fn(createIrrigationStore(client), {
        admin: { id: String(user.rows[0].id), role: "admin" },
        gateway: await node("node-01"),
        other: await node("node-02"),
      });
    } finally {
      await client.query("ROLLBACK");
    }
  }

  test("only the node that took a command can report it", { skip }, () =>
    inRollback(async (store, { admin, gateway, other }) => {
      const { command } = await store.createCommand({ relay: 2, durationSec: 10 }, admin);
      assert.deepEqual(await store.takeNext(gateway), { id: command.id, relay: 2, durationSec: 10 });

      const done = { status: "done", actualSec: 10, message: null };
      assert.equal(await store.reportStatus(command.id, done, other), null);
      const running = { status: "running", actualSec: 0, message: null };
      assert.equal((await store.reportStatus(command.id, running, gateway)).status, "running");
      assert.equal((await store.reportStatus(command.id, done, gateway)).status, "done");
    }));

  test("a pending command cannot be reported before it is taken", { skip }, () =>
    inRollback(async (store, { admin, gateway }) => {
      const { command } = await store.createCommand({ relay: 1, durationSec: 5 }, admin);
      const done = { status: "done", actualSec: 5, message: null };
      assert.equal(await store.reportStatus(command.id, done, gateway), null);
    }));

  test("polling and reporting record when the gateway was seen", { skip }, () =>
    inRollback(async (store, { admin, gateway }) => {
      await client.query("UPDATE nodes SET irrigation_seen_at = NULL WHERE code = 'node-01'");
      await client.query("DELETE FROM telemetry_records");
      const before = await store.gatewayStatus();
      assert.equal(before.lastPollAt, null);
      assert.equal(before.lastTelemetryAt, null);

      assert.equal(await store.takeNext(gateway), null);
      assert.notEqual((await store.gatewayStatus()).lastPollAt, null);

      await client.query("UPDATE nodes SET irrigation_seen_at = NULL WHERE code = 'node-01'");
      const { command } = await store.createCommand({ relay: 1, durationSec: 5 }, admin);
      await store.reportStatus(command.id, { status: "done", actualSec: 5, message: null }, gateway);
      assert.notEqual((await store.gatewayStatus()).lastPollAt, null);

      await client.query(
        "INSERT INTO telemetry_records (node_id, r1, r2, r3, r4, r5, r6, r7) VALUES ($1, 1, 2, 3, 4, 5, 6, 7)",
        [gateway.nodeId],
      );
      assert.notEqual((await store.gatewayStatus()).lastTelemetryAt, null);
    }));

  test("a second command is a conflict until the first expires", { skip }, () =>
    inRollback(async (store, { admin, gateway }) => {
      const { command: first } = await store.createCommand({ relay: 1, durationSec: 5 }, admin);
      const second = await store.createCommand({ relay: 1, durationSec: 5 }, admin);
      assert.equal(second.conflict.id, first.id);

      await client.query("UPDATE irrigation_commands SET created_at = now() - interval '121 seconds'");
      assert.equal(await store.takeNext(gateway), null);
      const third = await store.createCommand({ relay: 1, durationSec: 5 }, admin);
      assert.equal(third.command.status, "pending");
    }));
});
