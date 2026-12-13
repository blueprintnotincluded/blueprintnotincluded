import { Request, Response, NextFunction } from 'express';
import { UserModel, UserJwt } from '../models/user';
import { apiError } from '../utils/apiError';
import { isObjectIdString } from '../utils/object-id';

// A JWT is good for up to seven days and nothing can call one back, so a
// deleted account's token — in another tab, on another device — would keep
// working: it could publish a blueprint owned by a tombstone. Every route
// behind `auth` therefore asks first whether the account is still there.
//
// One lookup by _id per authenticated request. It asks "is this a tombstone",
// not "does this user exist", so a token whose user document is simply absent
// behaves as it always has.
//
// Fails closed: if the database cannot answer, the request is refused rather
// than waved through (the handler would have needed the database anyway).
export function requireActiveAccount(req: Request, res: Response, next: NextFunction): void {
  const user = req.user as UserJwt | undefined;
  const userId = user?._id != null ? String(user._id) : null;
  if (userId == null || !isObjectIdString(userId)) {
    next();
    return;
  }

  UserModel.model
    .exists({ _id: userId, deletedAt: { $ne: null } })
    .then(tombstone => {
      if (tombstone) {
        // The client reads this code and drops its stored token
        // (auth-interceptor.ts).
        res.status(401).json({ error: 'account_deleted' });
        return;
      }
      next();
    })
    .catch(err => {
      console.log('requireActiveAccount lookup error');
      console.log(err);
      res.status(503).json(apiError(503, 'Could not verify the account'));
    });
}
