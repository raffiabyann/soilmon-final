import { generateApiKey, hashApiKey, isWellFormedApiKey } from "../auth/apiKeys.js";
import { isValidNodeCode } from "../telemetry/validate.js";

export class NodeCommandError extends Error {}

export const REGISTER_USAGE = `Usage: npm run node:register -- --code <kode> [--name "<nama>"] [--key-env <NAMA_ENV>] [--rotate]
  Tanpa --key-env, key baru dibuat dan dicetak satu kali.
  --key-env membaca key yang sudah ada dari environment variable itu; key tidak dicetak.
  --rotate mengganti key node yang sudah terdaftar. Key lama langsung dicabut.`;

// Lebih pendek dari sebuah key (43 karakter), jadi key yang salah ditempel di sini tidak pernah
// lolos lalu ikut tercetak di pesan error.
const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,39}$/;
const NAME_MAX = 100;

// Pesan error di sini tidak pernah memuat isi argumen: salah satunya bisa saja sebuah key.
export function parseRegisterArgs(argv) {
  const found = { rotate: false };
  const valueFlags = { code: "code", name: "name", "key-env": "keyEnv" };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--rotate") {
      found.rotate = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = arg.startsWith("--") ? arg.slice(2, eq === -1 ? undefined : eq) : null;
    if (flag === "key" || flag === "api-key") {
      throw new NodeCommandError("Key tidak pernah diterima sebagai argumen. Pakai --key-env <NAMA_ENV>.");
    }
    if (flag === null || !Object.hasOwn(valueFlags, flag)) {
      throw new NodeCommandError(`Argumen ke-${i + 1} tidak dikenal.\n${REGISTER_USAGE}`);
    }
    let value;
    if (eq !== -1) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new NodeCommandError(`--${flag} butuh nilai.\n${REGISTER_USAGE}`);
    }
    const key = valueFlags[flag];
    if (found[key] !== undefined) throw new NodeCommandError(`--${flag} diberikan lebih dari sekali.`);
    found[key] = value;
  }

  if (found.code === undefined) throw new NodeCommandError(`--code wajib diisi.\n${REGISTER_USAGE}`);
  if (!isValidNodeCode(found.code) || isWellFormedApiKey(found.code)) {
    throw new NodeCommandError("--code bukan kode node yang sah, contoh: node-01.");
  }
  if (found.name !== undefined) {
    found.name = found.name.trim();
    if (found.name === "" || found.name.length > NAME_MAX || isWellFormedApiKey(found.name)) {
      throw new NodeCommandError(`--name harus berupa nama 1 sampai ${NAME_MAX} karakter, bukan key.`);
    }
  }
  if (found.keyEnv !== undefined && !ENV_NAME.test(found.keyEnv)) {
    throw new NodeCommandError("--key-env diisi NAMA environment variable (huruf besar, angka, _), bukan key.");
  }
  return found;
}

function readKeyFromEnv(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new NodeCommandError(`Environment variable ${name} kosong atau belum diatur.`);
  if (!isWellFormedApiKey(value)) {
    throw new NodeCommandError(`Isi ${name} bukan key perangkat: harus 43 karakter base64url.`);
  }
  return value;
}

const REVOKE_OTHERS = `
  UPDATE device_credentials SET revoked_at = now()
  WHERE node_id = $1 AND revoked_at IS NULL AND api_key_hash <> $2`;

const INSERT_KEY = "INSERT INTO device_credentials (api_key_hash, node_id) VALUES ($1, $2)";

// Berjalan di dalam transaksi. Mengembalikan { messages, newKey }; newKey hanya terisi kalau
// key dibuat di sini, dan baru dicetak setelah COMMIT berhasil.
async function register(client, { code, name, rotate }, providedKey, generate) {
  const created = await client.query(
    "INSERT INTO nodes (code) VALUES ($1) ON CONFLICT (code) DO NOTHING RETURNING id",
    [code],
  );
  // Kunci baris node, supaya dua perintah bersamaan tidak sama-sama menambah key.
  const { rows } = await client.query("SELECT id FROM nodes WHERE code = $1 FOR UPDATE", [code]);
  const nodeId = rows[0].id;
  const messages = [created.rows.length > 0 ? `Node ${code} dibuat.` : `Node ${code} sudah ada.`];

  if (name !== undefined) {
    await client.query("UPDATE nodes SET name = $2 WHERE id = $1", [nodeId, name]);
  }

  const active = await client.query(
    "SELECT api_key_hash FROM device_credentials WHERE node_id = $1 AND revoked_at IS NULL",
    [nodeId],
  );
  const hasActiveKey = active.rows.length > 0;

  if (providedKey === null) {
    if (hasActiveKey && !rotate) {
      messages.push(`${code} sudah terdaftar dan punya key aktif. Tidak ada key baru. Untuk menggantinya pakai --rotate.`);
      return { messages, newKey: null };
    }
    const newKey = generate();
    const hash = hashApiKey(newKey);
    await client.query(REVOKE_OTHERS, [nodeId, hash]);
    await client.query(INSERT_KEY, [hash, nodeId]);
    messages.push(hasActiveKey ? `Key lama ${code} dicabut.` : `Key untuk ${code} didaftarkan.`);
    return { messages, newKey };
  }

  const hash = hashApiKey(providedKey);
  const existing = await client.query(
    "SELECT node_id, revoked_at FROM device_credentials WHERE api_key_hash = $1",
    [hash],
  );
  const row = existing.rows[0];
  if (row) {
    if (String(row.node_id) !== String(nodeId)) {
      throw new NodeCommandError("Key ini sudah terdaftar untuk node lain. Tidak ada yang diubah.");
    }
    if (row.revoked_at !== null) {
      throw new NodeCommandError("Key ini pernah dicabut dan tidak bisa dipakai lagi. Tidak ada yang diubah.");
    }
    if (rotate) await client.query(REVOKE_OTHERS, [nodeId, hash]);
    messages.push(`${code} sudah terdaftar dengan key ini.`);
    return { messages, newKey: null };
  }

  if (hasActiveKey && !rotate) {
    throw new NodeCommandError(
      `${code} sudah punya key aktif yang berbeda. Pakai --rotate untuk menggantinya. Tidak ada yang diubah.`,
    );
  }
  await client.query(REVOKE_OTHERS, [nodeId, hash]);
  await client.query(INSERT_KEY, [hash, nodeId]);
  messages.push(hasActiveKey ? `Key ${code} diganti, key lama dicabut.` : `Key untuk ${code} didaftarkan.`);
  return { messages, newKey: null };
}

export async function runNodeRegister({ args, client, env, log, generate = generateApiKey }) {
  const providedKey = args.keyEnv === undefined ? null : readKeyFromEnv(env, args.keyEnv);

  let result;
  await client.query("BEGIN");
  try {
    result = await register(client, args, providedKey, generate);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }

  for (const message of result.messages) log(message);
  if (result.newKey !== null) {
    log("\nKey perangkat (header X-API-Key). Hanya ditampilkan sekali, simpan sekarang:");
    log(`  ${result.newKey}`);
  }
}
