-- ============================================================================
--  Migration 003 — map pins and saved locations
--
--  For a database created before this change; run after 002. A fresh database
--  already has it from 01-schema.sql.
--
--    local:   docker exec -i drms-mysql mysql -uroot -prootpw drms < db/migrations/003-location-pins.sql
--    hosted:  run it in the provider's SQL console
--
--  1. requests.location_source gains PIN: a point the requester placed or
--     corrected on a map. It carries no accuracy radius, like DISTRICT.
--  2. users gain an optional saved location: a volunteer's base, which their
--     queue, radius and skill alerts measure from, and a victim's home, which
--     an SOS falls back to when the phone cannot find a position.
-- ============================================================================

ALTER TABLE requests
  DROP CHECK ck_req_accuracy,
  MODIFY COLUMN location_source ENUM('GPS','PIN','DISTRICT') NOT NULL DEFAULT 'DISTRICT',
  ADD CONSTRAINT ck_req_accuracy CHECK (
    (location_source = 'GPS' AND gps_accuracy_m IS NOT NULL AND gps_accuracy_m <= 50000)
    OR (location_source IN ('PIN','DISTRICT') AND gps_accuracy_m IS NULL));

ALTER TABLE users
  ADD COLUMN home_latitude  DECIMAL(10,7) NULL AFTER last_seen_at,
  ADD COLUMN home_longitude DECIMAL(10,7) NULL AFTER home_latitude,
  ADD COLUMN home_label     VARCHAR(160)  NULL AFTER home_longitude,
  ADD CONSTRAINT ck_users_home CHECK (
    (home_latitude IS NULL AND home_longitude IS NULL)
    OR (home_latitude BETWEEN -90 AND 90 AND home_longitude BETWEEN -180 AND 180));
