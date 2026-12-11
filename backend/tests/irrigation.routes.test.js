import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { signAccessToken } from "../src/auth/tokens.js";
import { generateApiKey, hashApiKey } from "../src/auth/apiKeys.js";
import { validateConfigPatch } from "../src/nodeConfig/validate.js";

// Requests go through the real Express app; only the stores are replaced. The ownership of a
// command (handled_by_node) is SQL, so it is tested in irrigation.integration.test.js.
const SECRET = "test-secret-that-is-at-least-32-chars";
const bearer = (role) => ({ authorization: `Bearer ${signAccessToken({ id: "3", role }, SECRET)}` });
const GATEWAY_KEY = generateApiKey();
const OTHER_KEY = generateApiKey();
const DEVICES = {
  [hashApiKey(GATEWAY_KEY)]: { nodeId: "1", nodeCode: "node-01" },
  [hashApiKey(OTHER_KEY)]: { nodeId: "2", nodeCode: "node-02" },
};

const GATEWAY_STATUS = {
  nodeCode: "node-01",
  lastPollAt: "2026-12-11T01:00:00.000Z",
  lastTelemetryAt: null,
  serverTime: "2026-12-11T01:00:05.000Z",
};

let calls = [];
const irrigationStore = {
  async createCommand(command) {
    calls.push(["create", command]);
    return { command: { id: "1", ...command, status: "pending" } };
  },
  async listCommands() {
    calls.push(["list"]);
    return [];
  },
  async takeNext(device) {
    calls.push(["take", device.nodeCode]);
    return { id: "1", relay: 1, durationSec: 5 };
  },
  async reportStatus(id, report, device) {
    calls.push(["report", id, device.nodeCode]);
    return { id, ...report };
  },
  async gatewayStatus() {
    return GATEWAY_STATUS;
  },
};

describe("irrigation routes", () => {
  let server;
  let baseUrl;

  before(async () => {
    const app = createApp({
      authStore: { findActiveDevice: async (hash) => DEVICES[hash] ?? null },
      irrigationStore,
      jwtSecret: SECRET,
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  });

  after(() => server.close());

  beforeEach(() => {
    calls = [];
  });

  const request = (method, path, headers, body) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: body ? { "content-type": "application/json", ...headers } : headers,
      body: body ? JSON.stringify(body) : undefined,
    });

  test("creating a command needs relay and durationSec within range", async () => {
    const invalid = [
      { durationSec: 5 },
      { relay: 0, durationSec: 5 },
      { relay: 5, durationSec: 5 },
      { relay: 1, durationSec: 301 },
      { relay: 1 },
    ];
    for (const body of invalid) {
      const res = await request("POST", "/irrigation", bearer("admin"), body);
      assert.equal(res.status, 422, JSON.stringify(body));
    }
    assert.deepEqual(calls, []);
    const ok = await request("POST", "/irrigation", bearer("admin"), { relay: 4, durationSec: 300 });
    assert.equal(ok.status, 201);
  });

  test("a viewer can neither create nor list commands", async () => {
    const created = await request("POST", "/irrigation", bearer("viewer"), { relay: 1, durationSec: 5 });
    const listed = await request("GET", "/irrigation", bearer("viewer"));
    assert.equal(created.status, 403);
    assert.equal(listed.status, 403);
    assert.deepEqual(calls, []);
    assert.equal((await request("GET", "/irrigation", bearer("admin"))).status, 200);
  });

  test("the command list says when the gateway was last seen", async () => {
    const res = await request("GET", "/irrigation", bearer("admin"));
    assert.deepEqual(await res.json(), { data: [], gateway: GATEWAY_STATUS });
  });

  test("the node-02 key cannot take or report a command", async () => {
    const headers = { "x-api-key": OTHER_KEY };
    const next = await request("GET", "/device/irrigation/next", headers);
    const report = await request("POST", "/device/irrigation/1/status", headers, { status: "done" });
    assert.equal(next.status, 403);
    assert.equal(report.status, 403);
    assert.deepEqual(calls, []);
  });

  test("the gateway key takes and reports a command", async () => {
    const headers = { "x-api-key": GATEWAY_KEY };
    const next = await request("GET", "/device/irrigation/next", headers);
    assert.deepEqual(await next.json(), { data: { id: "1", relay: 1, durationSec: 5 } });
    const report = await request("POST", "/device/irrigation/1/status", headers, { status: "done" });
    assert.equal(report.status, 200);
    assert.deepEqual(calls, [
      ["take", "node-01"],
      ["report", "1", "node-01"],
    ]);
  });
});

describe("pump duration in node configuration", () => {
  test("accepts 300 and refuses 301", () => {
    assert.equal(validateConfigPatch({ pumpDurationSec: 300 }).errors.length, 0);
    assert.equal(validateConfigPatch({ pumpDurationSec: 301 }).errors.length, 1);
  });
});
