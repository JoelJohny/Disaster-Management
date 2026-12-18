import { Router } from 'express';
import { ListAuditQuery, REPORT_NAMES, type ReportName } from '@drms/contracts';
import { validateQuery, query } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import { notFound } from '../lib/errors.js';
import * as reportsService from '../services/reports.service.js';
import { h, sendCsv } from './http.js';

/** Analytical reports and the audit log. Administrators only. */
export const reports = Router();
const admin = requireRole('ADMIN');

reports.get('/reports', admin, h(async (_req, res) => {
  res.json({ items: REPORT_NAMES });
}));

reports.get('/reports/:name', admin, h(async (req, res) => {
  const name = String(req.params.name) as ReportName;
  if (!REPORT_NAMES.includes(name)) throw notFound('No such report.');
  const report = await reportsService.build(name);
  if (req.query.format === 'csv') {
    const rows = report.totals ? [...report.rows, report.totals] : report.rows;
    return sendCsv(res, `${name}.csv`, reportsService.toCsv(report.columns, rows));
  }
  res.json(report);
}));

reports.get('/audit-logs', admin, validateQuery(ListAuditQuery), h(async (req, res) => {
  const f = query<any>(req);
  if (req.query.format === 'csv') {
    // The export honours the same filters, up to 5,000 rows.
    const all = await reportsService.auditLog({ ...f, page: 1, pageSize: 5000 });
    return sendCsv(res, 'audit-log.csv', reportsService.toCsv(reportsService.AUDIT_COLUMNS,
      all.items.map(i => ({ ...i, piiRevealed: i.piiRevealed ? 'Yes' : 'No' }))));
  }
  res.json(await reportsService.auditLog(f));
}));
