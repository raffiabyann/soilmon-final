import { Router } from "express";
import { ApiError } from "../middleware/errors.js";
import { requireGranted } from "../auth/access.js";
import {
  isValidNodeCode,
  validateHistoryQuery,
  validateSeriesQuery,
  validateTelemetryInput,
} from "../telemetry/validate.js";

// Ingestion accepts only device keys; every read needs a signed-in user and is limited to the
// nodes that user may read. The middleware comes from createAuthMiddleware.
export function createTelemetryRouter(store, { requireAuth, requireDeviceKey }) {
  const router = Router();

  function requireStore() {
    if (!store) {
      throw new ApiError(503, "database_unavailable", "The database is not available.");
    }
    return store;
  }

  router.post("/telemetry", requireDeviceKey, async (req, res) => {
    const { value, errors } = validateTelemetryInput(req.body);
    if (errors.length > 0) {
      throw new ApiError(
        422,
        "validation_failed",
        "The request does not match the telemetry contract.",
        errors,
      );
    }

    // A key belongs to one node and may only send that node's data.
    if (value.nodeCode !== req.device.nodeCode) {
      throw new ApiError(403, "node_mismatch", "This API key may not send data for this node.", [
        { field: "nodeCode", message: "does not match the node of the API key" },
      ]);
    }

    const result = await requireStore().insertRecord(value);
    if (!result) {
      throw new ApiError(422, "unknown_node", "The node is not registered.", [
        { field: "nodeCode", message: "is not a registered node" },
      ]);
    }
    // A repeated seq is acknowledged so the gateway stops retrying, but nothing new is stored.
    if (result.duplicate) {
      res.status(200).json({ data: result.record, duplicate: true });
      return;
    }
    res.status(201).json({ data: result.record });
  });

  router.get("/nodes", requireAuth, async (req, res) => {
    res.json({ data: await requireStore().listNodes(req.user) });
  });

  router.get("/nodes/:nodeCode", requireAuth, async (req, res) => {
    const { nodeCode } = req.params;
    if (!isValidNodeCode(nodeCode)) {
      throw new ApiError(404, "not_found", "Node not found.");
    }
    const { node } = requireGranted(await requireStore().getNode(nodeCode, req.user));
    res.json({ data: node });
  });

  router.get("/nodes/:nodeCode/telemetry", requireAuth, async (req, res) => {
    const { nodeCode } = req.params;
    // A code that could never be registered cannot name an existing node.
    if (!isValidNodeCode(nodeCode)) {
      throw new ApiError(404, "not_found", "Node not found.");
    }

    const { value, errors } = validateHistoryQuery(req.query);
    if (errors.length > 0) {
      throw new ApiError(422, "validation_failed", "The query parameters are not valid.", errors);
    }

    const { records } = requireGranted(await requireStore().listRecords(nodeCode, value, req.user));
    res.json({ data: records });
  });

  // Aggregated readings per time bucket for charts (07 OD-22), so a 7-day chart does not have to
  // page through tens of thousands of records.
  router.get("/nodes/:nodeCode/telemetry/series", requireAuth, async (req, res) => {
    const { nodeCode } = req.params;
    if (!isValidNodeCode(nodeCode)) {
      throw new ApiError(404, "not_found", "Node not found.");
    }

    const { value, errors } = validateSeriesQuery(req.query);
    if (errors.length > 0) {
      throw new ApiError(422, "validation_failed", "The query parameters are not valid.", errors);
    }

    const { points } = requireGranted(await requireStore().listSeries(nodeCode, value, req.user));
    res.json({
      data: {
        nodeCode,
        from: value.from.toISOString(),
        to: value.to.toISOString(),
        bucket: value.bucket,
        bucketSeconds: value.bucketSeconds,
        points,
      },
    });
  });

  return router;
}
