-- 006: perintah siram dari web untuk relay pompa di gateway.
-- Apply with `npm run migrate`, which wraps this file in a transaction and records it in
-- schema_migrations. Do not add BEGIN/COMMIT here. For a manual psql run, use --single-transaction.
--
-- Alur status:
--   pending  : dibuat admin dari web, belum diambil gateway
--   sent     : sudah diambil gateway (GET /device/irrigation/next)
--   running  : gateway melapor relay ON
--   done     : gateway melapor relay OFF, actual_sec = durasi sebenarnya
--   rejected : gateway menolak (relay/durasi di luar batas firmware)
--   expired  : tidak diambil / tidak dilaporkan tepat waktu, ditandai oleh backend
-- Hanya boleh ada satu perintah aktif (pending, sent, running) pada satu waktu.

CREATE TABLE IF NOT EXISTS irrigation_commands (
  id                bigserial   PRIMARY KEY,
  relay             smallint    NOT NULL,
  duration_sec      integer     NOT NULL,
  status            text        NOT NULL DEFAULT 'pending',
  actual_sec        integer,
  message           text,
  requested_by      bigint      REFERENCES users (id) ON DELETE SET NULL,
  handled_by_node   bigint      REFERENCES nodes (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  sent_at           timestamptz,
  started_at        timestamptz,
  finished_at       timestamptz,
  CONSTRAINT irrigation_relay_range CHECK (relay BETWEEN 1 AND 4),
  CONSTRAINT irrigation_duration_range CHECK (duration_sec BETWEEN 1 AND 300),
  CONSTRAINT irrigation_actual_nonneg CHECK (actual_sec IS NULL OR actual_sec >= 0),
  CONSTRAINT irrigation_status_valid CHECK (
    status IN ('pending', 'sent', 'running', 'done', 'rejected', 'expired')
  )
);

-- Satu perintah aktif saja: insert kedua saat masih ada yang aktif gagal (dipakai sebagai 409).
CREATE UNIQUE INDEX IF NOT EXISTS irrigation_one_active
  ON irrigation_commands ((true))
  WHERE status IN ('pending', 'sent', 'running');

CREATE INDEX IF NOT EXISTS irrigation_created_at_idx ON irrigation_commands (created_at DESC);
