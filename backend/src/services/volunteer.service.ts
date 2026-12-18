import type { PoolConnection } from 'mysql2/promise';
import { q, q1, tx } from '../db/pool.js';
import { haversineKm, originFor } from '../lib/geo.js';
import { notFound, validation } from '../lib/errors.js';
import { addAudit } from '../repositories/requests.repo.js';
import type { AuthUser } from '../middleware/auth.js';
import type { UpdateVolunteerProfileBody } from '@drms/contracts';

/**
 * Replace a volunteer's skills with exactly `codes`. Unknown codes are refused
 * rather than silently dropped: a volunteer who ticked "Boat operator" and had
 * it vanish would never be alerted to a rescue.
 */
export async function setVolunteerSkills(c: PoolConnection, userId: number, codes: string[]) {
  const unique = [...new Set(codes)];
  let ids: number[] = [];
  if (unique.length) {
    const [rows]: any = await c.query('SELECT id, code FROM skills WHERE code IN (?)', [unique]);
    const known = new Set(rows.map((r: any) => r.code));
    const unknown = unique.filter(code => !known.has(code));
    if (unknown.length) throw validation({ skillCodes: `Unknown skill: ${unknown.join(', ')}` });
    ids = rows.map((r: any) => r.id);
  }
  await c.execute('DELETE FROM volunteer_skills WHERE user_id = ?', [userId]);
  for (const skillId of ids) {
    await c.execute('INSERT INTO volunteer_skills (user_id, skill_id) VALUES (?, ?)', [userId, skillId]);
  }
}

export async function getProfile(userId: number) {
  const vp = await q1<any>(
    `SELECT vp.service_radius_km, vp.approval_status FROM volunteer_profiles vp WHERE vp.user_id = ?`,
    [userId]);
  if (!vp) throw notFound('That user is not a volunteer.');
  const skills = await q<{ code: string; name: string }>(
    `SELECT s.code, s.name FROM volunteer_skills vs JOIN skills s ON s.id = vs.skill_id
      WHERE vs.user_id = ? ORDER BY s.name`, [userId]);
  return {
    serviceRadiusKm: Number(vp.service_radius_km),
    approvalStatus: vp.approval_status,
    skillCodes: skills.map(s => s.code),
    skills: skills.map(s => s.name),
  };
}

export async function updateProfile(user: AuthUser, input: UpdateVolunteerProfileBody) {
  await tx(async c => {
    const [res]: any = await c.execute(
      'UPDATE volunteer_profiles SET service_radius_km = ? WHERE user_id = ?',
      [input.serviceRadiusKm, user.id]);
    if (res.affectedRows !== 1) throw notFound('That user is not a volunteer.');
    await setVolunteerSkills(c, user.id, input.skillCodes);
    await addAudit(c, user.id, 'volunteer.profile_update', 'user', user.id, false,
      `${input.skillCodes.length} skills, ${input.serviceRadiusKm} km`);
  });
  return getProfile(user.id);
}

/**
 * Approved volunteers an administrator can assign, best candidates first.
 *
 * With a request, each volunteer is scored against it: which of their skills
 * help with its category, how far their district is from it, and whether that
 * is inside the radius they said they would travel. The ranking is skills
 * first, then fewest active tasks, then distance — so a free boat operator
 * outranks a busy one, and both outrank a volunteer with no relevant skill.
 */
export async function candidatesFor(requestId: number | null) {
  const req = requestId
    ? await q1<any>('SELECT id, category_id, latitude, longitude FROM requests WHERE id = ?', [requestId])
    : null;
  if (requestId && !req) throw notFound('Request not found.');

  const rows = await q<any>(
    `SELECT u.id, u.full_name, u.district, u.home_latitude, u.home_longitude, u.home_label,
            vp.completed_count, vp.rating_avg, vp.service_radius_km,
            (SELECT COUNT(*) FROM assignments a
              WHERE a.volunteer_id = u.id AND a.status IN ('ASSIGNED','IN_PROGRESS')) AS active_tasks,
            (SELECT GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR '|')
               FROM volunteer_skills vs JOIN skills s ON s.id = vs.skill_id
              WHERE vs.user_id = u.id) AS skills,
            ${req ? `(SELECT GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR '|')
               FROM volunteer_skills vs
               JOIN category_skills cs ON cs.skill_id = vs.skill_id AND cs.category_id = ?
               JOIN skills s ON s.id = vs.skill_id
              WHERE vs.user_id = u.id)` : 'NULL'} AS matching
       FROM users u JOIN volunteer_profiles vp ON vp.user_id = u.id
      WHERE u.role = 'VOLUNTEER' AND vp.approval_status = 'APPROVED' AND u.is_active = TRUE`,
    req ? [req.category_id] : [],
  );

  const items = rows.map(v => {
    // From the volunteer's saved base, or their district centre without one.
    const home = originFor({
      district: v.district,
      homeLat: v.home_latitude != null ? Number(v.home_latitude) : null,
      homeLng: v.home_longitude != null ? Number(v.home_longitude) : null,
    });
    const distanceKm = req ? haversineKm(home.lat, home.lng, Number(req.latitude), Number(req.longitude)) : null;
    const matchingSkills: string[] = v.matching ? String(v.matching).split('|') : [];
    return {
      id: v.id,
      fullName: v.full_name,
      district: v.district,
      base: home.kind === 'HOME' ? (v.home_label ?? 'Saved base') : null,
      completedCount: Number(v.completed_count),
      ratingAvg: v.rating_avg,
      activeTasks: Number(v.active_tasks),
      skills: v.skills ? String(v.skills).split('|') : [],
      matchingSkills,
      distanceKm,
      withinRadius: distanceKm == null ? null : distanceKm <= Number(v.service_radius_km),
    };
  });

  items.sort((a, b) =>
    (b.matchingSkills.length > 0 ? 1 : 0) - (a.matchingSkills.length > 0 ? 1 : 0)
    || a.activeTasks - b.activeTasks
    || (a.distanceKm ?? 0) - (b.distanceKm ?? 0)
    || (Number(b.ratingAvg ?? 0) - Number(a.ratingAvg ?? 0)));

  return items;
}
