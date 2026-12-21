import { Router, type RequestHandler } from 'express';
import type { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  RegisterBody, LoginBody, UpdateProfileBody, CreateRequestBody, ListRequestsQuery,
  CancelRequestBody, UpdateAssignmentBody, CreateFeedbackBody, ListUsersQuery,
  VolunteerApprovalBody, SetUserActiveBody, CreateDisasterBody, UpdateDisasterBody,
  KERALA_DISTRICTS, LocateQuery, UpdateVolunteerProfileBody, HomeLocationBody, GeoSearchQuery,
} from '@drms/contracts';
import { validateBody, validateQuery, body, query } from '../middleware/validate.js';
import { requireRole, requireApprovedVolunteer } from '../middleware/auth.js';
import { COOKIE_NAME, env } from '../config/env.js';
import { cookieOptions } from '../lib/tokens.js';
import { DISTRICT_COORDS, nearestDistrict, originFor } from '../lib/geo.js';
import * as geocoder from '../lib/geocoder.js';
import { forbidden, notFound, badRequest, unauthorized } from '../lib/errors.js';
import { q, q1, ping } from '../db/pool.js';
import * as auth from '../services/auth.service.js';
import * as reqs from '../services/requests.service.js';
import * as admin from '../services/admin.service.js';
import * as volunteers from '../services/volunteer.service.js';
import * as donationsService from '../services/donations.service.js';
import * as sms from '../services/sms.service.js';
import * as repo from '../repositories/requests.repo.js';
import { h, me, idParam } from './http.js';
import { logistics } from './logistics.routes.js';
import { donations } from './donations.routes.js';
import { reports } from './reports.routes.js';

export const api = Router();

// ============================================================ health ======
api.get('/health', h(async (_req, res) => {
  res.json({ status: (await ping()) ? 'ok' : 'degraded', time: new Date().toISOString() });
}));

// ============================================================== auth ======
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait and try again.' } },
});

api.post('/auth/register', authLimiter, validateBody(RegisterBody), h(async (req, res) => {
  const { token, userId } = await auth.register(body(req));
  res.cookie(COOKIE_NAME, token, cookieOptions);
  res.status(201).json({ user: await auth.currentUser(userId) });
}));

api.post('/auth/login', authLimiter, validateBody(LoginBody), h(async (req, res) => {
  const { token, userId } = await auth.login(body(req));
  res.cookie(COOKIE_NAME, token, cookieOptions);
  res.json({ user: await auth.currentUser(userId) });
}));

api.post('/auth/logout', h(async (req, res) => {
  if (req.user) {
    // Revoke the token itself, not just the cookie: a copied cookie must die too.
    // shortcut: this signs the user out on every device, until sessions are tracked one by one.
    await q('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [req.user.id]);
    await repo.addAudit(null, req.user.id, 'auth.logout', 'user', req.user.id);
  }
  res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: undefined });
  res.json({ ok: true });
}));

// Public: returns { user: null } when signed out, so the client can restore a
// session on boot without a 401 flashing through the console.
api.get('/auth/me', h(async (req, res) => {
  res.json({ user: req.user ? await auth.currentUser(req.user.id) : null });
}));

api.patch('/auth/me', validateBody(UpdateProfileBody), h(async (req, res) => {
  res.json({ user: await auth.updateProfile(me(req).id, body(req)) });
}));

// A saved home (victim) or base (volunteer), placed on a map.
api.put('/auth/me/location', validateBody(HomeLocationBody), h(async (req, res) => {
  res.json({ user: await auth.setHomeLocation(me(req).id, body(req)) });
}));

api.delete('/auth/me/location', h(async (req, res) => {
  res.json({ user: await auth.setHomeLocation(me(req).id, null) });
}));

// ========================================================= reference ======
// One call, cached by the client, replacing several lookup endpoints.
api.get('/reference', h(async (_req, res) => {
  const [categories, skills, activeDisaster, categorySkills] = await Promise.all([
    q<any>('SELECT id, code, name, icon_key, color_key FROM request_categories ORDER BY sort_order'),
    q<any>('SELECT id, code, name FROM skills ORDER BY name'),
    q1<any>(
      `SELECT d.*, ${repo.DISASTER_STATE_SQL} AS state FROM disasters d
        WHERE d.start_date <= UTC_TIMESTAMP(3)
          AND (d.end_date IS NULL OR d.end_date > UTC_TIMESTAMP(3))
        ORDER BY d.severity DESC LIMIT 1`),
    q<any>(`SELECT cs.category_id, s.name FROM category_skills cs JOIN skills s ON s.id = cs.skill_id
             ORDER BY s.name`),
  ]);
  res.json({
    categories: categories.map(c => ({
      id: c.id, code: c.code, name: c.name, iconKey: c.icon_key, colorKey: c.color_key,
      // The skills that help with this kind of request.
      skills: categorySkills.filter(cs => cs.category_id === c.id).map(cs => cs.name),
    })),
    districts: KERALA_DISTRICTS,
    // Where a map opens when there is no pin yet.
    districtCentres: DISTRICT_COORDS,
    skills,
    activeDisaster: activeDisaster ? admin.toDisasterDto(activeDisaster) : null,
    // Where the app sends an SOS by text when it has no data. Public: it is a helpline.
    sosSmsNumber: env.sms.number || null,
  });
}));

// ========================================================= volunteer ======
api.get('/volunteer/profile', requireRole('VOLUNTEER'), h(async (req, res) => {
  res.json(await volunteers.getProfile(me(req).id));
}));

api.put('/volunteer/profile', requireRole('VOLUNTEER'), validateBody(UpdateVolunteerProfileBody),
  h(async (req, res) => {
    res.json(await volunteers.updateProfile(me(req), body(req)));
  }));

// =============================================================== geo ======
// Which district a device fix falls in, so the request form can fill the
// district in for the victim. The centroid table stays on the server, the one
// place it is defined. Authenticated like everything else: it is only ever
// called from inside the application.
api.get('/geo/locate', validateQuery(LocateQuery), h(async (req, res) => {
  const { lat, lng } = query<{ lat: number; lng: number }>(req);
  res.json(nearestDistrict(lat, lng));
}));

// The district a point is really in, and a readable name for it — from the
// map data when it can be reached, from the district table when it cannot.
api.get('/geo/reverse', validateQuery(LocateQuery), h(async (req, res) => {
  const { lat, lng } = query<{ lat: number; lng: number }>(req);
  res.json(await geocoder.reverse(lat, lng));
}));

// Places in Kerala by name, for dropping a pin on a landmark. Empty, not an
// error, when the geocoder cannot be reached.
api.get('/geo/search', validateQuery(GeoSearchQuery), h(async (req, res) => {
  res.json({ items: await geocoder.search(query<{ q: string }>(req).q) });
}));

// ========================================================== requests ======
api.get('/requests', validateQuery(ListRequestsQuery), h(async (req, res) => {
  const u = me(req);
  const f = query<any>(req);

  // Scope is role-validated: a victim cannot ask for scope=all and read
  // everyone's requests by changing a query parameter. 403, not 401 — the
  // caller IS authenticated, they are simply not permitted this scope.
  if (f.scope === 'all' && u.role !== 'ADMIN') {
    throw forbidden('Only an administrator can list all requests.');
  }
  if ((f.scope === 'available' || f.scope === 'assigned') &&
      u.role !== 'VOLUNTEER' && u.role !== 'ADMIN') {
    throw forbidden('Only a volunteer can use that scope.');
  }

  // Measure from where the caller actually is, if they shared it; otherwise
  // from their saved base, otherwise from the centre of their district.
  const origin = f.nearLat != null && f.nearLng != null
    ? { lat: f.nearLat as number, lng: f.nearLng as number, kind: 'LIVE' as const }
    : originFor(u);
  const { items, total, counts } = await repo.list({
    scope: f.scope, userId: u.id, status: f.status, categoryCode: f.categoryCode,
    urgency: f.urgency, search: f.q, sort: f.sort,
    originLat: origin.lat, originLng: origin.lng,
    // A volunteer's skills are matched against every request they are shown.
    matchFor: u.role === 'VOLUNTEER' ? u.id : undefined,
    withinKm: f.withinKm, matchOnly: f.matchOnly,
    limit: f.pageSize, offset: (f.page - 1) * f.pageSize,
  });

  res.json({
    items: items.map(r => reqs.toDto(r, u)),
    page: f.page, pageSize: f.pageSize, total, counts,
    // What the distances are measured from, so the screen can say.
    origin: { kind: origin.kind },
  });
}));

api.post('/requests', requireRole('VICTIM', 'ADMIN'), validateBody(CreateRequestBody), h(async (req, res) => {
  const out = await reqs.create(me(req), body(req));
  res.status(201).json(out);
}));

api.get('/requests/:id', h(async (req, res) => {
  const u = me(req);
  const id = Number(req.params.id);
  const row = Number.isFinite(id)
    ? await repo.findById(id)
    : await repo.findByReference(String(req.params.id));
  if (!row) throw notFound('Request not found.');

  // Ownership. A victim cannot read another victim's request, an unassigned
  // volunteer cannot read one they have not accepted.
  const allowed =
    u.role === 'ADMIN' ||
    row.victim_id === u.id ||
    row.volunteer_id === u.id ||
    (u.role === 'VOLUNTEER' && row.status === 'SUBMITTED');
  if (!allowed) throw notFound('Request not found.');

  if (u.role === 'VOLUNTEER') {
    const m = await repo.matchedSkills(row.id, u.id);
    row.matched_skills = m.length ? m.join('|') : null;
  }

  const request = reqs.toDto(row, u);
  res.json({
    request,
    timeline: (await repo.timeline(row.id)).map((e: any) => ({
      id: e.id, fromStatus: e.from_status, toStatus: e.to_status,
      // The victim's own entries would name them before acceptance.
      actorName: !request.victim && e.actor_id === row.victim_id ? null : e.actor_name,
      actorRole: e.actor_role, reason: e.reason,
      occurredAt: new Date(e.occurred_at).toISOString(),
    })),
  });
}));

api.post('/requests/:id/cancel', validateBody(CancelRequestBody), h(async (req, res) => {
  res.json(await reqs.cancel(me(req), Number(req.params.id), body<any>(req).reason));
}));

api.post('/requests/:id/claim', requireApprovedVolunteer, h(async (req, res) => {
  res.status(201).json(await reqs.claim(me(req), Number(req.params.id)));
}));

api.post('/requests/:id/feedback', requireRole('VICTIM'), validateBody(CreateFeedbackBody), h(async (req, res) => {
  res.status(201).json(await reqs.addFeedback(me(req), Number(req.params.id), body(req)));
}));

// ======================================================= assignments ======
api.patch('/assignments/:id', validateBody(UpdateAssignmentBody), h(async (req, res) => {
  res.json(await reqs.updateAssignment(me(req), Number(req.params.id), body(req)));
}));

// =============================================================== sms ======
// The gateway phone forwards every text it receives here. It has no session, so
// it proves itself with the key in the webhook URL it was set up with. Hashing
// both sides gives timingSafeEqual the equal lengths it needs.
const sha256 = (s: string) => createHash('sha256').update(s).digest();
const fromGateway: RequestHandler = (req, _res, next) =>
  next(env.sms.inboundKey && timingSafeEqual(sha256(String(req.query.key ?? '')), sha256(env.sms.inboundKey))
    ? undefined
    : unauthorized('Unknown SMS gateway.'));

api.post('/sms/inbound', fromGateway, validateBody(sms.InboundBody), h(async (req, res) => {
  const { event, payload } = body<z.infer<typeof sms.InboundBody>>(req);
  const from = payload.sender ?? payload.phoneNumber;
  if (event === 'sms:received' && from && payload.message) await sms.inbound(from, payload.message);
  res.json({ ok: true });
}));

// ====================================================== notifications =====
api.get('/notifications', h(async (req, res) => {
  const u = me(req);
  const items = await q<any>(
    `SELECT id, type, title, body, target_url, read_at, created_at
       FROM notifications WHERE recipient_id = ?
      ORDER BY created_at DESC LIMIT 50`,
    [u.id],
  );
  const unread = await q1<{ n: number }>(
    `SELECT COUNT(*) n FROM notifications WHERE recipient_id = ? AND read_at IS NULL`, [u.id]);
  res.json({
    items: items.map(n => ({
      id: n.id, type: n.type, title: n.title, body: n.body,
      targetUrl: n.target_url,
      readAt: n.read_at ? new Date(n.read_at).toISOString() : null,
      createdAt: new Date(n.created_at).toISOString(),
    })),
    unread: Number(unread?.n ?? 0),
  });
}));

api.post('/notifications/read', h(async (req, res) => {
  const u = me(req);
  await q(`UPDATE notifications SET read_at = UTC_TIMESTAMP(3)
            WHERE recipient_id = ? AND read_at IS NULL`, [u.id]);
  res.json({ ok: true });
}));

// ========================================================= dashboards =====
api.get('/dashboard/victim',    requireRole('VICTIM', 'ADMIN'),    h(async (req, res) => res.json(await admin.victimDashboard(me(req)))));
api.get('/dashboard/volunteer', requireRole('VOLUNTEER', 'ADMIN'), h(async (req, res) => res.json(await admin.volunteerDashboard(me(req)))));
api.get('/dashboard/admin',     requireRole('ADMIN'),              h(async (_req, res) => res.json(await admin.adminDashboard())));
api.get('/dashboard/donor',     requireRole('DONOR'),              h(async (req, res) => res.json(await donationsService.donorDashboard(me(req)))));
api.get('/map',                 requireRole('ADMIN'),              h(async (_req, res) => res.json(await admin.operationsMap())));

// ============================================================== admin =====
api.get('/users', requireRole('ADMIN'), validateQuery(ListUsersQuery), h(async (req, res) => {
  const f = query<any>(req);
  const out = await admin.listUsers(f);
  res.json({ items: out.items, page: f.page, pageSize: f.pageSize, total: out.total, counts: out.counts });
}));

api.post('/users/:id/volunteer-approval', requireRole('ADMIN'), validateBody(VolunteerApprovalBody), h(async (req, res) => {
  res.json(await admin.decideVolunteer(me(req), Number(req.params.id), body<any>(req).decision));
}));

api.post('/users/:id/active', requireRole('ADMIN'), validateBody(SetUserActiveBody), h(async (req, res) => {
  res.json(await admin.setUserActive(me(req), Number(req.params.id), body<any>(req).isActive));
}));

api.post('/requests/:id/assign', requireRole('ADMIN'), h(async (req, res) => {
  const volunteerId = Number(req.body?.volunteerId);
  if (!Number.isFinite(volunteerId)) throw badRequest('Choose a volunteer.');
  const v = await q1<any>(
    `SELECT u.id, u.full_name, u.role, u.phone, u.email, u.district, vp.approval_status
       FROM users u JOIN volunteer_profiles vp ON vp.user_id = u.id
      WHERE u.id = ? AND u.role = 'VOLUNTEER' AND vp.approval_status = 'APPROVED'
        AND u.is_active = TRUE`,
    [volunteerId],
  );
  if (!v) throw badRequest('That volunteer is not available for assignment.');
  // Same claim service, so the admin path is protected by the same guarantee.
  const requestId = idParam(req);
  const out = await reqs.claim(
    { id: v.id, role: 'VOLUNTEER', fullName: v.full_name, email: v.email,
      phone: v.phone, district: v.district, approvalStatus: 'APPROVED' },
    requestId,
    me(req),
  );
  // claim() audits the volunteer receiving the contact details; this records
  // that it was an administrator who made the decision.
  await repo.addAudit(null, me(req).id, 'request.assign', 'request', requestId, true,
    `Assigned ${v.full_name}`);
  res.status(201).json(out);
}));

api.get('/disasters', h(async (_req, res) => res.json({ items: await admin.listDisasters() })));

api.post('/disasters', requireRole('ADMIN'), validateBody(CreateDisasterBody), h(async (req, res) => {
  res.status(201).json(await admin.createDisaster(me(req), body(req)));
}));

api.put('/disasters/:id', requireRole('ADMIN'), validateBody(UpdateDisasterBody), h(async (req, res) => {
  res.json(await admin.updateDisaster(me(req), idParam(req), body(req)));
}));

api.post('/disasters/:id/resolve', requireRole('ADMIN'), h(async (req, res) => {
  res.json(await admin.resolveDisaster(me(req), idParam(req)));
}));

// Approved volunteers for the assign dialog; with ?requestId, ranked against
// that request by matching skills, workload and distance.
api.get('/volunteers', requireRole('ADMIN'), h(async (req, res) => {
  const requestId = req.query.requestId != null ? Number(req.query.requestId) : null;
  if (requestId != null && !Number.isFinite(requestId)) throw badRequest('requestId must be a number.');
  res.json({ items: await volunteers.candidatesFor(requestId) });
}));

// ================================================= logistics, donations =====
api.use(logistics);
api.use(donations);
api.use(reports);
