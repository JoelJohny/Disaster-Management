import type { Request, Response, NextFunction } from 'express';
import { unauthorized } from '../lib/errors.js';

/** Wrap an async handler so a rejection reaches the error middleware. */
export const h = (fn: (req: Request, res: Response) => Promise<any>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

/** The signed-in user; requireAuth guarantees one on every non-public route. */
export const me = (req: Request) => {
  if (!req.user) throw unauthorized();
  return req.user;
};

/** A numeric route parameter, or NaN — which every query treats as "no such row". */
export const idParam = (req: Request, name = 'id') => Number(req.params[name]);

/** Send a CSV download. */
export function sendCsv(res: Response, filename: string, csv: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  // A byte-order mark, so Excel reads ₹ and Malayalam names as UTF-8.
  res.send('﻿' + csv);
}
