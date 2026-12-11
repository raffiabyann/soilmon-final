// node:register against a fake client holding the two tables it may touch. That the SQL itself
// works is tested in nodes.register.integration.test.js. Every key here is a dummy.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { hashApiKey, isWellFormedApiKey } from "../src/auth/apiKeys.js";
import { NodeCommandError, parseRegisterArgs, runNodeRegister } from "../src/nodes/register.js";

const KEY_A = "a".repeat(43);
const KEY_B = "b".repeat(43);

function fakeClient() {
  const nodes = [];
  const keys = [];
  const queries = [];
  const sameNode = (key, id) => String(key.nodeId) === String(id);
  return {
    nodes,
    keys,
    queries,
    activeHashes: () => keys.filter((k) => !k.revoked).map((k) => k.hash),
    async query(text, params = []) {
      const sql = text.replace(/\s+/g, " ").trim();
      queries.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.startsWith("INSERT INTO nodes")) {
        if (nodes.some((n) => n.code === params[0])) return { rows: [] };
        nodes.push({ id: String(nodes.length + 1), code: params[0], name: null });
        return { rows: [{ id: nodes.at(-1).id }] };
      }
      if (sql.startsWith("SELECT id FROM nodes")) {
        return { rows: nodes.filter((n) => n.code === params[0]) };
      }
      if (sql.startsWith("UPDATE nodes SET name")) {
        nodes.find((n) => n.id === params[0]).name = params[1];
        return { rows: [] };
      }
      if (sql.startsWith("SELECT api_key_hash FROM device_credentials")) {
        return { rows: keys.filter((k) => sameNode(k, params[0]) && !k.revoked).map((k) => ({ api_key_hash: k.hash })) };
      }
      if (sql.startsWith("SELECT node_id, revoked_at")) {
        return {
          rows: keys
            .filter((k) => k.hash === params[0])
            .map((k) => ({ node_id: k.nodeId, revoked_at: k.revoked ? new Date() : null })),
        };
      }
      if (sql.startsWith("UPDATE device_credentials SET revoked_at")) {
        for (const k of keys) if (sameNode(k, params[0]) && k.hash !== params[1]) k.revoked = true;
        return { rows: [] };
      }
      if (sql.startsWith("INSERT INTO device_credentials")) {
        keys.push({ hash: params[0], nodeId: params[1], revoked: false });
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

async function register(client, argv, { env = {}, generate } = {}) {
  const lines = [];
  await runNodeRegister({
    args: parseRegisterArgs(argv),
    client,
    env,
    generate,
    log: (line) => lines.push(line),
  });
  return lines.join("\n");
}

describe("node:register with a new key", () => {
  test("creates the node, stores only the hash and prints the key once", async () => {
    const client = fakeClient();
    const output = await register(client, ["--code", "node-01", "--name", "Kebun Tuban"], { generate: () => KEY_A });

    assert.deepEqual(client.nodes, [{ id: "1", code: "node-01", name: "Kebun Tuban" }]);
    assert.deepEqual(client.activeHashes(), [hashApiKey(KEY_A)]);
    assert.equal(output.split(KEY_A).length - 1, 1);
    assert.ok(client.queries.every(({ params }) => !params.includes(KEY_A)));
  });

  test("a generated key has the format the API accepts", async () => {
    const output = await register(fakeClient(), ["--code", "node-01"]);
    assert.ok(isWellFormedApiKey(output.trim().split("\n").at(-1).trim()));
  });

  test("running again changes nothing without --rotate", async () => {
    const client = fakeClient();
    await register(client, ["--code", "node-01"], { generate: () => KEY_A });
    const output = await register(client, ["--code", "node-01"], { generate: () => KEY_B });

    assert.match(output, /sudah terdaftar/);
    assert.ok(!output.includes(KEY_B));
    assert.deepEqual(client.activeHashes(), [hashApiKey(KEY_A)]);
  });

  test("--rotate revokes the old key", async () => {
    const client = fakeClient();
    await register(client, ["--code", "node-01"], { generate: () => KEY_A });
    await register(client, ["--code", "node-01", "--rotate"], { generate: () => KEY_B });

    assert.deepEqual(client.activeHashes(), [hashApiKey(KEY_B)]);
    assert.equal(client.keys.length, 2);
  });
});

describe("node:register with --key-env", () => {
  const args = ["--code", "node-01", "--key-env", "NODE01_KEY"];

  test("stores the hash of the existing key and never prints it", async () => {
    const client = fakeClient();
    const output = await register(client, args, { env: { NODE01_KEY: KEY_A } });

    assert.deepEqual(client.activeHashes(), [hashApiKey(KEY_A)]);
    assert.ok(!output.includes(KEY_A));
    assert.ok(client.queries.every(({ params }) => !params.includes(KEY_A)));
  });

  test("the same key again says it is already registered", async () => {
    const client = fakeClient();
    await register(client, args, { env: { NODE01_KEY: KEY_A } });
    const output = await register(client, args, { env: { NODE01_KEY: KEY_A } });

    assert.match(output, /sudah terdaftar/);
    assert.equal(client.keys.length, 1);
  });

  test("a different key is refused without --rotate and accepted with it", async () => {
    const client = fakeClient();
    await register(client, args, { env: { NODE01_KEY: KEY_A } });

    await assert.rejects(register(client, args, { env: { NODE01_KEY: KEY_B } }), (err) => {
      assert.ok(err instanceof NodeCommandError);
      assert.match(err.message, /--rotate/);
      assert.ok(!err.message.includes(KEY_B));
      return true;
    });
    assert.deepEqual(client.activeHashes(), [hashApiKey(KEY_A)]);

    await register(client, [...args, "--rotate"], { env: { NODE01_KEY: KEY_B } });
    assert.deepEqual(client.activeHashes(), [hashApiKey(KEY_B)]);
  });

  test("a key of another node and a revoked key are refused", async () => {
    const client = fakeClient();
    await register(client, args, { env: { NODE01_KEY: KEY_A } });
    await assert.rejects(
      register(client, ["--code", "node-02", "--key-env", "NODE01_KEY"], { env: { NODE01_KEY: KEY_A } }),
      /node lain/,
    );

    await register(client, [...args, "--rotate"], { env: { NODE01_KEY: KEY_B } });
    await assert.rejects(register(client, [...args, "--rotate"], { env: { NODE01_KEY: KEY_A } }), /dicabut/);
    assert.deepEqual(client.activeHashes(), [hashApiKey(KEY_B)]);
  });

  test("a missing or malformed value is refused before the database is touched", async () => {
    for (const env of [{}, { NODE01_KEY: "" }, { NODE01_KEY: "c".repeat(15) }, { NODE01_KEY: `${KEY_A}=` }]) {
      const client = fakeClient();
      await assert.rejects(register(client, args, { env }), (err) => {
        assert.ok(err instanceof NodeCommandError);
        if (env.NODE01_KEY) assert.ok(!err.message.includes(env.NODE01_KEY));
        return true;
      });
      assert.deepEqual(client.queries, []);
    }
  });
});

describe("node:register arguments", () => {
  test("a key typed where it does not belong is refused and not repeated back", () => {
    const attempts = [
      ["--code", "node-01", "--key", KEY_A],
      ["--code", "node-01", `--key=${KEY_A}`],
      ["--code", "node-01", "--key-env", KEY_A],
      ["--code", "node-01", "--name", KEY_A],
      ["--code", KEY_A],
      ["--code", "node-01", KEY_A],
    ];
    for (const argv of attempts) {
      assert.throws(
        () => parseRegisterArgs(argv),
        (err) => err instanceof NodeCommandError && !err.message.includes(KEY_A),
      );
    }
  });

  test("--code is required", () => {
    assert.throws(() => parseRegisterArgs(["--name", "Kebun"]), NodeCommandError);
  });
});
