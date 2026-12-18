import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, Response, NextFunction } from 'express';

/**
 * Facts about the HTTP request in progress, available to any code it calls.
 *
 * The audit log records the caller's IP address for every action, but the
 * services that write audit rows should not have to accept `req` just to pass
 * one field through. AsyncLocalStorage carries it across every await in the
 * request's call chain instead.
 */
interface RequestContext { ip: string | null; }

const store = new AsyncLocalStorage<RequestContext>();

export function withRequestContext(req: Request, _res: Response, next: NextFunction) {
  store.run({ ip: req.ip ?? null }, next);
}

/** The caller's IP, or null outside an HTTP request (a script, the seed). */
export const currentIp = () => store.getStore()?.ip ?? null;
