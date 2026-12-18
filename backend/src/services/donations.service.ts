import type { PoolConnection } from 'mysql2/promise';
import { q, q1, tx } from '../db/pool.js';
import { conflict, forbidden, notFound, validation } from '../lib/errors.js';
import { addAudit, addNotification } from '../repositories/requests.repo.js';
import { applyMovement, assertCampOpenForDelivery, campNeeds } from './inventory.service.js';
import type { AuthUser } from '../middleware/auth.js';
import type { PledgeBody, WalkInDonationBody } from '@drms/contracts';

/**
 * Donations, followed from the donor to the camp.
 *
 * No money is handled here. A pledge records an intention; an administrator
 * marks it received when the transfer or the delivery actually arrives, and
 * names the camp it went to. Supplies received go straight into that camp's
 * stock through the same ledger as every other receipt, carrying the donation
 * reference — which is what lets a donor see exactly where their rice went.
 */

const DONATION_SELECT = `
  SELECT d.*, COALESCE(u.full_name, d.donor_name) AS donor_display, u.email AS donor_email,
         i.name AS item_name, i.unit, c.name AS camp_name, dis.title AS disaster_title,
         rb.full_name AS received_by_name
    FROM donations d
    LEFT JOIN users u        ON u.id = d.donor_id
    LEFT JOIN items i        ON i.id = d.item_id
    LEFT JOIN relief_camps c ON c.id = d.camp_id
    LEFT JOIN disasters dis  ON dis.id = d.disaster_id
    LEFT JOIN users rb       ON rb.id = d.received_by`;

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

/** "₹25,000" or "100 kg Rice" — how a donation is described everywhere. */
export const describe = (d: { type: string; amount: number | null; quantity: number | null; unit?: string | null; item_name?: string | null }) =>
  d.type === 'MONEY'
    ? `₹${Number(d.amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
    : `${d.quantity} ${d.unit} ${d.item_name}`;

const toDto = (d: any, viewer: AuthUser) => ({
  id: d.id,
  reference: d.reference,
  type: d.type,
  status: d.status,
  amount: d.amount != null ? Number(d.amount) : null,
  itemId: d.item_id,
  itemName: d.item_name ?? null,
  unit: d.unit ?? null,
  quantity: d.quantity,
  description: describe(d),
  campId: d.camp_id,
  campName: d.camp_name ?? null,
  disasterTitle: d.disaster_title ?? null,
  note: d.note,
  // Donors see only their own; an administrator sees who gave what.
  donorName: viewer.role === 'ADMIN' || d.donor_id === viewer.id ? d.donor_display : null,
  walkIn: d.donor_id == null,
  pledgedAt: iso(d.pledged_at),
  receivedAt: iso(d.received_at),
  receivedByName: viewer.role === 'ADMIN' ? d.received_by_name ?? null : null,
  cancelledAt: iso(d.cancelled_at),
  canCancel: d.status === 'PLEDGED' && (viewer.role === 'ADMIN' || d.donor_id === viewer.id),
  canReceive: d.status === 'PLEDGED' && viewer.role === 'ADMIN',
});

/** DON-YYYY-NNNNNN, from the highest existing suffix (see nextReference for requests). */
async function nextReference(c: PoolConnection): Promise<string> {
  const year = new Date().getUTCFullYear();
  const [rows]: any = await c.execute(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(reference, 10) AS UNSIGNED)), 0) + 1 AS n
       FROM donations WHERE reference LIKE ?`, [`DON-${year}-%`]);
  return `DON-${year}-${String(Number(rows[0]?.n ?? 1)).padStart(6, '0')}`;
}

/**
 * Insert with a fresh reference. Two pledges in the same instant can compute
 * the same next number; the unique index refuses the second, which then simply
 * takes the next one.
 */
async function insertDonation(fn: (c: PoolConnection, reference: string) => Promise<number>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await tx(async c => {
        const reference = await nextReference(c);
        const id = await fn(c, reference);
        return { id, reference };
      });
    } catch (e: any) {
      if (e?.errno === 1062 && attempt < 3) continue;
      throw e;
    }
  }
}

async function validateShape(input: { type: string; itemId?: number }) {
  if (input.type === 'MATERIAL') {
    if (!(await q1('SELECT id FROM items WHERE id = ?', [input.itemId]))) {
      throw validation({ itemId: 'Choose an item from the list.' });
    }
  }
}

/** The event a donation supports: the camp's, or else the most severe active one. */
async function disasterFor(campId: number | null | undefined): Promise<number | null> {
  if (campId) {
    const c = await q1<any>('SELECT disaster_id FROM relief_camps WHERE id = ?', [campId]);
    if (c?.disaster_id) return c.disaster_id;
  }
  const d = await q1<any>(
    `SELECT id FROM disasters
      WHERE start_date <= UTC_TIMESTAMP(3) AND (end_date IS NULL OR end_date > UTC_TIMESTAMP(3))
      ORDER BY severity DESC, start_date DESC LIMIT 1`);
  return d?.id ?? null;
}

async function notifyAdmins(c: PoolConnection, title: string, body: string, url: string) {
  const [admins]: any = await c.execute(`SELECT id FROM users WHERE role = 'ADMIN' AND is_active = TRUE`);
  for (const a of admins) await addNotification(c, a.id, 'DONATION_PLEDGED', title, body, url);
}

// ================================================================ pledge ==

export async function pledge(donor: AuthUser, input: PledgeBody) {
  await validateShape(input);
  if (input.campId) await assertCampOpenForDelivery(input.campId);
  const disasterId = await disasterFor(input.campId);

  const out = await insertDonation(async (c, reference) => {
    const [res]: any = await c.execute(
      `INSERT INTO donations (reference, donor_id, disaster_id, camp_id, type, amount, item_id, quantity, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [reference, donor.id, disasterId, input.campId ?? null, input.type,
       input.type === 'MONEY' ? input.amount ?? null : null,
       input.type === 'MATERIAL' ? input.itemId ?? null : null,
       input.type === 'MATERIAL' ? input.quantity ?? null : null,
       input.note || null]);
    const id = res.insertId as number;
    await addAudit(c, donor.id, 'donation.pledge', 'donation', id, false, reference);
    await notifyAdmins(c, 'New donation pledged',
      `${donor.fullName} pledged ${reference}. Mark it received when it arrives.`, `/admin/donations`);
    return id;
  });
  return { id: out.id, reference: out.reference };
}

// ================================================================= read ===

export async function list(viewer: AuthUser, f: {
  scope: 'mine' | 'all'; status?: string; type?: string; page: number; pageSize: number;
}) {
  if (f.scope === 'all' && viewer.role !== 'ADMIN') throw forbidden('Only an administrator can list all donations.');
  const parts = [f.scope === 'mine' ? 'd.donor_id = ?' : '1 = 1'];
  const params: any[] = f.scope === 'mine' ? [viewer.id] : [];
  if (f.status) { parts.push('d.status = ?'); params.push(f.status); }
  if (f.type)   { parts.push('d.type = ?');   params.push(f.type); }
  const where = `WHERE ${parts.join(' AND ')}`;

  const [rows, total, counts] = await Promise.all([
    q<any>(`${DONATION_SELECT} ${where} ORDER BY d.pledged_at DESC, d.id DESC LIMIT ? OFFSET ?`,
      [...params, f.pageSize, (f.page - 1) * f.pageSize]),
    q1<{ n: number }>(`SELECT COUNT(*) n FROM donations d ${where}`, params),
    q<any>(`SELECT d.status, COUNT(*) n FROM donations d
             WHERE ${f.scope === 'mine' ? 'd.donor_id = ?' : '1 = 1'} GROUP BY d.status`,
      f.scope === 'mine' ? [viewer.id] : []),
  ]);
  const countMap: Record<string, number> = { PLEDGED: 0, RECEIVED: 0, CANCELLED: 0 };
  for (const c of counts) countMap[c.status] = Number(c.n);

  return {
    items: rows.map(r => toDto(r, viewer)),
    page: f.page, pageSize: f.pageSize, total: Number(total?.n ?? 0), counts: countMap,
  };
}

/**
 * One donation and where it went. The tracking steps are built from the
 * donation row and from the stock ledger lines that carry its reference, so
 * "received at Govt. HSS Aluva" is backed by the same row the camp's books show.
 */
export async function get(viewer: AuthUser, id: number) {
  const d = await q1<any>(`${DONATION_SELECT} WHERE d.id = ?`, [id]);
  // 404 rather than 403, as with requests: do not confirm another donor's pledge exists.
  if (!d || (viewer.role !== 'ADMIN' && d.donor_id !== viewer.id)) throw notFound('Donation not found.');

  const ledger = await q<any>(
    `SELECT sm.change_qty, sm.balance_after, sm.occurred_at, c.name AS camp_name, i.name AS item_name, i.unit
       FROM stock_movements sm
       JOIN relief_camps c ON c.id = sm.camp_id
       JOIN items i        ON i.id = sm.item_id
      WHERE sm.donation_id = ? ORDER BY sm.occurred_at`, [id]);

  const steps: { label: string; detail: string | null; at: string | null; done: boolean }[] = [
    { label: 'Pledged', detail: d.note, at: iso(d.pledged_at), done: true },
  ];
  if (d.status === 'CANCELLED') {
    steps.push({ label: 'Cancelled', detail: null, at: iso(d.cancelled_at), done: true });
  } else {
    steps.push({
      label: d.status === 'RECEIVED' ? `Received at ${d.camp_name}` : 'Awaiting receipt',
      detail: d.status === 'RECEIVED'
        ? (d.type === 'MONEY' ? 'Allocated to this camp' : null)
        : 'An administrator confirms it when it arrives',
      at: iso(d.received_at), done: d.status === 'RECEIVED',
    });
    for (const l of ledger) {
      steps.push({
        label: `Added to ${l.camp_name} stock`,
        detail: `+${l.change_qty} ${l.unit} ${l.item_name}; the camp then held ${l.balance_after}`,
        at: iso(l.occurred_at), done: true,
      });
    }
  }
  return { donation: toDto(d, viewer), steps };
}

// ================================================================ change ==

export async function cancel(viewer: AuthUser, id: number) {
  const d = await q1<any>('SELECT id, donor_id, reference, status FROM donations WHERE id = ?', [id]);
  if (!d || (viewer.role !== 'ADMIN' && d.donor_id !== viewer.id)) throw notFound('Donation not found.');
  const res: any = await tx(async c => {
    const [r]: any = await c.execute(
      `UPDATE donations SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3)
        WHERE id = ? AND status = 'PLEDGED'`, [id]);
    if (r.affectedRows === 1) await addAudit(c, viewer.id, 'donation.cancel', 'donation', id, false, d.reference);
    return r;
  });
  if (res.affectedRows !== 1) {
    throw conflict(`${d.reference} is already ${d.status.toLowerCase()} and cannot be cancelled.`, 'DONATION_CLOSED');
  }
  return get(viewer, id);
}

/**
 * Confirm a pledged donation has arrived, at a named camp. The conditional
 * UPDATE (WHERE status = 'PLEDGED') is what stops the same delivery being
 * received twice: the second attempt changes no row and is refused, so the
 * camp's stock cannot be credited twice for one sack of rice.
 */
export async function receive(admin: AuthUser, id: number, input: { campId: number; note?: string }) {
  const camp = await assertCampOpenForDelivery(input.campId);

  await tx(async c => {
    const [rows]: any = await c.execute(
      `SELECT d.*, i.name AS item_name, i.unit FROM donations d LEFT JOIN items i ON i.id = d.item_id
        WHERE d.id = ? FOR UPDATE OF d`, [id]);
    const d = rows[0];
    if (!d) throw notFound('Donation not found.');

    const [res]: any = await c.execute(
      `UPDATE donations
          SET status = 'RECEIVED', received_at = UTC_TIMESTAMP(3), received_by = ?, camp_id = ?
        WHERE id = ? AND status = 'PLEDGED'`,
      [admin.id, input.campId, id]);
    if (res.affectedRows !== 1) {
      throw conflict(`${d.reference} is already ${d.status.toLowerCase()}.`,
        d.status === 'RECEIVED' ? 'ALREADY_RECEIVED' : 'DONATION_CLOSED');
    }

    if (d.type === 'MATERIAL') {
      await applyMovement(c, {
        campId: input.campId, itemId: d.item_id, kind: 'RECEIVED', delta: d.quantity,
        actorId: admin.id, donationId: id, createIfMissing: true,
        note: input.note || null,
      });
    }
    if (d.donor_id) {
      await addNotification(c, d.donor_id, 'DONATION_RECEIVED', 'Donation received',
        `${d.reference} (${describe(d)}) was received at ${camp.name}. Thank you.`,
        `/donor/donations/${id}`);
    }
    await addAudit(c, admin.id, 'donation.receive', 'donation', id, false,
      `${d.reference} received at ${camp.name}`);
  });

  return get(admin, id);
}

/** A donation handed over at a camp by someone without an account. Received on the spot. */
export async function walkIn(admin: AuthUser, input: WalkInDonationBody) {
  await validateShape(input);
  const camp = await assertCampOpenForDelivery(input.campId);
  const disasterId = await disasterFor(input.campId);

  const out = await insertDonation(async (c, reference) => {
    const [res]: any = await c.execute(
      `INSERT INTO donations
         (reference, donor_id, donor_name, disaster_id, camp_id, type, amount, item_id, quantity,
          status, note, received_at, received_by)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED', ?, UTC_TIMESTAMP(3), ?)`,
      [reference, input.donorName, disasterId, input.campId, input.type,
       input.type === 'MONEY' ? input.amount ?? null : null,
       input.type === 'MATERIAL' ? input.itemId ?? null : null,
       input.type === 'MATERIAL' ? input.quantity ?? null : null,
       input.note || null, admin.id]);
    const id = res.insertId as number;
    if (input.type === 'MATERIAL') {
      await applyMovement(c, {
        campId: input.campId, itemId: input.itemId!, kind: 'RECEIVED', delta: input.quantity!,
        actorId: admin.id, donationId: id, createIfMissing: true,
      });
    }
    await addAudit(c, admin.id, 'donation.walk_in', 'donation', id, false,
      `${reference} recorded at ${camp.name}`);
    return id;
  });
  return get(admin, out.id);
}

// =========================================================== transparency =

/**
 * The public account of what has been given and where it went: money pledged
 * and received, and supplies received by item and camp. Totals only — no
 * donor is named — so any signed-in user may read it.
 */
export async function summary() {
  const [money, donors, materials] = await Promise.all([
    q1<any>(
      `SELECT COALESCE(SUM(CASE WHEN status = 'PLEDGED'  THEN amount END), 0) AS pledged,
              COALESCE(SUM(CASE WHEN status = 'RECEIVED' THEN amount END), 0) AS received
         FROM donations WHERE type = 'MONEY'`),
    q1<any>(
      `SELECT COUNT(DISTINCT COALESCE(CAST(donor_id AS CHAR), CONCAT('walk-in:', donor_name))) AS n,
              COUNT(*) AS donations
         FROM donations WHERE status <> 'CANCELLED'`),
    q<any>(
      `SELECT i.name, i.unit, SUM(d.quantity) AS quantity, COUNT(DISTINCT d.camp_id) AS camps
         FROM donations d JOIN items i ON i.id = d.item_id
        WHERE d.status = 'RECEIVED' AND d.type = 'MATERIAL'
        GROUP BY i.id, i.name, i.unit
        ORDER BY quantity DESC`),
  ]);
  return {
    moneyPledged: Number(money?.pledged ?? 0),
    moneyReceived: Number(money?.received ?? 0),
    donors: Number(donors?.n ?? 0),
    donations: Number(donors?.donations ?? 0),
    suppliesReceived: materials.map(m => ({
      name: m.name, unit: m.unit, quantity: Number(m.quantity), camps: Number(m.camps),
    })),
  };
}

export async function donorDashboard(donor: AuthUser) {
  const [mine, recent, needs, overall] = await Promise.all([
    q1<any>(
      `SELECT COUNT(*) AS total,
              SUM(status = 'PLEDGED') AS pledged,
              SUM(status = 'RECEIVED') AS received,
              COALESCE(SUM(CASE WHEN status = 'RECEIVED' AND type = 'MONEY' THEN amount END), 0) AS money_given,
              COUNT(DISTINCT CASE WHEN status = 'RECEIVED' THEN camp_id END) AS camps_reached
         FROM donations WHERE donor_id = ?`, [donor.id]),
    q<any>(`${DONATION_SELECT} WHERE d.donor_id = ? ORDER BY d.pledged_at DESC LIMIT 5`, [donor.id]),
    campNeeds(8),
    summary(),
  ]);
  return {
    totals: {
      donations: Number(mine?.total ?? 0),
      pledged: Number(mine?.pledged ?? 0),
      received: Number(mine?.received ?? 0),
      moneyGiven: Number(mine?.money_given ?? 0),
      campsReached: Number(mine?.camps_reached ?? 0),
    },
    recent: recent.map(r => toDto(r, donor)),
    needs,
    overall,
  };
}
