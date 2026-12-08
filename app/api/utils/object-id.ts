import { Request, Response, NextFunction } from 'express';
import { apiError } from './apiError';

// Every document id the site hands out is a 24-hex-digit Mongo ObjectId.
// `mongoose.Types.ObjectId.isValid` is not this test: it also accepts any
// 12-character string ("details-spec") and any number, so a crawler's junk
// path passes it. If legacy ids from the original site are ever imported,
// this is the one place that has to learn their shape.
const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

export function isObjectIdString(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID.test(value);
}

// Route params that name a document. Registered with `app.param`, so every
// route using one of these names refuses a malformed id with 400 before its
// handler (or its auth) runs, and no handler can forget the check.
export const OBJECT_ID_PARAMS = ['id', 'blueprintId', 'versionId'];

// Pages a person opens: a malformed id there still gets the site, which says
// the blueprint was not found, instead of a blank page.
const PAGE_ROUTES = new Set(['/b/:blueprintId', '/blueprint/:blueprintId']);

export function requireObjectIdParam(
  req: Request,
  res: Response,
  next: NextFunction,
  value: string
): void {
  if (isObjectIdString(value)) {
    next();
    return;
  }
  res.status(400);
  if (PAGE_ROUTES.has(req.route?.path)) {
    // Skips this route; the catch-all serves the site, keeping the 400.
    next('route');
    return;
  }
  if (req.path.startsWith('/api/')) {
    res.json(apiError(400, 'Invalid id'));
    return;
  }
  res.send();
}
