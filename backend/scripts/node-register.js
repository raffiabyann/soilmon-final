// Registers a node and its device key. Usage: npm run node:register -- --code node-01 [--name "..."]
// [--key-env NAME] [--rotate]. Needs a migrated database. Allowed with NODE_ENV=production.
import { ConfigError, loadConfig } from "../src/config/env.js";
import { closePool, getPool } from "../src/db/pool.js";
import { NodeCommandError, REGISTER_USAGE, parseRegisterArgs, runNodeRegister } from "../src/nodes/register.js";

try {
  const args = parseRegisterArgs(process.argv.slice(2));
  if (args.help) {
    console.log(REGISTER_USAGE);
  } else {
    const config = loadConfig();
    if (!config.databaseUrl) throw new NodeCommandError("DATABASE_URL is not set.");
    const client = await getPool(config).connect();
    try {
      await runNodeRegister({ args, client, env: process.env, log: console.log });
    } finally {
      client.release();
    }
  }
} catch (err) {
  const known = err instanceof NodeCommandError || err instanceof ConfigError;
  // pg errors carry a SQLSTATE code; neither they nor the message include the connection string.
  console.error(`node:register failed: ${known ? err.message : `${err.code ?? ""} ${err.message}`.trim()}`);
  if (err.code === "42P01" || err.code === "42703") console.error("The schema is behind: run npm run migrate first.");
  process.exitCode = 1;
} finally {
  await closePool();
}
