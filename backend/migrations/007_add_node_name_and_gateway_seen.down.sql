-- Rollback for 007. Deletes every node name and the gateway's last contact time.
-- The migration runner never executes *.down.sql files. Run manually, after review, only with
-- explicit approval, for example: psql --single-transaction -v ON_ERROR_STOP=1 -f <this file>

ALTER TABLE nodes DROP COLUMN name, DROP COLUMN irrigation_seen_at;

DELETE FROM schema_migrations WHERE version = '007';
