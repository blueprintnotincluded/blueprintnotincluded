import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { BadRequestException, GenericServerException, NotFoundException, UnprocessableEntityException } from '@workos-inc/node';

import { TestSetup } from '../setup/testSetup';
import { generateUniqueUsername } from '../../app/api/auth-controller';
import { WorkOSService } from '../../app/api/services/workos-service';
import { UserModel } from '../../app/api/models/user';
import { describeWorkosError, passwordPolicyMessage } from '../../app/api/utils/workos-errors';

// What WorkOS answered the sign-ups of 2026-12-25 and 2026-12-27 with, as the
// SDK throws it. Any subset of the three reasons can come back.
const TOO_SHORT = { code: 'password_too_short', minimum_length: 10, message: 'The provided password does not meet the minimum length requirements. Please try a password with 10 or more characters.' };
const PWNED = { code: 'password_pwned', occurrences: 3209, message: 'The provided password was found 3209 times in data breaches and is not safe to be used.' };
const TOO_WEAK = { code: 'password_too_weak', warning: 'This is similar to a commonly used password.', suggestions: ['Add another word or two.'], message: 'The provided password is not strong enough. This is similar to a commonly used password.' };

function passwordStrengthError(errors: object[]) {
  return new BadRequestException({
    code: 'password_strength_error',
    message: 'Password does not meet strength requirements.',
    errors: errors as any,
    requestID: 'req_test',
  });
}

// A wrong password and an unverified address both reach the SDK's default
// branch: a body with `code` and no `errors` becomes a GenericServerException
// that keeps the body in `rawData`.
function invalidCredentialsError() {
  return new GenericServerException(400, 'Invalid credentials.', { code: 'invalid_credentials', message: 'Invalid credentials.' }, 'req_test');
}

function emailVerificationRequiredError() {
  return new GenericServerException(
    403,
    'Email ownership must be verified before authentication.',
    {
      code: 'email_verification_required',
      message: 'Email ownership must be verified before authentication.',
      pending_authentication_token: 'pending_token',
      email_verification_id: 'email_verification_01',
    },
    'req_test',
  );
}

describe('Custom Auth API', function () {
  let testData: any;

  beforeEach(async function () {
    this.timeout(5000);
    testData = await TestSetup.beforeEach();
  });

  afterEach(async function () {
    this.timeout(5000);
    sinon.restore();
    await TestSetup.afterEach();
  });

  // ─── POST /api/auth/login ────────────────────────────────────────────────────

  describe('POST /api/auth/login', function () {
    it('should return 400 when email is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ password: 'hunter2' });
      expect(response.status).to.equal(400);
    });

    it('should return 400 when password is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: 'user@example.com' });
      expect(response.status).to.equal(400);
    });

    it('should return legacy_account error for a legacy user when WorkOS auth fails', async function () {
      // testData users are legacy (authProvider: 'legacy') and have no workosUserId.
      // When WorkOS rejects the credentials, the controller falls back to the
      // DB check and finds a legacy user → returns legacy_account.
      sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'authenticateWithPassword').rejects(invalidCredentialsError());
      const legacyUser = testData.users.user1;
      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: legacyUser.email, password: 'any-password' });

      expect(response.status).to.equal(401);
      expect(response.body.error).to.equal('legacy_account');    });

    it('should return invalid_credentials for an unknown email when WorkOS auth fails', async function () {
      const log = sinon.stub(console, 'log');
      const error = sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'authenticateWithPassword').rejects(invalidCredentialsError());
      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: 'nobody@unknown.example', password: 'any-password' });

      expect(response.status).to.equal(401);
      expect(response.body.error).to.equal('invalid_credentials');
      // One line that says what WorkOS answered, and nothing the person typed.
      expect(error.called).to.equal(false);
      const line = log.getCalls().map((c) => c.args.join(' ')).find((l) => l.includes('Login refused'));
      expect(line).to.include('code=invalid_credentials');
      expect(line).to.not.include('nobody@unknown.example');
      expect(line).to.not.include('any-password');
    });

    it('sends an unverified account to the verify step instead of calling the password wrong', async function () {
      sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'authenticateWithPassword').rejects(emailVerificationRequiredError());
      await UserModel.model.create({ email: 'unverified@example.com', username: 'unverified', workosUserId: 'user_unverified', authProvider: 'workos' });

      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: 'unverified@example.com', password: 'a-correct-password' });

      expect(response.status).to.equal(403);
      expect(response.body).to.deep.equal({ error: 'email_verification_required', userId: 'user_unverified' });
    });

    it('finds the unverified account in WorkOS when registration never wrote the local user', async function () {
      sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'authenticateWithPassword').rejects(emailVerificationRequiredError());
      const find = sinon.stub(WorkOSService, 'findUserIdByEmail').resolves('user_orphan');

      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: 'orphan@example.com', password: 'a-correct-password' });

      expect(response.status).to.equal(403);
      expect(response.body).to.deep.equal({ error: 'email_verification_required', userId: 'user_orphan' });
      expect(find.calledOnceWith('orphan@example.com')).to.equal(true);
    });

    for (const [label, failure] of [
      ['WorkOS answers 500', new GenericServerException(500, 'Internal error', {}, 'req_test')],
      ['WorkOS throttles us', new GenericServerException(429, 'Too many requests', {}, 'req_test')],
      ['the call never reaches WorkOS', new Error('fetch failed')],
    ] as const) {
      it(`should return 503 and log it when ${label}`, async function () {
        const error = sinon.stub(console, 'error');
        sinon.stub(WorkOSService, 'authenticateWithPassword').rejects(failure);
        // A legacy account too: an outage is not a reason to send it to a reset.
        const response = await TestSetup.request()
          .post('/api/auth/login')
          .send({ email: testData.users.user1.email, password: 'any-password' });

        expect(response.status).to.equal(503);
        expect(response.body.error).to.equal('auth_unavailable');
        expect(error.calledOnce).to.equal(true);
      });
    }

    it('should return 500, not a wrong password, when the failure comes after WorkOS accepted it', async function () {
      const error = sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'authenticateWithPassword').resolves({ user: { id: 'user_ok', email: 'ok@example.com', emailVerified: true }, accessToken: 't' } as any);
      sinon.stub(UserModel.model, 'findOne').rejects(new Error('database is down'));

      const response = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: 'ok@example.com', password: 'a-correct-password' });

      expect(response.status).to.equal(500);
      expect(response.body.error).to.equal('login_failed');
      expect(error.calledOnce).to.equal(true);
    });
  });

  // ─── POST /api/auth/register ─────────────────────────────────────────────────

  describe('POST /api/auth/register', function () {
    it('should return 400 when email is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/register')
        .send({ password: 'hunter2', username: 'newuser' });
      expect(response.status).to.equal(400);
    });

    it('should return 400 when password is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/register')
        .send({ email: 'new@example.com', username: 'newuser' });
      expect(response.status).to.equal(400);
    });

    it('should return 400 when username is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/register')
        .send({ email: 'new@example.com', password: 'hunter2' });
      expect(response.status).to.equal(400);
    });

    it('should return 400 for invalid username characters', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/register')
        .send({ email: 'new@example.com', password: 'hunter2', username: 'bad user!' });
      expect(response.status).to.equal(400);
    });

    it('should return 409 when username is already taken', async function () {
      const existingUser = testData.users.user1;
      const response = await TestSetup.request()
        .post('/api/auth/register')
        .send({ email: 'brand-new@example.com', password: 'hunter2', username: existingUser.username });
      expect(response.status).to.equal(409);
      expect(response.body.errors[0].title).to.include('taken');
    });
  });

  describe('POST /api/auth/register against WorkOS', function () {
    const body = { email: 'brand-new@example.com', password: 'hunter2', username: 'brandnew' };

    it('should return 422 with every reason when WorkOS rejects the password', async function () {
      const log = sinon.stub(console, 'log');
      const error = sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'createUser').rejects(passwordStrengthError([TOO_SHORT, PWNED, TOO_WEAK]));

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(422);
      const title: string = response.body.errors[0].title;
      expect(title).to.include('at least 10 characters');
      expect(title).to.include('data breach');
      expect(title).to.include('too easy to guess');
      expect(title).to.include('similar to a commonly used password');

      // Expected, so no server error and no stack; and never the password.
      expect(error.called).to.equal(false);
      const logged = log.getCalls().map((c) => c.args.join(' ')).join('\n');
      expect(logged).to.include('reasons=password_too_short,password_pwned,password_too_weak');
      expect(logged).to.not.include('hunter2');
      expect(await UserModel.model.findOne({ username: 'brandnew' })).to.equal(null);
    });

    it('should not claim a length problem when the password is only too weak', async function () {
      sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'createUser').rejects(passwordStrengthError([TOO_WEAK]));

      const response = await TestSetup.request().post('/api/auth/register').send({ ...body, password: 'password1234' });

      expect(response.status).to.equal(422);
      expect(response.body.errors[0].title).to.include('too easy to guess');
      expect(response.body.errors[0].title).to.not.include('characters');
    });

    it('should return 409 when WorkOS says the email is taken', async function () {
      const log = sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'createUser').rejects(
        new UnprocessableEntityException({ code: 'user_creation_error', message: 'Could not create user.', errors: [{ field: 'email', code: 'email_not_available' }], requestID: 'req_test' }),
      );

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(409);
      expect(response.body.errors[0].title).to.include('email already exists');
      // The code is how to learn which 422s WorkOS sends here.
      const logged = log.getCalls().map((c) => c.args.join(' ')).join('\n');
      expect(logged).to.include('code=user_creation_error reasons=email_not_available');
    });

    it('should not log what WorkOS wrote in a 422 message', async function () {
      const log = sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'createUser').rejects(
        new UnprocessableEntityException({ code: 'user_creation_error', message: "The email 'brand-new@example.com' is not available.", requestID: 'req_test' }),
      );

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(409);
      const logged = log.getCalls().map((c) => c.args.join(' ')).join('\n');
      expect(logged).to.include('code=user_creation_error');
      expect(logged).to.not.include('brand-new@example.com');
    });

    it('should answer an overlong or malformed email quickly, before WorkOS', async function () {
      const createUser = sinon.stub(WorkOSService, 'createUser');
      const started = Date.now();

      for (const email of ['a@' + 'a.'.repeat(32000) + ' ', 'a@' + 'a.'.repeat(32000) + 'com', 'a@@b.com', '@b.com', 'a@b.', 'a@.com', 'a b@c.com']) {
        const response = await TestSetup.request().post('/api/auth/register').send({ ...body, email });
        expect(response.status, email.slice(0, 20)).to.equal(400);
      }

      expect(Date.now() - started).to.be.lessThan(1000);
      expect(createUser.called).to.equal(false);
    });

    it('should return 409 without calling WorkOS when a local account has the email', async function () {
      const createUser = sinon.stub(WorkOSService, 'createUser');

      const response = await TestSetup.request()
        .post('/api/auth/register')
        .send({ ...body, email: testData.users.user1.email });

      expect(response.status).to.equal(409);
      expect(response.body.errors[0].title).to.include('email already exists');
      expect(createUser.called).to.equal(false);
    });

    it('should return 400 for something that is not an email address', async function () {
      const createUser = sinon.stub(WorkOSService, 'createUser');

      const response = await TestSetup.request().post('/api/auth/register').send({ ...body, email: 'not-an-address' });

      expect(response.status).to.equal(400);
      expect(response.body.errors[0].title).to.include('valid email');
      expect(createUser.called).to.equal(false);
    });

    it('should return 500 and log an unexpected WorkOS failure', async function () {
      const error = sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'createUser').rejects(new GenericServerException(500, 'Internal error', {}, 'req_test'));

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(500);
      expect(error.calledOnce).to.equal(true);
    });

    it('should create the account and send the code', async function () {
      sinon.stub(WorkOSService, 'createUser').resolves({ id: 'user_new' } as any);
      sinon.stub(WorkOSService, 'updateUser').resolves({} as any);
      const send = sinon.stub(WorkOSService, 'sendVerificationEmail').resolves({} as any);

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(201);
      expect(response.body.userId).to.equal('user_new');
      expect(send.calledOnceWith('user_new')).to.equal(true);
      const saved = await UserModel.model.findOne({ username: 'brandnew' });
      expect(saved?.workosUserId).to.equal('user_new');
    });

    it('should still answer 201 when the verification email fails: the account exists', async function () {
      sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'createUser').resolves({ id: 'user_new' } as any);
      sinon.stub(WorkOSService, 'updateUser').resolves({} as any);
      sinon.stub(WorkOSService, 'sendVerificationEmail').rejects(new GenericServerException(500, 'Internal error', {}, 'req_test'));
      const deleteUser = sinon.stub(WorkOSService, 'deleteUser');

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(201);
      expect(response.body.userId).to.equal('user_new');
      expect(deleteUser.called).to.equal(false);
    });

    it('should remove the WorkOS user when the local user cannot be saved', async function () {
      sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'createUser').resolves({ id: 'user_new' } as any);
      const deleteUser = sinon.stub(WorkOSService, 'deleteUser').resolves('deleted');
      sinon.stub(UserModel.model.prototype, 'save').rejects(new Error('database is down'));

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(500);
      expect(deleteUser.calledOnceWith('user_new')).to.equal(true);
    });

    it('should return 409 when a concurrent registration takes the username first', async function () {
      sinon.stub(WorkOSService, 'createUser').resolves({ id: 'user_new' } as any);
      const deleteUser = sinon.stub(WorkOSService, 'deleteUser').resolves('deleted');
      sinon.stub(UserModel.model.prototype, 'save').rejects(Object.assign(new Error('E11000'), { code: 11000, keyPattern: { username: 1 } }));

      const response = await TestSetup.request().post('/api/auth/register').send(body);

      expect(response.status).to.equal(409);
      expect(response.body.errors[0].title).to.include('taken');
      expect(deleteUser.calledOnceWith('user_new')).to.equal(true);
    });
  });

  // ─── POST /api/auth/resend-verification ──────────────────────────────────────

  describe('POST /api/auth/resend-verification', function () {
    it('should return 400 when userId is missing', async function () {
      const response = await TestSetup.request().post('/api/auth/resend-verification').send({});
      expect(response.status).to.equal(400);
    });

    it('should send a new code', async function () {
      const send = sinon.stub(WorkOSService, 'sendVerificationEmail').resolves({} as any);

      const response = await TestSetup.request().post('/api/auth/resend-verification').send({ userId: 'user_new' });

      expect(response.status).to.equal(200);
      expect(send.calledOnceWith('user_new')).to.equal(true);
    });

    it('should answer the same when WorkOS has no such user', async function () {
      sinon.stub(console, 'error');
      const send = sinon.stub(WorkOSService, 'sendVerificationEmail');
      send.withArgs('user_new').resolves({} as any);
      send.withArgs('user_nobody').rejects(
        new NotFoundException({ code: 'entity_not_found', message: 'User not found', path: '/user_management/users/user_nobody/email_verification/send', requestID: 'req_test' }),
      );

      const known = await TestSetup.request().post('/api/auth/resend-verification').send({ userId: 'user_new' });
      const unknown = await TestSetup.request().post('/api/auth/resend-verification').send({ userId: 'user_nobody' });

      expect(unknown.status).to.equal(known.status);
      expect(unknown.body).to.deep.equal(known.body);
    });
  });

  // ─── POST /api/auth/send-magic ───────────────────────────────────────────────

  describe('POST /api/auth/send-magic', function () {
    it('should return 400 when email is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/send-magic')
        .send({});
      expect(response.status).to.equal(400);
    });
  });

  // ─── POST /api/auth/verify-magic ─────────────────────────────────────────────

  describe('POST /api/auth/verify-magic', function () {
    it('should return 400 when code is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/verify-magic')
        .send({ email: 'user@example.com' });
      expect(response.status).to.equal(400);
    });

    it('should return 400 when email is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/verify-magic')
        .send({ code: 'some-code' });
      expect(response.status).to.equal(400);
    });
  });

  // ─── POST /api/auth/forgot-password ──────────────────────────────────────────

  describe('POST /api/auth/forgot-password', function () {
    it('should return 400 when email is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/forgot-password')
        .send({});
      expect(response.status).to.equal(400);
    });
  });

  // ─── POST /api/auth/reset-password ───────────────────────────────────────────

  describe('POST /api/auth/reset-password', function () {
    it('should return 400 when token is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/reset-password')
        .send({ newPassword: 'newpass123' });
      expect(response.status).to.equal(400);
    });

    it('should return 400 when newPassword is missing', async function () {
      const response = await TestSetup.request()
        .post('/api/auth/reset-password')
        .send({ token: 'some-token' });
      expect(response.status).to.equal(400);
    });

    it('should return 400 with a descriptive message when the token is not found', async function () {
      sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'resetPassword').rejects(
        new NotFoundException({ code: 'password_reset_token_not_found', message: 'Could not locate user with provided token', path: '/user_management/password_reset/confirm', requestID: 'req_test' }),
      );

      const response = await TestSetup.request()
        .post('/api/auth/reset-password')
        .send({ token: 'expired-token', newPassword: 'NewPass123!' });

      expect(response.status).to.equal(400);
      expect(response.body.errors[0].title).to.include('invalid or has expired');
    });

    it('should return 422 with every reason when WorkOS rejects the password as it does at sign-up', async function () {
      sinon.stub(console, 'log');
      const error = sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'resetPassword').rejects(passwordStrengthError([TOO_SHORT, PWNED]));

      const response = await TestSetup.request()
        .post('/api/auth/reset-password')
        .send({ token: 'valid-token', newPassword: 'weak' });

      // 422 is what keeps the reset page's form on screen; any other status
      // reads there as a dead link.
      expect(response.status).to.equal(422);
      expect(response.body.errors[0].title).to.include('at least 10 characters');
      expect(response.body.errors[0].title).to.include('data breach');
      expect(error.called).to.equal(false);
    });

    it('should return 422 and keep the form usable when WorkOS rejects the password', async function () {
      sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'resetPassword').rejects(
        new BadRequestException({ code: 'password_reset_error', message: 'Could not reset password.', errors: [{ message: 'Password is too weak' }], requestID: 'req_test' }),
      );

      const response = await TestSetup.request()
        .post('/api/auth/reset-password')
        .send({ token: 'valid-token', newPassword: 'weak' });

      expect(response.status).to.equal(422);
      expect(response.body.errors[0].title).to.include('Password is too weak.');
    });

    it('should return 422 with a generic policy message when WorkOS errors array has no message', async function () {
      sinon.stub(console, 'log');
      sinon.stub(WorkOSService, 'resetPassword').rejects(
        new BadRequestException({ code: 'password_reset_error', message: 'Could not reset password.', requestID: 'req_test' }),
      );

      const response = await TestSetup.request()
        .post('/api/auth/reset-password')
        .send({ token: 'valid-token', newPassword: 'weak' });

      expect(response.status).to.equal(422);
      expect(response.body.errors[0].title).to.include('does not meet the requirements');
    });

    it('should return 400 for an unexpected WorkOS error', async function () {
      sinon.stub(console, 'error');
      sinon.stub(WorkOSService, 'resetPassword').rejects(new Error('Unexpected network failure'));

      const response = await TestSetup.request()
        .post('/api/auth/reset-password')
        .send({ token: 'some-token', newPassword: 'NewPass123!' });

      expect(response.status).to.equal(400);
    });
  });

  // ─── WorkOS error helpers ────────────────────────────────────────────────────

  describe('passwordPolicyMessage', function () {
    it('is null for an error that is not about the password', function () {
      expect(passwordPolicyMessage(new Error('boom'))).to.equal(null);
      expect(passwordPolicyMessage(invalidCredentialsError())).to.equal(null);
      expect(passwordPolicyMessage(undefined)).to.equal(null);
    });

    it('says a reason it does not know once, too', function () {
      const reused = { code: 'password_reused', message: 'You have used this password before' };
      expect(passwordPolicyMessage(passwordStrengthError([reused, reused]))).to.equal(
        'Please choose a different password. You have used this password before.',
      );
    });

    it('says each reason once', function () {
      const message = passwordPolicyMessage(passwordStrengthError([PWNED, PWNED]));
      expect(message).to.equal('Please choose a different password. It has appeared in a data breach, so it is not safe to use.');
    });

    it('passes on the message of a reason it does not know', function () {
      const message = passwordPolicyMessage(passwordStrengthError([{ code: 'password_reused', message: 'You have used this password before' }]));
      expect(message).to.equal('Please choose a different password. You have used this password before.');
    });
  });

  describe('describeWorkosError', function () {
    it('leaves out the message, which can hold an email address', function () {
      const err = new GenericServerException(400, "One-time code for 'someone@example.com' has expired.", { code: 'magic_auth_expired' }, 'req_1');
      expect(describeWorkosError(err)).to.equal('GenericServerException status=400 code=magic_auth_expired request=req_1');
    });
  });

  // ─── generateUniqueUsername ───────────────────────────────────────────────────

  describe('generateUniqueUsername', function () {
    it('returns the base username when it is not taken', async function () {
      const result = await generateUniqueUsername('alice', async () => null);
      expect(result).to.equal('alice');
    });

    it('appends a counter when the base username is taken', async function () {
      // 'alice' is taken, 'alice1' is free
      const result = await generateUniqueUsername('alice', async (u) => (u === 'alice' ? {} : null));
      expect(result).to.equal('alice1');
    });

    it('increments the counter until a free username is found', async function () {
      // 'bob', 'bob1', 'bob2' are taken; 'bob3' is free
      const taken = new Set(['bob', 'bob1', 'bob2']);
      const result = await generateUniqueUsername('bob', async (u) => (taken.has(u) ? {} : null));
      expect(result).to.equal('bob3');
    });

    it('throws after maxAttempts when no unique username can be found', async function () {
      // Every candidate is "taken"
      let threw = false;
      try {
        await generateUniqueUsername('x', async () => ({}), 3);
      } catch (err: any) {
        threw = true;
        expect(err.message).to.include('Could not generate a unique username');
        expect(err.message).to.include('"x"');
        expect(err.message).to.include('3 attempts');
      }
      expect(threw).to.equal(true);
    });
  });
});
