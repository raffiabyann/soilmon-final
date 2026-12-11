import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config/env.js";
import { closePool, getPool } from "./db/pool.js";
import { createTelemetryStore } from "./telemetry/store.js";
import { createAuthStore } from "./auth/store.js";
import { createNodeConfigStore } from "./nodeConfig/store.js";
import { createIrrigationStore } from "./irrigation/store.js";

let config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`Invalid configuration: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

let stores = {};
if (config.databaseUrl) {
  const pool = getPool(config);
  stores = {
    telemetryStore: createTelemetryStore(pool),
    authStore: createAuthStore(pool),
    nodeConfigStore: createNodeConfigStore(pool),
    irrigationStore: createIrrigationStore(pool),
  };
} else {
  console.warn("DATABASE_URL is not set; endpoints that need the database will respond 503.");
}
if (!config.jwtSecret) {
  console.warn("JWT_SECRET is not set; login and endpoints for signed-in users will respond 503.");
}

const app = createApp({ ...stores, jwtSecret: config.jwtSecret });
const server = app.listen(config.port, config.host, () => {
  console.log(`SoilMon backend listening on ${config.host}:${config.port} (${config.nodeEnv})`);
});

server.on("error", (err) => {
  console.error(`Failed to start server: ${err.message}`);
  process.exit(1);
});

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);

  // Force exit if open connections keep the server from closing.
  setTimeout(() => process.exit(1), 10_000).unref();

  server.close(async (err) => {
    try {
      await closePool();
    } catch (poolErr) {
      console.error(`Error closing database pool: ${poolErr.message}`);
      process.exit(1);
    }
    process.exit(err ? 1 : 0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
