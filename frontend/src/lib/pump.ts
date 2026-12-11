/**
 * Batas dan aturan pompa yang ditampilkan di web (07 OD-23). Yang menegakkan tetap backend dan
 * firmware gateway; angka di sini harus sama dengan di sana.
 */
export const PUMP_MAX_SEC = 300;
export const MOISTURE_MAX_PERCENT = 100;
export const RELAYS = [1, 2, 3, 4] as const;
/** Gateway hanya membaca konfigurasi dan mengambil perintah dengan key node ini. */
export const GATEWAY_NODE_CODE = "node-01";
/** Gateway dianggap tidak terlihat setelah selama ini, sama dengan masa hangus perintah. */
export const GATEWAY_SILENT_MS = 2 * 60_000;
