// Runs only when TEST_DATABASE_URL points at a dedicated, migrated PostgreSQL test database.
// Every test runs inside a transaction that is rolled back, so no data is kept.
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config/env.js";
import { closePool, getPool } from "../src/db/pool.js";
import { generateApiKey, hashApiKey } from "../src/auth/apiKeys.js";
import { createAuthStore } from "../src/auth/store.js";
import { parseRegisterArgs, runNodeRegister } from "../src/nodes/register.js";
import { refusalReason } from "./helpers/testDatabase.js";

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : "TEST_DATABASE_URL is not set";

// The command opens its own transaction. Inside the test's outer one it becomes a savepoint.
function inSavepoint(client) {
  const map = {
    BEGIN: "SAVEPOINT node_cmd",
    COMMIT: "RELEASE SAVEPOINT node_cmd",
    ROLLBACK: "ROLLBACK TO SAVEPOINT node_cmd",
  };
  return { query: (text, params) => client.query(map[text] ?? text, params) };
}

describe("node:register against PostgreSQL", { skip }, () => {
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

  beforeEach(() => client?.query("BEGIN"));
  afterEach(() => client?.query("ROLLBACK"));

  const run = (argv, env = {}) =>
    runNodeRegister({ args: parseRegisterArgs(argv), client: inSavepoint(client), env, log: () => {} });

  test("a registered key authenticates its node until it is rotated", async () => {
    const store = createAuthStore(client);
    const first = generateApiKey();
    const second = generateApiKey();
    const args = ["--code", "itest-reg", "--name", "Node uji", "--key-env", "K"];

    await run(args, { K: first });
    await run(args, { K: first });
    assert.equal((await store.findActiveDevice(hashApiKey(first))).nodeCode, "itest-reg");

    await assert.rejects(run(args, { K: second }), /--rotate/);
    await run([...args, "--rotate"], { K: second });
    assert.equal(await store.findActiveDevice(hashApiKey(first)), null);
    assert.equal((await store.findActiveDevice(hashApiKey(second))).nodeCode, "itest-reg");

    const { rows } = await client.query("SELECT name FROM nodes WHERE code = 'itest-reg'");
    assert.equal(rows[0].name, "Node uji");
  });
});
