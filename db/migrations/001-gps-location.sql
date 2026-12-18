-- ============================================================================
--  Migration 001 — GPS location on help requests
--
--  For a database created BEFORE this change. A fresh database already has
--  these columns from 01-schema.sql, so do not run this against one.
--
--    local:   docker exec -i drms-mysql mysql -uroot -prootpw drms < db/migrations/001-gps-location.sql
--    hosted:  run it in the provider's SQL console against the app database
--
--  This directory sits below db/ on purpose: the MySQL image only executes
--  files at the top level of /docker-entrypoint-initdb.d, so a first-time
--  initialisation never runs a migration on top of the current schema.
--
--  Existing rows keep their coordinates and are marked DISTRICT, because
--  nothing recorded whether they came from a device.
-- ============================================================================

ALTER TABLE requests
  ADD COLUMN location_source ENUM('GPS','DISTRICT') NOT NULL DEFAULT 'DISTRICT' AFTER longitude,
  ADD COLUMN gps_accuracy_m  INT UNSIGNED NULL AFTER location_source,
  ADD CONSTRAINT ck_req_accuracy CHECK (
    (location_source = 'GPS' AND gps_accuracy_m IS NOT NULL AND gps_accuracy_m <= 50000)
    OR (location_source = 'DISTRICT' AND gps_accuracy_m IS NULL));
