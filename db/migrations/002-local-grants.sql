-- ============================================================================
--  Migration 002, local Docker stack only — privileges on the new tables.
--  Mirrors 02-grants.sql: stock_movements gets no UPDATE or DELETE, so the
--  stock ledger is append-only exactly like request_status_events.
-- ============================================================================
GRANT UPDATE, DELETE ON drms.category_skills TO 'drms_app'@'%';
GRANT UPDATE, DELETE ON drms.items           TO 'drms_app'@'%';
GRANT UPDATE, DELETE ON drms.camp_inventory  TO 'drms_app'@'%';
GRANT UPDATE, DELETE ON drms.donations       TO 'drms_app'@'%';
-- drms.stock_movements — deliberately omitted: SELECT + INSERT only.
FLUSH PRIVILEGES;
