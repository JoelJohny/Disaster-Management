import { q, q1 } from '../db/pool.js';
import { notFound } from '../lib/errors.js';
import type { ReportDto, ReportName } from '@drms/contracts';

/**
 * Analytical reports. Each is one or two aggregate queries over live rows and
 * comes back in the same shape — title, columns, rows, optional totals — so a
 * single table on screen and a single CSV writer serve all of them.
 */

type Row = Record<string, string | number | null>;
const n = (v: unknown) => (v == null ? 0 : Number(v));

/** 95 -> "1 h 35 min"; null -> "—". */
function duration(minutes: number | null): string {
  if (minutes == null) return '—';
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.round(h / 24)} days`;
}

function sumColumns(rows: Row[], keys: string[], label: Row): Row {
  const out: Row = { ...label };
  for (const k of keys) out[k] = rows.reduce((a, r) => a + n(r[k]), 0);
  return out;
}

const REPORTS: Record<ReportName, () => Promise<ReportDto>> = {
  'request-summary': async () => {
    const rows = await q<any>(
      `SELECT c.name AS category,
              SUM(r.status = 'SUBMITTED')   AS submitted,
              SUM(r.status = 'ASSIGNED')    AS assigned,
              SUM(r.status = 'IN_PROGRESS') AS in_progress,
              SUM(r.status = 'COMPLETED')   AS completed,
              SUM(r.status = 'CANCELLED')   AS cancelled,
              COUNT(r.id)                   AS total
         FROM request_categories c
         LEFT JOIN requests r ON r.category_id = c.id
        GROUP BY c.id, c.name, c.sort_order
        ORDER BY c.sort_order`);
    const data = rows.map(r => ({
      category: r.category, submitted: n(r.submitted), assigned: n(r.assigned),
      in_progress: n(r.in_progress), completed: n(r.completed), cancelled: n(r.cancelled), total: n(r.total),
    }));
    const keys = ['submitted', 'assigned', 'in_progress', 'completed', 'cancelled', 'total'];
    return {
      name: 'request-summary',
      title: 'Requests by category and status',
      description: 'Every help request, counted by the kind of help asked for and where it stands now.',
      columns: [
        { key: 'category', label: 'Category' },
        { key: 'submitted', label: 'Submitted', numeric: true },
        { key: 'assigned', label: 'Assigned', numeric: true },
        { key: 'in_progress', label: 'In progress', numeric: true },
        { key: 'completed', label: 'Completed', numeric: true },
        { key: 'cancelled', label: 'Cancelled', numeric: true },
        { key: 'total', label: 'Total', numeric: true },
      ],
      rows: data,
      totals: sumColumns(data, keys, { category: 'All categories' }),
    };
  },

  'response-times': async () => {
    // Time to accept: submission to the FIRST acceptance (a released request
    // accepted again later keeps its first figure). Time to complete: that
    // acceptance to completion. Both from the append-only status history.
    const rows = await q<any>(
      `SELECT r.urgency,
              COUNT(*)                                        AS requests,
              COUNT(acc.first_assigned)                       AS accepted,
              SUM(r.status = 'COMPLETED')                     AS completed,
              AVG(TIMESTAMPDIFF(SECOND, r.submitted_at, acc.first_assigned)) / 60 AS to_accept,
              AVG(CASE WHEN r.status = 'COMPLETED'
                       THEN TIMESTAMPDIFF(SECOND, acc.first_assigned, r.completed_at) END) / 60 AS to_complete,
              SUM(r.status = 'SUBMITTED')                     AS waiting
         FROM requests r
         LEFT JOIN (SELECT request_id, MIN(occurred_at) AS first_assigned
                      FROM request_status_events WHERE to_status = 'ASSIGNED'
                     GROUP BY request_id) acc ON acc.request_id = r.id
        WHERE r.status <> 'CANCELLED'
        GROUP BY r.urgency
        ORDER BY r.urgency + 0 DESC`);
    return {
      name: 'response-times',
      title: 'Response times by urgency',
      description: 'How long requests waited for a volunteer, and how long the work took, from the status history. Cancelled requests are excluded.',
      columns: [
        { key: 'urgency', label: 'Urgency' },
        { key: 'requests', label: 'Requests', numeric: true },
        { key: 'accepted', label: 'Accepted', numeric: true },
        { key: 'completed', label: 'Completed', numeric: true },
        { key: 'waiting', label: 'Still waiting', numeric: true },
        { key: 'to_accept', label: 'Avg. time to accept' },
        { key: 'to_complete', label: 'Avg. time to complete' },
      ],
      rows: rows.map(r => ({
        urgency: String(r.urgency).charAt(0) + String(r.urgency).slice(1).toLowerCase(),
        requests: n(r.requests), accepted: n(r.accepted), completed: n(r.completed), waiting: n(r.waiting),
        to_accept: duration(r.to_accept == null ? null : Number(r.to_accept)),
        to_complete: duration(r.to_complete == null ? null : Number(r.to_complete)),
      })),
    };
  },

  'volunteer-performance': async () => {
    const rows = await q<any>(
      `SELECT u.full_name, u.district, vp.approval_status, vp.completed_count, vp.hours_logged,
              vp.rating_avg, vp.rating_count, vp.service_radius_km,
              (SELECT COUNT(*) FROM assignments a
                WHERE a.volunteer_id = u.id AND a.status IN ('ASSIGNED','IN_PROGRESS')) AS active,
              (SELECT COUNT(*) FROM assignments a
                WHERE a.volunteer_id = u.id AND a.status = 'RELEASED') AS released,
              (SELECT GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR ', ')
                 FROM volunteer_skills vs JOIN skills s ON s.id = vs.skill_id
                WHERE vs.user_id = u.id) AS skills
         FROM users u JOIN volunteer_profiles vp ON vp.user_id = u.id
        WHERE u.role = 'VOLUNTEER'
        ORDER BY vp.completed_count DESC, vp.hours_logged DESC, u.full_name`);
    const data = rows.map(r => ({
      name: r.full_name, district: r.district,
      status: String(r.approval_status).charAt(0) + String(r.approval_status).slice(1).toLowerCase(),
      skills: r.skills ?? '—', radius: n(r.service_radius_km),
      completed: n(r.completed_count), active: n(r.active), released: n(r.released),
      hours: n(r.hours_logged),
      rating: r.rating_avg != null ? `${Number(r.rating_avg).toFixed(1)} (${r.rating_count})` : '—',
    }));
    return {
      name: 'volunteer-performance',
      title: 'Volunteer performance',
      description: 'Work completed, hours given and ratings received, per volunteer. Released counts tasks handed back to the queue.',
      columns: [
        { key: 'name', label: 'Volunteer' },
        { key: 'district', label: 'District' },
        { key: 'status', label: 'Approval' },
        { key: 'skills', label: 'Skills' },
        { key: 'radius', label: 'Radius (km)', numeric: true },
        { key: 'completed', label: 'Completed', numeric: true },
        { key: 'active', label: 'Active', numeric: true },
        { key: 'released', label: 'Released', numeric: true },
        { key: 'hours', label: 'Hours', numeric: true },
        { key: 'rating', label: 'Rating' },
      ],
      rows: data,
      totals: sumColumns(data, ['completed', 'active', 'released', 'hours'], { name: 'All volunteers' }),
    };
  },

  'district-summary': async () => {
    const rows = await q<any>(
      `SELECT r.district,
              COUNT(*) AS total,
              SUM(r.status IN ('SUBMITTED','ASSIGNED','IN_PROGRESS')) AS open_n,
              SUM(r.status = 'COMPLETED') AS completed,
              SUM(r.status = 'CANCELLED') AS cancelled,
              SUM(r.urgency = 'CRITICAL') AS critical,
              SUM(r.people_count)         AS people,
              SUM(r.location_source = 'GPS') AS gps
         FROM requests r
        GROUP BY r.district
        ORDER BY total DESC, r.district`);
    const data = rows.map(r => ({
      district: r.district, total: n(r.total), open: n(r.open_n), completed: n(r.completed),
      cancelled: n(r.cancelled), critical: n(r.critical), people: n(r.people),
      gps: n(r.total) ? `${Math.round((100 * n(r.gps)) / n(r.total))}%` : '—',
    }));
    return {
      name: 'district-summary',
      title: 'Requests by district',
      description: 'Where help has been asked for, how many people it concerned, and how many requests carried a GPS fix.',
      columns: [
        { key: 'district', label: 'District' },
        { key: 'total', label: 'Requests', numeric: true },
        { key: 'open', label: 'Open', numeric: true },
        { key: 'completed', label: 'Completed', numeric: true },
        { key: 'cancelled', label: 'Cancelled', numeric: true },
        { key: 'critical', label: 'Critical', numeric: true },
        { key: 'people', label: 'People affected', numeric: true },
        { key: 'gps', label: 'With GPS fix' },
      ],
      rows: data,
      totals: sumColumns(data, ['total', 'open', 'completed', 'cancelled', 'critical', 'people'], { district: 'All districts' }),
    };
  },

  donations: async () => {
    const rows = await q<any>(
      `SELECT d.type, i.name AS item, COALESCE(i.unit, 'rupees') AS unit,
              SUM(d.status = 'PLEDGED')   AS pledged_n,
              SUM(CASE WHEN d.status = 'PLEDGED'  THEN COALESCE(d.amount, d.quantity) END) AS pledged_q,
              SUM(d.status = 'RECEIVED')  AS received_n,
              SUM(CASE WHEN d.status = 'RECEIVED' THEN COALESCE(d.amount, d.quantity) END) AS received_q,
              SUM(d.status = 'CANCELLED') AS cancelled_n,
              COUNT(DISTINCT CASE WHEN d.status = 'RECEIVED' THEN d.camp_id END) AS camps
         FROM donations d LEFT JOIN items i ON i.id = d.item_id
        GROUP BY d.type, i.id, i.name, i.unit
        ORDER BY d.type = 'MONEY' DESC, received_q DESC`);
    return {
      name: 'donations',
      title: 'Donations received and pledged',
      description: 'Money in rupees and supplies in their own units, pledged and received, and how many camps they reached.',
      columns: [
        { key: 'what', label: 'Donation' },
        { key: 'unit', label: 'Unit' },
        { key: 'pledged_n', label: 'Pledges open', numeric: true },
        { key: 'pledged_q', label: 'Amount pledged', numeric: true },
        { key: 'received_n', label: 'Received', numeric: true },
        { key: 'received_q', label: 'Amount received', numeric: true },
        { key: 'cancelled_n', label: 'Cancelled', numeric: true },
        { key: 'camps', label: 'Camps reached', numeric: true },
      ],
      rows: rows.map(r => ({
        what: r.type === 'MONEY' ? 'Money' : r.item, unit: r.unit,
        pledged_n: n(r.pledged_n), pledged_q: n(r.pledged_q),
        received_n: n(r.received_n), received_q: n(r.received_q),
        cancelled_n: n(r.cancelled_n), camps: n(r.camps),
      })),
    };
  },

  inventory: async () => {
    const rows = await q<any>(
      `SELECT c.name AS camp, i.name AS item, i.unit, ci.quantity, ci.min_quantity,
              COALESCE(SUM(CASE WHEN sm.change_qty > 0 AND sm.occurred_at >= UTC_TIMESTAMP(3) - INTERVAL 7 DAY
                                THEN sm.change_qty END), 0) AS in_7d,
              COALESCE(-SUM(CASE WHEN sm.change_qty < 0 AND sm.occurred_at >= UTC_TIMESTAMP(3) - INTERVAL 7 DAY
                                 THEN sm.change_qty END), 0) AS out_7d
         FROM camp_inventory ci
         JOIN relief_camps c ON c.id = ci.camp_id
         JOIN items i        ON i.id = ci.item_id
         LEFT JOIN stock_movements sm ON sm.camp_id = ci.camp_id AND sm.item_id = ci.item_id
        GROUP BY ci.id, c.name, i.name, i.unit, ci.quantity, ci.min_quantity
        ORDER BY c.name, (ci.quantity < ci.min_quantity) DESC, i.name`);
    return {
      name: 'inventory',
      title: 'Camp stock',
      description: 'What each camp holds against its minimum, and what came in and went out over the last seven days, from the stock ledger.',
      columns: [
        { key: 'camp', label: 'Camp' },
        { key: 'item', label: 'Item' },
        { key: 'unit', label: 'Unit' },
        { key: 'quantity', label: 'In stock', numeric: true },
        { key: 'min', label: 'Minimum', numeric: true },
        { key: 'state', label: 'State' },
        { key: 'in_7d', label: 'In, 7 days', numeric: true },
        { key: 'out_7d', label: 'Out, 7 days', numeric: true },
      ],
      rows: rows.map(r => ({
        camp: r.camp, item: r.item, unit: r.unit, quantity: n(r.quantity), min: n(r.min_quantity),
        state: n(r.quantity) < n(r.min_quantity) ? 'Short' : 'OK',
        in_7d: n(r.in_7d), out_7d: n(r.out_7d),
      })),
    };
  },
};

export async function build(name: ReportName): Promise<ReportDto> {
  const fn = REPORTS[name];
  if (!fn) throw notFound('No such report.');
  return fn();
}

/**
 * RFC 4180 CSV. A cell beginning with = + - @ is prefixed with an apostrophe,
 * so a spreadsheet opens it as text rather than executing it as a formula —
 * camp names and notes were typed by users.
 */
export function toCsv(columns: { key: string; label: string }[], rows: Row[]): string {
  const cell = (v: unknown) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) || s.startsWith("'") ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [
    columns.map(c => cell(c.label)).join(','),
    ...rows.map(r => columns.map(c => cell(r[c.key])).join(',')),
  ].join('\r\n');
}

// ================================================================= audit ==

export async function auditLog(f: {
  group?: string; piiOnly?: boolean; q?: string; from?: string; to?: string; page: number; pageSize: number;
}) {
  const parts: string[] = ['1 = 1'];
  const params: any[] = [];
  if (f.group)   { parts.push('a.action LIKE ?'); params.push(`${f.group}.%`); }
  if (f.piiOnly) { parts.push('a.pii_revealed = TRUE'); }
  if (f.q) {
    parts.push('(u.full_name LIKE ? OR u.email LIKE ? OR a.detail LIKE ? OR a.ip_address LIKE ?)');
    const like = `%${f.q}%`;
    params.push(like, like, like, like);
  }
  // The dates are days in Kerala; occurred_at is UTC. Date objects are sent as UTC.
  if (f.from) { parts.push('a.occurred_at >= ?'); params.push(new Date(`${f.from}T00:00:00+05:30`)); }
  if (f.to)   { parts.push('a.occurred_at < ? + INTERVAL 1 DAY'); params.push(new Date(`${f.to}T00:00:00+05:30`)); }
  const where = `WHERE ${parts.join(' AND ')}`;

  const [rows, total] = await Promise.all([
    q<any>(
      `SELECT a.id, a.action, a.entity_type, a.entity_id, a.pii_revealed, a.detail, a.ip_address,
              a.occurred_at, u.full_name AS actor_name, u.email AS actor_email, u.role AS actor_role
         FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
         ${where}
        ORDER BY a.occurred_at DESC, a.id DESC
        LIMIT ? OFFSET ?`,
      [...params, f.pageSize, (f.page - 1) * f.pageSize]),
    q1<{ n: number }>(
      `SELECT COUNT(*) AS n FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id ${where}`, params),
  ]);

  return {
    items: rows.map(r => ({
      id: r.id, action: r.action, entityType: r.entity_type, entityId: r.entity_id,
      piiRevealed: Boolean(r.pii_revealed), detail: r.detail, ipAddress: r.ip_address,
      occurredAt: new Date(r.occurred_at).toISOString(),
      actorName: r.actor_name ?? null, actorEmail: r.actor_email ?? null, actorRole: r.actor_role ?? null,
    })),
    page: f.page, pageSize: f.pageSize, total: Number(total?.n ?? 0),
  };
}

export const AUDIT_COLUMNS = [
  { key: 'occurredAt', label: 'Time (UTC)' },
  { key: 'action', label: 'Action' },
  { key: 'actorName', label: 'By' },
  { key: 'actorRole', label: 'Role' },
  { key: 'entityType', label: 'Record type' },
  { key: 'entityId', label: 'Record id' },
  { key: 'piiRevealed', label: 'Personal data disclosed' },
  { key: 'detail', label: 'Detail' },
  { key: 'ipAddress', label: 'IP address' },
];
