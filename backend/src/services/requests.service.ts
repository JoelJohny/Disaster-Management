import { tx, q1, exec } from '../db/pool.js';
import type { PoolConnection } from 'mysql2/promise';
import * as repo from '../repositories/requests.repo.js';
import { coordsFor, haversineKm, nearestDistrict, originFor } from '../lib/geo.js';
import { badRequest, conflict, forbidden, notFound, validation } from '../lib/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { sendSms, type Sms } from '../lib/sms.js';
import type { CreateRequestBody, RequestDto, RequestStatus } from '@drms/contracts';

/**
 * The permitted state machine. Enforced on the server, so hiding a button in
 * the UI is convenience and THIS is the actual rule.
 */
const TRANSITIONS: Record<RequestStatus, RequestStatus[]> = {
  SUBMITTED:   ['ASSIGNED', 'CANCELLED'],
  ASSIGNED:    ['IN_PROGRESS', 'SUBMITTED', 'CANCELLED'],  // back to SUBMITTED = released
  IN_PROGRESS: ['COMPLETED', 'SUBMITTED'],
  COMPLETED:   [],
  CANCELLED:   [],
};

export function assertTransition(from: RequestStatus, to: RequestStatus) {
  if (!TRANSITIONS[from].includes(to)) {
    throw badRequest(
      `Cannot move a request from ${from.replace('_', ' ')} to ${to.replace('_', ' ')}.`,
      'ILLEGAL_TRANSITION',
    );
  }
}

/**
 * Decide what the viewer is allowed to SEE, and shape the row accordingly.
 *
 * Victim contact details are withheld from a volunteer until that volunteer has
 * accepted the request. The queue is a list of isolated households identified
 * by location and telephone number; it is not browsing material.
 */
export function toDto(row: repo.RequestRow, viewer: AuthUser): RequestDto {
  const isOwner = row.victim_id === viewer.id;
  const isAdmin = viewer.role === 'ADMIN';
  const isAssignedVolunteer = row.volunteer_id === viewer.id;
  const maySeeVictim = isOwner || isAdmin || isAssignedVolunteer;

  const active = row.assignment_status === 'ASSIGNED' || row.assignment_status === 'IN_PROGRESS';

  return {
    id: row.id,
    reference: row.reference,
    categoryCode: row.category_code as any,
    categoryName: row.category_name,
    urgency: row.urgency,
    status: row.status,
    description: row.description,
    // The typed landmark is often the address itself, so it waits for acceptance too.
    locationText: maySeeVictim ? row.location_text : null,
    district: row.district,
    peopleCount: row.people_count,
    source: row.source,
    submittedAt: new Date(row.submitted_at).toISOString(),
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    disasterTitle: row.disaster_title,
    distanceKm: row.distance_km ?? null,

    // Everyone may know whether a precise fix exists; only those entitled to
    // the victim's identity may have the point itself.
    locationSource: row.location_source,
    location: maySeeVictim
      ? { latitude: row.latitude, longitude: row.longitude, accuracyM: row.gps_accuracy_m }
      : null,

    victim: maySeeVictim
      ? { id: row.victim_id, fullName: row.victim_name, phone: row.victim_phone }
      : null,

    volunteer: row.volunteer_id
      ? {
          id: row.volunteer_id,
          fullName: row.volunteer_name!,
          phone: maySeeVictim || isAssignedVolunteer ? row.volunteer_phone! : '',
          ratingAvg: row.volunteer_rating,
        }
      : null,

    assignment: row.assignment_id
      ? {
          id: row.assignment_id,
          status: row.assignment_status as any,
          progressPct: row.progress_pct ?? 0,
          hoursLogged: row.hours_logged,
          completionNotes: row.completion_notes,
        }
      : null,

    hasFeedback: Boolean(row.has_feedback),

    skillMatch: viewer.role === 'VOLUNTEER'
      ? (row.matched_skills ? row.matched_skills.split('|') : [])
      : null,

    permissions: {
      canCancel: isOwner && row.status === 'SUBMITTED',
      canClaim:
        viewer.role === 'VOLUNTEER' &&
        viewer.approvalStatus === 'APPROVED' &&
        row.status === 'SUBMITTED',
      canUpdateStatus: isAssignedVolunteer && active,
      canLeaveFeedback: isOwner && row.status === 'COMPLETED' && !row.has_feedback,
    },
  };
}

export async function create(
  user: AuthUser,
  input: Omit<CreateRequestBody, 'source'> & { source: CreateRequestBody['source'] | 'SMS' },
) {
  // A device fix or a map pin when there is one, the district centre when
  // there is not — and the row records which, so nobody mistakes an
  // approximation for a doorstep.
  const hasPoint = input.latitude != null && input.longitude != null;
  if (hasPoint && !nearestDistrict(input.latitude!, input.longitude!).inServiceArea) {
    throw validation({ latitude: 'That location is outside the area this service covers.' });
  }
  const { lat, lng } = hasPoint
    ? { lat: input.latitude!, lng: input.longitude! }
    : coordsFor(input.district);
  const locationSource = !hasPoint ? 'DISTRICT' : input.locationSource === 'PIN' ? 'PIN' : 'GPS';
  // Only a device fix has an accuracy; a pin is where the person put it.
  const accuracyM = locationSource === 'GPS' ? Math.round(input.accuracyM!) : null;

  const category = await q1<{ id: number }>(
    'SELECT id FROM request_categories WHERE code = ?',
    [input.categoryCode],
  );
  if (!category) throw badRequest('Unknown request category.');

  // Attach to whichever active disaster event covers this point.
  const disaster = await repo.findCoveringDisaster(lat, lng);

  // The account always has a phone number, which is why SOS can post without one.
  const contactPhone = input.contactPhone ?? user.phone;

  // Numbering is serialised by a named lock, held until the commit: two submissions
  // in the same instant would otherwise read the same maximum, and the unique index
  // would turn one of them, perhaps an SOS, into a 500. Retrying instead needs one
  // attempt per simultaneous submission, which a flood exhausts.
  const out = await tx(async c => {
    // One emergency can arrive twice: saved on the phone and also sent by text, or
    // a gateway retrying its webhook. Two requests would send two boats to one house.
    if (input.source !== 'WEB') {
      const [dup]: any = await c.execute(
        `SELECT id, reference FROM requests
          WHERE user_id = ? AND source IN ('SOS','SMS')
            AND status IN ('SUBMITTED','ASSIGNED','IN_PROGRESS')
            AND submitted_at > UTC_TIMESTAMP(3) - INTERVAL 30 MINUTE
          ORDER BY id DESC LIMIT 1`,
        [user.id],
      );
      if (dup[0]) return { id: dup[0].id as number, reference: dup[0].reference as string, duplicate: true, texts: [] };
    }

    const reference = await repo.nextReference(c);

    const [res]: any = await c.execute(
      `INSERT INTO requests
         (reference, user_id, disaster_id, category_id, urgency, status, description,
          location_text, district, latitude, longitude, location_source, gps_accuracy_m,
          people_count, contact_phone, source)
       VALUES (?, ?, ?, ?, ?, 'SUBMITTED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        reference, user.id, disaster?.id ?? null, category.id, input.urgency,
        input.description, input.locationText, input.district, lat, lng,
        locationSource, accuracyM, input.peopleCount, contactPhone, input.source,
      ],
    );
    const id = res.insertId as number;

    await repo.addStatusEvent(c, id, null, 'SUBMITTED', user.id, user.role);
    await repo.addAudit(c, user.id, 'request.create', 'request', id, false, reference);
    const texts = await alertMatchingVolunteers(c, {
      id, reference, categoryId: category.id, urgency: input.urgency, lat, lng,
    });

    return { id, reference, duplicate: false, texts };
  }, 'request_reference');

  // After the commit: a text must never go out for a request that rolled back.
  for (const t of out.texts) void sendSms(t.to, t.text);
  return { id: out.id, reference: out.reference, duplicate: out.duplicate };
}

/**
 * Tell every approved volunteer whose skills suit a new request, and whose
 * service radius reaches it, that it exists — so the doctor hears about the
 * medical case and the boat operator about the rescue, rather than both
 * scrolling one undifferentiated list.
 *
 * Written in the request's own transaction: a committed request always has its
 * alerts, and a rolled-back one never sends any. The alert names the category,
 * urgency and distance only; the victim's identity still waits for acceptance.
 *
 * A critical request also goes to each of them by text, for a volunteer whose
 * phone has a signal but no data. Returned rather than sent, so the caller can
 * send them once the transaction has committed.
 */
// shortcut: every matched volunteer is texted for every critical request; a SIM allows 100 texts a day, so a large flood needs a bulk SMS provider.
async function alertMatchingVolunteers(
  c: PoolConnection,
  r: { id: number; reference: string; categoryId: number; urgency: string; lat: number; lng: number },
): Promise<Sms[]> {
  const texts: Sms[] = [];
  const [rows]: any = await c.execute(
    `SELECT u.id, u.phone, u.district, u.home_latitude, u.home_longitude, vp.service_radius_km,
            rc.name AS category_name,
            GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR ', ') AS skills
       FROM users u
       JOIN volunteer_profiles vp ON vp.user_id = u.id AND vp.approval_status = 'APPROVED'
       JOIN volunteer_skills vs   ON vs.user_id = u.id
       JOIN category_skills cs    ON cs.skill_id = vs.skill_id AND cs.category_id = ?
       JOIN skills s              ON s.id = vs.skill_id
       JOIN request_categories rc ON rc.id = cs.category_id
      WHERE u.role = 'VOLUNTEER' AND u.is_active = TRUE
      GROUP BY u.id, u.phone, u.district, u.home_latitude, u.home_longitude, vp.service_radius_km, rc.name`,
    [r.categoryId],
  );
  for (const v of rows) {
    // From the volunteer's saved base, or their district centre without one.
    const home = originFor({
      district: v.district,
      homeLat: v.home_latitude != null ? Number(v.home_latitude) : null,
      homeLng: v.home_longitude != null ? Number(v.home_longitude) : null,
    });
    const km = haversineKm(home.lat, home.lng, r.lat, r.lng);
    if (km > v.service_radius_km) continue;
    await repo.addNotification(
      c, v.id, 'REQUEST_MATCH', 'A request matches your skills',
      `${r.reference}: ${v.category_name} (${r.urgency.toLowerCase()}), about ${Math.max(1, Math.round(km))} km away. ` +
      `Your skills: ${v.skills}.`,
      `/requests/${r.id}`,
    );
    if (r.urgency === 'CRITICAL') {
      texts.push({
        to: v.phone,
        text: `DisasterAid ${r.reference}: ${v.category_name} (critical), about ${Math.max(1, Math.round(km))} km away. ` +
              `Reply YES ${r.id} to accept.`,
      });
    }
  }
  return texts;
}

/**
 * *** THE ATOMIC CLAIM ***
 *
 * Two layers, deliberately:
 *
 *  1. A conditional UPDATE inside a transaction. `WHERE status='SUBMITTED'`
 *     means the second caller updates zero rows and loses cleanly, which is
 *     what lets us name the winner in the error message.
 *
 *  2. The UNIQUE index on the generated column. Even if a future code path
 *     skips step 1 entirely — an admin screen, a script, somebody in Adminer —
 *     the database still refuses the second active assignment with errno 1062.
 *
 * Step 1 gives a good message. Step 2 is what makes the rule TRUE.
 *
 * `dispatcher` is the administrator when this is an assignment rather than a
 * volunteer accepting: they are recorded as the one who made it happen.
 */
export async function claim(user: AuthUser, requestId: number, dispatcher?: AuthUser) {
  const actor = dispatcher ?? user;
  const texts: Sms[] = [];
  try {
    const out = await tx(async c => {
      texts.length = 0;   // a deadlock retry starts again
      // SELECT ... FOR UPDATE serialises concurrent claimers on this row.
      const [rows]: any = await c.execute(
        'SELECT id, status, user_id, reference, source, contact_phone FROM requests WHERE id = ? FOR UPDATE',
        [requestId],
      );
      const req = rows[0];
      if (!req) throw notFound('That request no longer exists.');

      if (req.status !== 'SUBMITTED') {
        const [w]: any = await c.execute(
          `SELECT u.full_name FROM assignments a JOIN users u ON u.id = a.volunteer_id
            WHERE a.request_id = ? AND a.status IN ('ASSIGNED','IN_PROGRESS') LIMIT 1`,
          [requestId],
        );
        const winner = w[0]?.full_name?.split(' ')[0];
        throw conflict(
          winner ? `Already accepted by ${winner}.` : 'This request has already been accepted.',
          'ALREADY_CLAIMED',
        );
      }

      await c.execute(
        `UPDATE requests SET status = 'ASSIGNED' WHERE id = ? AND status = 'SUBMITTED'`,
        [requestId],
      );

      const [ins]: any = await c.execute(
        `INSERT INTO assignments (request_id, volunteer_id, status, assigned_by)
         VALUES (?, ?, 'ASSIGNED', ?)`,
        [requestId, user.id, dispatcher?.id ?? null],
      );

      await repo.addStatusEvent(c, requestId, 'SUBMITTED', 'ASSIGNED', actor.id, actor.role,
        dispatcher ? `Assigned to ${user.fullName}` : undefined);
      await repo.addNotification(
        c, req.user_id, 'REQUEST_ASSIGNED', 'Volunteer assigned',
        dispatcher
          ? `${user.fullName} has been assigned to your request ${req.reference}.`
          : `${user.fullName} has accepted your request ${req.reference}.`,
        `/requests/${requestId}`,
      );
      // Accepting a request discloses the victim's name, phone and address.
      await repo.addAudit(c, user.id, 'request.claim', 'request', requestId, true,
        'Contact details released on claim');

      // They reached us by text, so the answer goes by text: the app may be out of reach.
      if (req.source === 'SMS') {
        texts.push({
          to: req.contact_phone,
          text: `DisasterAid ${req.reference}: ${user.fullName} ${dispatcher ? 'has been assigned to' : 'has accepted'} your SOS ` +
                `and will call you from ${user.phone}.`,
        });
      }

      return { assignmentId: ins.insertId as number };
    });
    for (const t of texts) void sendSms(t.to, t.text);
    return out;
  } catch (e: any) {
    // The database backstop fired: somebody beat us between the check and the insert.
    if (e?.errno === 1062) {
      throw conflict('This request has already been accepted.', 'ALREADY_CLAIMED');
    }
    if (e?.errno === 1213 || e?.errno === 1205) {
      throw conflict('The system is busy. Please try again.', 'LOCK_TIMEOUT');
    }
    throw e;
  }
}

export async function updateAssignment(
  user: AuthUser,
  assignmentId: number,
  input: { action: string; progressPct?: number; hoursLogged?: number; completionNotes?: string },
) {
  return tx(async c => {
    const [rows]: any = await c.execute(
      `SELECT a.*, r.status AS request_status, r.user_id AS victim_id, r.reference
         FROM assignments a JOIN requests r ON r.id = a.request_id
        WHERE a.id = ? FOR UPDATE`,
      [assignmentId],
    );
    const a = rows[0];
    if (!a) throw notFound('Assignment not found.');
    if (a.volunteer_id !== user.id && user.role !== 'ADMIN') {
      throw forbidden('This task is not assigned to you.');
    }

    const from: RequestStatus = a.request_status;

    if (input.action === 'START') {
      assertTransition(from, 'IN_PROGRESS');
      await c.execute(
        `UPDATE assignments SET status='IN_PROGRESS', started_at=UTC_TIMESTAMP(3), progress_pct=? WHERE id=?`,
        [input.progressPct ?? 10, assignmentId],
      );
      await c.execute(`UPDATE requests SET status='IN_PROGRESS' WHERE id=?`, [a.request_id]);
      await repo.addStatusEvent(c, a.request_id, from, 'IN_PROGRESS', user.id, user.role);
      await repo.addAudit(c, user.id, 'assignment.start', 'request', a.request_id, false, a.reference);
      return { status: 'IN_PROGRESS' };
    }

    if (input.action === 'PROGRESS') {
      if (a.status !== 'IN_PROGRESS') throw badRequest('Start the task before recording progress.');
      await c.execute(`UPDATE assignments SET progress_pct=? WHERE id=?`,
        [input.progressPct ?? 0, assignmentId]);
      return { status: 'IN_PROGRESS' };
    }

    if (input.action === 'COMPLETE') {
      assertTransition(from, 'COMPLETED');
      await c.execute(
        `UPDATE assignments
            SET status='COMPLETED', progress_pct=100, hours_logged=?, completion_notes=?,
                completed_at=UTC_TIMESTAMP(3)
          WHERE id=?`,
        [input.hoursLogged ?? 0, input.completionNotes ?? null, assignmentId],
      );
      await c.execute(
        `UPDATE requests SET status='COMPLETED', completed_at=UTC_TIMESTAMP(3) WHERE id=?`,
        [a.request_id],
      );
      // Keep the volunteer's running totals in step with the assignment rows.
      await c.execute(
        `UPDATE volunteer_profiles
            SET hours_logged = hours_logged + ?, completed_count = completed_count + 1
          WHERE user_id = ?`,
        [input.hoursLogged ?? 0, a.volunteer_id],
      );
      await repo.addStatusEvent(c, a.request_id, from, 'COMPLETED', user.id, user.role);
      await repo.addNotification(
        c, a.victim_id, 'REQUEST_COMPLETED', 'Request completed',
        `${a.reference} was completed. You can now leave feedback.`, `/requests/${a.request_id}`,
      );
      await repo.addAudit(c, user.id, 'assignment.complete', 'request', a.request_id, false,
        `${a.reference}, ${input.hoursLogged ?? 0} h`);
      return { status: 'COMPLETED' };
    }

    if (input.action === 'RELEASE') {
      assertTransition(from, 'SUBMITTED');
      // Setting the assignment inactive clears the generated column, which
      // releases the unique index and returns the request to the pool.
      await c.execute(
        `UPDATE assignments SET status='RELEASED', released_at=UTC_TIMESTAMP(3) WHERE id=?`,
        [assignmentId],
      );
      await c.execute(`UPDATE requests SET status='SUBMITTED' WHERE id=?`, [a.request_id]);
      await repo.addStatusEvent(c, a.request_id, from, 'SUBMITTED', user.id, user.role,
        'Released back to the pool');
      // Their last notification said someone was coming; that is no longer true.
      await repo.addNotification(
        c, a.victim_id, 'REQUEST_RELEASED', 'Volunteer released your request',
        `${a.reference} is back in the pool, so another volunteer can accept it.`,
        `/requests/${a.request_id}`,
      );
      await repo.addAudit(c, user.id, 'assignment.release', 'request', a.request_id, false, a.reference);
      return { status: 'SUBMITTED' };
    }

    throw badRequest('Unknown action.');
  });
}

export async function cancel(user: AuthUser, requestId: number, reason?: string) {
  return tx(async c => {
    const [rows]: any = await c.execute(
      'SELECT id, status, user_id, reference FROM requests WHERE id = ? FOR UPDATE',
      [requestId],
    );
    const r = rows[0];
    if (!r) throw notFound('Request not found.');
    if (r.user_id !== user.id && user.role !== 'ADMIN') {
      throw forbidden('You can only cancel your own requests.');
    }
    assertTransition(r.status, 'CANCELLED');

    await c.execute(
      `UPDATE requests SET status='CANCELLED', cancelled_at=UTC_TIMESTAMP(3) WHERE id=?`,
      [requestId],
    );
    // A volunteer on the way must be stood down, or the task stays on their
    // list for ever with buttons that can only fail.
    const [active]: any = await c.execute(
      `SELECT id, volunteer_id FROM assignments
        WHERE request_id = ? AND status IN ('ASSIGNED','IN_PROGRESS') FOR UPDATE`,
      [requestId],
    );
    for (const a of active) {
      await c.execute(
        `UPDATE assignments SET status='RELEASED', released_at=UTC_TIMESTAMP(3) WHERE id=?`, [a.id]);
      await repo.addNotification(
        c, a.volunteer_id, 'REQUEST_CANCELLED', 'Request cancelled',
        `${r.reference} was cancelled, so you no longer need to go.`, '/volunteer/my-tasks',
      );
    }
    await repo.addStatusEvent(c, requestId, r.status, 'CANCELLED', user.id, user.role, reason);
    await repo.addAudit(c, user.id, 'request.cancel', 'request', requestId, false, reason);
    return { status: 'CANCELLED' };
  });
}

export async function addFeedback(
  user: AuthUser,
  requestId: number,
  input: { rating: number; comments?: string; contactPermission: boolean },
) {
  const row = await repo.findById(requestId);
  if (!row) throw notFound('Request not found.');
  if (row.victim_id !== user.id) throw forbidden('You can only rate your own requests.');
  if (row.status !== 'COMPLETED') throw badRequest('You can only rate a completed request.');

  try {
    await exec(
      `INSERT INTO feedback (request_id, user_id, volunteer_id, rating, comments, contact_permission)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [requestId, user.id, row.volunteer_id, input.rating, input.comments ?? null,
       input.contactPermission],
    );
  } catch (e: any) {
    // UNIQUE(request_id) — "one rating per request" is a database rule, not an
    // if-statement in this service.
    if (e?.errno === 1062) throw conflict('Feedback already submitted for this request.', 'DUPLICATE_FEEDBACK');
    throw e;
  }
  await repo.addAudit(null, user.id, 'feedback.create', 'request', requestId, false,
    `${input.rating} of 5`);

  if (row.volunteer_id) {
    await exec(
      `UPDATE volunteer_profiles vp
          SET rating_count = (SELECT COUNT(*) FROM feedback f WHERE f.volunteer_id = vp.user_id),
              rating_avg   = (SELECT AVG(f.rating) FROM feedback f WHERE f.volunteer_id = vp.user_id)
        WHERE vp.user_id = ?`,
      [row.volunteer_id],
    );
  }
  return { ok: true };
}
