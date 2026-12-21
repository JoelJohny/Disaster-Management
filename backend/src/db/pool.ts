import mysql from 'mysql2/promise';
import { env } from '../config/env.js';
import { conflict } from '../lib/errors.js';

export const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  timezone: 'Z',
  // Keep DECIMAL as a JS number rather than a string; every DECIMAL in this
  // schema is small enough that precision is not at risk.
  decimalNumbers: true,
  dateStrings: false,
  namedPlaceholders: false,
});

export type Row = Record<string, any>;

/** SELECT returning many rows. */
export async function q<T = Row>(sql: string, params: any[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}

/** SELECT returning one row, or null. */
export async function q1<T = Row>(sql: string, params: any[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

/** INSERT / UPDATE / DELETE. */
export async function exec(sql: string, params: any[] = []) {
  const [res] = await pool.execute(sql, params);
  return res as mysql.ResultSetHeader;
}

/**
 * Run `fn` inside a transaction on a dedicated connection.
 * Commits on success, rolls back on any throw. A deadlock (1213) means InnoDB
 * has already rolled the whole transaction back and asks for it to be run
 * again, so it is — `fn` must therefore only touch the database.
 *
 * `lock` names a MySQL lock held from before the transaction starts until
 * after it commits, so only one such transaction runs at a time across every
 * app instance. It locks no rows: nothing else waits on it.
 */
export async function tx<T>(fn: (c: mysql.PoolConnection) => Promise<T>, lock?: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const c = await pool.getConnection();
    let locked = false;
    try {
      if (lock) {
        // Waiting is better than refusing: the queue drains at one short transaction each.
        // shortcut: one queue for all submissions; a sequence table would let them overlap, if volume ever needs it.
        const [rows]: any = await c.query('SELECT GET_LOCK(?, 30) AS ok', [lock]);
        locked = rows[0]?.ok === 1;
        if (!locked) throw conflict('The system is busy. Please try again.', 'LOCK_TIMEOUT');
      }
      await c.beginTransaction();
      const out = await fn(c);
      await c.commit();
      return out;
    } catch (e: any) {
      try { await c.rollback(); } catch { /* connection already gone */ }
      if (e?.errno === 1213 && attempt < 3) continue;
      throw e;
    } finally {
      // Released after the commit, so the next holder reads what this one wrote.
      if (locked) await c.query('SELECT RELEASE_LOCK(?)', [lock]).catch(() => {});
      c.release();
    }
  }
}

export async function ping(): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
