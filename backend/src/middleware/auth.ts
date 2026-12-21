import type { Request, Response, NextFunction } from 'express';
import { COOKIE_NAME } from '../config/env.js';
import { verifySession } from '../lib/tokens.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import { q1, exec } from '../db/pool.js';
import type { Role } from '@drms/contracts';

export interface AuthUser {
  id: number;
  role: Role;
  fullName: string;
  email: string;
  phone: string;
  district: string;
  approvalStatus: string | null;
  /** Saved home or base location, if set. See originFor() in lib/geo.ts. */
  homeLat?: number | null;
  homeLng?: number | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/**
 * Endpoints reachable without a session. Everything else requires one.
 *
 * This list is the ONLY way to make an endpoint public. `requireAuth` is
 * mounted on the entire /api/v1 router, so a route added later without any
 * thought about its security requires authentication by default — it fails
 * CLOSED. The opposite arrangement, attaching a guard per route, fails OPEN
 * when somebody forgets, which is the more dangerous direction.
 */
const PUBLIC: Array<{ method: string; path: RegExp }> = [
  { method: 'POST', path: /^\/auth\/register$/ },
  { method: 'POST', path: /^\/auth\/login$/ },
  { method: 'POST', path: /^\/auth\/logout$/ },
  { method: 'GET',  path: /^\/auth\/me$/ },      // returns { user: null } when signed out
  { method: 'GET',  path: /^\/health$/ },
  // The registration form needs the district list before anyone has an account.
  // Lookup data only — categories, districts, skills and the public disaster
  // declaration. No personal data, and no per-user rows.
  { method: 'GET',  path: /^\/reference$/ },
  // The SMS gateway has no session: it proves itself with the key in its webhook URL.
  { method: 'POST', path: /^\/sms\/inbound$/ },
];

const isPublic = (method: string, path: string) =>
  PUBLIC.some(r => r.method === method && r.path.test(path));

/** Resolve the session cookie to a user, or undefined. Never throws. */
export async function loadUser(req: Request): Promise<AuthUser | undefined> {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return undefined;

  const claims = verifySession(token);
  if (!claims) return undefined;

  const row = await q1<any>(`${USER_SQL} WHERE u.id = ?`, [claims.sub]);
  if (!row || !row.is_active) return undefined;

  // token_version lets a password change, role change or deactivation
  // invalidate every token already issued, without server-side session storage.
  if (row.token_version !== claims.tv) return undefined;

  return toAuthUser(row);
}

const USER_SQL =
  `SELECT u.id, u.role, u.full_name, u.email, u.phone, u.district,
          u.is_active, u.token_version, u.home_latitude, u.home_longitude, vp.approval_status
     FROM users u
     LEFT JOIN volunteer_profiles vp ON vp.user_id = u.id`;

const toAuthUser = (row: any): AuthUser => ({
  id: row.id,
  role: row.role,
  fullName: row.full_name,
  email: row.email,
  phone: row.phone,
  district: row.district,
  approvalStatus: row.approval_status ?? null,
  homeLat: row.home_latitude != null ? Number(row.home_latitude) : null,
  homeLng: row.home_longitude != null ? Number(row.home_longitude) : null,
});

/**
 * Who sent a text: the active account whose phone number ends in the same ten
 * digits. Numbers are not unique (a family may share one), so the most
 * recently seen account wins.
 */
// shortcut: scans users on every text; index a normalised phone column if texts ever arrive by the thousand.
export async function userByPhone(phone: string, role?: Role): Promise<AuthUser | null> {
  const row = await q1<any>(
    `${USER_SQL}
      WHERE u.is_active AND (? IS NULL OR u.role = ?)
        AND RIGHT(REGEXP_REPLACE(u.phone, '[^0-9]', ''), 10) = ?
      ORDER BY u.last_seen_at DESC LIMIT 1`,
    [role ?? null, role ?? null, phone.replace(/\D/g, '').slice(-10)],
  );
  return row ? toAuthUser(row) : null;
}

/** Mounted on the whole API router. Deny by default. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    req.user = await loadUser(req);

    if (isPublic(req.method, req.path)) return next();
    if (!req.user) return next(unauthorized());

    // Touch last_seen_at so "volunteers online" is a real figure, computed from
    // requests the client already makes rather than a presence subsystem.
    void exec('UPDATE users SET last_seen_at = UTC_TIMESTAMP(3) WHERE id = ?', [req.user.id])
      .catch(() => { /* best effort; never fail a request over this */ });

    next();
  } catch (e) {
    next(e);
  }
}

/** Restrict an endpoint to one or more roles. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(forbidden(`This action requires the ${roles.join(' or ')} role.`));
    }
    next();
  };
}

/**
 * A volunteer may only act on requests once an administrator has approved them.
 * This is the principal safeguard on victims' personal data: without it, open
 * self-registration would hand any stranger a geolocated list of isolated
 * households with telephone numbers.
 */
export function requireApprovedVolunteer(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'VOLUNTEER') {
    return next(forbidden('This action requires the VOLUNTEER role.'));
  }
  if (req.user.approvalStatus !== 'APPROVED') {
    return next(forbidden('Your volunteer account is awaiting administrator approval.'));
  }
  next();
}
