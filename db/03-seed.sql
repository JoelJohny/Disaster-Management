-- ============================================================================
--  Seed data — Kerala Floods 2026 scenario.
--
--  INVARIANT, and it is checked by scripts/db-verify.mjs:
--    volunteer_profiles.completed_count = COUNT of that volunteer's COMPLETED assignments
--    volunteer_profiles.hours_logged    = SUM   of that volunteer's assignment hours
--    volunteer_profiles.rating_count    = COUNT of feedback rows naming that volunteer
--    volunteer_profiles.rating_avg      = AVG   of those ratings
--  An examiner who adds up the numbers on screen and finds they disagree has
--  found a worse bug than any missing feature.
--
--  All passwords below are the bcrypt hash of:  Password@123
-- ============================================================================

USE drms;

SET @PW = '$2a$12$QncIa137gsHN1Vr0kEvWRuojCinLcQ03/wtYL0O127jVU1zJ6OSoK';
SET @NOW = UTC_TIMESTAMP(3);

-- ------------------------------------------------------------- users ------
INSERT INTO users (id, full_name, email, password_hash, phone, role, district, is_active, terms_accepted_at, created_at) VALUES
 (1,'Divya Nair',      'admin@drms.local',    @PW,'+91 98470 90001','ADMIN',    'Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 60 DAY),
 (2,'Arun Kumar',      'arun@drms.local',     @PW,'+91 98470 55221','VOLUNTEER','Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 45 DAY),
 (3,'Priya Menon',     'priya@drms.local',    @PW,'+91 98470 11234','VICTIM',   'Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 30 DAY),
 (4,'Meera Thomas',    'meera@drms.local',    @PW,'+91 98470 55882','VOLUNTEER','Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 5  DAY),
 (5,'Sneha Raj',       'sneha@drms.local',    @PW,'+91 98470 55334','VOLUNTEER','Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 40 DAY),
 (6,'Rahul Varghese',  'rahul@drms.local',    @PW,'+91 98470 55447','VOLUNTEER','Thrissur',   TRUE, @NOW, @NOW - INTERVAL 38 DAY),
 (7,'Rajesh Pillai',   'rajesh@drms.local',   @PW,'+91 98470 22456','VICTIM',   'Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 20 DAY),
 (8,'Fathima Basheer', 'fathima@drms.local',  @PW,'+91 98470 33567','VICTIM',   'Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 18 DAY),
 (9,'Suresh Varma',    'suresh@drms.local',   @PW,'+91 98470 44678','VICTIM',   'Ernakulam',  TRUE, @NOW, @NOW - INTERVAL 15 DAY),
(10,'Anita Joseph',    'anita@drms.local',    @PW,'+91 98470 66789','VICTIM',   'Thrissur',   TRUE, @NOW, @NOW - INTERVAL 12 DAY),
(11,'Thomas Kurian',   'thomas@drms.local',   @PW,'+91 98470 77120','DONOR',    'Kottayam',   TRUE, @NOW, @NOW - INTERVAL 25 DAY),
(12,'Lakshmi Iyer',    'lakshmi@drms.local',  @PW,'+91 98470 77231','DONOR',    'Thiruvananthapuram', TRUE, @NOW, @NOW - INTERVAL 22 DAY);

-- -------------------------------------------------- volunteer_profiles ----
-- Aggregates are filled in at the END of this file, computed from real rows.
INSERT INTO volunteer_profiles (user_id, approval_status, approved_by, approved_at, service_radius_km) VALUES
 (2,'APPROVED', 1, @NOW - INTERVAL 44 DAY, 15),
 (4,'PENDING',  NULL, NULL,                10),   -- the volunteer the admin approves in the demo
 (5,'APPROVED', 1, @NOW - INTERVAL 39 DAY, 20),
 (6,'APPROVED', 1, @NOW - INTERVAL 37 DAY, 25);

-- ------------------------------------------------------------ skills -----
INSERT INTO skills (id, code, name) VALUES
 (1,'FIRST_AID','First Aid'),
 (2,'MEDICAL','Medical Professional'),
 (3,'BOAT_OPERATOR','Boat Operator'),
 (4,'DRIVER','Heavy Vehicle Driver'),
 (5,'TRANSLATOR','Translator'),
 (6,'COOKING','Cooking'),
 (7,'CHILDCARE','Childcare'),
 (8,'SWIMMER','Swimmer / Water Rescue');

INSERT INTO volunteer_skills (user_id, skill_id) VALUES
 (2,1),(2,3),
 (4,1),(4,5),
 (5,2),(5,1),
 (6,4),(6,3);

-- ------------------------------------------------- request_categories ----
INSERT INTO request_categories (id, code, name, icon_key, color_key, default_priority, sort_order) VALUES
 (1,'MEDICAL','Medical Assistance','faBriefcaseMedical','red',    1, 1),
 (2,'RESCUE','Rescue / Evacuation','faLifeRing',        'orange', 1, 2),
 (3,'FOOD_WATER','Food & Water',   'faBowlFood',        'blue',   3, 3),
 (4,'SHELTER','Shelter / Housing', 'faHouse',           'green',  3, 4),
 (5,'OTHER','Other',               'faEllipsis',        'gray',   4, 5);

-- ---------------------------------------------------- category_skills ----
-- Which skills help with which kind of request. This is what the volunteer
-- queue, the admin's assign dialog and the "matches your skills" alert join on.
INSERT INTO category_skills (category_id, skill_id) VALUES
 (1,2),(1,1),          -- Medical:       medical professional, first aid
 (2,3),(2,8),(2,1),    -- Rescue:        boat operator, swimmer, first aid
 (3,4),(3,6),          -- Food & water:  driver, cooking
 (4,4),(4,7),          -- Shelter:       driver, childcare
 (5,5);                -- Other:         translator

-- --------------------------------------------------------- disasters -----
-- Status is DERIVED from these dates, never stored.
INSERT INTO disasters (id, title, type, severity, district, latitude, longitude, radius_km, helpline_number, description, start_date, end_date) VALUES
 (1,'Kerala Floods 2026','Flood','SEVERE','Ernakulam',10.1081000,76.3517000,40,'1077',
    'Severe flooding across low-lying areas of Ernakulam district following sustained monsoon rainfall.',
    @NOW - INTERVAL 36 DAY, NULL),                                            -- ACTIVE
 (2,'Pre-Monsoon Preparedness','Preparedness','MODERATE','Kozhikode',11.2588000,75.7804000,30,'1077',
    'Planned preparedness exercise ahead of the monsoon season.',
    @NOW + INTERVAL 11 DAY, @NOW + INTERVAL 15 DAY),                          -- UPCOMING
 (3,'Cyclone Remal Response','Cyclone','SEVERE','Kannur',11.8745000,75.3704000,35,'1077',
    'Coastal evacuation and relief operations following Cyclone Remal.',
    @NOW - INTERVAL 120 DAY, @NOW - INTERVAL 105 DAY),                        -- PAST
 (4,'Wayanad Landslide Relief','Landslide','HIGH','Wayanad',11.6854000,76.1320000,20,'1077',
    'Search, rescue and relief following landslides in hill settlements.',
    @NOW - INTERVAL 75 DAY, @NOW - INTERVAL 60 DAY);                          -- PAST

-- ------------------------------------------------------ relief_camps -----
INSERT INTO relief_camps (id, disaster_id, name, address, district, latitude, longitude, capacity, current_occupancy, status, contact_phone) VALUES
 (1,1,'Govt. HSS Aluva',         'Bank Junction, Aluva',        'Ernakulam',10.1299000,76.3514000,300,180,'OPEN','+91 484 260 1001'),
 (2,1,'St. Xavier''s School',     'Market Road, Kalamassery',    'Ernakulam',10.0540000,76.3254000,250,250,'FULL','+91 484 260 1002'),
 (3,1,'Community Hall Edathala', 'Edathala South',              'Ernakulam',10.0700000,76.3400000,150, 62,'OPEN','+91 484 260 1003'),
 (4,1,'Govt. UP School Angamaly','Church Road, Angamaly',       'Ernakulam',10.1960000,76.3860000,200, 95,'OPEN','+91 484 260 1004'),
 (5,1,'Town Hall Perumbavoor',   'MC Road, Perumbavoor',        'Ernakulam',10.1074000,76.4750000,180,  0,'CLOSED','+91 484 260 1005'),
 (6,3,'Coastal Relief Centre',   'Payyambalam, Kannur',         'Kannur',   11.8745000,75.3704000,220,  0,'CLOSED','+91 497 270 2001');

-- ---------------------------------------------------------- requests -----
--  Distribution:  SUBMITTED 6 · ASSIGNED 2 · IN_PROGRESS 2 · COMPLETED 8 · CANCELLED 2  = 20
INSERT INTO requests (id, reference, user_id, disaster_id, category_id, urgency, status, description, location_text, district, latitude, longitude, people_count, contact_phone, source, submitted_at, completed_at, cancelled_at) VALUES
 -- SUBMITTED (the volunteer pool)
 ( 1,'REQ-2026-000041', 7,1,1,'CRITICAL','SUBMITTED','Elderly man with chest pain, no transport available. Water waist-deep on the approach road.','Kunnathunad, near the temple','Ernakulam',10.0330000,76.4600000,2,'+91 98470 22456','WEB', @NOW - INTERVAL 5 HOUR, NULL, NULL),
 ( 2,'REQ-2026-000042', 8,1,2,'CRITICAL','SUBMITTED','Six people including two children stranded on the first floor. Water still rising.','Chengamanad, near the canal','Ernakulam',10.1800000,76.3700000,6,'+91 98470 33567','SOS', @NOW - INTERVAL 4 HOUR, NULL, NULL),
 ( 3,'REQ-2026-000043', 9,1,3,'MEDIUM','SUBMITTED','No drinking water or dry rations since yesterday. Five adults.','Edathala, near the junction','Ernakulam',10.0700000,76.3400000,5,'+91 98470 44678','WEB', @NOW - INTERVAL 3 HOUR, NULL, NULL),
 ( 4,'REQ-2026-000044', 3,1,4,'HIGH','SUBMITTED','Ground floor flooded, need shelter for tonight for three people.','Desom, Aluva','Ernakulam',10.1120000,76.3550000,3,'+91 98470 11234','WEB', @NOW - INTERVAL 2 HOUR, NULL, NULL),
 ( 5,'REQ-2026-000045',10,1,1,'HIGH','SUBMITTED','Diabetic patient out of insulin for two days.','Mala, Thrissur border','Thrissur',10.2300000,76.2900000,1,'+91 98470 66789','WEB', @NOW - INTERVAL 90 MINUTE, NULL, NULL),
 ( 6,'REQ-2026-000046', 7,1,5,'LOW','SUBMITTED','Need help moving documents and medicines to the first floor.','Kunnathunad','Ernakulam',10.0330000,76.4600000,2,'+91 98470 22456','WEB', @NOW - INTERVAL 45 MINUTE, NULL, NULL),
 -- ASSIGNED
 ( 7,'REQ-2026-000035', 3,1,3,'MEDIUM','ASSIGNED','Family of four needs dry rations and baby food.','Desom, Aluva','Ernakulam',10.1120000,76.3550000,4,'+91 98470 11234','WEB', @NOW - INTERVAL 1 DAY, NULL, NULL),
 ( 8,'REQ-2026-000036', 8,1,4,'HIGH','ASSIGNED','House unsafe after wall collapse, need relocation to a camp.','Chengamanad','Ernakulam',10.1800000,76.3700000,3,'+91 98470 33567','WEB', @NOW - INTERVAL 1 DAY, NULL, NULL),
 -- IN_PROGRESS
 ( 9,'REQ-2026-000030', 9,1,2,'HIGH','IN_PROGRESS','Two elderly people need evacuation before nightfall.','Edathala South','Ernakulam',10.0700000,76.3400000,2,'+91 98470 44678','WEB', @NOW - INTERVAL 2 DAY, NULL, NULL),
 (10,'REQ-2026-000031', 3,1,1,'MEDIUM','IN_PROGRESS','Child with high fever, needs to reach a clinic.','Desom, Aluva','Ernakulam',10.1120000,76.3550000,1,'+91 98470 11234','WEB', @NOW - INTERVAL 2 DAY, NULL, NULL),
 -- COMPLETED
 (11,'REQ-2026-000020', 3,1,3,'HIGH','COMPLETED','Drinking water and rations for four.','Desom, Aluva','Ernakulam',10.1120000,76.3550000,4,'+91 98470 11234','WEB', @NOW - INTERVAL 6 DAY, @NOW - INTERVAL 6 DAY + INTERVAL 3 HOUR, NULL),
 (12,'REQ-2026-000021', 7,1,1,'CRITICAL','COMPLETED','Insulin required urgently.','Kunnathunad','Ernakulam',10.0330000,76.4600000,1,'+91 98470 22456','WEB', @NOW - INTERVAL 6 DAY, @NOW - INTERVAL 6 DAY + INTERVAL 2 HOUR, NULL),
 (13,'REQ-2026-000022', 8,1,2,'CRITICAL','COMPLETED','Evacuation of five from a flooded lane.','Chengamanad','Ernakulam',10.1800000,76.3700000,5,'+91 98470 33567','SOS', @NOW - INTERVAL 5 DAY, @NOW - INTERVAL 5 DAY + INTERVAL 4 HOUR, NULL),
 (14,'REQ-2026-000023', 9,1,4,'MEDIUM','COMPLETED','Shelter for two nights.','Edathala','Ernakulam',10.0700000,76.3400000,2,'+91 98470 44678','WEB', @NOW - INTERVAL 5 DAY, @NOW - INTERVAL 5 DAY + INTERVAL 5 HOUR, NULL),
 (15,'REQ-2026-000024',10,1,3,'LOW','COMPLETED','Rations for an elderly couple.','Mala','Thrissur',10.2300000,76.2900000,2,'+91 98470 66789','WEB', @NOW - INTERVAL 4 DAY, @NOW - INTERVAL 4 DAY + INTERVAL 6 HOUR, NULL),
 (16,'REQ-2026-000025', 3,1,5,'LOW','COMPLETED','Help clearing debris from the doorway.','Desom, Aluva','Ernakulam',10.1120000,76.3550000,2,'+91 98470 11234','WEB', @NOW - INTERVAL 3 DAY, @NOW - INTERVAL 3 DAY + INTERVAL 2 HOUR, NULL),
 (17,'REQ-2026-000026', 7,1,3,'MEDIUM','COMPLETED','Dry rations and candles.','Kunnathunad','Ernakulam',10.0330000,76.4600000,3,'+91 98470 22456','WEB', @NOW - INTERVAL 2 DAY, @NOW - INTERVAL 2 DAY + INTERVAL 3 HOUR, NULL),
 (18,'REQ-2026-000027', 8,1,1,'HIGH','COMPLETED','Blood pressure medication needed.','Chengamanad','Ernakulam',10.1800000,76.3700000,1,'+91 98470 33567','WEB', @NOW - INTERVAL 1 DAY, @NOW - INTERVAL 1 DAY + INTERVAL 2 HOUR, NULL),
 -- CANCELLED
 (19,'REQ-2026-000015', 3,1,1,'HIGH','CANCELLED','Duplicate of an earlier request.','Desom, Aluva','Ernakulam',10.1120000,76.3550000,1,'+91 98470 11234','WEB', @NOW - INTERVAL 8 DAY, NULL, @NOW - INTERVAL 8 DAY + INTERVAL 40 MINUTE),
 (20,'REQ-2026-000016', 9,1,4,'LOW','CANCELLED','Found shelter with relatives.','Edathala','Ernakulam',10.0700000,76.3400000,3,'+91 98470 44678','WEB', @NOW - INTERVAL 7 DAY, NULL, @NOW - INTERVAL 7 DAY + INTERVAL 90 MINUTE);

-- Location provenance. Most victims shared a GPS fix from their phone, with the
-- accuracy the device reported. Two did not (6 and 17), so their point is the
-- Ernakulam district centre and the map draws them as approximate.
UPDATE requests
   SET location_source = 'GPS',
       gps_accuracy_m  = ELT(1 + (id % 5), 8, 12, 18, 25, 40)
 WHERE id BETWEEN 1 AND 20;
UPDATE requests
   SET location_source = 'DISTRICT', gps_accuracy_m = NULL,
       latitude = 10.1081000, longitude = 76.3517000
 WHERE id IN (6, 17);
-- Two were marked on the map by the requester rather than by a device fix.
UPDATE requests SET location_source = 'PIN', gps_accuracy_m = NULL WHERE id IN (3, 14);

-- Saved locations. Volunteers' bases are what their queue, radius and alerts
-- measure from; Priya's home is what her SOS falls back to. The other victims
-- have none, so their district centre stands in.
UPDATE users SET home_latitude = 10.1076000, home_longitude = 76.3516000, home_label = 'Aluva town'  WHERE id = 2;
UPDATE users SET home_latitude = 10.1120000, home_longitude = 76.3550000, home_label = 'Desom, Aluva' WHERE id = 3;
UPDATE users SET home_latitude = 10.0159000, home_longitude = 76.3419000, home_label = 'Kakkanad'     WHERE id = 4;
UPDATE users SET home_latitude = 10.0528000, home_longitude = 76.3222000, home_label = 'Kalamassery'  WHERE id = 5;
UPDATE users SET home_latitude = 10.3070000, home_longitude = 76.3340000, home_label = 'Chalakudy'    WHERE id = 6;

-- -------------------------------------------------------- assignments ----
--  Volunteer 2 (Arun)  : completed 11,12,13  + active 7  (ASSIGNED),  9 (IN_PROGRESS)
--  Volunteer 5 (Sneha) : completed 14,15,16  + active 8  (ASSIGNED)
--  Volunteer 6 (Rahul) : completed 17,18     + active 10 (IN_PROGRESS)
INSERT INTO assignments (request_id, volunteer_id, assigned_by, status, progress_pct, hours_logged, completion_notes, claimed_at, started_at, completed_at) VALUES
 (11,2,NULL,'COMPLETED',100,2.50,'Delivered 20 litres of water and a ration kit.', @NOW - INTERVAL 6 DAY + INTERVAL 20 MINUTE, @NOW - INTERVAL 6 DAY + INTERVAL 40 MINUTE, @NOW - INTERVAL 6 DAY + INTERVAL 3 HOUR),
 (12,2,NULL,'COMPLETED',100,1.50,'Insulin collected from the district hospital and delivered.', @NOW - INTERVAL 6 DAY + INTERVAL 15 MINUTE, @NOW - INTERVAL 6 DAY + INTERVAL 30 MINUTE, @NOW - INTERVAL 6 DAY + INTERVAL 2 HOUR),
 (13,2,NULL,'COMPLETED',100,3.50,'Five people moved to Govt. HSS Aluva by boat.', @NOW - INTERVAL 5 DAY + INTERVAL 25 MINUTE, @NOW - INTERVAL 5 DAY + INTERVAL 45 MINUTE, @NOW - INTERVAL 5 DAY + INTERVAL 4 HOUR),
 (14,5,NULL,'COMPLETED',100,4.00,'Placed at Community Hall Edathala.', @NOW - INTERVAL 5 DAY + INTERVAL 30 MINUTE, @NOW - INTERVAL 5 DAY + INTERVAL 1 HOUR, @NOW - INTERVAL 5 DAY + INTERVAL 5 HOUR),
 (15,5,NULL,'COMPLETED',100,2.00,'Ration kit delivered.', @NOW - INTERVAL 4 DAY + INTERVAL 1 HOUR, @NOW - INTERVAL 4 DAY + INTERVAL 2 HOUR, @NOW - INTERVAL 4 DAY + INTERVAL 6 HOUR),
 (16,5,NULL,'COMPLETED',100,1.50,'Doorway cleared, access restored.', @NOW - INTERVAL 3 DAY + INTERVAL 20 MINUTE, @NOW - INTERVAL 3 DAY + INTERVAL 30 MINUTE, @NOW - INTERVAL 3 DAY + INTERVAL 2 HOUR),
 (17,6,NULL,'COMPLETED',100,2.00,'Rations and candles delivered.', @NOW - INTERVAL 2 DAY + INTERVAL 30 MINUTE, @NOW - INTERVAL 2 DAY + INTERVAL 1 HOUR, @NOW - INTERVAL 2 DAY + INTERVAL 3 HOUR),
 (18,6,NULL,'COMPLETED',100,1.00,'Medication delivered from the pharmacy at Aluva.', @NOW - INTERVAL 1 DAY + INTERVAL 20 MINUTE, @NOW - INTERVAL 1 DAY + INTERVAL 40 MINUTE, @NOW - INTERVAL 1 DAY + INTERVAL 2 HOUR),
 -- active
 ( 7,2,NULL,'ASSIGNED',     0,NULL,NULL, @NOW - INTERVAL 20 HOUR, NULL, NULL),
 ( 8,5,1,   'ASSIGNED',     0,NULL,NULL, @NOW - INTERVAL 19 HOUR, NULL, NULL),
 ( 9,2,NULL,'IN_PROGRESS', 50,NULL,NULL, @NOW - INTERVAL 40 HOUR, @NOW - INTERVAL 36 HOUR, NULL),
 (10,6,NULL,'IN_PROGRESS', 30,NULL,NULL, @NOW - INTERVAL 40 HOUR, @NOW - INTERVAL 35 HOUR, NULL);

-- ------------------------------------------- request_status_events -------
-- One row per transition. SUBMITTED for every request, then its later moves.
INSERT INTO request_status_events (request_id, from_status, to_status, actor_id, actor_role, occurred_at)
SELECT id, NULL, 'SUBMITTED', user_id, 'VICTIM', submitted_at FROM requests;

INSERT INTO request_status_events (request_id, from_status, to_status, actor_id, actor_role, occurred_at) VALUES
 -- completed chains
 (11,'SUBMITTED','ASSIGNED',2,'VOLUNTEER',@NOW - INTERVAL 6 DAY + INTERVAL 20 MINUTE),
 (11,'ASSIGNED','IN_PROGRESS',2,'VOLUNTEER',@NOW - INTERVAL 6 DAY + INTERVAL 40 MINUTE),
 (11,'IN_PROGRESS','COMPLETED',2,'VOLUNTEER',@NOW - INTERVAL 6 DAY + INTERVAL 3 HOUR),
 (12,'SUBMITTED','ASSIGNED',2,'VOLUNTEER',@NOW - INTERVAL 6 DAY + INTERVAL 15 MINUTE),
 (12,'ASSIGNED','IN_PROGRESS',2,'VOLUNTEER',@NOW - INTERVAL 6 DAY + INTERVAL 30 MINUTE),
 (12,'IN_PROGRESS','COMPLETED',2,'VOLUNTEER',@NOW - INTERVAL 6 DAY + INTERVAL 2 HOUR),
 (13,'SUBMITTED','ASSIGNED',2,'VOLUNTEER',@NOW - INTERVAL 5 DAY + INTERVAL 25 MINUTE),
 (13,'ASSIGNED','IN_PROGRESS',2,'VOLUNTEER',@NOW - INTERVAL 5 DAY + INTERVAL 45 MINUTE),
 (13,'IN_PROGRESS','COMPLETED',2,'VOLUNTEER',@NOW - INTERVAL 5 DAY + INTERVAL 4 HOUR),
 (14,'SUBMITTED','ASSIGNED',5,'VOLUNTEER',@NOW - INTERVAL 5 DAY + INTERVAL 30 MINUTE),
 (14,'ASSIGNED','IN_PROGRESS',5,'VOLUNTEER',@NOW - INTERVAL 5 DAY + INTERVAL 1 HOUR),
 (14,'IN_PROGRESS','COMPLETED',5,'VOLUNTEER',@NOW - INTERVAL 5 DAY + INTERVAL 5 HOUR),
 (15,'SUBMITTED','ASSIGNED',5,'VOLUNTEER',@NOW - INTERVAL 4 DAY + INTERVAL 1 HOUR),
 (15,'ASSIGNED','IN_PROGRESS',5,'VOLUNTEER',@NOW - INTERVAL 4 DAY + INTERVAL 2 HOUR),
 (15,'IN_PROGRESS','COMPLETED',5,'VOLUNTEER',@NOW - INTERVAL 4 DAY + INTERVAL 6 HOUR),
 (16,'SUBMITTED','ASSIGNED',5,'VOLUNTEER',@NOW - INTERVAL 3 DAY + INTERVAL 20 MINUTE),
 (16,'ASSIGNED','IN_PROGRESS',5,'VOLUNTEER',@NOW - INTERVAL 3 DAY + INTERVAL 30 MINUTE),
 (16,'IN_PROGRESS','COMPLETED',5,'VOLUNTEER',@NOW - INTERVAL 3 DAY + INTERVAL 2 HOUR),
 (17,'SUBMITTED','ASSIGNED',6,'VOLUNTEER',@NOW - INTERVAL 2 DAY + INTERVAL 30 MINUTE),
 (17,'ASSIGNED','IN_PROGRESS',6,'VOLUNTEER',@NOW - INTERVAL 2 DAY + INTERVAL 1 HOUR),
 (17,'IN_PROGRESS','COMPLETED',6,'VOLUNTEER',@NOW - INTERVAL 2 DAY + INTERVAL 3 HOUR),
 (18,'SUBMITTED','ASSIGNED',6,'VOLUNTEER',@NOW - INTERVAL 1 DAY + INTERVAL 20 MINUTE),
 (18,'ASSIGNED','IN_PROGRESS',6,'VOLUNTEER',@NOW - INTERVAL 1 DAY + INTERVAL 40 MINUTE),
 (18,'IN_PROGRESS','COMPLETED',6,'VOLUNTEER',@NOW - INTERVAL 1 DAY + INTERVAL 2 HOUR),
 -- active chains
 ( 7,'SUBMITTED','ASSIGNED',2,'VOLUNTEER',@NOW - INTERVAL 20 HOUR),
 ( 8,'SUBMITTED','ASSIGNED',1,'ADMIN',    @NOW - INTERVAL 19 HOUR),
 ( 9,'SUBMITTED','ASSIGNED',2,'VOLUNTEER',@NOW - INTERVAL 40 HOUR),
 ( 9,'ASSIGNED','IN_PROGRESS',2,'VOLUNTEER',@NOW - INTERVAL 36 HOUR),
 (10,'SUBMITTED','ASSIGNED',6,'VOLUNTEER',@NOW - INTERVAL 40 HOUR),
 (10,'ASSIGNED','IN_PROGRESS',6,'VOLUNTEER',@NOW - INTERVAL 35 HOUR),
 -- cancellations
 (19,'SUBMITTED','CANCELLED',3,'VICTIM',@NOW - INTERVAL 8 DAY + INTERVAL 40 MINUTE),
 (20,'SUBMITTED','CANCELLED',9,'VICTIM',@NOW - INTERVAL 7 DAY + INTERVAL 90 MINUTE);

-- ----------------------------------------------------------- feedback ----
-- 6 of the 8 completed requests are rated (2 left unrated so the demo can
-- submit one live and then hit the 409 on a second attempt).
INSERT INTO feedback (request_id, user_id, volunteer_id, rating, comments, submitted_at) VALUES
 (11,3,2,5,'Arrived quickly and was very kind. Thank you.',            @NOW - INTERVAL 6 DAY + INTERVAL 5 HOUR),
 (12,7,2,5,'Saved my father. No words.',                                @NOW - INTERVAL 6 DAY + INTERVAL 4 HOUR),
 (13,8,2,4,'Good help, slightly delayed because of the water levels.',  @NOW - INTERVAL 5 DAY + INTERVAL 6 HOUR),
 (14,9,5,5,'Very helpful and patient with my parents.',                 @NOW - INTERVAL 5 DAY + INTERVAL 7 HOUR),
 (15,10,5,4,'Rations arrived as promised.',                             @NOW - INTERVAL 4 DAY + INTERVAL 8 HOUR),
 (17,7,6,5,'Prompt and polite.',                                        @NOW - INTERVAL 2 DAY + INTERVAL 5 HOUR);

-- ------------------------------------------------------ notifications ----
INSERT INTO notifications (recipient_id, type, title, body, target_url, read_at, created_at) VALUES
 (3,'REQUEST_ASSIGNED','Volunteer assigned','Arun Kumar has accepted REQ-2026-000035.','/victim/my-requests', @NOW - INTERVAL 19 HOUR, @NOW - INTERVAL 20 HOUR),
 (3,'REQUEST_COMPLETED','Request completed','REQ-2026-000025 was completed. You can now leave feedback.','/victim/my-requests', NULL, @NOW - INTERVAL 3 DAY + INTERVAL 2 HOUR),
 (8,'REQUEST_ASSIGNED','Volunteer assigned','Sneha Raj has accepted REQ-2026-000036.','/victim/my-requests', NULL, @NOW - INTERVAL 19 HOUR),
 (9,'REQUEST_COMPLETED','Request completed','REQ-2026-000023 was completed.','/victim/my-requests', @NOW - INTERVAL 4 DAY, @NOW - INTERVAL 5 DAY + INTERVAL 5 HOUR),
 (2,'VOLUNTEER_APPROVED','Application approved','Your volunteer application has been approved. You can now accept requests.','/volunteer/dashboard', @NOW - INTERVAL 43 DAY, @NOW - INTERVAL 44 DAY),
 (7,'REQUEST_COMPLETED','Request completed','REQ-2026-000026 was completed. You can now leave feedback.','/victim/my-requests', NULL, @NOW - INTERVAL 2 DAY + INTERVAL 3 HOUR);

-- ------------------------------------------------------- audit_logs -----
INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, pii_revealed, detail, occurred_at) VALUES
 (1,'volunteer.approve','user',      2,FALSE,'Approved volunteer Arun Kumar',        @NOW - INTERVAL 44 DAY),
 (1,'volunteer.approve','user',      5,FALSE,'Approved volunteer Sneha Raj',         @NOW - INTERVAL 39 DAY),
 (1,'volunteer.approve','user',      6,FALSE,'Approved volunteer Rahul Varghese',    @NOW - INTERVAL 37 DAY),
 (2,'request.claim',    'request',  11,TRUE, 'Contact details released on claim',    @NOW - INTERVAL 6 DAY + INTERVAL 20 MINUTE),
 (2,'request.claim',    'request',   7,TRUE, 'Contact details released on claim',    @NOW - INTERVAL 20 HOUR),
 (1,'request.assign',   'request',   8,TRUE, 'Admin assigned Sneha Raj',             @NOW - INTERVAL 19 HOUR),
 (1,'disaster.create',  'disaster',  1,FALSE,'Created Kerala Floods 2026',           @NOW - INTERVAL 36 DAY),
 (1,'donation.receive', 'donation',  2,FALSE,'DON-2026-000002 received at Govt. HSS Aluva', @NOW - INTERVAL 2 DAY),
 (1,'donation.walk_in', 'donation',  6,FALSE,'DON-2026-000006 recorded at Govt. HSS Aluva', @NOW - INTERVAL 1 DAY),
 (1,'inventory.transfer','camp',     1,FALSE,'60 ORS sachets to Community Hall Edathala', @NOW - INTERVAL 2 DAY),
 (11,'donation.pledge', 'donation',  5,FALSE,'DON-2026-000005',                     @NOW - INTERVAL 1 DAY),
 (12,'donation.pledge', 'donation',  7,FALSE,'DON-2026-000007',                     @NOW - INTERVAL 3 HOUR);

-- ======================================================================
--  RELIEF LOGISTICS — items, camp stock, donations and the stock ledger.
-- ======================================================================

-- ---------------------------------------------------------------- items ---
INSERT INTO items (id, name, unit, category) VALUES
 ( 1,'Rice',             'kg',      'FOOD'),
 ( 2,'Drinking water',   'litres',  'WATER'),
 ( 3,'Dry ration kit',   'kits',    'FOOD'),
 ( 4,'Baby food',        'packets', 'FOOD'),
 ( 5,'Insulin',          'vials',   'MEDICINE'),
 ( 6,'Paracetamol',      'strips',  'MEDICINE'),
 ( 7,'ORS sachets',      'sachets', 'MEDICINE'),
 ( 8,'Blankets',         'pieces',  'SHELTER'),
 ( 9,'Tarpaulin sheets', 'pieces',  'SHELTER'),
 (10,'Sanitary pads',    'packets', 'HYGIENE'),
 (11,'Soap',             'bars',    'HYGIENE'),
 (12,'Clothing sets',    'sets',    'CLOTHING');

-- ------------------------------------------------------- camp_inventory ---
-- The stock lines each camp keeps, with the level below which it is short.
-- Quantities start at 0 and are filled in at the end FROM the ledger.
INSERT INTO camp_inventory (camp_id, item_id, min_quantity) VALUES
 -- Govt. HSS Aluva
 (1, 1,150),(1, 2,400),(1, 3, 40),(1, 4, 20),(1, 5, 10),
 (1, 6, 50),(1, 7,100),(1, 8,100),(1,10, 60),(1,11,100),
 -- St. Xavier's School
 (2, 1,120),(2, 2,400),(2, 4, 30),(2, 6, 40),(2, 8,120),(2,12, 50),
 -- Community Hall Edathala
 (3, 1, 60),(3, 2,200),(3, 3, 20),(3, 7, 50),(3, 8, 50),
 -- Govt. UP School Angamaly
 (4, 1, 80),(4, 2,250),(4, 5,  5),(4, 9, 30),(4,11, 60);

-- ------------------------------------------------------------ donations ---
--  1 money, received        2 rice, received at Aluva     3 tarpaulins, received at Angamaly
--  4 clothing, received     5 money, pledged              6 walk-in blankets at Aluva
--  7 insulin, pledged against Aluva's shortage            8 water, cancelled
INSERT INTO donations (id, reference, donor_id, donor_name, disaster_id, camp_id, type, amount, item_id, quantity, status, note, pledged_at, received_at, received_by, cancelled_at) VALUES
 (1,'DON-2026-000001',11,NULL,1,1,'MONEY',   25000.00,NULL,NULL,'RECEIVED','Towards the Aluva camp.',                     @NOW - INTERVAL 12 DAY, @NOW - INTERVAL 11 DAY, 1, NULL),
 (2,'DON-2026-000002',11,NULL,1,1,'MATERIAL',NULL,     1, 100,'RECEIVED','Rice from our parish collection.',             @NOW - INTERVAL 4 DAY,  @NOW - INTERVAL 2 DAY,  1, NULL),
 (3,'DON-2026-000003',11,NULL,1,4,'MATERIAL',NULL,     9,  50,'RECEIVED',NULL,                                          @NOW - INTERVAL 6 DAY,  @NOW - INTERVAL 5 DAY,  1, NULL),
 (4,'DON-2026-000004',12,NULL,1,2,'MATERIAL',NULL,    12, 100,'RECEIVED','Clothing sets for children and adults.',       @NOW - INTERVAL 8 DAY,  @NOW - INTERVAL 7 DAY,  1, NULL),
 (5,'DON-2026-000005',12,NULL,1,NULL,'MONEY',10000.00,NULL,NULL,'PLEDGED','Will transfer on Monday.',                   @NOW - INTERVAL 1 DAY,  NULL, NULL, NULL),
 (6,'DON-2026-000006',NULL,'St. Mary''s Church, Aluva',1,1,'MATERIAL',NULL,8,40,'RECEIVED','Walk-in at the camp gate.',  @NOW - INTERVAL 1 DAY,  @NOW - INTERVAL 1 DAY,  1, NULL),
 (7,'DON-2026-000007',12,NULL,1,1,'MATERIAL',NULL,     5,  20,'PLEDGED','From our pharmacy, for the insulin shortage.',  @NOW - INTERVAL 3 HOUR, NULL, NULL, NULL),
 (8,'DON-2026-000008',11,NULL,1,NULL,'MATERIAL',NULL,  2, 500,'CANCELLED','Could not arrange transport.',               @NOW - INTERVAL 9 DAY,  NULL, NULL, @NOW - INTERVAL 8 DAY);

-- ------------------------------------------------------ stock_movements ---
-- The ledger. balance_after is filled in below from the running sum, and each
-- camp's quantity from the total, so neither can disagree with these rows.
INSERT INTO stock_movements (camp_id, item_id, kind, change_qty, balance_after, donation_id, other_camp_id, note, actor_id, occurred_at) VALUES
 -- Govt. HSS Aluva
 (1, 1,'RECEIVED',     500,0,NULL,NULL,'District supply office',    1,@NOW - INTERVAL 10 DAY),
 (1, 1,'DISTRIBUTED', -180,0,NULL,NULL,'Morning and evening meals', 1,@NOW - INTERVAL 6 DAY),
 (1, 1,'DISTRIBUTED', -120,0,NULL,NULL,'Meals',                     1,@NOW - INTERVAL 3 DAY),
 (1, 1,'RECEIVED',     100,0,2,   NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 (1, 2,'RECEIVED',    1000,0,NULL,NULL,'Water authority tanker',    1,@NOW - INTERVAL 10 DAY),
 (1, 2,'DISTRIBUTED', -450,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 5 DAY),
 (1, 2,'DISTRIBUTED', -380,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 1 DAY),
 (1, 3,'RECEIVED',     120,0,NULL,NULL,'District supply office',    1,@NOW - INTERVAL 9 DAY),
 (1, 3,'DISTRIBUTED',  -70,0,NULL,NULL,'Families leaving for home', 1,@NOW - INTERVAL 4 DAY),
 (1, 4,'RECEIVED',      60,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 8 DAY),
 (1, 4,'DISTRIBUTED',  -45,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 (1, 5,'RECEIVED',      30,0,NULL,NULL,'District hospital',         1,@NOW - INTERVAL 8 DAY),
 (1, 5,'DISTRIBUTED',  -26,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 1 DAY),
 (1, 6,'RECEIVED',     200,0,NULL,NULL,'District hospital',         1,@NOW - INTERVAL 8 DAY),
 (1, 6,'DISTRIBUTED',  -60,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 3 DAY),
 (1, 7,'RECEIVED',     300,0,NULL,NULL,'District hospital',         1,@NOW - INTERVAL 8 DAY),
 (1, 7,'DISTRIBUTED',  -90,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 4 DAY),
 (1, 7,'TRANSFER_OUT', -60,0,NULL,3,   'Edathala had none',         1,@NOW - INTERVAL 2 DAY),
 (1, 8,'RECEIVED',     250,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 9 DAY),
 (1, 8,'DISTRIBUTED', -180,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 5 DAY),
 (1, 8,'RECEIVED',      40,0,6,   NULL,NULL,                        1,@NOW - INTERVAL 1 DAY),
 (1,10,'RECEIVED',     150,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 7 DAY),
 (1,10,'DISTRIBUTED',  -70,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 3 DAY),
 (1,11,'RECEIVED',     200,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 7 DAY),
 (1,11,'DISTRIBUTED', -110,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 -- St. Xavier's School
 (2, 1,'RECEIVED',     400,0,NULL,NULL,'District supply office',    1,@NOW - INTERVAL 10 DAY),
 (2, 1,'DISTRIBUTED', -310,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 3 DAY),
 (2, 2,'RECEIVED',     900,0,NULL,NULL,'Water authority tanker',    1,@NOW - INTERVAL 9 DAY),
 (2, 2,'DISTRIBUTED', -520,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 (2, 4,'RECEIVED',      50,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 8 DAY),
 (2, 4,'DISTRIBUTED',  -50,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 1 DAY),
 (2, 6,'RECEIVED',     120,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 8 DAY),
 (2, 6,'DISTRIBUTED',  -40,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 4 DAY),
 (2, 8,'RECEIVED',     260,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 9 DAY),
 (2, 8,'DISTRIBUTED', -250,0,NULL,NULL,'Camp reached capacity',     1,@NOW - INTERVAL 4 DAY),
 (2,12,'RECEIVED',     100,0,4,   NULL,NULL,                        1,@NOW - INTERVAL 7 DAY),
 (2,12,'DISTRIBUTED',  -30,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 5 DAY),
 -- Community Hall Edathala
 (3, 1,'RECEIVED',     200,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 9 DAY),
 (3, 1,'DISTRIBUTED',  -90,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 3 DAY),
 (3, 2,'RECEIVED',     500,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 9 DAY),
 (3, 2,'DISTRIBUTED', -220,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 (3, 3,'RECEIVED',      50,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 8 DAY),
 (3, 3,'DISTRIBUTED',  -40,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 (3, 7,'TRANSFER_IN',   60,0,NULL,1,   NULL,                        1,@NOW - INTERVAL 2 DAY),
 (3, 8,'RECEIVED',      80,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 8 DAY),
 (3, 8,'DISTRIBUTED',  -20,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 3 DAY),
 -- Govt. UP School Angamaly
 (4, 1,'RECEIVED',     250,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 9 DAY),
 (4, 1,'DISTRIBUTED', -100,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 3 DAY),
 (4, 2,'RECEIVED',     600,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 9 DAY),
 (4, 2,'DISTRIBUTED', -280,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 (4, 5,'RECEIVED',      12,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 7 DAY),
 (4, 5,'DISTRIBUTED',   -4,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY),
 (4, 9,'RECEIVED',      50,0,3,   NULL,NULL,                        1,@NOW - INTERVAL 5 DAY),
 (4, 9,'DISTRIBUTED',  -35,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 3 DAY),
 (4,11,'RECEIVED',     120,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 7 DAY),
 (4,11,'DISTRIBUTED',  -40,0,NULL,NULL,NULL,                        1,@NOW - INTERVAL 2 DAY);

-- Running balance per camp and item, in the order things happened.
UPDATE stock_movements sm
JOIN (SELECT id, SUM(change_qty) OVER (PARTITION BY camp_id, item_id ORDER BY occurred_at, id) AS bal
        FROM stock_movements) b ON b.id = sm.id
SET sm.balance_after = b.bal;

-- Each camp's quantity is the sum of its ledger, never a separate guess.
UPDATE camp_inventory ci
JOIN (SELECT camp_id, item_id, SUM(change_qty) AS q FROM stock_movements GROUP BY camp_id, item_id) m
  ON m.camp_id = ci.camp_id AND m.item_id = ci.item_id
SET ci.quantity = m.q;

INSERT INTO notifications (recipient_id, type, title, body, target_url, read_at, created_at) VALUES
 (11,'DONATION_RECEIVED','Donation received','DON-2026-000002 (100 kg Rice) was received at Govt. HSS Aluva. Thank you.','/donor/donations', NULL, @NOW - INTERVAL 2 DAY),
 (11,'DONATION_RECEIVED','Donation received','DON-2026-000003 (50 pieces Tarpaulin sheets) was received at Govt. UP School Angamaly.','/donor/donations', @NOW - INTERVAL 4 DAY, @NOW - INTERVAL 5 DAY),
 (12,'DONATION_RECEIVED','Donation received','DON-2026-000004 (100 sets Clothing sets) was received at St. Xavier''s School.','/donor/donations', @NOW - INTERVAL 6 DAY, @NOW - INTERVAL 7 DAY);

-- ======================================================================
--  Reconcile volunteer aggregates FROM the rows just inserted, so the
--  numbers on screen can never disagree with the data behind them.
-- ======================================================================
UPDATE volunteer_profiles vp
LEFT JOIN (
  SELECT volunteer_id,
         COUNT(*)                   AS n_done,
         COALESCE(SUM(hours_logged),0) AS h
  FROM assignments WHERE status = 'COMPLETED' GROUP BY volunteer_id
) a ON a.volunteer_id = vp.user_id
LEFT JOIN (
  SELECT volunteer_id,
         COUNT(*)    AS n_rate,
         AVG(rating) AS avg_rate
  FROM feedback WHERE volunteer_id IS NOT NULL GROUP BY volunteer_id
) f ON f.volunteer_id = vp.user_id
SET vp.completed_count = COALESCE(a.n_done, 0),
    vp.hours_logged    = COALESCE(a.h, 0),
    vp.rating_count    = COALESCE(f.n_rate, 0),
    vp.rating_avg      = f.avg_rate;
