import { Request } from 'express';
import jwt from 'jsonwebtoken';
import { UserJwt } from '../models/user';

// What middleware/active-account.ts found out about the account behind a
// request's token. Kept beside the request rather than on it, so nothing a
// client sends can set it.
export type ViewerAccount = 'active' | 'deleted' | 'unknown';
const viewerAccounts = new WeakMap<Request, ViewerAccount>();

export function setViewerAccount(req: Request, state: ViewerAccount): void {
  viewerAccounts.set(req, state);
}

export function viewerAccount(req: Request): ViewerAccount | undefined {
  return viewerAccounts.get(req);
}

/** The payload of a valid Bearer token, whatever has become of its account. */
export function bearerToken(req: Request): UserJwt | null {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  try {
    return jwt.verify(header.slice(7), process.env.JWT_SECRET as string, { algorithms: ['HS256'] }) as UserJwt;
  } catch {
    return null;
  }
}

// For anonymous routes (no express-jwt middleware) that still personalize
// their response when a valid Bearer token is present — likedByMe, canDelete,
// ownedByMe. Invalid or absent tokens just mean an anonymous viewer.
//
// So does the token of an account that has since been deleted. Its payload
// still says who it was, and for an admin still says `role: 'admin'`, which
// these routes would otherwise trust to show other people's drafts. Where the
// account could not be checked the viewer is anonymous too: these routes give
// a token nothing but extra access.
export function optionalViewer(req: Request): UserJwt | null {
  const state = viewerAccounts.get(req);
  if (state === 'deleted' || state === 'unknown') return null;
  return bearerToken(req);
}
