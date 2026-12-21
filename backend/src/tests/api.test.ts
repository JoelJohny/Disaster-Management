import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../server.js';
import { pool, exec, q, q1 } from '../db/pool.js';
import { toCsv } from '../services/reports.service.js';
import { parse } from '../services/sms.service.js';
import { outbox, e164 } from '../lib/sms.js';

/**
 * Integration tests against a real MySQL container.
 *
 * These are deliberately few and deliberately chosen: they cover the places
 * where a silent regression means one victim reads another victim's medical
 * details, or two volunteers are dispatched to one house while another house
 * gets nobody. Everything else can be caught by looking at the screen.
 *
 *   npm test          (from the repo root, with `npm run db:up` already done)
 */

// The suite must not depend on a network: every geocoder call takes its
// fallback path, which is also what an offline demonstration would see.
process.env.GEOCODER = 'off';

const app = createApp();
const PW = 'Password@123';

/** Log in and return the raw Cookie header for subsequent requests. */
async function login(email: string): Promise<string> {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: PW });
  expect(res.status, `login failed for ${email}: ${JSON.stringify(res.body)}`).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : [raw]).map(c => c.split(';')[0]).join('; ');
}

/** The Cookie header a response set. */
const cookieOf = (res: request.Response) => {
  const raw = res.headers['set-cookie'] as unknown as string[] | string;
  return (Array.isArray(raw) ? raw : [raw]).map(c => c.split(';')[0]).join('; ');
};

/** Register a fresh account with a unique address; returns the response and its session. */
async function registerAs(role: 'VICTIM' | 'VOLUNTEER' | 'DONOR', extra: Record<string, unknown> = {}) {
  const email = `${role.toLowerCase()}.${Date.now()}.${Math.floor(Math.random() * 1e6)}@test.local`;
  const res = await request(app).post('/api/v1/auth/register').send({
    fullName: `Test ${role.toLowerCase()}`, email, phone: '9847000000', district: 'Ernakulam', role,
    password: PW, confirmPassword: PW, acceptTerms: true, ...extra,
  });
  return { res, email, cookie: res.status === 201 ? cookieOf(res) : '' };
}

let victim = '', otherVictim = '', volunteer = '', pending = '', admin = '';

beforeAll(async () => {
  victim      = await login('priya@drms.local');
  otherVictim = await login('fathima@drms.local');
  volunteer   = await login('arun@drms.local');
  admin       = await login('admin@drms.local');
  // Meera may already be approved by an earlier run; force her back to PENDING.
  await exec(`UPDATE volunteer_profiles SET approval_status='PENDING' WHERE user_id=4`);
  pending = await login('meera@drms.local');
});

afterAll(async () => { await pool.end(); });

// ---------------------------------------------------------------- auth ----
describe('authentication', () => {
  it('rejects a wrong password without revealing whether the account exists', async () => {
    const res = await request(app).post('/api/v1/auth/login')
      .send({ email: 'priya@drms.local', password: 'WrongPassword1' });
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Incorrect email or password.');
  });

  it('gives the same message for an account that does not exist', async () => {
    const res = await request(app).post('/api/v1/auth/login')
      .send({ email: 'nobody@drms.local', password: 'WrongPassword1' });
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Incorrect email or password.');
  });

  it('refuses to register a duplicate email', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Duplicate Person', email: 'priya@drms.local', phone: '9847011234',
      district: 'Ernakulam', role: 'VICTIM',
      password: PW, confirmPassword: PW, acceptTerms: true,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.fieldErrors.email).toMatch(/already exists/i);
  });

  it('treats SQL metacharacters in the email as ordinary data', async () => {
    const res = await request(app).post('/api/v1/auth/login')
      .send({ email: "' OR '1'='1", password: 'anything' });
    expect(res.status).toBe(422);          // rejected by validation, never reaches SQL
  });
});

// --------------------------------------------------------------- RBAC ----
describe('sign-out', () => {
  it('revokes the session itself, so a copied cookie stops working', async () => {
    const { cookie } = await registerAs('DONOR');
    expect((await request(app).get('/api/v1/notifications').set('Cookie', cookie)).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/logout').set('Cookie', cookie)).status).toBe(200);
    expect((await request(app).get('/api/v1/notifications').set('Cookie', cookie)).status).toBe(401);
  });
});

describe('access control', () => {
  it('refuses an unauthenticated request', async () => {
    expect((await request(app).get('/api/v1/requests')).status).toBe(401);
  });

  it('denies by default — an endpoint not on the public list needs a session', async () => {
    expect((await request(app).get('/api/v1/dashboard/admin')).status).toBe(401);
  });

  it('refuses a victim reaching an admin endpoint', async () => {
    const res = await request(app).get('/api/v1/users').set('Cookie', victim);
    expect(res.status).toBe(403);
  });

  it('refuses a victim requesting scope=all', async () => {
    const res = await request(app).get('/api/v1/requests?scope=all').set('Cookie', victim);
    expect(res.status).toBe(403);
  });

  it('refuses a victim reading another victim’s request', async () => {
    const own = await request(app).get('/api/v1/requests?scope=mine').set('Cookie', otherVictim);
    const someoneElsesId = own.body.items[0].id;
    const res = await request(app).get(`/api/v1/requests/${someoneElsesId}`).set('Cookie', victim);
    expect(res.status).toBe(404);
  });

  it('scopes a list query so it cannot return another victim’s rows', async () => {
    const res = await request(app).get('/api/v1/requests?scope=mine&pageSize=100').set('Cookie', victim);
    expect(res.status).toBe(200);
    for (const r of res.body.items) expect(r.victim.id).toBe(3);   // Priya
  });

  it('refuses an unapproved volunteer claiming anything', async () => {
    const pool0 = await request(app).get('/api/v1/requests?scope=available').set('Cookie', volunteer);
    const id = pool0.body.items[0].id;
    const res = await request(app).post(`/api/v1/requests/${id}/claim`).set('Cookie', pending);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/awaiting administrator approval/i);
  });
});

// ------------------------------------------------------------ privacy ----
describe('personal data', () => {
  it('withholds victim identity from a volunteer browsing the pool', async () => {
    const res = await request(app).get('/api/v1/requests?scope=available').set('Cookie', volunteer);
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    for (const r of res.body.items) expect(r.victim).toBeNull();
  });

  it('releases victim identity to the volunteer who accepted', async () => {
    const pool0 = await request(app).get('/api/v1/requests?scope=available').set('Cookie', volunteer);
    const id = pool0.body.items[0].id;
    const claim = await request(app).post(`/api/v1/requests/${id}/claim`).set('Cookie', volunteer);
    expect(claim.status).toBe(201);

    const after = await request(app).get(`/api/v1/requests/${id}`).set('Cookie', volunteer);
    expect(after.body.request.victim).not.toBeNull();
    expect(after.body.request.victim.phone).toBeTruthy();

    // ...and the disclosure is recorded.
    const audit = await q1<any>(
      `SELECT id FROM audit_logs WHERE entity_type='request' AND entity_id=? AND pii_revealed=TRUE`,
      [id],
    );
    expect(audit).not.toBeNull();
  });

  it('withholds the typed address and the victim’s name in the timeline until acceptance', async () => {
    const made = await request(app).post('/api/v1/requests').set('Cookie', victim).send({
      categoryCode: 'FOOD_WATER', urgency: 'LOW', district: 'Ernakulam', peopleCount: 1,
      locationText: 'House 14B, behind the blue gate', description: 'Privacy test fixture, safe to ignore.',
    });
    expect(made.status).toBe(201);

    const pool = await request(app).get(`/api/v1/requests?scope=available&q=${made.body.reference}`)
      .set('Cookie', volunteer);
    expect(pool.body.items[0].locationText).toBeNull();
    const detail = await request(app).get(`/api/v1/requests/${made.body.id}`).set('Cookie', volunteer);
    expect(detail.body.request.locationText).toBeNull();
    expect(detail.body.timeline[0].actorName).toBeNull();
    // ...nor can the pool be searched by what it withholds.
    for (const term of ['Priya', 'blue gate']) {
      const s = await request(app).get(`/api/v1/requests?scope=available&q=${encodeURIComponent(term)}`)
        .set('Cookie', volunteer);
      expect(s.body.items.find((r: any) => r.id === made.body.id)).toBeUndefined();
    }
    // The owner still sees all of it.
    const own = await request(app).get(`/api/v1/requests/${made.body.id}`).set('Cookie', victim);
    expect(own.body.request.locationText).toBe('House 14B, behind the blue gate');
    expect(own.body.timeline[0].actorName).toBe('Priya Menon');

    await request(app).post(`/api/v1/requests/${made.body.id}/cancel`).set('Cookie', victim).send({});
  });
});

// ---------------------------------------------------- request references ---
describe('request references', () => {
  it('gives each of 8 simultaneous submissions its own reference, and none a 500', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      request(app).post('/api/v1/requests').set('Cookie', victim).send({
        categoryCode: 'FOOD_WATER', urgency: 'LOW', district: 'Ernakulam', peopleCount: 1,
        locationText: 'Concurrency fixture', description: 'Concurrency test fixture, safe to ignore.',
      })));
    expect(results.map(r => r.status)).toEqual(Array(8).fill(201));
    expect(new Set(results.map(r => r.body.reference)).size).toBe(8);
    for (const r of results) {
      await request(app).post(`/api/v1/requests/${r.body.id}/cancel`).set('Cookie', victim).send({});
    }
  });
});

// ------------------------------------------------- THE CONCURRENCY TEST ---
describe('double-dispatch guarantee', () => {
  it('permits exactly one volunteer to claim a request, under 10 simultaneous attempts', async () => {
    // A fresh unclaimed request, so the test does not depend on seed ordering.
    const ins = await exec(
      `INSERT INTO requests
         (reference, user_id, disaster_id, category_id, urgency, status, description,
          location_text, district, latitude, longitude, people_count, contact_phone)
       VALUES (?, 3, 1, 3, 'HIGH', 'SUBMITTED', 'Race test fixture',
               'Test location', 'Ernakulam', 10.1081, 76.3517, 1, '+91 98470 11234')`,
      // reference is VARCHAR(20); the low 9 digits of the clock keep it unique
      // across runs without overflowing the column.
      [`REQ-TEST-${String(Date.now()).slice(-9)}`],
    );
    const id = ins.insertId;
    await exec(
      `INSERT INTO request_status_events (request_id, to_status, actor_id, actor_role)
       VALUES (?, 'SUBMITTED', 3, 'VICTIM')`, [id],
    );

    const cookies = [volunteer, await login('sneha@drms.local'), await login('rahul@drms.local')];

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        request(app).post(`/api/v1/requests/${id}/claim`).set('Cookie', cookies[i % cookies.length]),
      ),
    );

    const accepted = results.filter(r => r.status === 201);
    const conflicts = results.filter(r => r.status === 409);

    expect(accepted).toHaveLength(1);
    expect(conflicts).toHaveLength(9);

    // And the database agrees: exactly one active assignment row.
    const row = await q1<{ n: number }>(
      `SELECT COUNT(*) n FROM assignments WHERE active_request_id = ?`, [id],
    );
    expect(Number(row!.n)).toBe(1);
  });
});

// ----------------------------------------------------------- lifecycle ---
describe('status lifecycle', () => {
  it('refuses an illegal transition from ASSIGNED straight to COMPLETED', async () => {
    const mine = await request(app).get('/api/v1/requests?scope=assigned&status=ASSIGNED')
      .set('Cookie', volunteer);
    const withAssignment = mine.body.items.find((r: any) => r.assignment?.status === 'ASSIGNED');
    expect(withAssignment, 'no ASSIGNED task available for this test').toBeTruthy();

    const res = await request(app)
      .patch(`/api/v1/assignments/${withAssignment.assignment.id}`)
      .set('Cookie', volunteer)
      .send({ action: 'COMPLETE', hoursLogged: 2 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ILLEGAL_TRANSITION');
  });

  const fixture = async () => {
    const made = await request(app).post('/api/v1/requests').set('Cookie', victim).send({
      categoryCode: 'FOOD_WATER', urgency: 'LOW', district: 'Ernakulam', peopleCount: 1,
      locationText: 'Lifecycle fixture', description: 'Lifecycle test fixture, safe to ignore.',
    });
    expect(made.status).toBe(201);
    return made.body as { id: number; reference: string };
  };
  const notified = (type: string, reference: string) => q1<any>(
    `SELECT recipient_id FROM notifications WHERE type = ? AND body LIKE ?`, [type, `%${reference}%`]);

  it('stands the volunteer down, and tells them, when an accepted request is cancelled', async () => {
    const { id, reference } = await fixture();
    expect((await request(app).post(`/api/v1/requests/${id}/claim`).set('Cookie', volunteer)).status).toBe(201);
    expect((await request(app).post(`/api/v1/requests/${id}/cancel`).set('Cookie', victim).send({})).status).toBe(200);

    const a = await q1<any>('SELECT status, volunteer_id FROM assignments WHERE request_id = ?', [id]);
    expect(a.status).toBe('RELEASED');
    expect((await notified('REQUEST_CANCELLED', reference))?.recipient_id).toBe(a.volunteer_id);
    const tasks = await request(app).get('/api/v1/requests?scope=assigned&pageSize=100').set('Cookie', volunteer);
    expect(tasks.body.items.find((r: any) => r.id === id)).toBeUndefined();
  });

  it('tells the victim when their volunteer releases the request', async () => {
    const { id, reference } = await fixture();
    expect((await request(app).post(`/api/v1/requests/${id}/claim`).set('Cookie', volunteer)).status).toBe(201);
    const a = await q1<any>(`SELECT id FROM assignments WHERE request_id = ? AND status = 'ASSIGNED'`, [id]);
    expect((await request(app).patch(`/api/v1/assignments/${a.id}`).set('Cookie', volunteer)
      .send({ action: 'RELEASE' })).status).toBe(200);
    const victimId = (await q1<any>(`SELECT id FROM users WHERE email = 'priya@drms.local'`)).id;
    expect((await notified('REQUEST_RELEASED', reference))?.recipient_id).toBe(victimId);
    await request(app).post(`/api/v1/requests/${id}/cancel`).set('Cookie', victim).send({});
  });

  it('records the administrator who assigns a request, and refuses a deactivated volunteer', async () => {
    const { id } = await fixture();
    const sneha = (await q1<any>(`SELECT id FROM users WHERE email = 'sneha@drms.local'`)).id;
    const adminId = (await q1<any>(`SELECT id FROM users WHERE email = 'admin@drms.local'`)).id;

    await exec('UPDATE users SET is_active = FALSE WHERE id = ?', [sneha]);
    try {
      const refused = await request(app).post(`/api/v1/requests/${id}/assign`).set('Cookie', admin)
        .send({ volunteerId: sneha });
      expect(refused.status).toBe(400);
    } finally {
      await exec('UPDATE users SET is_active = TRUE WHERE id = ?', [sneha]);
    }

    const ok = await request(app).post(`/api/v1/requests/${id}/assign`).set('Cookie', admin).send({ volunteerId: sneha });
    expect(ok.status).toBe(201);
    const a = await q1<any>(`SELECT assigned_by FROM assignments WHERE request_id = ? AND status = 'ASSIGNED'`, [id]);
    expect(a.assigned_by).toBe(adminId);
    const detail = await request(app).get(`/api/v1/requests/${id}`).set('Cookie', victim);
    expect(detail.body.timeline.at(-1)).toMatchObject({ toStatus: 'ASSIGNED', actorRole: 'ADMIN' });
    await request(app).post(`/api/v1/requests/${id}/cancel`).set('Cookie', admin).send({});
  });
});

// ------------------------------------------------------------ feedback ---
describe('feedback', () => {
  it('permits one rating per request and rejects a second', async () => {
    // A fresh completed request of Priya's, so the test does not run out of
    // unrated seed requests after a few runs.
    const ins = await exec(
      `INSERT INTO requests
         (reference, user_id, disaster_id, category_id, urgency, status, description,
          location_text, district, latitude, longitude, people_count, contact_phone, completed_at)
       VALUES (?, 3, 1, 3, 'LOW', 'COMPLETED', 'Feedback test fixture',
               'Test location', 'Ernakulam', 10.1081, 76.3517, 1, '+91 98470 11234', UTC_TIMESTAMP(3))`,
      [`REQ-FB-${String(Date.now()).slice(-9)}`],
    );
    await exec(
      `INSERT INTO assignments (request_id, volunteer_id, status, progress_pct, hours_logged, completed_at)
       VALUES (?, 2, 'COMPLETED', 100, 1, UTC_TIMESTAMP(3))`, [ins.insertId]);
    const unrated = { id: ins.insertId };

    const first = await request(app).post(`/api/v1/requests/${unrated.id}/feedback`)
      .set('Cookie', victim).send({ rating: 5, comments: 'Thank you', contactPermission: false });
    expect(first.status).toBe(201);

    const second = await request(app).post(`/api/v1/requests/${unrated.id}/feedback`)
      .set('Cookie', victim).send({ rating: 3, comments: 'Again', contactPermission: false });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DUPLICATE_FEEDBACK');
  });
});

// --------------------------------------------------------- admin guards --
describe('administrative guardrails', () => {
  it('prevents an administrator deactivating their own account', async () => {
    const res = await request(app).post('/api/v1/users/1/active')
      .set('Cookie', admin).send({ isActive: false });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('SELF_DEACTIVATE');
  });

  it('derives disaster state from the dates rather than storing it', async () => {
    const res = await request(app).get('/api/v1/disasters').set('Cookie', admin);
    expect(res.status).toBe(200);
    const states = res.body.items.map((d: any) => d.state);
    expect(states).toContain('ACTIVE');
    expect(states).toContain('PAST');
    expect(states).toContain('UPCOMING');
  });
});

// ------------------------------------------------------------- location --
describe('GPS location', () => {
  // Aluva, inside the Kerala Floods zone; and Chennai, well outside Kerala.
  const ALUVA   = { latitude: 10.1004, longitude: 76.3570, accuracyM: 14 };
  const CHENNAI = { latitude: 13.0827, longitude: 80.2707, accuracyM: 20 };
  const base = {
    categoryCode: 'FOOD_WATER', urgency: 'MEDIUM', district: 'Ernakulam',
    locationText: 'Test fixture — near the bus stand', peopleCount: 2,
    description: 'Location test fixture, safe to ignore.',
  };
  const created: number[] = [];
  let gpsId = 0;

  const create = async (payload: Record<string, unknown>) => {
    const res = await request(app).post('/api/v1/requests').set('Cookie', victim).send(payload);
    if (res.status === 201) created.push(res.body.id);
    return res;
  };

  // Leave the volunteer pool as it was found.
  afterAll(async () => {
    for (const id of created) {
      await request(app).post(`/api/v1/requests/${id}/cancel`).set('Cookie', victim).send({});
    }
  });

  it('stores a device fix exactly, marks it GPS, and ties it to the event covering that point', async () => {
    const res = await create({ ...base, ...ALUVA });
    expect(res.status).toBe(201);
    gpsId = res.body.id;

    const row = await q1<any>(
      `SELECT latitude, longitude, location_source, gps_accuracy_m, disaster_id FROM requests WHERE id = ?`,
      [gpsId]);
    expect(row.location_source).toBe('GPS');
    expect(row.gps_accuracy_m).toBe(14);
    expect(Number(row.latitude)).toBeCloseTo(ALUVA.latitude, 6);
    expect(Number(row.longitude)).toBeCloseTo(ALUVA.longitude, 6);
    expect(row.disaster_id).toBe(1);          // Kerala Floods 2026
  });

  it('falls back to the district centre, marked approximate, when no fix is sent', async () => {
    const res = await create({ ...base, district: 'Thrissur' });
    expect(res.status).toBe(201);
    const row = await q1<any>(
      `SELECT latitude, location_source, gps_accuracy_m FROM requests WHERE id = ?`, [res.body.id]);
    expect(row.location_source).toBe('DISTRICT');
    expect(row.gps_accuracy_m).toBeNull();
    expect(Number(row.latitude)).toBeCloseTo(10.5276, 4);   // Thrissur's centre
  });

  it('refuses a fix from outside the service area', async () => {
    const res = await create({ ...base, ...CHENNAI });
    expect(res.status).toBe(422);
    expect(res.body.error.fieldErrors.latitude).toMatch(/outside the area/i);
  });

  it('refuses half a position', async () => {
    const res = await create({ ...base, latitude: ALUVA.latitude, accuracyM: 10 });
    expect(res.status).toBe(422);
    expect(res.body.error.fieldErrors.latitude).toMatch(/both latitude and longitude/i);
  });

  it('records an SOS as an SOS', async () => {
    const res = await create({ ...base, ...ALUVA, source: 'SOS' });
    expect(res.status).toBe(201);
    const row = await q1<any>(`SELECT source FROM requests WHERE id = ?`, [res.body.id]);
    expect(row.source).toBe('SOS');
  });

  it('withholds the exact point from a volunteer browsing the pool, and gives it to the owner', async () => {
    const asVolunteer = await request(app).get(`/api/v1/requests/${gpsId}`).set('Cookie', volunteer);
    expect(asVolunteer.status).toBe(200);
    expect(asVolunteer.body.request.locationSource).toBe('GPS');   // that a fix exists…
    expect(asVolunteer.body.request.location).toBeNull();          // …but not where

    const asOwner = await request(app).get(`/api/v1/requests/${gpsId}`).set('Cookie', victim);
    expect(asOwner.body.request.location.latitude).toBeCloseTo(ALUVA.latitude, 6);
    expect(asOwner.body.request.location.accuracyM).toBe(14);
  });

  it('measures distance from where the volunteer is, when they share it', async () => {
    const res = await request(app)
      .get(`/api/v1/requests?scope=available&sort=distance&pageSize=100` +
           `&nearLat=${ALUVA.latitude}&nearLng=${ALUVA.longitude}`)
      .set('Cookie', volunteer);
    expect(res.status).toBe(200);
    const mine = res.body.items.find((r: any) => r.id === gpsId);
    expect(mine.distanceKm).toBeLessThan(1);
    expect(res.body.items[0].distanceKm).toBeLessThanOrEqual(mine.distanceKm);   // nearest first
  });

  it('measures pool distances to a coarse point, so chosen origins cannot pin a household down', async () => {
    // ALUVA snaps to the 0.01° grid point (10.10, 76.36): from there the distance is
    // zero, so three chosen origins can find the grid square and never the house.
    const res = await request(app)
      .get(`/api/v1/requests?scope=available&pageSize=100&nearLat=10.10&nearLng=76.36`)
      .set('Cookie', volunteer);
    expect(res.body.items.find((r: any) => r.id === gpsId).distanceKm).toBe(0);
  });

  it('resolves a point to its district, and knows when it is outside Kerala', async () => {
    const inside = await request(app)
      .get(`/api/v1/geo/locate?lat=${ALUVA.latitude}&lng=${ALUVA.longitude}`).set('Cookie', victim);
    expect(inside.body).toMatchObject({ district: 'Ernakulam', inServiceArea: true });

    const outside = await request(app)
      .get(`/api/v1/geo/locate?lat=${CHENNAI.latitude}&lng=${CHENNAI.longitude}`).set('Cookie', victim);
    expect(outside.body.inServiceArea).toBe(false);
  });

  it('stores a pin placed on the map as PIN, with no accuracy radius', async () => {
    const res = await create({ ...base, latitude: 10.0540, longitude: 76.3254, locationSource: 'PIN' });
    expect(res.status).toBe(201);
    const row = await q1<any>(
      `SELECT location_source, gps_accuracy_m, latitude FROM requests WHERE id = ?`, [res.body.id]);
    expect(row).toMatchObject({ location_source: 'PIN', gps_accuracy_m: null });
    expect(Number(row.latitude)).toBeCloseTo(10.0540, 6);
  });

  it('still insists a device fix says how accurate it is', async () => {
    const res = await create({ ...base, latitude: ALUVA.latitude, longitude: ALUVA.longitude });
    expect(res.status).toBe(422);
    expect(res.body.error.fieldErrors.accuracyM).toBeTruthy();
  });

  it('names a point’s district from the district table when the geocoder is unavailable', async () => {
    const r = await request(app)
      .get(`/api/v1/geo/reverse?lat=${ALUVA.latitude}&lng=${ALUVA.longitude}`).set('Cookie', victim);
    expect(r.body).toMatchObject({ district: 'Ernakulam', inServiceArea: true, label: null, source: 'centroid' });
    const s = await request(app).get('/api/v1/geo/search?q=Aluva%20metro').set('Cookie', victim);
    expect(s.status).toBe(200);
    expect(s.body.items).toEqual([]);
  });

  it('keeps the live map — every household’s exact position — to administrators', async () => {
    expect((await request(app).get('/api/v1/map').set('Cookie', volunteer)).status).toBe(403);
    expect((await request(app).get('/api/v1/map').set('Cookie', victim)).status).toBe(403);

    const res = await request(app).get('/api/v1/map').set('Cookie', admin);
    expect(res.status).toBe(200);
    const pin = res.body.requests.find((r: any) => r.id === gpsId);
    expect(pin).toMatchObject({ locationSource: 'GPS', accuracyM: 14 });
    expect(res.body.camps.length).toBeGreaterThan(0);
    expect(res.body.disasters.map((d: any) => d.id)).toContain(1);
    // Only open work is drawn.
    for (const r of res.body.requests) expect(['SUBMITTED', 'ASSIGNED', 'IN_PROGRESS']).toContain(r.status);
  });
});

// ------------------------------------------------------- skill matching --
describe('skill matching', () => {
  // Sneha: Medical Professional + First Aid, Ernakulam, 20 km.
  // Rahul: Heavy Vehicle Driver + Boat Operator, Thrissur, 25 km.
  let sneha = '', rahul = '', newVolunteer = '';
  let medicalId = 0, foodId = 0;
  const ALUVA = { latitude: 10.1004, longitude: 76.3570, accuracyM: 10 };
  const fixture = {
    urgency: 'HIGH', district: 'Ernakulam', locationText: 'Skill test fixture', peopleCount: 1,
    description: 'Skill matching test fixture, safe to ignore.', ...ALUVA,
  };

  beforeAll(async () => {
    sneha = await login('sneha@drms.local');
    rahul = await login('rahul@drms.local');
    const med = await request(app).post('/api/v1/requests').set('Cookie', victim)
      .send({ ...fixture, categoryCode: 'MEDICAL' });
    const food = await request(app).post('/api/v1/requests').set('Cookie', victim)
      .send({ ...fixture, categoryCode: 'FOOD_WATER' });
    expect(med.status).toBe(201);
    expect(food.status).toBe(201);
    medicalId = med.body.id;
    foodId = food.body.id;
  });

  afterAll(async () => {
    for (const id of [medicalId, foodId]) {
      await request(app).post(`/api/v1/requests/${id}/cancel`).set('Cookie', victim).send({});
    }
  });

  it('registers a volunteer with the skills they chose', async () => {
    const { res, cookie } = await registerAs('VOLUNTEER', { skillCodes: ['MEDICAL', 'SWIMMER'] });
    expect(res.status).toBe(201);
    newVolunteer = cookie;
    const rows = await q<any>(
      `SELECT s.code FROM volunteer_skills vs JOIN skills s ON s.id = vs.skill_id
        WHERE vs.user_id = ? ORDER BY s.code`, [res.body.user.id]);
    expect(rows.map(r => r.code)).toEqual(['MEDICAL', 'SWIMMER']);
  });

  it('refuses a skill that does not exist, and creates no account', async () => {
    const { res, email } = await registerAs('VOLUNTEER', { skillCodes: ['TELEPATHY'] });
    expect(res.status).toBe(422);
    expect(res.body.error.fieldErrors.skillCodes).toMatch(/unknown skill/i);
    expect(await q1('SELECT id FROM users WHERE email = ?', [email])).toBeNull();
  });

  it('refuses skills on a registration that is not a volunteer’s', async () => {
    const { res } = await registerAs('VICTIM', { skillCodes: ['MEDICAL'] });
    expect(res.status).toBe(422);
  });

  it('tells a volunteer which of their skills suit each request', async () => {
    const res = await request(app).get('/api/v1/requests?scope=available&pageSize=100').set('Cookie', sneha);
    const med = res.body.items.find((r: any) => r.id === medicalId);
    const food = res.body.items.find((r: any) => r.id === foodId);
    expect(med.skillMatch).toEqual(expect.arrayContaining(['Medical Professional', 'First Aid']));
    expect(food.skillMatch).toEqual([]);

    // An administrator is not matched against anything.
    const asAdmin = await request(app).get(`/api/v1/requests/${medicalId}`).set('Cookie', admin);
    expect(asAdmin.body.request.skillMatch).toBeNull();
  });

  it('filters the queue to requests the volunteer’s skills suit', async () => {
    const res = await request(app)
      .get('/api/v1/requests?scope=available&matchOnly=true&pageSize=100').set('Cookie', rahul);
    expect(res.status).toBe(200);
    const ids = res.body.items.map((r: any) => r.id);
    expect(ids).toContain(foodId);        // driver → food & water
    expect(ids).not.toContain(medicalId); // no medical skill
    for (const r of res.body.items) expect(r.skillMatch.length).toBeGreaterThan(0);
  });

  it('filters the queue to a radius around the volunteer', async () => {
    const near = await request(app).get(`/api/v1/requests?scope=available&pageSize=100&withinKm=1` +
      `&nearLat=${ALUVA.latitude}&nearLng=${ALUVA.longitude}`).set('Cookie', sneha);
    expect(near.body.items.map((r: any) => r.id)).toContain(medicalId);

    // From Thrissur's centre, 50 km away, a 5 km radius excludes it.
    const far = await request(app).get(`/api/v1/requests?scope=available&pageSize=100&withinKm=5` +
      `&nearLat=10.5276&nearLng=76.2144`).set('Cookie', sneha);
    expect(far.body.items.map((r: any) => r.id)).not.toContain(medicalId);
  });

  it('alerts approved volunteers whose skills and radius fit a new request, and no one else', async () => {
    const alerts = await q<any>(
      `SELECT n.recipient_id FROM notifications n
        WHERE n.type = 'REQUEST_MATCH' AND n.target_url = ?`, [`/requests/${medicalId}`]);
    const recipients = alerts.map(a => a.recipient_id);
    expect(recipients).toContain(5);       // Sneha: medical, Ernakulam
    expect(recipients).not.toContain(6);   // Rahul: no medical skill
    expect(recipients).not.toContain(4);   // Meera: first aid, but not approved
  });

  it('ranks volunteers for a request with matching skills first', async () => {
    const res = await request(app).get(`/api/v1/volunteers?requestId=${medicalId}`).set('Cookie', admin);
    expect(res.status).toBe(200);
    const flags = res.body.items.map((v: any) => v.matchingSkills.length > 0);
    expect(flags[0]).toBe(true);
    expect(flags.indexOf(false) === -1 || flags.slice(flags.indexOf(false)).every((f: boolean) => !f)).toBe(true);
  });

  it('lets a volunteer change their skills and radius', async () => {
    const res = await request(app).put('/api/v1/volunteer/profile').set('Cookie', newVolunteer)
      .send({ skillCodes: ['DRIVER'], serviceRadiusKm: 30 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ skillCodes: ['DRIVER'], serviceRadiusKm: 30 });
  });

  it('measures a volunteer’s queue from their saved base, and from the district without one', async () => {
    const set = await request(app).put('/api/v1/auth/me/location').set('Cookie', newVolunteer)
      .send({ latitude: ALUVA.latitude, longitude: ALUVA.longitude, label: 'Test base' });
    expect(set.status).toBe(200);
    expect(set.body.user.homeLocation).toMatchObject({ label: 'Test base' });

    const fromBase = await request(app).get('/api/v1/requests?scope=available&pageSize=100').set('Cookie', newVolunteer);
    expect(fromBase.body.origin.kind).toBe('HOME');
    expect(fromBase.body.items.find((r: any) => r.id === medicalId).distanceKm).toBeLessThan(1);

    await request(app).delete('/api/v1/auth/me/location').set('Cookie', newVolunteer);
    const fromDistrict = await request(app).get('/api/v1/requests?scope=available&pageSize=100').set('Cookie', newVolunteer);
    expect(fromDistrict.body.origin.kind).toBe('DISTRICT');
  });

  it('refuses a saved location outside the service area', async () => {
    const res = await request(app).put('/api/v1/auth/me/location').set('Cookie', newVolunteer)
      .send({ latitude: 13.0827, longitude: 80.2707 });
    expect(res.status).toBe(422);
  });

  it('alerts a volunteer only when a request is inside the radius of their base', async () => {
    // Move Sneha's base to Kasaragod, far outside her 20 km radius of Aluva.
    const before = (await request(app).get('/api/v1/auth/me').set('Cookie', sneha)).body.user.homeLocation;
    await request(app).put('/api/v1/auth/me/location').set('Cookie', sneha)
      .send({ latitude: 12.4996, longitude: 74.9869, label: 'Far away' });
    try {
      const r = await request(app).post('/api/v1/requests').set('Cookie', victim)
        .send({ ...fixture, categoryCode: 'MEDICAL' });
      expect(r.status).toBe(201);
      const alerted = await q<any>(
        `SELECT recipient_id FROM notifications WHERE type = 'REQUEST_MATCH' AND target_url = ?`,
        [`/requests/${r.body.id}`]);
      expect(alerted.map(a => a.recipient_id)).not.toContain(5);
      await request(app).post(`/api/v1/requests/${r.body.id}/cancel`).set('Cookie', victim).send({});
    } finally {
      // Put her base back as it was.
      if (before) await request(app).put('/api/v1/auth/me/location').set('Cookie', sneha).send(before);
      else await request(app).delete('/api/v1/auth/me/location').set('Cookie', sneha);
    }
  });
});

// ------------------------------------------------------ camps and stock --
describe('camp inventory', () => {
  let campA = 0, campB = 0, riceId = 0;
  const stamp = String(Date.now()).slice(-6);
  const camp = (name: string) => ({
    name, address: 'Test road', district: 'Ernakulam', capacity: 100, currentOccupancy: 10, status: 'OPEN',
  });
  const stockOf = async (campId: number, itemId: number) => {
    const r = await request(app).get(`/api/v1/camps/${campId}`).set('Cookie', admin);
    return r.body.stock.find((l: any) => l.itemId === itemId)?.quantity ?? null;
  };

  beforeAll(async () => {
    const a = await request(app).post('/api/v1/camps').set('Cookie', admin).send(camp(`Test camp A ${stamp}`));
    const b = await request(app).post('/api/v1/camps').set('Cookie', admin).send(camp(`Test camp B ${stamp}`));
    expect(a.status).toBe(201);
    campA = a.body.id;
    campB = b.body.id;
    const items = await request(app).get('/api/v1/items').set('Cookie', admin);
    riceId = items.body.items.find((i: any) => i.name === 'Rice').id;
  });

  it('refuses occupancy above capacity, and derives FULL from the numbers', async () => {
    expect((await request(app).post(`/api/v1/camps/${campA}/occupancy`).set('Cookie', admin)
      .send({ currentOccupancy: 101 })).status).toBe(422);
    const full = await request(app).post(`/api/v1/camps/${campA}/occupancy`).set('Cookie', admin)
      .send({ currentOccupancy: 100 });
    expect(full.body.status).toBe('FULL');
    const open = await request(app).post(`/api/v1/camps/${campA}/occupancy`).set('Cookie', admin)
      .send({ currentOccupancy: 40 });
    expect(open.body.status).toBe('OPEN');
  });

  it('receives stock and writes it to the ledger with the balance it leaves', async () => {
    const res = await request(app).post(`/api/v1/camps/${campA}/stock`).set('Cookie', admin)
      .send({ itemId: riceId, action: 'RECEIVE', quantity: 50 });
    expect(res.status).toBe(200);
    expect(res.body.stock.find((l: any) => l.itemId === riceId).quantity).toBe(50);
    expect(res.body.movements[0]).toMatchObject({ kind: 'RECEIVED', change: 50, balanceAfter: 50 });
  });

  it('refuses to hand out more than is in stock, and changes nothing', async () => {
    const before = await q1<{ n: number }>('SELECT COUNT(*) n FROM stock_movements WHERE camp_id = ?', [campA]);
    const res = await request(app).post(`/api/v1/camps/${campA}/stock`).set('Cookie', admin)
      .send({ itemId: riceId, action: 'DISTRIBUTE', quantity: 80 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(res.body.error.message).toMatch(/only 50 kg/i);
    expect(await stockOf(campA, riceId)).toBe(50);
    const after = await q1<{ n: number }>('SELECT COUNT(*) n FROM stock_movements WHERE camp_id = ?', [campA]);
    expect(Number(after!.n)).toBe(Number(before!.n));
  });

  it('is backed by the database: stock cannot be set below zero by any path', async () => {
    await expect(exec('UPDATE camp_inventory SET quantity = -1 WHERE camp_id = ? AND item_id = ?', [campA, riceId]))
      .rejects.toMatchObject({ errno: 3819 });   // ck_inv_nonneg
  });

  it('records a physical count as an adjustment of the difference', async () => {
    const res = await request(app).post(`/api/v1/camps/${campA}/stock`).set('Cookie', admin)
      .send({ itemId: riceId, action: 'COUNT', quantity: 47 });
    expect(res.body.movements[0]).toMatchObject({ kind: 'ADJUSTED', change: -3, balanceAfter: 47 });
  });

  it('moves stock between camps, both sides in one transaction', async () => {
    const res = await request(app).post(`/api/v1/camps/${campA}/transfer`).set('Cookie', admin)
      .send({ itemId: riceId, toCampId: campB, quantity: 20 });
    expect(res.status).toBe(200);
    expect(await stockOf(campA, riceId)).toBe(27);
    expect(await stockOf(campB, riceId)).toBe(20);
    const legs = await q<any>(
      `SELECT camp_id, kind, change_qty, other_camp_id FROM stock_movements
        WHERE item_id = ? AND camp_id IN (?, ?) AND kind LIKE 'TRANSFER%' ORDER BY id`, [riceId, campA, campB]);
    expect(legs).toEqual([
      { camp_id: campA, kind: 'TRANSFER_OUT', change_qty: -20, other_camp_id: campB },
      { camp_id: campB, kind: 'TRANSFER_IN',  change_qty: 20,  other_camp_id: campA },
    ]);
  });

  it('runs opposite transfers at the same moment without a deadlock reaching the caller', async () => {
    const leg = (from: number, to: number) => request(app).post(`/api/v1/camps/${from}/transfer`)
      .set('Cookie', admin).send({ itemId: riceId, toCampId: to, quantity: 1 });
    const res = await Promise.all(Array.from({ length: 5 }).flatMap(() => [leg(campA, campB), leg(campB, campA)]));
    expect(res.map(r => r.status)).toEqual(Array(10).fill(200));
    expect(await stockOf(campA, riceId)).toBe(27);   // five each way: back where it was
    expect(await stockOf(campB, riceId)).toBe(20);
  });

  it('refuses a camp outside Kerala, or a phone that is not a number, and takes a landline', async () => {
    const post = (extra: Record<string, unknown>) =>
      request(app).post('/api/v1/camps').set('Cookie', admin).send({ ...camp(`Test camp ${stamp}`), ...extra });
    expect((await post({ latitude: 28.6139, longitude: 77.209 })).status).toBe(422);   // New Delhi
    expect((await post({ contactPhone: 'call-me-maybe' })).status).toBe(422);
    const landline = await post({ contactPhone: '+91 484 260 1001', status: 'CLOSED' });
    expect(landline.status).toBe(201);
  });

  it('alerts administrators when an item drops below its minimum', async () => {
    await request(app).patch(`/api/v1/camps/${campA}/stock-lines/${riceId}`).set('Cookie', admin)
      .send({ minQuantity: 30 });
    // 27 is already below 30, so first bring it above, then take it below.
    await request(app).post(`/api/v1/camps/${campA}/stock`).set('Cookie', admin)
      .send({ itemId: riceId, action: 'RECEIVE', quantity: 10 });           // 37
    await request(app).post(`/api/v1/camps/${campA}/stock`).set('Cookie', admin)
      .send({ itemId: riceId, action: 'DISTRIBUTE', quantity: 20 });        // 17 < 30
    const alert = await q1<any>(
      `SELECT id FROM notifications WHERE recipient_id = 1 AND type = 'LOW_STOCK' AND target_url = ?`,
      [`/admin/camps/${campA}`]);
    expect(alert).not.toBeNull();

    const needs = await request(app).get('/api/v1/camps/needs').set('Cookie', victim);
    expect(needs.body.items.some((n: any) => n.campId === campA && n.itemId === riceId && n.shortfall === 13))
      .toBe(true);
  });

  it('keeps the stock ledger append-only: the application account cannot rewrite it', async () => {
    await expect(exec('UPDATE stock_movements SET change_qty = 999 WHERE camp_id = ?', [campA]))
      .rejects.toMatchObject({ errno: 1142 });
    await expect(exec('DELETE FROM stock_movements WHERE camp_id = ?', [campA]))
      .rejects.toMatchObject({ errno: 1142 });
  });

  it('keeps every balance equal to the sum of its ledger', async () => {
    const bad = await q1<{ n: number }>(
      `SELECT COUNT(*) n FROM camp_inventory ci
        WHERE ci.quantity <> (SELECT COALESCE(SUM(change_qty), 0) FROM stock_movements sm
                               WHERE sm.camp_id = ci.camp_id AND sm.item_id = ci.item_id)`);
    expect(Number(bad!.n)).toBe(0);
  });

  it('keeps changes to camps and stock to administrators', async () => {
    expect((await request(app).post(`/api/v1/camps/${campA}/stock`).set('Cookie', volunteer)
      .send({ itemId: riceId, action: 'RECEIVE', quantity: 5 })).status).toBe(403);
    expect((await request(app).post('/api/v1/camps').set('Cookie', victim).send(camp('Nope'))).status).toBe(403);
  });

  // ---- donations use the camps created above ----
  describe('donations', () => {
    let donor = '', otherDonor = '', blanketsId = 0, pledgeId = 0;

    beforeAll(async () => {
      donor = (await registerAs('DONOR')).cookie;
      otherDonor = (await registerAs('DONOR')).cookie;
      const items = await request(app).get('/api/v1/items').set('Cookie', donor);
      blanketsId = items.body.items.find((i: any) => i.name === 'Blankets').id;
    });

    it('lets a donor pledge supplies, which an administrator receives into a camp’s stock', async () => {
      const p = await request(app).post('/api/v1/donations').set('Cookie', donor)
        .send({ type: 'MATERIAL', itemId: blanketsId, quantity: 15, campId: campA, note: 'Test pledge' });
      expect(p.status).toBe(201);
      expect(p.body.reference).toMatch(/^DON-\d{4}-\d{6}$/);
      pledgeId = p.body.id;

      const r = await request(app).post(`/api/v1/donations/${pledgeId}/receive`).set('Cookie', admin)
        .send({ campId: campA });
      expect(r.status).toBe(200);
      expect(r.body.donation.status).toBe('RECEIVED');
      expect(await stockOf(campA, blanketsId)).toBe(15);

      const ledger = await q1<any>('SELECT change_qty FROM stock_movements WHERE donation_id = ?', [pledgeId]);
      expect(ledger.change_qty).toBe(15);
      const told = await q1<any>(
        `SELECT n.id FROM notifications n JOIN donations d ON d.donor_id = n.recipient_id
          WHERE d.id = ? AND n.type = 'DONATION_RECEIVED'`, [pledgeId]);
      expect(told).not.toBeNull();
    });

    it('cannot be received twice, so a camp is never credited twice for one delivery', async () => {
      const again = await request(app).post(`/api/v1/donations/${pledgeId}/receive`).set('Cookie', admin)
        .send({ campId: campA });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('ALREADY_RECEIVED');
      expect(await stockOf(campA, blanketsId)).toBe(15);
    });

    it('shows the donor where their donation went', async () => {
      const res = await request(app).get(`/api/v1/donations/${pledgeId}`).set('Cookie', donor);
      const labels = res.body.steps.map((s: any) => s.label);
      expect(labels[0]).toBe('Pledged');
      expect(labels.some((l: string) => /^Received at Test camp A/.test(l))).toBe(true);
      expect(labels.some((l: string) => /^Added to Test camp A/.test(l))).toBe(true);
    });

    it('hides one donor’s donations from another', async () => {
      expect((await request(app).get(`/api/v1/donations/${pledgeId}`).set('Cookie', otherDonor)).status).toBe(404);
      const mine = await request(app).get('/api/v1/donations?scope=mine').set('Cookie', otherDonor);
      expect(mine.body.items).toHaveLength(0);
      expect((await request(app).get('/api/v1/donations?scope=all').set('Cookie', donor)).status).toBe(403);
    });

    it('lets a pledge be cancelled once, and not after', async () => {
      const p = await request(app).post('/api/v1/donations').set('Cookie', donor)
        .send({ type: 'MONEY', amount: 500 });
      expect(p.status).toBe(201);
      const c1 = await request(app).post(`/api/v1/donations/${p.body.id}/cancel`).set('Cookie', donor);
      expect(c1.body.donation.status).toBe('CANCELLED');
      expect((await request(app).post(`/api/v1/donations/${p.body.id}/cancel`).set('Cookie', donor)).status).toBe(409);
    });

    it('refuses a donation whose shape does not fit its type', async () => {
      expect((await request(app).post('/api/v1/donations').set('Cookie', donor)
        .send({ type: 'MONEY', itemId: blanketsId })).status).toBe(422);
      expect((await request(app).post('/api/v1/donations').set('Cookie', donor)
        .send({ type: 'MATERIAL', itemId: blanketsId })).status).toBe(422);
    });

    it('only accepts pledges from donors', async () => {
      expect((await request(app).post('/api/v1/donations').set('Cookie', victim)
        .send({ type: 'MONEY', amount: 100 })).status).toBe(403);
    });

    it('records a walk-in donation as received at once, into stock', async () => {
      const res = await request(app).post('/api/v1/donations/walk-in').set('Cookie', admin)
        .send({ donorName: 'Test walk-in', type: 'MATERIAL', itemId: riceId, quantity: 5, campId: campB });
      expect(res.status).toBe(201);
      expect(res.body.donation).toMatchObject({ status: 'RECEIVED', walkIn: true });
      expect(await stockOf(campB, riceId)).toBe(25);
    });

    it('publishes the totals, without naming donors, to any signed-in user', async () => {
      const res = await request(app).get('/api/v1/donations/summary').set('Cookie', volunteer);
      expect(res.status).toBe(200);
      expect(typeof res.body.moneyReceived).toBe('number');
      expect(JSON.stringify(res.body)).not.toMatch(/@/);
    });
  });
});

// ----------------------------------------------------------------- audit --
describe('audit log', () => {
  it('records sign-ins, and failed ones, with the caller’s IP address', async () => {
    const ok = await q1<any>(
      `SELECT ip_address FROM audit_logs WHERE action = 'auth.login' AND actor_id = 3 ORDER BY id DESC LIMIT 1`);
    expect(ok?.ip_address).toBeTruthy();
    const failed = await q1<any>(
      `SELECT id FROM audit_logs WHERE action = 'auth.login_failed' AND detail = 'priya@drms.local'`);
    expect(failed).not.toBeNull();
  });

  it('is readable only by administrators', async () => {
    expect((await request(app).get('/api/v1/audit-logs').set('Cookie', volunteer)).status).toBe(403);
  });

  it('filters by kind of action and by personal-data disclosure', async () => {
    const inv = await request(app).get('/api/v1/audit-logs?group=inventory&pageSize=100').set('Cookie', admin);
    expect(inv.body.items.length).toBeGreaterThan(0);
    for (const a of inv.body.items) expect(a.action.startsWith('inventory.')).toBe(true);

    const pii = await request(app).get('/api/v1/audit-logs?piiOnly=true&pageSize=100').set('Cookie', admin);
    expect(pii.body.items.length).toBeGreaterThan(0);
    for (const a of pii.body.items) expect(a.piiRevealed).toBe(true);
  });

  it('exports as CSV', async () => {
    const res = await request(app).get('/api/v1/audit-logs?format=csv&group=auth').set('Cookie', admin);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toMatch(/Time \(UTC\),Action,By/);
  });
});

// ------------------------------------------------------------- disasters --
describe('disaster events', () => {
  const keralaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

  it('resolves an active event by ending it now, and refuses to resolve it twice', async () => {
    // Starting "today" must be ACTIVE at any hour: read as UTC midnight it stayed
    // UPCOMING until 05:30 in Kerala.
    const created = await request(app).post('/api/v1/disasters').set('Cookie', admin).send({
      title: `Test event ${Date.now()}`, type: 'Flood', severity: 'LOW', district: 'Kasaragod',
      radiusKm: 5, startDate: keralaToday,
    });
    expect(created.body.state).toBe('ACTIVE');

    const resolved = await request(app).post(`/api/v1/disasters/${created.body.id}/resolve`).set('Cookie', admin);
    expect(resolved.status).toBe(200);
    expect(resolved.body.state).toBe('PAST');
    expect(resolved.body.endDate).toBeTruthy();

    const again = await request(app).post(`/api/v1/disasters/${created.body.id}/resolve`).set('Cookie', admin);
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('NOT_ACTIVE');
  });

  it('refuses reversed or malformed dates as a validation error, not a 500', async () => {
    const send = (dates: Record<string, string>) => request(app).post('/api/v1/disasters').set('Cookie', admin)
      .send({ title: 'Bad dates', type: 'Flood', severity: 'LOW', district: 'Kasaragod', radiusKm: 5, ...dates });
    const reversed = await send({ startDate: '2026-12-10', endDate: '2026-12-01' });
    expect(reversed.status).toBe(422);
    expect(reversed.body.error.fieldErrors.endDate).toBeTruthy();
    expect((await send({ startDate: 'not-a-date' })).status).toBe(422);
  });
});

// --------------------------------------------------------------- reports --
describe('reports', () => {
  it('builds every report for an administrator', async () => {
    const list = await request(app).get('/api/v1/reports').set('Cookie', admin);
    for (const name of list.body.items) {
      const res = await request(app).get(`/api/v1/reports/${name}`).set('Cookie', admin);
      expect(res.status, name).toBe(200);
      expect(res.body.columns.length, name).toBeGreaterThan(1);
      expect(Array.isArray(res.body.rows), name).toBe(true);
    }
  });

  it('refuses reports to anyone else', async () => {
    expect((await request(app).get('/api/v1/reports/donations').set('Cookie', volunteer)).status).toBe(403);
  });

  it('writes CSV that a spreadsheet cannot execute', () => {
    const csv = toCsv([{ key: 'a', label: 'A' }], [{ a: '=HYPERLINK("http://x")' }, { a: 'plain' }]);
    expect(csv.split('\r\n')).toEqual(['A', `"'=HYPERLINK(""http://x"")"`, 'plain']);
  });
});

// -------------------------------------------------------------- listing --
describe('list envelope', () => {
  it('returns per-status counts alongside the page', async () => {
    const res = await request(app).get('/api/v1/requests?scope=mine&pageSize=5').set('Cookie', victim);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('total');
    expect(res.body).toHaveProperty('counts.SUBMITTED');
    const sum = Object.values(res.body.counts as Record<string, number>)
      .reduce((a, b) => a + Number(b), 0);
    expect(sum).toBe(res.body.total);
  });
});

// --------------------------------------------------------- SOS by text --
describe('SOS by text message', () => {
  const text = (from: string, message: string, key = 'test-inbound-key') =>
    request(app).post(`/api/v1/sms/inbound?key=${key}`)
      .send({ event: 'sms:received', payload: { sender: from, message } });
  const textsTo = (phone: string) => outbox.filter(m => m.to === e164(phone)).map(m => m.text);
  const ARUN = '+91 98470 55221', SNEHA = '+91 98470 55334';

  // A fresh victim with a number nobody else has, so no earlier SOS can be taken for theirs.
  const phone = `98${String(Date.now()).slice(-8)}`;
  let userId = 0, requestId = 0;
  beforeAll(async () => {
    const { res } = await registerAs('VICTIM', { phone });
    expect(res.status).toBe(201);
    userId = res.body.user.id;
  });

  it('reads the position, its accuracy and the person’s own words', () => {
    expect(parse('SOS 10.10040,76.35700 14m four of us on the roof')).toEqual(
      { kind: 'SOS', lat: 10.1004, lng: 76.357, accuracyM: 14, note: 'four of us on the roof' });
    // Typed by hand: no position, and "5 m" is part of what they said, not an accuracy.
    expect(parse('sos 5 m deep water')).toEqual(
      { kind: 'SOS', lat: null, lng: null, accuracyM: null, note: '5 m deep water' });
    expect(parse('yes 57')).toEqual({ kind: 'YES', requestId: 57 });
    expect(parse('thank you')).toEqual({ kind: 'OTHER' });
  });

  it('refuses anyone without the gateway’s key', async () => {
    expect((await text(`+91${phone}`, 'SOS', 'guess')).status).toBe(401);
    expect((await request(app).post('/api/v1/sms/inbound').send({})).status).toBe(401);
  });

  it('files an SOS from a registered victim’s phone, texts nearby volunteers, and answers the victim', async () => {
    outbox.length = 0;
    const res = await text(`+91${phone}`, 'SOS 10.10040,76.35700 14m four of us on the roof');
    expect(res.status).toBe(200);

    const row = await q1<any>(`SELECT * FROM requests WHERE user_id = ? ORDER BY id DESC LIMIT 1`, [userId]);
    requestId = row.id;
    expect(row).toMatchObject({
      source: 'SMS', urgency: 'CRITICAL', location_source: 'GPS', gps_accuracy_m: 14,
      description: 'four of us on the roof',
    });
    expect(Number(row.latitude)).toBeCloseTo(10.1004, 4);
    expect(textsTo(phone)[0]).toMatch(new RegExp(`SOS received, ${row.reference}`));
    // Arun's base is in Aluva and he operates a boat: the alert reaches his phone.
    expect(textsTo(ARUN)).toContainEqual(expect.stringContaining(`Reply YES ${requestId}`));
  });

  it('keeps one SOS when the same emergency arrives twice', async () => {
    outbox.length = 0;
    await text(`+91${phone}`, 'SOS');
    const n = await q1<any>(`SELECT COUNT(*) n FROM requests WHERE user_id = ?`, [userId]);
    expect(Number(n.n)).toBe(1);
    expect(textsTo(phone)[0]).toMatch(/already have your SOS/);
  });

  it('gives the request to the first volunteer who replies YES, and tells the victim', async () => {
    outbox.length = 0;
    await text(ARUN, `YES ${requestId}`);
    const a = await q1<any>(
      `SELECT volunteer_id FROM assignments WHERE request_id = ? AND status = 'ASSIGNED'`, [requestId]);
    expect(a.volunteer_id).toBe(2);
    expect(textsTo(ARUN)[0]).toMatch(/is yours: .*Call .*maps\.google\.com\/\?q=10\.10040,76\.35700/);
    expect(textsTo(phone)[0]).toMatch(/Arun Kumar has accepted your SOS/);

    await text(SNEHA, `YES ${requestId}`);
    expect(textsTo(SNEHA)[0]).toMatch(/Already accepted by Arun/);
  });

  it('files nothing for a stranger, and lets no unknown phone accept', async () => {
    outbox.length = 0;
    await text('+91 90000 00001', 'SOS 10.10040,76.35700 14m');
    expect(textsTo('+91 90000 00001')[0]).toMatch(/not registered.*112/);
    await text('+91 90000 00002', 'YES 1');
    expect(textsTo('+91 90000 00002')[0]).toMatch(/only approved volunteers/);
  });

  it('gives the app the number to text', async () => {
    const res = await request(app).get('/api/v1/reference');
    expect(res.body.sosSmsNumber).toBe('+91 90000 11112');
  });
});
