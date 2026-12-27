import { Request, Response } from 'express';
import { isLegacyArchiveUser } from './legacy-archive';
import { UserModel } from './models/user';
import { WorkOSService } from './services/workos-service';
import { apiError } from './utils/apiError';
import { describeWorkosError, isWorkosOutage, passwordPolicyMessage, workosErrorCode } from './utils/workos-errors';
import { AvatarService } from './services/avatar-service';
import { authMode } from './auth-mode';
import { BOOT_DEV_USERS, DEV_PASSWORD, isDevUserProvisioningInFlight } from './dev-users';

/**
 * Find a unique username by appending incrementing counters.
 * Exported for testing.
 */
export async function generateUniqueUsername(
  baseUsername: string,
  findOne: (username: string) => Promise<unknown>,
  maxAttempts = 1000,
): Promise<string> {
  let username = baseUsername;
  let counter = 1;
  while (await findOne(username)) {
    if (counter > maxAttempts) {
      throw new Error(`Could not generate a unique username for email prefix "${baseUsername}" after ${maxAttempts} attempts`);
    }
    username = `${baseUsername}${counter}`;
    counter++;
  }
  return username;
}

/**
 * A sign-in WorkOS accepted and this site refuses on purpose. The caller
 * answers it like a wrong password, and it is not a fault to log.
 */
class SignInRefused extends Error {}

/**
 * Something@something.something, within the user model's 254 characters. Not
 * a regular expression: the obvious one backtracks quadratically on a long
 * run of dots, and this runs before anything else looks at the request.
 */
function looksLikeEmail(email: string): boolean {
  if (email.length > 254 || /\s/.test(email)) return false;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) return false;
  const dot = email.lastIndexOf('.');
  return dot > at + 1 && dot < email.length - 1;
}

/**
 * Resolve a WorkOS user to a local user record.
 * Handles three cases:
 *   1. Existing WorkOS-linked user → return it
 *   2. Existing legacy user with matching email → migrate and return it
 *   3. No local user → create one
 */
async function resolveLocalUser(workosUser: {
  id: string;
  email: string;
  emailVerified: boolean;
  externalId?: string | null;
}) {
  let localUser = await UserModel.model.findOne({ workosUserId: workosUser.id });

  // A deleted account keeps its WorkOS id for as long as the identity exists:
  // until WorkOS confirms it is deleted, or for good where this deployment
  // leaves identities in place (account-erasure-service.ts). A sign-in through
  // it gets no session — not for the tombstone, and not for a new, empty
  // account made in its place.
  if (localUser?.deletedAt != null) {
    throw new SignInRefused('account deleted');
  }

  if (!localUser) {
    localUser = await UserModel.model.findOne({ email: workosUser.email });

    // Nobody owns the archive's address, so an identity that has it is not the
    // archive's: linking it would hand over every imported blueprint.
    if (localUser && isLegacyArchiveUser(localUser._id)) {
      throw new SignInRefused('the legacy archive account cannot be signed in to');
    }

    if (localUser) {
      // Migrate existing legacy user
      console.log(`Migrating user ${localUser.id} to WorkOS (workosId: ${workosUser.id})`);
      await WorkOSService.updateUser(workosUser.id, { externalId: (localUser._id as any).toString() });

      localUser.workosUserId = workosUser.id;
      localUser.authProvider = 'workos';
      localUser.migratedToWorkosAt = new Date();
      localUser.hash = undefined;
      localUser.salt = undefined;
      await localUser.save();
    } else {
      // Create new user — derive username from email prefix
      const baseUsername = workosUser.email.split('@')[0].replace(/[^a-zA-Z0-9_-]/g, '');
      const username = await generateUniqueUsername(
        baseUsername,
        (u) => UserModel.model.findOne({ username: u }),
      );

      localUser = new UserModel.model({
        email: workosUser.email,
        username,
        workosUserId: workosUser.id,
        authProvider: 'workos',
      });
      await localUser.save();
      // Best-effort: new users get a pool avatar; empty pool or provider
      // trouble must never block login/registration
      AvatarService.instance.tryAssignOnSignup((localUser._id as any).toString());

      try {
        await WorkOSService.updateUser(workosUser.id, { externalId: (localUser._id as any).toString() });
      } catch (err) {
        console.error('Failed to write externalId to WorkOS (non-fatal):', err);
      }

      const platformOrgId = process.env.WORKOS_PLATFORM_ORG_ID;
      if (platformOrgId) {
        try {
          await WorkOSService.ensureOrgMembership(workosUser.id, platformOrgId);
        } catch (err) {
          console.error('Failed to add auto-provisioned user to platform org (non-fatal):', err);
        }
      }
    }
  } else if (!workosUser.externalId) {
    try {
      await WorkOSService.updateUser(workosUser.id, { externalId: (localUser._id as any).toString() });
    } catch (err) {
      console.error('Failed to write externalId to WorkOS (non-fatal):', err);
    }
  }

  return localUser;
}

export class AuthController {
  constructor() {
    this.login = this.login.bind(this);
    this.register = this.register.bind(this);
    this.verifyEmail = this.verifyEmail.bind(this);
    this.resendVerification = this.resendVerification.bind(this);
    this.sendMagic = this.sendMagic.bind(this);
    this.verifyMagic = this.verifyMagic.bind(this);
    this.forgotPassword = this.forgotPassword.bind(this);
    this.resetPassword = this.resetPassword.bind(this);
    this.mode = this.mode.bind(this);
  }

  /**
   * GET /api/auth/mode
   * Public. Tells the frontend which auth backend is active so the login
   * page can render the dev-user picker instead of the WorkOS flow.
   */
  public async mode(_req: Request, res: Response): Promise<void> {
    const currentMode = authMode();
    if (currentMode === 'local') {
      res.json({
        mode: currentMode,
        devUsers: BOOT_DEV_USERS.map(u => ({ username: u.username, email: u.email, role: u.localRole ?? null })),
        devPassword: DEV_PASSWORD,
      });
      return;
    }
    res.json({ mode: currentMode, devUsers: [] });
  }

  /**
   * POST /api/auth/login
   * Authenticate with email + password. In local mode this checks the
   * stored legacy password directly and never calls WorkOS. In the default
   * (workos) mode it proxies to WorkOS and falls back to a legacy-account
   * hint on failure.
   */
  public async login(req: Request, res: Response): Promise<void> {
    const { email, password } = req.body ?? {};

    if (!email || typeof email !== 'string') {
      res.status(400).json(apiError(400, 'email is required'));
      return;
    }
    if (!password || typeof password !== 'string') {
      res.status(400).json(apiError(400, 'password is required'));
      return;
    }

    if (authMode() === 'local') {
      // Dev users are seeded fire-and-forget right after boot (see
      // dev-users.ts) rather than blocking the server from listening. A
      // login attempt that lands in that short window would otherwise see a
      // misleading invalid_credentials for an account that simply doesn't
      // exist yet.
      if (isDevUserProvisioningInFlight()) {
        res.status(503).json({ error: 'local_auth_provisioning' });
        return;
      }
      try {
        const localUser = await UserModel.model.findOne({ email });
        if (!localUser || localUser.authProvider !== 'legacy' || !localUser.validPassword(password)) {
          res.status(401).json({ error: 'invalid_credentials' });
          return;
        }
        const token = localUser.generateJwt(localUser.localRole);
        res.json({ token });
      } catch (err) {
        console.error('Local login error:', err);
        res.status(401).json({ error: 'invalid_credentials' });
      }
      return;
    }

    let workosUser;
    try {
      ({ user: workosUser } = await WorkOSService.authenticateWithPassword(email, password));
    } catch (err) {
      await this.answerFailedLogin(email, err, res);
      return;
    }

    try {
      const localUser = await resolveLocalUser(workosUser);
      const role = await WorkOSService.getPlatformRole(workosUser.id);
      const token = localUser.generateJwt(role ?? undefined);

      res.json({ token });
    } catch (err) {
      if (err instanceof SignInRefused) {
        res.status(401).json({ error: 'invalid_credentials' });
        return;
      }
      // The password was right; what failed is ours.
      console.error('Login error after WorkOS accepted the password:', err);
      res.status(500).json({ error: 'login_failed' });
    }
  }

  /**
   * Answer a password login WorkOS did not accept. Three different things
   * used to leave here as "invalid_credentials" with no log line: a wrong
   * password, an account whose email was never verified, and WorkOS being
   * unreachable.
   */
  private async answerFailedLogin(email: string, err: unknown, res: Response): Promise<void> {
    if (isWorkosOutage(err)) {
      console.error('Login could not reach WorkOS:', err);
      res.status(503).json({ error: 'auth_unavailable' });
      return;
    }

    // Expected, so one line and no stack; the code is what tells a wrong
    // password from anything else WorkOS may answer.
    console.log(`Login refused by WorkOS: ${describeWorkosError(err)}`);

    if (workosErrorCode(err) === 'email_verification_required') {
      // Registered, never entered the emailed code. The verify page needs
      // the WorkOS user id; an account whose local row was never written
      // (registration failed half way) is looked up in WorkOS instead.
      let userId: string | undefined;
      try {
        const localUser = await UserModel.model.findOne({ email });
        userId = localUser?.workosUserId ?? (await WorkOSService.findUserIdByEmail(email)) ?? undefined;
      } catch (lookupErr) {
        console.error('Lookup error for an unverified login:', lookupErr);
      }
      res.status(403).json({ error: 'email_verification_required', ...(userId ? { userId } : {}) });
      return;
    }

    // WorkOS auth failed — check whether this is a legacy account
    try {
      const existingUser = await UserModel.model.findOne({ email });
      if (existingUser && existingUser.authProvider !== 'workos') {
        res.status(401).json({ error: 'legacy_account' });
        return;
      }
    } catch (dbErr) {
      console.error('DB lookup error during login fallback:', dbErr);
    }
    res.status(401).json({ error: 'invalid_credentials' });
  }

  /**
   * POST /api/auth/register
   * Create a new WorkOS user + local user record.
   */
  public async register(req: Request, res: Response): Promise<void> {
    const { email, password, username } = req.body ?? {};

    if (!email || typeof email !== 'string') {
      res.status(400).json(apiError(400, 'email is required'));
      return;
    }
    if (!password || typeof password !== 'string') {
      res.status(400).json(apiError(400, 'password is required'));
      return;
    }
    if (!username || typeof username !== 'string') {
      res.status(400).json(apiError(400, 'username is required'));
      return;
    }

    // Username format validation (mirrors the model constraint)
    if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
      res.status(400).json(apiError(400, 'Username may only contain letters, numbers, hyphens, and underscores'));
      return;
    }
    if (username.length > 30) {
      res.status(400).json(apiError(400, 'Username must be 30 characters or fewer'));
      return;
    }
    if (!looksLikeEmail(email)) {
      res.status(400).json(apiError(400, 'Please enter a valid email address'));
      return;
    }

    if (authMode() === 'local') {
      try {
        const existingUsername = await UserModel.model.findOne({ username });
        if (existingUsername) {
          res.status(409).json(apiError(409, 'Username is already taken'));
          return;
        }
        const existingEmail = await UserModel.model.findOne({ email });
        if (existingEmail) {
          res.status(409).json(apiError(409, 'An account with that email already exists'));
          return;
        }

        const localUser = new UserModel.model({ email, username, authProvider: 'legacy' });
        localUser.setPassword(password);
        await localUser.save();
        AvatarService.instance.tryAssignOnSignup((localUser._id as any).toString());

        // No email verification in local mode — log straight in.
        const token = localUser.generateJwt(localUser.localRole);
        res.status(201).json({ token, message: 'Account created.' });
      } catch (err: any) {
        // The existence checks above are not atomic with the insert — a
        // concurrent registration can still race past them and hit the
        // unique index, which is the same conflict as the checks above.
        if (err?.code === 11000) {
          const title = err?.keyPattern?.username
            ? 'Username is already taken'
            : 'An account with that email already exists';
          res.status(409).json(apiError(409, title));
          return;
        }
        console.error('Local register error:', err);
        res.status(500).json(apiError(500, 'Registration failed'));
      }
      return;
    }

    // Set once WorkOS has the user, so a failure after that can undo it.
    let createdWorkosUserId: string | undefined;
    try {
      // Check uniqueness before calling WorkOS
      const existingUsername = await UserModel.model.findOne({ username });
      if (existingUsername) {
        res.status(409).json(apiError(409, 'Username is already taken'));
        return;
      }
      // A legacy account has no WorkOS user yet, so WorkOS would accept the
      // address and the local insert below would then fail on it.
      const existingEmail = await UserModel.model.findOne({ email });
      if (existingEmail) {
        res.status(409).json(apiError(409, 'An account with that email already exists'));
        return;
      }

      // Create WorkOS user (unverified — they must enter the emailed code)
      const workosUser = await WorkOSService.createUser(email, password, false);
      createdWorkosUserId = workosUser.id;

      // Create local user
      const localUser = new UserModel.model({
        email,
        username,
        workosUserId: workosUser.id,
        authProvider: 'workos',
      });
      await localUser.save();
      // From here the account exists on both sides: nothing below undoes it.
      createdWorkosUserId = undefined;
      AvatarService.instance.tryAssignOnSignup((localUser._id as any).toString());

      // Write externalId back to WorkOS
      try {
        await WorkOSService.updateUser(workosUser.id, { externalId: (localUser._id as any).toString() });
      } catch (err) {
        console.error('Failed to write externalId to WorkOS (non-fatal):', err);
      }

      // Send verification email — the user must verify before they can log in.
      // A failure here is not a failed registration: the account exists, and
      // the verify page can send the code again.
      try {
        await WorkOSService.sendVerificationEmail(workosUser.id);
      } catch (err) {
        console.error(`Failed to send the verification email at registration: ${describeWorkosError(err)}`);
      }

      res.status(201).json({ message: 'Account created. Please check your email to verify your address before logging in.', userId: workosUser.id });
    } catch (err: any) {
      if (createdWorkosUserId) {
        // WorkOS has the user and this site does not. Left there, the
        // address would be "already taken" on every retry.
        try {
          await WorkOSService.deleteUser(createdWorkosUserId);
        } catch (deleteErr) {
          console.error(`Failed to remove the WorkOS user of a failed registration: ${describeWorkosError(deleteErr)}`);
        }
        // A concurrent registration got past the checks above.
        if (err?.code === 11000) {
          const title = err?.keyPattern?.username
            ? 'Username is already taken'
            : 'An account with that email already exists';
          res.status(409).json(apiError(409, title));
          return;
        }
      }

      // WorkOS refused the password: expected, and the person needs the reason.
      const passwordMessage = passwordPolicyMessage(err);
      if (passwordMessage) {
        console.log(`Register refused by WorkOS: ${describeWorkosError(err)}`);
        res.status(422).json(apiError(422, passwordMessage));
        return;
      }

      if (err?.status === 422 || workosErrorCode(err) === 'user_email_taken') {
        // Which 422s WorkOS sends here is not documented; the line below is
        // how to find out whether one of them is not a taken address.
        console.log(`Register refused by WorkOS: ${describeWorkosError(err)}`);
        res.status(409).json(apiError(409, 'An account with that email already exists'));
        return;
      }
      console.error('Register error:', err);
      res.status(500).json(apiError(500, 'Registration failed'));
    }
  }

  /**
   * POST /api/auth/verify-email
   * Exchange a WorkOS email verification code for a JWT.
   * WorkOS sends the user a link containing ?code=...; the frontend
   * hits this endpoint with that code to complete verification.
   */
  public async verifyEmail(req: Request, res: Response): Promise<void> {
    if (authMode() === 'local') {
      res.status(501).json({ error: 'not_available_in_local_mode' });
      return;
    }
    const { code, userId } = req.body ?? {};

    if (!code || typeof code !== 'string') {
      res.status(400).json(apiError(400, 'code is required'));
      return;
    }
    if (!userId || typeof userId !== 'string') {
      res.status(400).json(apiError(400, 'userId is required'));
      return;
    }

    try {
      const { user: workosUser } = await WorkOSService.verifyEmail(code, userId);

      const localUser = await resolveLocalUser(workosUser);

      // Add to platform org now that the user is verified
      const platformOrgId = process.env.WORKOS_PLATFORM_ORG_ID;
      if (platformOrgId) {
        try {
          await WorkOSService.ensureOrgMembership(workosUser.id, platformOrgId);
        } catch (err) {
          console.error('Failed to add verified user to platform org (non-fatal):', err);
        }
      }

      const role = await WorkOSService.getPlatformRole(workosUser.id);
      const token = localUser.generateJwt(role ?? undefined);

      res.json({ token });
    } catch (err) {
      console.error('verifyEmail error:', err);
      res.status(400).json(apiError(400, 'Invalid or expired verification code'));
    }
  }

  /**
   * POST /api/auth/resend-verification
   * Send the verification code again. The verify page had no way to ask for
   * one, so a code that expired or never arrived was the end of the road.
   * Always returns 200: the answer must not say whether the id is an account.
   */
  public async resendVerification(req: Request, res: Response): Promise<void> {
    if (authMode() === 'local') {
      res.status(501).json({ error: 'not_available_in_local_mode' });
      return;
    }
    const { userId } = req.body ?? {};

    if (!userId || typeof userId !== 'string') {
      res.status(400).json(apiError(400, 'userId is required'));
      return;
    }

    try {
      await WorkOSService.sendVerificationEmail(userId);
    } catch (err) {
      console.error(`resendVerification error (non-fatal): ${describeWorkosError(err)}`);
    }

    res.json({ message: 'If that account still needs verifying, a new code has been sent.' });
  }

  /**
   * POST /api/auth/send-magic
   * Send a magic auth code to the given email. Always returns 200.
   */
  public async sendMagic(req: Request, res: Response): Promise<void> {
    if (authMode() === 'local') {
      res.status(501).json({ error: 'not_available_in_local_mode' });
      return;
    }
    const { email } = req.body ?? {};

    if (!email || typeof email !== 'string') {
      res.status(400).json(apiError(400, 'email is required'));
      return;
    }

    try {
      await WorkOSService.createMagicAuth(email);
    } catch (err) {
      // Log but do not expose — prevents email enumeration
      console.error('sendMagic error (non-fatal):', err);
    }

    res.json({ message: 'If that email has an account, a sign-in code has been sent.' });
  }

  /**
   * POST /api/auth/verify-magic
   * Exchange a magic auth code for a JWT.
   */
  public async verifyMagic(req: Request, res: Response): Promise<void> {
    if (authMode() === 'local') {
      res.status(501).json({ error: 'not_available_in_local_mode' });
      return;
    }
    const { code, email } = req.body ?? {};

    if (!code || typeof code !== 'string') {
      res.status(400).json(apiError(400, 'code is required'));
      return;
    }
    if (!email || typeof email !== 'string') {
      res.status(400).json(apiError(400, 'email is required'));
      return;
    }

    try {
      const { user: workosUser } = await WorkOSService.authenticateWithMagicAuth(code, email);

      const localUser = await resolveLocalUser(workosUser);
      const role = await WorkOSService.getPlatformRole(workosUser.id);
      const token = localUser.generateJwt(role ?? undefined);

      res.json({ token });
    } catch (err) {
      console.error('verifyMagic error:', err);
      res.status(401).json({ error: 'invalid_or_expired_code' });
    }
  }

  /**
   * POST /api/auth/forgot-password
   * Trigger a password reset email via WorkOS. Always returns 200.
   */
  public async forgotPassword(req: Request, res: Response): Promise<void> {
    if (authMode() === 'local') {
      res.status(501).json({ error: 'not_available_in_local_mode' });
      return;
    }
    const { email } = req.body ?? {};

    if (!email || typeof email !== 'string') {
      res.status(400).json(apiError(400, 'email is required'));
      return;
    }

    try {
      // Ensure legacy users exist in WorkOS before attempting a reset
      const localUser = await UserModel.model.findOne({ email });
      if (localUser && localUser.authProvider !== 'workos') {
        await WorkOSService.provisionUser(email, (localUser._id as any).toString());
      }
      await WorkOSService.sendPasswordResetEmail(email);
    } catch (err) {
      // Log but do not expose — prevents email enumeration
      console.error('forgotPassword error (non-fatal):', err);
    }

    res.json({ message: 'If that email has an account, a password reset link has been sent.' });
  }

  /**
   * POST /api/auth/reset-password
   * Reset a user's password using a WorkOS reset token.
   */
  public async resetPassword(req: Request, res: Response): Promise<void> {
    if (authMode() === 'local') {
      res.status(501).json({ error: 'not_available_in_local_mode' });
      return;
    }
    const { token, newPassword } = req.body ?? {};

    if (!token || typeof token !== 'string') {
      res.status(400).json(apiError(400, 'token is required'));
      return;
    }
    if (!newPassword || typeof newPassword !== 'string') {
      res.status(400).json(apiError(400, 'newPassword is required'));
      return;
    }

    try {
      await WorkOSService.resetPassword(token, newPassword);
      res.json({ message: 'Password reset successfully' });
    } catch (err: any) {
      if (workosErrorCode(err) === 'password_reset_token_not_found') {
        console.log(`resetPassword refused by WorkOS: ${describeWorkosError(err)}`);
        res.status(400).json(apiError(400, 'Reset link is invalid or has expired. Please request a new one.'));
        return;
      }

      // Password policy violation, under either code WorkOS may use for it.
      // The 422 is what keeps the reset page's form on screen.
      const passwordMessage = passwordPolicyMessage(err);
      if (passwordMessage) {
        console.log(`resetPassword refused by WorkOS: ${describeWorkosError(err)}`);
        res.status(422).json(apiError(422, passwordMessage));
        return;
      }

      console.error('resetPassword error:', err);
      res.status(400).json(apiError(400, 'Could not reset password. Please request a new reset link.'));
    }
  }

  /**
   * GET /api/auth/profile — re-exported from WorkOSAuthController for convenience.
   * (Not duplicated here; the existing WorkOSAuthController.getProfile still handles it.)
   */
}
