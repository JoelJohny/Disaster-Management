import { Router } from 'express';
import {
  CampBody, OccupancyBody, ItemBody, StockLineBody, MinQuantityBody, StockChangeBody, TransferBody,
} from '@drms/contracts';
import { validateBody, body } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import { originFor } from '../lib/geo.js';
import * as inventory from '../services/inventory.service.js';
import { h, me, idParam } from './http.js';

/**
 * Relief camps and their stock.
 *
 * Reading the camp list and what camps are short of is open to any signed-in
 * user — a victim looking for shelter, a donor deciding what to give. Changing
 * anything about a camp or its stock is for administrators only, as the
 * synopsis requires.
 */
export const logistics = Router();
const admin = requireRole('ADMIN');

logistics.get('/camps', h(async (req, res) => {
  res.json({ items: await inventory.listCamps(originFor(me(req))) });
}));

// Declared before /camps/:id so "needs" is not read as an id.
logistics.get('/camps/needs', h(async (_req, res) => {
  res.json({ items: await inventory.campNeeds() });
}));

logistics.get('/camps/:id', admin, h(async (req, res) => {
  res.json(await inventory.getCamp(idParam(req)));
}));

logistics.post('/camps', admin, validateBody(CampBody), h(async (req, res) => {
  res.status(201).json(await inventory.createCamp(me(req), body(req)));
}));

logistics.put('/camps/:id', admin, validateBody(CampBody), h(async (req, res) => {
  res.json(await inventory.updateCamp(me(req), idParam(req), body(req)));
}));

logistics.post('/camps/:id/occupancy', admin, validateBody(OccupancyBody), h(async (req, res) => {
  res.json(await inventory.setOccupancy(me(req), idParam(req), body<any>(req).currentOccupancy));
}));

logistics.post('/camps/:id/stock-lines', admin, validateBody(StockLineBody), h(async (req, res) => {
  const b = body<{ itemId: number; minQuantity: number }>(req);
  res.status(201).json(await inventory.addStockLine(me(req), idParam(req), b.itemId, b.minQuantity));
}));

logistics.patch('/camps/:id/stock-lines/:itemId', admin, validateBody(MinQuantityBody), h(async (req, res) => {
  res.json(await inventory.setMinQuantity(
    me(req), idParam(req), idParam(req, 'itemId'), body<any>(req).minQuantity));
}));

logistics.post('/camps/:id/stock', admin, validateBody(StockChangeBody), h(async (req, res) => {
  res.json(await inventory.changeStock(me(req), idParam(req), body(req)));
}));

logistics.post('/camps/:id/transfer', admin, validateBody(TransferBody), h(async (req, res) => {
  res.json(await inventory.transfer(me(req), idParam(req), body(req)));
}));

logistics.get('/items', h(async (_req, res) => {
  res.json({ items: await inventory.listItems() });
}));

logistics.post('/items', admin, validateBody(ItemBody), h(async (req, res) => {
  res.status(201).json(await inventory.createItem(me(req), body(req)));
}));
