import { z } from 'zod';
import { CreateRequestBody } from '@drms/contracts';
import { q1 } from '../db/pool.js';
import { nearestDistrict } from '../lib/geo.js';
import { AppError } from '../lib/errors.js';
import { sendSms } from '../lib/sms.js';
import { userByPhone } from '../middleware/auth.js';
import * as reqs from './requests.service.js';

/** What SMS Gateway for Android posts for each text it receives. */
export const InboundBody = z.object({
  event: z.string(),
  payload: z.object({
    message: z.string().max(2000).optional(),
    // Newer versions of the app call the sender `sender`; older ones `phoneNumber`.
    sender: z.string().max(40).optional(),
    phoneNumber: z.string().max(40).optional(),
  }),
});

export type ParsedText =
  | { kind: 'SOS'; lat: number | null; lng: number | null; accuracyM: number | null; note: string }
  | { kind: 'YES'; requestId: number }
  | { kind: 'OTHER' };

/**
 * "SOS 10.10040,76.35700 14m four of us on the roof" — the app writes up to the
 * accuracy, the person may add their own words after it. A bare "SOS" typed by
 * hand is an SOS too; it is placed as an online SOS without a fix would be.
 */
const SOS = /^\s*SOS\b[\s:,.-]*(?:(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)(?:\s*±?(\d{1,6})\s*m\b)?)?[\s,.:-]*([\s\S]*)$/i;
const YES = /^\s*YES\s+#?(\d{1,10})\b/i;

export function parse(text: string): ParsedText {
  const yes = YES.exec(text);
  if (yes) return { kind: 'YES', requestId: Number(yes[1]) };
  const sos = SOS.exec(text);
  if (!sos) return { kind: 'OTHER' };
  const [, lat, lng, acc, note] = sos;
  return {
    kind: 'SOS',
    lat: lat != null ? Number(lat) : null,
    lng: lng != null ? Number(lng) : null,
    accuracyM: acc != null ? Number(acc) : null,
    note: note.trim().replace(/\s+/g, ' '),
  };
}

/** One text, already proven to come from our gateway. Every answer goes back by text. */
export async function inbound(from: string, text: string): Promise<void> {
  const m = parse(text);
  if (m.kind === 'SOS') return sos(from, m);
  if (m.kind === 'YES') return accept(from, m.requestId);
  // Only people with an account get the help text: never argue with another machine.
  if (await userByPhone(from)) {
    await sendSms(from, 'DisasterAid: to ask for help, text SOS and what you need. ' +
      'Volunteers: reply YES and the request number to accept it.');
  }
}

async function sos(from: string, m: Extract<ParsedText, { kind: 'SOS' }>) {
  const user = await userByPhone(from, 'VICTIM');
  if (!user) {
    // shortcut: only registered victims can raise an SOS by text; let admins create walk-in accounts if strangers must be served.
    return sendSms(from, 'DisasterAid: this number is not registered, so we cannot file an SOS for it. ' +
      'If you are in danger, call 112.');
  }

  const base = {
    categoryCode: 'RESCUE', urgency: 'CRITICAL', peopleCount: 1, source: 'SOS',
    description: m.note.length >= 10
      ? m.note.slice(0, 2000)
      : `Emergency SOS sent by text message. ${m.note ? `The text said: "${m.note}".` : 'No further detail was given.'}`,
  };
  const area = m.lat != null && m.lng != null ? nearestDistrict(m.lat, m.lng) : null;
  // Best first, as the SOS button does: the phone's fix, the saved home, the district centre.
  const places = [
    area?.inServiceArea && {
      latitude: m.lat, longitude: m.lng, district: area.district,
      ...(m.accuracyM != null ? { locationSource: 'GPS', accuracyM: m.accuracyM } : { locationSource: 'PIN' }),
      locationText: 'SOS by text: the phone\'s location',
    },
    user.homeLat != null && user.homeLng != null && {
      latitude: user.homeLat, longitude: user.homeLng, locationSource: 'PIN', district: user.district,
      locationText: 'SOS by text: saved home',
    },
    { district: user.district, locationText: 'SOS by text: registered district' },
  ];

  for (const place of places) {
    if (!place) continue;
    const body = CreateRequestBody.safeParse({ ...base, ...place });
    if (!body.success) continue;
    const r = await reqs.create(user, { ...body.data, source: 'SMS' });
    if (r.duplicate) {
      return sendSms(from, `DisasterAid: we already have your SOS, ${r.reference}. Volunteers near you have been alerted.`);
    }
    return sendSms(from, `DisasterAid: SOS received, ${r.reference}. We are alerting volunteers near you; ` +
      'you will get a text when one accepts. Keep your phone on.' +
      ('latitude' in place ? '' : ' We could not tell where you are, so the volunteer will call you to find you.'));
  }
  throw new Error(`An SOS by text from user ${user.id} matched no valid place`);
}

async function accept(from: string, requestId: number) {
  const volunteer = await userByPhone(from, 'VOLUNTEER');
  if (!volunteer || volunteer.approvalStatus !== 'APPROVED') {
    return sendSms(from, 'DisasterAid: only approved volunteers can accept requests.');
  }
  try {
    await reqs.claim(volunteer, requestId);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return sendSms(from, `DisasterAid: ${e.message}`);
  }

  // Accepting is what entitles the volunteer to the victim's number and position.
  const r = await q1<any>(
    `SELECT r.reference, r.contact_phone, r.latitude, r.longitude, r.location_source, r.people_count,
            rc.name AS category
       FROM requests r JOIN request_categories rc ON rc.id = r.category_id
      WHERE r.id = ?`,
    [requestId],
  );
  await sendSms(from,
    `DisasterAid ${r.reference} is yours: ${r.category}, ${r.people_count} ` +
    `${r.people_count === 1 ? 'person' : 'people'}. Call ${r.contact_phone}. ` +
    `Map: https://maps.google.com/?q=${Number(r.latitude).toFixed(5)},${Number(r.longitude).toFixed(5)}` +
    (r.location_source === 'DISTRICT' ? ' (district centre only: call to find them).' : '.'));
}
