import { Request, Response, NextFunction } from 'express';
import { UserModel, UserJwt } from '../models/user';
import { apiError } from '../utils/apiError';
import { isObjectIdString } from '../utils/object-id';
import { bearerToken, setViewerAccount, viewerAccount } from '../utils/optionalViewer';
import { AccountErasureService } from '../services/account-erasure-service';

// A JWT is good for up to seven days and nothing can call one back, so a
// deleted account's token — in another tab, on another device — would keep
// working. Two things stop it, and both ask the same question of the database:
// "is the account behind this token a tombstone?" (not "does this user exist":
// a token whose user document is simply absent behaves as it always has).
//
//   checkViewerAccount    runs before every route, for any request that
//                         carries a valid token, and records the answer. The
//                         routes that take a token as optional read it through
//                         optionalViewer, which then sees nobody: without this
//                         a deleted admin's token still opened other people's
//                         drafts.
//   requireActiveAccount  runs on every route behind `auth` and refuses the
//                         request: it could otherwise publish a blueprint
//                         owned by a tombstone.
//
// One lookup by _id per request that carries a token; the second reuses the
// first's answer.

function tombstoneExists(userId: string): Promise<boolean> {
  return UserModel.model.exists({ _id: userId, deletedAt: { $ne: null } }).then(found => found != null);
}

export function checkViewerAccount(req: Request, _res: Response, next: NextFunction): void {
  const userId = bearerToken(req)?._id;
  if (userId == null || !isObjectIdString(String(userId))) {
    next();
    return;
  }
  tombstoneExists(String(userId))
    .then(deleted => setViewerAccount(req, deleted ? 'deleted' : 'active'))
    // Not an error here: a route that needs the account says so itself
    // (requireActiveAccount, below), and one that only personalizes its
    // answer serves the anonymous one.
    .catch(() => setViewerAccount(req, 'unknown'))
    .finally(() => next());
}

// Fails closed: if the database cannot answer, the request is refused rather
// than waved through (the handler would have needed the database anyway).
export function requireActiveAccount(req: Request, res: Response, next: NextFunction): void {
  const refuse = () => {
    // The client reads this code and drops its stored token
    // (auth-interceptor.ts).
    res.status(401).json({ error: 'account_deleted' });
  };

  const known = viewerAccount(req);
  if (known === 'deleted') return refuse();
  if (known === 'active') return next();

  const user = req.user as UserJwt | undefined;
  const userId = user?._id != null ? String(user._id) : null;
  if (userId == null || !isObjectIdString(userId)) {
    next();
    return;
  }

  tombstoneExists(userId)
    .then(deleted => (deleted ? refuse() : next()))
    .catch(err => {
      console.log('requireActiveAccount lookup error');
      console.log(err);
      res.status(503).json(apiError(503, 'Could not verify the account'));
    });
}

/**
 * For a handler that has just created something public (a comment, a
 * blueprint, a fork). The checks above ran when the request arrived; the
 * account may have been deleted between then and the write, and what was
 * written would stay up until the deletion's second pass. If so, it is taken
 * down, the request is answered `401 account_deleted`, and this resolves true:
 * the handler stops there.
 *
 * A lookup that fails is not a reason to fail a write that succeeded: the
 * second pass still covers a deleted account.
 */
export async function refuseIfDeletedMeanwhile(userId: unknown, res: Response): Promise<boolean> {
  try {
    if (userId == null || !isObjectIdString(String(userId))) return false;
    if (!(await AccountErasureService.hideIfDeleted(String(userId)))) return false;
  } catch (err) {
    console.log('refuseIfDeletedMeanwhile lookup error');
    console.log(err);
    return false;
  }
  res.status(401).json({ error: 'account_deleted' });
  return true;
}
