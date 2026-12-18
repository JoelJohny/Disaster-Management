import { Router } from 'express';
import { PledgeBody, WalkInDonationBody, ReceiveDonationBody, ListDonationsQuery } from '@drms/contracts';
import { validateBody, validateQuery, body, query } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import * as service from '../services/donations.service.js';
import { h, me, idParam } from './http.js';

/**
 * Donations. Donors pledge and follow their own; administrators confirm
 * arrival, record walk-ins and see everything. The totals are public to any
 * signed-in user, because transparency is the point.
 */
export const donations = Router();

donations.post('/donations', requireRole('DONOR'), validateBody(PledgeBody), h(async (req, res) => {
  res.status(201).json(await service.pledge(me(req), body(req)));
}));

donations.post('/donations/walk-in', requireRole('ADMIN'), validateBody(WalkInDonationBody), h(async (req, res) => {
  res.status(201).json(await service.walkIn(me(req), body(req)));
}));

// Declared before /donations/:id so "summary" is not read as an id.
donations.get('/donations/summary', h(async (_req, res) => {
  res.json(await service.summary());
}));

donations.get('/donations', requireRole('DONOR', 'ADMIN'), validateQuery(ListDonationsQuery), h(async (req, res) => {
  res.json(await service.list(me(req), query(req)));
}));

donations.get('/donations/:id', requireRole('DONOR', 'ADMIN'), h(async (req, res) => {
  res.json(await service.get(me(req), idParam(req)));
}));

donations.post('/donations/:id/cancel', requireRole('DONOR', 'ADMIN'), h(async (req, res) => {
  res.json(await service.cancel(me(req), idParam(req)));
}));

donations.post('/donations/:id/receive', requireRole('ADMIN'), validateBody(ReceiveDonationBody), h(async (req, res) => {
  res.json(await service.receive(me(req), idParam(req), body(req)));
}));
