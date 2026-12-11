-- 007: nama node dan waktu terakhir gateway menghubungi API irigasi.
-- Apply with `npm run migrate`, which wraps this file in a transaction and records it in
-- schema_migrations. Do not add BEGIN/COMMIT here. For a manual psql run, use --single-transaction.
--
-- name              : label dari `npm run node:register -- --name`, boleh kosong.
-- irrigation_seen_at: diisi saat gateway mengambil perintah atau melapor status, supaya web bisa
--                     memberi tahu bahwa perintah akan hangus karena gateway tidak terlihat.

ALTER TABLE nodes
  ADD COLUMN name text,
  ADD COLUMN irrigation_seen_at timestamptz,
  ADD CONSTRAINT nodes_name_length CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 100);
