import type { PoolConnection } from 'mysql2/promise';
import { q, q1, tx, exec } from '../db/pool.js';
import { coordsFor, nearestDistrict } from '../lib/geo.js';
import { conflict, notFound, validation } from '../lib/errors.js';
import { addAudit, addNotification } from '../repositories/requests.repo.js';
import type { AuthUser } from '../middleware/auth.js';
import type { CampBody, ItemBody, StockChangeBody, TransferBody } from '@drms/contracts';

// =============================================================== camps ====

/**
 * OPEN and FULL follow from the numbers; only CLOSED is a decision. Storing a
 * status that could disagree with occupancy and capacity would be the same
 * defect the disaster dates had, so it is derived whenever either changes.
 */
const campStatus = (requested: string, occupancy: number, capacity: number) =>
  requested === 'CLOSED' ? 'CLOSED' : occupancy >= capacity ? 'FULL' : 'OPEN';

export const toCampDto = (c: any) => ({
  id: c.id,
  name: c.name,
  address: c.address,
  district: c.district,
  latitude: Number(c.latitude),
  longitude: Number(c.longitude),
  capacity: c.capacity,
  currentOccupancy: c.current_occupancy,
  status: c.status,
  contactPhone: c.contact_phone,
  disasterId: c.disaster_id,
  disasterTitle: c.disaster_title ?? null,
  distanceKm: c.distance_km ?? null,
  stockLines: c.stock_lines != null ? Number(c.stock_lines) : undefined,
  lowStock: c.low_stock != null ? Number(c.low_stock) : undefined,
});

const CAMP_SELECT = `
  SELECT c.*, d.title AS disaster_title,
         (SELECT COUNT(*) FROM camp_inventory ci WHERE ci.camp_id = c.id) AS stock_lines,
         (SELECT COUNT(*) FROM camp_inventory ci
           WHERE ci.camp_id = c.id AND ci.quantity < ci.min_quantity) AS low_stock
    FROM relief_camps c
    LEFT JOIN disasters d ON d.id = c.disaster_id`;

/** Every camp, nearest first from `origin`. */
export async function listCamps(origin: { lat: number; lng: number }) {
  const rows = await q<any>(
    `SELECT x.*, ROUND(ST_Distance_Sphere(POINT(?, ?), POINT(x.longitude, x.latitude)) / 1000, 1) AS distance_km
       FROM (${CAMP_SELECT}) x
      ORDER BY (x.status = 'CLOSED'), distance_km ASC`,
    [origin.lng, origin.lat],
  );
  return rows.map(toCampDto);
}

export async function getCamp(id: number) {
  const camp = await q1<any>(`${CAMP_SELECT} WHERE c.id = ?`, [id]);
  if (!camp) throw notFound('Camp not found.');

  const [lines, movements] = await Promise.all([
    q<any>(
      `SELECT ci.item_id, i.name, i.unit, i.category, ci.quantity, ci.min_quantity, ci.updated_at,
              (SELECT COALESCE(SUM(d.quantity), 0) FROM donations d
                WHERE d.status = 'PLEDGED' AND d.item_id = ci.item_id AND d.camp_id = ci.camp_id) AS pledged
         FROM camp_inventory ci JOIN items i ON i.id = ci.item_id
        WHERE ci.camp_id = ?
        ORDER BY (ci.quantity < ci.min_quantity) DESC, i.category, i.name`,
      [id]),
    q<any>(
      `SELECT sm.id, sm.kind, sm.change_qty, sm.balance_after, sm.note, sm.occurred_at,
              i.name AS item_name, i.unit, u.full_name AS actor_name,
              oc.name AS other_camp_name, d.reference AS donation_reference
         FROM stock_movements sm
         JOIN items i ON i.id = sm.item_id
         JOIN users u ON u.id = sm.actor_id
         LEFT JOIN relief_camps oc ON oc.id = sm.other_camp_id
         LEFT JOIN donations d     ON d.id = sm.donation_id
        WHERE sm.camp_id = ?
        ORDER BY sm.occurred_at DESC, sm.id DESC
        LIMIT 80`,
      [id]),
  ]);

  return {
    camp: toCampDto(camp),
    stock: lines.map(l => ({
      itemId: l.item_id, name: l.name, unit: l.unit, category: l.category,
      quantity: l.quantity, minQuantity: l.min_quantity,
      low: l.quantity < l.min_quantity,
      pledged: Number(l.pledged),
      updatedAt: new Date(l.updated_at).toISOString(),
    })),
    movements: movements.map(m => ({
      id: m.id, kind: m.kind, change: m.change_qty, balanceAfter: m.balance_after,
      note: m.note, itemName: m.item_name, unit: m.unit, actorName: m.actor_name,
      otherCampName: m.other_camp_name, donationReference: m.donation_reference,
      occurredAt: new Date(m.occurred_at).toISOString(),
    })),
  };
}

async function assertDisaster(disasterId: number | null | undefined) {
  if (disasterId == null) return;
  if (!(await q1('SELECT id FROM disasters WHERE id = ?', [disasterId]))) {
    throw validation({ disasterId: 'That event does not exist.' });
  }
}

/** The camp's point as given, which must be in the area served, or its district centre. */
function campPoint(input: CampBody) {
  if (input.latitude == null || input.longitude == null) return coordsFor(input.district);
  if (!nearestDistrict(input.latitude, input.longitude).inServiceArea) {
    throw validation({ latitude: 'That location is outside the area this service covers.' });
  }
  return { lat: input.latitude, lng: input.longitude };
}

export async function createCamp(admin: AuthUser, input: CampBody) {
  await assertDisaster(input.disasterId);
  const at = campPoint(input);
  const res = await exec(
    `INSERT INTO relief_camps
       (disaster_id, name, address, district, latitude, longitude, capacity, current_occupancy, status, contact_phone)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.disasterId ?? null, input.name, input.address, input.district, at.lat, at.lng,
     input.capacity, input.currentOccupancy,
     campStatus(input.status, input.currentOccupancy, input.capacity), input.contactPhone || null],
  );
  await addAudit(null, admin.id, 'camp.create', 'camp', res.insertId, false, input.name);
  return (await getCamp(res.insertId)).camp;
}

export async function updateCamp(admin: AuthUser, id: number, input: CampBody) {
  await assertDisaster(input.disasterId);
  const existing = await q1<any>('SELECT id FROM relief_camps WHERE id = ?', [id]);
  if (!existing) throw notFound('Camp not found.');
  const at = campPoint(input);
  await exec(
    `UPDATE relief_camps
        SET disaster_id = ?, name = ?, address = ?, district = ?, latitude = ?, longitude = ?,
            capacity = ?, current_occupancy = ?, status = ?, contact_phone = ?
      WHERE id = ?`,
    [input.disasterId ?? null, input.name, input.address, input.district, at.lat, at.lng,
     input.capacity, input.currentOccupancy,
     campStatus(input.status, input.currentOccupancy, input.capacity), input.contactPhone || null, id],
  );
  await addAudit(null, admin.id, 'camp.update', 'camp', id, false, input.name);
  return (await getCamp(id)).camp;
}

/** The figure a camp coordinator changes several times a day. */
export async function setOccupancy(admin: AuthUser, id: number, occupancy: number) {
  const camp = await q1<any>('SELECT id, name, capacity, status FROM relief_camps WHERE id = ?', [id]);
  if (!camp) throw notFound('Camp not found.');
  if (occupancy > camp.capacity) {
    throw validation({ currentOccupancy: `This camp holds at most ${camp.capacity} people.` });
  }
  await exec(
    'UPDATE relief_camps SET current_occupancy = ?, status = ? WHERE id = ?',
    [occupancy, campStatus(camp.status, occupancy, camp.capacity), id],
  );
  await addAudit(null, admin.id, 'camp.occupancy', 'camp', id, false, `${occupancy} of ${camp.capacity}`);
  return (await getCamp(id)).camp;
}

// =============================================================== items ====

export async function listItems() {
  const rows = await q<any>('SELECT id, name, unit, category FROM items ORDER BY category, name');
  return rows.map(r => ({ id: r.id, name: r.name, unit: r.unit, category: r.category }));
}

export async function createItem(admin: AuthUser, input: ItemBody) {
  try {
    const res = await exec(
      'INSERT INTO items (name, unit, category) VALUES (?, ?, ?)',
      [input.name, input.unit, input.category]);
    await addAudit(null, admin.id, 'item.create', 'item', res.insertId, false, `${input.name} (${input.unit})`);
    return { id: res.insertId, ...input };
  } catch (e: any) {
    if (e?.errno === 1062) throw validation({ name: 'An item with this name already exists.' });
    throw e;
  }
}

// =========================================================== stock lines ==

export async function addStockLine(admin: AuthUser, campId: number, itemId: number, minQuantity: number) {
  const camp = await q1<any>('SELECT id, name FROM relief_camps WHERE id = ?', [campId]);
  if (!camp) throw notFound('Camp not found.');
  const item = await q1<any>('SELECT id, name FROM items WHERE id = ?', [itemId]);
  if (!item) throw validation({ itemId: 'Choose an item from the catalogue.' });
  try {
    await exec(
      'INSERT INTO camp_inventory (camp_id, item_id, min_quantity) VALUES (?, ?, ?)',
      [campId, itemId, minQuantity]);
  } catch (e: any) {
    if (e?.errno === 1062) throw conflict(`${camp.name} already keeps ${item.name}.`, 'ALREADY_STOCKED');
    throw e;
  }
  await addAudit(null, admin.id, 'inventory.add_line', 'camp', campId, false,
    `${item.name}, minimum ${minQuantity}`);
  return getCamp(campId);
}

export async function setMinQuantity(admin: AuthUser, campId: number, itemId: number, minQuantity: number) {
  const res = await exec(
    'UPDATE camp_inventory SET min_quantity = ? WHERE camp_id = ? AND item_id = ?',
    [minQuantity, campId, itemId]);
  if (res.affectedRows !== 1) throw notFound('This camp does not keep that item.');
  await addAudit(null, admin.id, 'inventory.set_minimum', 'camp', campId, false,
    `item ${itemId}, minimum ${minQuantity}`);
  return getCamp(campId);
}

// ============================================================= movements ==

type Kind = 'RECEIVED' | 'DISTRIBUTED' | 'ADJUSTED' | 'TRANSFER_IN' | 'TRANSFER_OUT';

/**
 * *** THE ONE WAY STOCK CHANGES ***
 *
 * Every receipt, distribution, count, transfer and received donation comes
 * through here, inside its caller's transaction, and does four things
 * together or not at all:
 *
 *   1. locks the camp's stock line (FOR UPDATE OF ci), so two storekeepers
 *      handing out the last sacks at once are served one after the other;
 *   2. refuses to take the balance below zero — with a message naming what is
 *      actually there, and with ck_inv_nonneg behind it in case any other
 *      path ever tries;
 *   3. writes the ledger row, with the balance it leaves;
 *   4. alerts the administrators if the item has just dropped below its
 *      minimum, which is how a shortage is noticed before it is an outage.
 */
export async function applyMovement(
  c: PoolConnection,
  m: {
    campId: number; itemId: number; kind: Kind; delta: number; actorId: number;
    note?: string | null; donationId?: number | null; otherCampId?: number | null;
    createIfMissing?: boolean;
  },
) {
  if (m.createIfMissing) {
    await c.execute(
      `INSERT INTO camp_inventory (camp_id, item_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE id = id`,
      [m.campId, m.itemId]);
  }
  const [rows]: any = await c.execute(
    `SELECT ci.id, ci.quantity, ci.min_quantity, i.name, i.unit, rc.name AS camp_name
       FROM camp_inventory ci
       JOIN items i         ON i.id = ci.item_id
       JOIN relief_camps rc ON rc.id = ci.camp_id
      WHERE ci.camp_id = ? AND ci.item_id = ?
      FOR UPDATE OF ci`,
    [m.campId, m.itemId]);
  const line = rows[0];
  if (!line) throw notFound('This camp does not keep that item yet. Add it to the camp first.');

  const before = Number(line.quantity);
  const after = before + m.delta;
  if (after < 0) {
    throw conflict(
      `Only ${before} ${line.unit} of ${line.name} ${before === 1 ? 'is' : 'are'} in stock at ${line.camp_name}.`,
      'INSUFFICIENT_STOCK');
  }

  try {
    await c.execute('UPDATE camp_inventory SET quantity = quantity + ? WHERE id = ?', [m.delta, line.id]);
  } catch (e: any) {
    // ck_inv_nonneg: the database's own refusal, should the check above ever be bypassed.
    if (e?.errno === 3819) throw conflict('That would take the stock below zero.', 'INSUFFICIENT_STOCK');
    throw e;
  }

  await c.execute(
    `INSERT INTO stock_movements
       (camp_id, item_id, kind, change_qty, balance_after, donation_id, other_camp_id, note, actor_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [m.campId, m.itemId, m.kind, m.delta, after, m.donationId ?? null, m.otherCampId ?? null,
     m.note || null, m.actorId]);

  const min = Number(line.min_quantity);
  if (min > 0 && before >= min && after < min) {
    const [admins]: any = await c.execute(
      `SELECT id FROM users WHERE role = 'ADMIN' AND is_active = TRUE`);
    for (const a of admins) {
      await addNotification(c, a.id, 'LOW_STOCK', `Low stock: ${line.name}`,
        `${line.camp_name} has ${after} ${line.unit} of ${line.name}, below its minimum of ${min}.`,
        `/admin/camps/${m.campId}`);
    }
  }

  return { name: line.name as string, unit: line.unit as string, campName: line.camp_name as string, before, after };
}

const AUDIT_ACTION = { RECEIVE: 'inventory.receive', DISTRIBUTE: 'inventory.distribute', COUNT: 'inventory.count' } as const;

export async function changeStock(admin: AuthUser, campId: number, input: StockChangeBody) {
  const camp = await q1<any>('SELECT id, status FROM relief_camps WHERE id = ?', [campId]);
  if (!camp) throw notFound('Camp not found.');
  if (!(await q1('SELECT id FROM items WHERE id = ?', [input.itemId]))) {
    throw validation({ itemId: 'Choose an item from the catalogue.' });
  }

  const result = await tx(async c => {
    let kind: Kind;
    let delta: number;
    if (input.action === 'RECEIVE') {
      kind = 'RECEIVED'; delta = input.quantity;
    } else if (input.action === 'DISTRIBUTE') {
      kind = 'DISTRIBUTED'; delta = -input.quantity;
    } else {
      // A physical count: record the difference between the shelf and the books.
      const [rows]: any = await c.execute(
        'SELECT quantity FROM camp_inventory WHERE camp_id = ? AND item_id = ? FOR UPDATE',
        [campId, input.itemId]);
      if (!rows[0]) throw notFound('This camp does not keep that item yet. Add it to the camp first.');
      kind = 'ADJUSTED'; delta = input.quantity - Number(rows[0].quantity);
      if (delta === 0) return null;   // the count agreed with the books
    }
    const r = await applyMovement(c, {
      campId, itemId: input.itemId, kind, delta, actorId: admin.id,
      note: input.note ?? (kind === 'ADJUSTED' ? 'Physical count' : null),
      createIfMissing: input.action === 'RECEIVE',
    });
    await addAudit(c, admin.id, AUDIT_ACTION[input.action], 'camp', campId, false,
      `${delta > 0 ? '+' : ''}${delta} ${r.unit} ${r.name} (now ${r.after})`);
    return r;
  });

  return { changed: result !== null, ...(await getCamp(campId)) };
}

/**
 * Move stock from a camp that has more than it needs to one that is short —
 * the remedy for one camp overflowing with food while the next runs out.
 * Both sides are written in one transaction, so stock is never in two places
 * or in neither.
 */
export async function transfer(admin: AuthUser, fromCampId: number, input: TransferBody) {
  if (fromCampId === input.toCampId) throw validation({ toCampId: 'Choose a different camp.' });
  const [from, to] = await Promise.all([
    q1<any>('SELECT id, name FROM relief_camps WHERE id = ?', [fromCampId]),
    q1<any>('SELECT id, name, status FROM relief_camps WHERE id = ?', [input.toCampId]),
  ]);
  if (!from) throw notFound('Camp not found.');
  if (!to) throw validation({ toCampId: 'That camp does not exist.' });
  if (to.status === 'CLOSED') throw validation({ toCampId: `${to.name} is closed.` });

  await tx(async c => {
    // Lock both lines in a fixed order (by camp id) BEFORE touching either, so
    // two opposite transfers of the same item cannot each hold one lock and
    // wait for the other. The upsert must come second: it locks the line it hits.
    await c.query(
      'SELECT id FROM camp_inventory WHERE item_id = ? AND camp_id IN (?) ORDER BY camp_id FOR UPDATE',
      [input.itemId, [fromCampId, input.toCampId]]);
    await c.execute(
      `INSERT INTO camp_inventory (camp_id, item_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE id = id`,
      [input.toCampId, input.itemId]);

    const out = await applyMovement(c, {
      campId: fromCampId, itemId: input.itemId, kind: 'TRANSFER_OUT', delta: -input.quantity,
      actorId: admin.id, otherCampId: input.toCampId, note: input.note ?? null,
    });
    await applyMovement(c, {
      campId: input.toCampId, itemId: input.itemId, kind: 'TRANSFER_IN', delta: input.quantity,
      actorId: admin.id, otherCampId: fromCampId, note: input.note ?? null,
    });
    await addAudit(c, admin.id, 'inventory.transfer', 'camp', fromCampId, false,
      `${input.quantity} ${out.unit} ${out.name} to ${to.name}`);
  });

  return getCamp(fromCampId);
}

// ================================================================= needs ==

/**
 * What the open camps are short of, worst first, with what donors have
 * already pledged towards it — so a donor sees "Insulin: 6 short, 20 already
 * pledged" and gives something else.
 */
export async function campNeeds(limit = 50) {
  const rows = await q<any>(
    `SELECT c.id AS camp_id, c.name AS camp_name, c.district, i.id AS item_id, i.name AS item_name,
            i.unit, i.category, ci.quantity, ci.min_quantity,
            (ci.min_quantity - ci.quantity) AS shortfall,
            (SELECT COALESCE(SUM(d.quantity), 0) FROM donations d
              WHERE d.status = 'PLEDGED' AND d.item_id = ci.item_id AND d.camp_id = ci.camp_id) AS pledged
       FROM camp_inventory ci
       JOIN relief_camps c ON c.id = ci.camp_id
       JOIN items i        ON i.id = ci.item_id
      WHERE ci.quantity < ci.min_quantity AND c.status <> 'CLOSED'
      ORDER BY ci.quantity / ci.min_quantity ASC, shortfall DESC
      LIMIT ?`,
    [limit]);
  return rows.map(r => ({
    campId: r.camp_id, campName: r.camp_name, district: r.district,
    itemId: r.item_id, itemName: r.item_name, unit: r.unit, category: r.category,
    quantity: r.quantity, minQuantity: r.min_quantity, shortfall: Number(r.shortfall),
    pledged: Number(r.pledged),
  }));
}

/** For a receipt from a donation: the camp must exist and be taking deliveries. */
export async function assertCampOpenForDelivery(campId: number) {
  const camp = await q1<any>('SELECT id, name, status FROM relief_camps WHERE id = ?', [campId]);
  if (!camp) throw validation({ campId: 'That camp does not exist.' });
  if (camp.status === 'CLOSED') throw validation({ campId: `${camp.name} is closed.` });
  return camp as { id: number; name: string; status: string };
}

