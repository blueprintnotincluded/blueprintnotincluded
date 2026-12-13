import { Request, Response } from 'express';
import { UserModel, UserJwt, ACTIVE_USER } from './models/user';
import { WorkOSService } from './services/workos-service';
import { AccountErasureService } from './services/account-erasure-service';
import { authMode } from './auth-mode';
import { apiError } from './utils/apiError';
import { DeleteAccountRequest, DeleteAccountResponse } from '../../lib/index';

function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export class AccountController {
  constructor() {
    this.deleteAccount = this.deleteAccount.bind(this);
  }

  /**
   * POST /api/users/me/delete
   *
   * Deletes the caller's account, for good (services/account-erasure-service.ts
   * says what that means row by row). A session token alone is not enough:
   * tokens live for a week in localStorage, and this cannot be undone. The
   * request must also
   *
   *   - spell out the account's email address (`confirmEmail`), the same
   *     "type it to confirm" the dialog asks for — checked here too, so the
   *     check is not merely a property of the page; and
   *   - prove, now, that it comes from the account's owner: the password, or
   *     a one-time code mailed to the account's address for the accounts that
   *     never set one (magic-link sign-ups, and accounts carried over from the
   *     old site). The dialog gets the code from the ordinary
   *     /api/auth/send-magic.
   *
   * Errors carry a machine-readable `error` code, like the auth endpoints,
   * because the dialog words each one differently. A proof that could not be
   * checked (WorkOS unreachable) is not a wrong proof: 503
   * `verification_unavailable`, and nothing is deleted.
   */
  public async deleteAccount(req: Request, res: Response): Promise<void> {
    const jwtUser = req.user as UserJwt;
    const { confirmEmail, password, code } = (req.body ?? {}) as Partial<DeleteAccountRequest>;

    if (typeof confirmEmail !== 'string' || confirmEmail.trim() === '') {
      res.status(400).json({ error: 'confirmation_required' });
      return;
    }
    const hasPassword = typeof password === 'string' && password !== '';
    const hasCode = typeof code === 'string' && code.trim() !== '';
    if (hasPassword === hasCode) {
      // Neither, or both: the request has to say which proof it is offering.
      res.status(400).json({ error: 'credential_required' });
      return;
    }

    try {
      const user = await UserModel.model.findOne({ _id: jwtUser._id, ...ACTIVE_USER });
      if (!user || !user.email) {
        res.status(404).json(apiError(404, 'User not found'));
        return;
      }

      if (!sameEmail(confirmEmail, user.email)) {
        res.status(400).json({ error: 'confirmation_mismatch' });
        return;
      }

      if (authMode() === 'local') {
        if (!hasPassword || !user.validPassword(password as string)) {
          res.status(401).json({ error: 'invalid_credentials' });
          return;
        }
      } else {
        if (!user.workosUserId) {
          // An account from the old site that was never signed in to since
          // the move: there is nothing to check a password or a code against.
          res.status(409).json({ error: 'reauth_unavailable' });
          return;
        }
        const verified = await AccountController.verifyWithWorkos(
          user.email,
          user.workosUserId,
          hasPassword ? { password: password as string } : { code: (code as string).trim() }
        );
        if (verified === 'unavailable') {
          res.status(503).json({ error: 'verification_unavailable' });
          return;
        }
        if (verified === 'rejected') {
          res.status(401).json({ error: hasPassword ? 'invalid_credentials' : 'invalid_or_expired_code' });
          return;
        }
      }

      const outcome = await AccountErasureService.deleteAccount(user._id as any);
      if (outcome.status === 'not-found') {
        // Lost a race with another deletion of the same account.
        res.status(404).json(apiError(404, 'User not found'));
        return;
      }
      // 'pending' is still a yes: the account is already unreachable, and the
      // rest is retried without the person (the service logged it as an error).
      // The one thing the person has to be told is when that rest includes
      // taking their blueprints and comments down, because until the retry
      // those are still public.
      const response: DeleteAccountResponse = {
        deleted: true,
        contentRemoved: outcome.status === 'erased' || outcome.hidden,
      };
      res.json(response);
    } catch (err) {
      console.log('deleteAccount error');
      console.log(err);
      res.status(500).json(apiError(500, 'Failed to delete account'));
    }
  }

  // 'verified' only when WorkOS accepts the credential *and* it belongs to
  // this account's identity — the address is the stored one, never the
  // caller's. Either other answer deletes nothing; they differ in what the
  // person is told. WorkOS refusing a credential is a 4xx; no answer at all, a
  // 5xx, a timeout or a rate limit says nothing about the credential.
  private static async verifyWithWorkos(
    email: string,
    workosUserId: string,
    proof: { password: string } | { code: string }
  ): Promise<'verified' | 'rejected' | 'unavailable'> {
    try {
      const { user: workosUser } =
        'password' in proof
          ? await WorkOSService.authenticateWithPassword(email, proof.password)
          : await WorkOSService.authenticateWithMagicAuth(proof.code, email);
      return workosUser.id === workosUserId ? 'verified' : 'rejected';
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      const refused =
        typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (refused) return 'rejected';
      console.log('deleteAccount: WorkOS could not check the credential');
      console.log(err);
      return 'unavailable';
    }
  }
}
