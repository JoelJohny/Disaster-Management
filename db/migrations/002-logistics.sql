-- ============================================================================
--  Migration 002 — skill matching, relief-camp inventory and donations
--
--  For a database created BEFORE this change; a fresh one already has all of
--  this from 01-schema.sql and 03-seed.sql. Run after 001-gps-location.sql.
--
--    local:   docker exec -i drms-mysql mysql -uroot -prootpw drms < db/migrations/002-logistics.sql
--             docker exec -i drms-mysql mysql -uroot -prootpw drms < db/migrations/002-local-grants.sql
--    hosted:  run this file in the provider's SQL console; skip the grants file
--             (a managed host has no drms_app account to grant to)
--
--  Creates the five new tables and the REFERENCE data the features need to
--  work at all: the swimmer skill, which skills help with which request
--  category, and the item catalogue. It adds no demo stock, donors or
--  donations; `npm run db:reset` gives the full demonstration data.
-- ============================================================================

-- ------------------------------------------------------ category_skills ----
-- Which volunteer skills help with which kind of request: a boat operator with
-- a rescue, a medical professional with a medical case. This one table is what
-- turns "matches your skills" from a phrase into a JOIN. Reference data, like
-- the categories and skills it connects.
CREATE TABLE category_skills (
  category_id BIGINT UNSIGNED NOT NULL,
  skill_id    BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (category_id, skill_id),
  KEY ix_cs_skill (skill_id),
  CONSTRAINT fk_cs_category FOREIGN KEY (category_id) REFERENCES request_categories(id) ON DELETE CASCADE,
  CONSTRAINT fk_cs_skill    FOREIGN KEY (skill_id)    REFERENCES skills(id)             ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci ROW_FORMAT=DYNAMIC;

-- ---------------------------------------------------------------- items ----
-- The catalogue of relief supplies, each with the unit it is counted in.
CREATE TABLE items (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name       VARCHAR(80)     NOT NULL,
  unit       VARCHAR(20)     NOT NULL,
  category   ENUM('FOOD','WATER','MEDICINE','SHELTER','HYGIENE','CLOTHING','OTHER') NOT NULL,
  created_at DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_item_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci ROW_FORMAT=DYNAMIC;

-- ------------------------------------------------------- camp_inventory ----
-- The current stock of each item at each camp, and the level below which the
-- camp is short.
--
--  *** STOCK CANNOT GO NEGATIVE ***
--  ck_inv_nonneg is the inventory's counterpart of the double-dispatch index:
--  handing out 50 kg of rice from a camp that holds 20 is refused by the
--  database itself, so no screen, script or race between two storekeepers
--  can record supplies that do not exist.
--
--  `quantity` is a running balance kept in step with stock_movements inside
--  the same transaction; the ledger is the record, this is the fast read.
CREATE TABLE camp_inventory (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  camp_id      BIGINT UNSIGNED NOT NULL,
  item_id      BIGINT UNSIGNED NOT NULL,
  quantity     INT             NOT NULL DEFAULT 0,
  min_quantity INT             NOT NULL DEFAULT 0,
  updated_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_inv_camp_item (camp_id, item_id),
  KEY ix_inv_item (item_id),
  CONSTRAINT fk_inv_camp  FOREIGN KEY (camp_id) REFERENCES relief_camps(id) ON DELETE CASCADE,
  CONSTRAINT fk_inv_item  FOREIGN KEY (item_id) REFERENCES items(id)        ON DELETE RESTRICT,
  CONSTRAINT ck_inv_nonneg CHECK (quantity >= 0),
  CONSTRAINT ck_inv_min    CHECK (min_quantity >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci ROW_FORMAT=DYNAMIC;

-- ------------------------------------------------------------ donations ----
-- A pledge of money or of supplies, followed from the donor to the camp it
-- reached. PLEDGED -> RECEIVED is the administrator confirming arrival and
-- naming the camp; PLEDGED -> CANCELLED is either side withdrawing it.
--
-- donor_id is NULL for a walk-in donation recorded at a camp, which carries a
-- donor_name instead. No payment is taken by the system: money arrives by bank
-- transfer or at a collection point, and is recorded when it does.
--
-- The foreign keys here deliberately carry no ON DELETE action: MySQL forbids
-- a CHECK constraint on a column used by a referential action, and the shape
-- checks below matter more. Users are deactivated, never deleted.
CREATE TABLE donations (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reference    VARCHAR(20)     NOT NULL,
  donor_id     BIGINT UNSIGNED NULL,
  donor_name   VARCHAR(120)    NULL,
  disaster_id  BIGINT UNSIGNED NULL,
  camp_id      BIGINT UNSIGNED NULL,
  type         ENUM('MONEY','MATERIAL') NOT NULL,
  amount       DECIMAL(12,2)   NULL,
  item_id      BIGINT UNSIGNED NULL,
  quantity     INT             NULL,
  status       ENUM('PLEDGED','RECEIVED','CANCELLED') NOT NULL DEFAULT 'PLEDGED',
  note         VARCHAR(500)    NULL,
  pledged_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  received_at  DATETIME(3)     NULL,
  received_by  BIGINT UNSIGNED NULL,
  cancelled_at DATETIME(3)     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_don_reference (reference),
  KEY ix_don_donor (donor_id, pledged_at),
  KEY ix_don_status (status, pledged_at),
  KEY ix_don_camp (camp_id),
  KEY ix_don_disaster (disaster_id),
  CONSTRAINT fk_don_donor    FOREIGN KEY (donor_id)    REFERENCES users(id),
  CONSTRAINT fk_don_disaster FOREIGN KEY (disaster_id) REFERENCES disasters(id),
  CONSTRAINT fk_don_camp     FOREIGN KEY (camp_id)     REFERENCES relief_camps(id),
  CONSTRAINT fk_don_item     FOREIGN KEY (item_id)     REFERENCES items(id),
  CONSTRAINT fk_don_receiver FOREIGN KEY (received_by) REFERENCES users(id),
  -- Money has an amount and no item; supplies have an item and a quantity.
  CONSTRAINT ck_don_shape CHECK (
    (type = 'MONEY'    AND amount > 0 AND item_id IS NULL AND quantity IS NULL)
    OR (type = 'MATERIAL' AND item_id IS NOT NULL AND quantity > 0 AND amount IS NULL)),
  -- Every donation is somebody's: an account, or a named walk-in.
  CONSTRAINT ck_don_donor CHECK (donor_id IS NOT NULL OR donor_name IS NOT NULL),
  -- A received donation must say when, and which camp it went to.
  CONSTRAINT ck_don_received CHECK (
    status <> 'RECEIVED' OR (received_at IS NOT NULL AND camp_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci ROW_FORMAT=DYNAMIC;

-- ------------------------------------------------------ stock_movements ----
-- Append-only ledger of every change to a camp's stock: what came in, what
-- went out, what a physical count corrected, and what moved between camps.
-- Like request_status_events, the application account may INSERT here but
-- never UPDATE or DELETE (02-grants.sql), so the history of every kilogram
-- cannot be rewritten after the fact.
--
-- balance_after makes the ledger read like a passbook, and lets anyone check
-- that each line follows from the one before it.
CREATE TABLE stock_movements (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  camp_id         BIGINT UNSIGNED NOT NULL,
  item_id         BIGINT UNSIGNED NOT NULL,
  kind            ENUM('RECEIVED','DISTRIBUTED','ADJUSTED','TRANSFER_IN','TRANSFER_OUT') NOT NULL,
  change_qty      INT             NOT NULL,
  balance_after   INT             NOT NULL,
  donation_id     BIGINT UNSIGNED NULL,
  other_camp_id   BIGINT UNSIGNED NULL,
  note            VARCHAR(255)    NULL,
  actor_id        BIGINT UNSIGNED NOT NULL,
  occurred_at     DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_sm_camp_item (camp_id, item_id, occurred_at),
  KEY ix_sm_occurred (occurred_at),
  KEY ix_sm_donation (donation_id),
  CONSTRAINT fk_sm_camp     FOREIGN KEY (camp_id)       REFERENCES relief_camps(id),
  CONSTRAINT fk_sm_item     FOREIGN KEY (item_id)       REFERENCES items(id),
  CONSTRAINT fk_sm_donation FOREIGN KEY (donation_id)   REFERENCES donations(id),
  CONSTRAINT fk_sm_other    FOREIGN KEY (other_camp_id) REFERENCES relief_camps(id),
  CONSTRAINT fk_sm_actor    FOREIGN KEY (actor_id)      REFERENCES users(id),
  -- The sign must agree with the kind: receipts add, distributions subtract.
  CONSTRAINT ck_sm_sign CHECK (
    (kind IN ('RECEIVED','TRANSFER_IN')       AND change_qty > 0)
    OR (kind IN ('DISTRIBUTED','TRANSFER_OUT') AND change_qty < 0)
    OR (kind = 'ADJUSTED'                     AND change_qty <> 0)),
  CONSTRAINT ck_sm_balance CHECK (balance_after >= 0),
  -- A transfer names the other camp; nothing else does.
  CONSTRAINT ck_sm_transfer CHECK (
    (kind IN ('TRANSFER_IN','TRANSFER_OUT')) = (other_camp_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci ROW_FORMAT=DYNAMIC;

-- ------------------------------------------------------ reference data ----
INSERT IGNORE INTO skills (code, name) VALUES ('SWIMMER', 'Swimmer / Water Rescue');

INSERT IGNORE INTO category_skills (category_id, skill_id)
SELECT c.id, s.id
  FROM (SELECT 'MEDICAL' cat, 'MEDICAL' skill UNION ALL SELECT 'MEDICAL','FIRST_AID'
        UNION ALL SELECT 'RESCUE','BOAT_OPERATOR' UNION ALL SELECT 'RESCUE','SWIMMER'
        UNION ALL SELECT 'RESCUE','FIRST_AID'
        UNION ALL SELECT 'FOOD_WATER','DRIVER' UNION ALL SELECT 'FOOD_WATER','COOKING'
        UNION ALL SELECT 'SHELTER','DRIVER' UNION ALL SELECT 'SHELTER','CHILDCARE'
        UNION ALL SELECT 'OTHER','TRANSLATOR') m
  JOIN request_categories c ON c.code = m.cat
  JOIN skills s             ON s.code = m.skill;

INSERT IGNORE INTO items (name, unit, category) VALUES
 ('Rice','kg','FOOD'), ('Drinking water','litres','WATER'), ('Dry ration kit','kits','FOOD'),
 ('Baby food','packets','FOOD'), ('Insulin','vials','MEDICINE'), ('Paracetamol','strips','MEDICINE'),
 ('ORS sachets','sachets','MEDICINE'), ('Blankets','pieces','SHELTER'), ('Tarpaulin sheets','pieces','SHELTER'),
 ('Sanitary pads','packets','HYGIENE'), ('Soap','bars','HYGIENE'), ('Clothing sets','sets','CLOTHING');
