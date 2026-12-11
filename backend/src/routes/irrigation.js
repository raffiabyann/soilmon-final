import { Router } from "express";
import { ApiError } from "../middleware/errors.js";
import { DURATION_MAX_SEC, GATEWAY_NODE_CODE, RELAY_MAX, RELAY_MIN } from "../irrigation/store.js";

// Perintah siram manual. Web (user) membuat dan membaca perintah; gateway (device key) mengambil
// perintah lalu melaporkan hasilnya. Gateway berada di balik NAT, jadi server tidak bisa mendorong
// perintah: gateway polling /device/irrigation/next beberapa detik sekali.
//
//   POST /irrigation                         admin   {"relay":1,"durationSec":10}
//   GET  /irrigation?limit=20                admin   riwayat terbaru dulu + kapan gateway terlihat
//   GET  /device/irrigation/next             gateway 200 {"data":{id,relay,durationSec}} | 204
//   POST /device/irrigation/:id/status       gateway {"status":"running|done|rejected","actualSec":n,"message":"..."}
export function createIrrigationRouter(store, { requireAuth, requireAdmin, requireDeviceKey }) {
  const router = Router();

  function requireStore() {
    if (!store) {
      throw new ApiError(503, "database_unavailable", "The database is not available.");
    }
    return store;
  }

  function isInt(v) {
    return typeof v === "number" && Number.isInteger(v);
  }

  // Must run after requireDeviceKey.
  function requireGateway(req, res, next) {
    if (req.device.nodeCode !== GATEWAY_NODE_CODE) {
      throw new ApiError(403, "forbidden", "This device key cannot control irrigation.");
    }
    next();
  }

  router.post("/irrigation", requireAuth, requireAdmin, async (req, res) => {
    const body = req.body ?? {};
    const { relay, durationSec } = body;
    const errors = [];
    if (!isInt(relay) || relay < RELAY_MIN || relay > RELAY_MAX) {
      errors.push({ field: "relay", message: `must be an integer from ${RELAY_MIN} to ${RELAY_MAX}` });
    }
    if (!isInt(durationSec) || durationSec < 1 || durationSec > DURATION_MAX_SEC) {
      errors.push({ field: "durationSec", message: `must be an integer from 1 to ${DURATION_MAX_SEC}` });
    }
    if (errors.length > 0) {
      throw new ApiError(422, "validation_failed", "The request is not a valid irrigation command.", errors);
    }

    const result = await requireStore().createCommand({ relay, durationSec }, req.user);
    if (!result.command) {
      throw new ApiError(409, "irrigation_busy", "Another irrigation command is still active.",
        result.conflict ? [{ field: "id", message: `command ${result.conflict.id} is ${result.conflict.status}` }] : undefined);
    }
    res.status(201).json({ data: result.command });
  });

  router.get("/irrigation", requireAuth, requireAdmin, async (req, res) => {
    const raw = req.query.limit;
    const limit = raw === undefined ? 20 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ApiError(422, "validation_failed", "The query parameters are not valid.", [
        { field: "limit", message: "must be an integer from 1 to 100" },
      ]);
    }
    const data = await requireStore().listCommands(limit);
    res.json({ data, gateway: await requireStore().gatewayStatus() });
  });

  router.get("/device/irrigation/next", requireDeviceKey, requireGateway, async (req, res) => {
    const next = await requireStore().takeNext(req.device);
    if (!next) {
      res.status(204).end();
      return;
    }
    res.json({ data: next });
  });

  router.post("/device/irrigation/:id/status", requireDeviceKey, requireGateway, async (req, res) => {
    const { id } = req.params;
    if (!/^[0-9]{1,18}$/.test(id)) {
      throw new ApiError(404, "not_found", "Irrigation command not found.");
    }
    const body = req.body ?? {};
    const { status } = body;
    const actualSec = body.actualSec === undefined ? null : body.actualSec;
    const message = body.message === undefined || body.message === "" ? null : body.message;
    const errors = [];
    if (!["running", "done", "rejected"].includes(status)) {
      errors.push({ field: "status", message: "must be running, done or rejected" });
    }
    if (actualSec !== null && (!isInt(actualSec) || actualSec < 0 || actualSec > 86400)) {
      errors.push({ field: "actualSec", message: "must be a non-negative integer" });
    }
    if (message !== null && (typeof message !== "string" || message.length > 200)) {
      errors.push({ field: "message", message: "must be a string of at most 200 characters" });
    }
    if (errors.length > 0) {
      throw new ApiError(422, "validation_failed", "The request is not a valid status report.", errors);
    }

    const command = await requireStore().reportStatus(id, { status, actualSec, message }, req.device);
    if (!command) {
      throw new ApiError(409, "invalid_transition",
        "The command does not exist, was taken by another device, or cannot move to this status.");
    }
    res.json({ data: command });
  });

  return router;
}
