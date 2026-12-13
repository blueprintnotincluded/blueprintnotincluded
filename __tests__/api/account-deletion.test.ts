import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import fs from 'fs';
import os from 'os';
import path from 'path';
import mongoose, { Types } from 'mongoose';

import { TestSetup, TestDbHelper } from '../setup/testSetup';
import { UserModel, tombstoneEmail, tombstoneUsername } from '../../app/api/models/user';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { BlueprintVersionModel } from '../../app/api/models/blueprint-version';
import { BlueprintSearchModel } from '../../app/api/models/blueprint-search';
import { BlueprintEventModel } from '../../app/api/models/blueprint-event';
import { BlueprintRatingModel } from '../../app/api/models/blueprint-rating';
import { BlueprintBookmarkModel } from '../../app/api/models/blueprint-bookmark';
import { PreviewImageModel } from '../../app/api/models/preview-image';
import { CommentModel } from '../../app/api/models/comment';
import { FollowModel } from '../../app/api/models/follow';
import { NotificationModel } from '../../app/api/models/notification';
import { FeedbackModel } from '../../app/api/models/feedback';
import { AvatarModel } from '../../app/api/models/avatar';
import { AvatarBatchModel } from '../../app/api/models/avatar-batch';
import { AvatarSeedUploadModel } from '../../app/api/models/avatar-seed-upload';
import { TranslationUnitModel } from '../../app/api/models/translation-unit';
import { WorkOSService } from '../../app/api/services/workos-service';
import { hashSourceText } from '../../app/api/services/translation-service';
import { AccountErasureService, ERASED_TEXT } from '../../app/api/services/account-erasure-service';
import { AvatarService } from '../../app/api/services/avatar-service';
import { PreviewImageService } from '../../app/api/services/preview-image-service';
import { BOOT_DEV_USERS, DEV_PASSWORD, ensureDevUsers } from '../../app/api/dev-users';
import { drainBackgroundTasks } from '../../app/api/services/background-tasks';

const WORKOS_ID = 'user_01LEAVING';

// How WorkOS says no to a credential: an API error with a 4xx status. An
// error without one is WorkOS not answering at all.
function workosRefusal(message: string): Error {
  return Object.assign(new Error(message), { status: 401 });
}
const PASSWORD = 'correct horse battery staple';

describe('Account deletion', function () {
  let testData: any;
  // user1 leaves; user2 and user3 stay and must not notice beyond the
  // absence of user1.
  let leaver: any;
  let stayer: any;
  let token: string;
  let stayerToken: string;
  let passwordStub: sinon.SinonStub;
  let deleteUserStub: sinon.SinonStub;

  const originalAuthMode = process.env.AUTH_MODE;
  const originalDisposition = process.env.ACCOUNT_DELETION_WORKOS;

  beforeEach(async function () {
    this.timeout(5000);
    testData = await TestSetup.beforeEach();
    leaver = testData.users.user1;
    stayer = testData.users.user2;
    await UserModel.model.updateOne(
      { _id: leaver._id },
      { $set: { workosUserId: WORKOS_ID, authProvider: 'workos', bio: 'I build SPOMs' } }
    );
    token = leaver.generateJwt();
    stayerToken = stayer.generateJwt();

    delete process.env.AUTH_MODE;
    delete process.env.ACCOUNT_DELETION_WORKOS;

    // WorkOS accepts exactly one password for the leaver's address.
    passwordStub = sinon.stub(WorkOSService, 'authenticateWithPassword').callsFake((async (
      email: string,
      password: string
    ) => {
      if (email === leaver.email && password === PASSWORD) return { user: { id: WORKOS_ID } };
      throw workosRefusal('invalid credentials');
    }) as any);
    deleteUserStub = sinon.stub(WorkOSService, 'deleteUser').resolves('deleted');
  });

  afterEach(async function () {
    this.timeout(5000);
    sinon.restore();
    if (originalAuthMode === undefined) delete process.env.AUTH_MODE;
    else process.env.AUTH_MODE = originalAuthMode;
    if (originalDisposition === undefined) delete process.env.ACCOUNT_DELETION_WORKOS;
    else process.env.ACCOUNT_DELETION_WORKOS = originalDisposition;
    await TestSetup.afterEach();
  });

  function requestDeletion(body: Record<string, unknown>, bearer: string | null = token) {
    const request = TestSetup.request().post('/api/users/me/delete');
    if (bearer != null) request.set('Authorization', `Bearer ${bearer}`);
    return request.send(body);
  }

  async function deleteLeaver() {
    const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
    expect(response.status).to.equal(200);
    expect(response.body).to.deep.equal({ deleted: true, contentRemoved: true });
    await drainBackgroundTasks();
  }

  async function expectUntouched() {
    const user = await UserModel.model.findById(leaver._id).lean();
    expect(user!.username).to.equal(leaver.username);
    expect(user!.deletedAt ?? null).to.equal(null);
    expect(deleteUserStub.called).to.equal(false);
  }

  // ─── What it takes to be allowed ───────────────────────────────────────────

  describe('what the request has to prove', function () {
    it('needs a session', async function () {
      const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD }, null);
      expect(response.status).to.equal(401);
      await expectUntouched();
    });

    it('needs the email address typed out', async function () {
      const response = await requestDeletion({ password: PASSWORD });
      expect(response.status).to.equal(400);
      expect(response.body.error).to.equal('confirmation_required');
      await expectUntouched();
    });

    it('refuses a typed address that is not the account\'s', async function () {
      const response = await requestDeletion({ confirmEmail: stayer.email, password: PASSWORD });
      expect(response.status).to.equal(400);
      expect(response.body.error).to.equal('confirmation_mismatch');
      // The credential is never even tried against a mismatched confirmation.
      expect(passwordStub.called).to.equal(false);
      await expectUntouched();
    });

    it('accepts the address in any case, with stray spaces', async function () {
      const response = await requestDeletion({
        confirmEmail: `  ${leaver.email.toUpperCase()} `,
        password: PASSWORD,
      });
      expect(response.status).to.equal(200);
    });

    it('needs exactly one credential', async function () {
      const neither = await requestDeletion({ confirmEmail: leaver.email });
      expect(neither.status).to.equal(400);
      expect(neither.body.error).to.equal('credential_required');

      const both = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD, code: '123456' });
      expect(both.status).to.equal(400);
      expect(both.body.error).to.equal('credential_required');
      await expectUntouched();
    });

    it('refuses a wrong password', async function () {
      const response = await requestDeletion({ confirmEmail: leaver.email, password: 'guess' });
      expect(response.status).to.equal(401);
      expect(response.body.error).to.equal('invalid_credentials');
      await expectUntouched();
    });

    it('says so, and deletes nothing, when WorkOS cannot be asked', async function () {
      const log = sinon.stub(console, 'log');
      for (const failure of [
        new Error('socket hang up'),
        Object.assign(new Error('bad gateway'), { status: 502 }),
        Object.assign(new Error('slow down'), { status: 429 }),
      ]) {
        passwordStub.rejects(failure);
        const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
        // Not "wrong password": the password was never looked at.
        expect(response.status).to.equal(503);
        expect(response.body.error).to.equal('verification_unavailable');
      }
      log.restore();
      await expectUntouched();
    });

    it('refuses a credential that belongs to a different WorkOS identity', async function () {
      passwordStub.callsFake((async () => ({ user: { id: 'user_01SOMEONEELSE' } })) as any);
      const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
      expect(response.status).to.equal(401);
      await expectUntouched();
    });

    it('accepts a mailed one-time code instead of a password', async function () {
      const magic = sinon.stub(WorkOSService, 'authenticateWithMagicAuth').callsFake((async (
        code: string,
        email: string
      ) => {
        if (code === '424242' && email === leaver.email) return { user: { id: WORKOS_ID } };
        throw workosRefusal('bad code');
      }) as any);

      const wrong = await requestDeletion({ confirmEmail: leaver.email, code: '000000' });
      expect(wrong.status).to.equal(401);
      expect(wrong.body.error).to.equal('invalid_or_expired_code');
      await expectUntouched();

      const right = await requestDeletion({ confirmEmail: leaver.email, code: ' 424242 ' });
      expect(right.status).to.equal(200);
      expect(magic.calledWith('424242', leaver.email)).to.equal(true);
      expect(passwordStub.called).to.equal(false);
    });

    it('cannot verify an account that has no WorkOS identity', async function () {
      await UserModel.model.updateOne({ _id: leaver._id }, { $unset: { workosUserId: '' } });
      const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
      expect(response.status).to.equal(409);
      expect(response.body.error).to.equal('reauth_unavailable');
      await expectUntouched();
    });

    it('checks the stored password itself in local auth mode', async function () {
      process.env.AUTH_MODE = 'local';
      const user = await UserModel.model.findById(leaver._id);
      user!.setPassword('local-secret');
      await user!.save();

      const wrong = await requestDeletion({ confirmEmail: leaver.email, password: 'nope' });
      expect(wrong.status).to.equal(401);
      await expectUntouched();

      const right = await requestDeletion({ confirmEmail: leaver.email, password: 'local-secret' });
      expect(right.status).to.equal(200);
      expect(passwordStub.called).to.equal(false);
    });
  });

  // ─── The account itself ────────────────────────────────────────────────────

  describe('the account', function () {
    it('becomes a tombstone that holds nothing about the person', async function () {
      // A field from some older schema that today's code has never heard of.
      await UserModel.model.collection.updateOne(
        { _id: leaver._id },
        { $set: { legacyRealName: 'Jane Doe', themePreference: 'custom', resetToken: 'abc' } }
      );

      process.env.ACCOUNT_DELETION_WORKOS = 'delete';
      await deleteLeaver();

      let raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw).to.not.equal(null);
      // Until the second pass: hashes of the erased text, which is how a
      // translation that was cached late is still found (nothing readable).
      expect(Object.keys(raw!).sort()).to.deep.equal(
        ['_id', 'authProvider', 'deletedAt', 'email', 'erasedAt', 'settledAt', 'translationHashes', 'username'].sort()
      );
      for (const hash of raw!.translationHashes) expect(hash).to.match(/^[0-9a-f]{16,}$/);
      const log = sinon.stub(console, 'log');
      await AccountErasureService.resumePending(0, 0);
      log.restore();
      raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(Object.keys(raw!).sort()).to.deep.equal(
        ['_id', 'authProvider', 'deletedAt', 'email', 'erasedAt', 'settledAt', 'username'].sort()
      );
      expect(raw!.email).to.equal(tombstoneEmail(leaver._id));
      expect(raw!.username).to.equal(tombstoneUsername(leaver._id));
      expect(raw!.deletedAt).to.be.instanceOf(Date);
      expect(raw!.erasedAt).to.be.instanceOf(Date);
      expect(JSON.stringify(raw)).to.not.include(leaver.username);
    });

    it('uses a tombstone name that nobody can register', async function () {
      const name = tombstoneUsername(leaver._id);
      // The one rule every username has ever had to pass (the schema's, and
      // the register endpoint's) refuses it.
      expect(name).to.not.match(/^[a-zA-Z0-9_-]+$/);
      expect(name.length).to.be.at.most(30);
      expect(tombstoneEmail(new Types.ObjectId())).to.match(/.+@.+\..+/);

      const squat = await TestSetup.request()
        .post('/api/auth/register')
        .send({ email: 'squatter@example.com', password: 'a long enough password', username: name });
      expect(squat.status).to.equal(400);
      expect(await UserModel.model.collection.countDocuments({ username: name })).to.equal(0);
    });

    it('is still deleted when another row already holds its placeholder values', async function () {
      // Rows that could not be made through the site, holding exactly what
      // this account's tombstone would be given.
      await UserModel.model.collection.insertMany([
        { email: 'one@example.com', username: tombstoneUsername(leaver._id), authProvider: 'legacy' },
        { email: tombstoneEmail(leaver._id), username: 'squatter', authProvider: 'legacy' },
      ]);
      await FeedbackModel.model.collection.insertOne({
        userId: leaver._id,
        userEmail: leaver.email,
        username: leaver.username,
        message: 'hello',
        createdAt: new Date(),
      });

      await deleteLeaver();

      const raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw!.deletedAt).to.be.instanceOf(Date);
      expect(raw!.erasedAt).to.be.instanceOf(Date);
      expect(raw!.username).to.match(/^deleted:/).and.not.equal(tombstoneUsername(leaver._id));
      expect(raw!.email).to.match(/@deleted\.invalid$/).and.not.equal(tombstoneEmail(leaver._id));
      // Whatever the tombstone ended up holding is what other rows are given.
      const feedback = await FeedbackModel.model.collection.findOne({ userId: leaver._id });
      expect(feedback!.username).to.equal(raw!.username);
      expect(feedback!.userEmail).to.equal(raw!.email);
      const profile = await TestSetup.request().get(`/api/users/${leaver.username}/profile`);
      expect(profile.status).to.equal(404);
    });

    it('leaves the email address and the username free to register again', async function () {
      await deleteLeaver();
      const again = await UserModel.model.create({ email: leaver.email, username: leaver.username });
      expect(again._id.toString()).to.not.equal(leaver._id.toString());
    });

    it('is unreachable: profile, avatar and follow lists 404 under the old name and the new', async function () {
      await deleteLeaver();
      for (const name of [leaver.username, tombstoneUsername(leaver._id)]) {
        for (const path of ['profile', 'avatar', 'followers', 'following']) {
          const response = await TestSetup.request().get(`/api/users/${name}/${path}`);
          expect(response.status, `${name}/${path}`).to.equal(404);
        }
      }
    });

    it('cannot be followed', async function () {
      await deleteLeaver();
      const response = await TestSetup.request()
        .post('/api/follow')
        .set('Authorization', `Bearer ${stayerToken}`)
        .send({ followeeId: leaver._id.toString(), follow: true });
      expect(response.status).to.equal(404);
    });

    it('has its still-valid token refused everywhere, with a code the client can act on', async function () {
      await deleteLeaver();

      const patch = await TestSetup.request()
        .patch('/api/users/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ bio: 'back from the dead' });
      expect(patch.status).to.equal(401);
      expect(patch.body.error).to.equal('account_deleted');

      const feed = await TestSetup.request().get('/api/feed').set('Authorization', `Bearer ${token}`);
      expect(feed.status).to.equal(401);

      const again = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
      expect(again.status).to.equal(401);

      // Other people's sessions are unaffected by the extra check.
      const other = await TestSetup.request()
        .patch('/api/users/me')
        .set('Authorization', `Bearer ${stayerToken}`)
        .send({ bio: 'still here' });
      expect(other.status).to.equal(200);
    });

    it('gets nothing from its token on routes where a token is optional', async function () {
      // The leaver was an admin: the role is in the token, and these routes
      // trust it to show other people's drafts.
      const adminToken = leaver.generateJwt('admin');
      const draft = await TestDbHelper.createTestBlueprint(stayer._id, {
        name: 'Not ready yet',
        isPublished: false,
      });
      const read = (path: string, bearer: string | null) => {
        const request = TestSetup.request().get(path);
        if (bearer != null) request.set('Authorization', `Bearer ${bearer}`);
        return request;
      };
      const paths = [
        `/api/getblueprint/${draft._id}`,
        `/api/getblueprintmod/${draft._id}`,
        `/api/blueprints/${draft._id}`,
        `/api/blueprints/${draft._id}/comments`,
      ];
      for (const path of paths) {
        expect((await read(path, adminToken)).status, `${path} as a live admin`).to.equal(200);
      }

      await deleteLeaver();

      for (const path of paths) {
        expect((await read(path, adminToken)).status, `${path} after deletion`).to.equal(404);
      }
      // Anonymous, not refused: what anyone may see, the token still sees.
      const published = await read(`/api/getblueprint/${testData.blueprints.recentBlueprint._id}`, adminToken);
      expect(published.status).to.equal(200);
      // Nobody else's token is affected.
      expect((await read(`/api/getblueprint/${draft._id}`, stayerToken)).status).to.equal(200);
    });

    it('is not listed as a follower while a follow row outlives it', async function () {
      await deleteLeaver();
      // What an interrupted deletion leaves behind until it is retried.
      await FollowModel.model.collection.insertMany([
        { followerId: leaver._id, followeeId: stayer._id, createdAt: new Date() },
        { followerId: stayer._id, followeeId: leaver._id, createdAt: new Date() },
      ]);
      for (const list of ['followers', 'following']) {
        const response = await TestSetup.request().get(`/api/users/${stayer.username}/${list}`);
        expect(response.status).to.equal(200);
        expect(JSON.stringify(response.body)).to.not.include('deleted:');
        expect(response.body.users.map((user: any) => user.id)).to.not.include(leaver._id.toString());
      }
    });

    it('still lets a token through whose user document is simply absent', async function () {
      const ghost = new UserModel.model({ _id: new Types.ObjectId(), email: 'ghost@example.com', username: 'ghost' });
      const response = await TestSetup.request()
        .get('/api/notifications')
        .set('Authorization', `Bearer ${ghost.generateJwt()}`);
      expect(response.status).to.equal(200);
    });
  });

  // ─── Blueprints and forks ──────────────────────────────────────────────────

  describe('its blueprints', function () {
    let blueprintId: Types.ObjectId;

    beforeEach(function () {
      blueprintId = testData.blueprints.popularBlueprint._id;
    });

    it('404 on every route and drop out of the lists', async function () {
      await deleteLeaver();

      for (const path of ['', '/summary', '/related', '/comments', '/versions', '/thumbnail', '/raw', '/preview/card.webp']) {
        const response = await TestSetup.request().get(`/api/blueprints/${blueprintId}${path}`);
        expect(response.status, path || '(details)').to.equal(404);
      }
      // The editor's open, the in-game mod's import, and the share page's
      // thumbnail and meta tags.
      for (const url of [`/api/getblueprint/${blueprintId}`, `/api/getblueprintmod/${blueprintId}`, `/b/${blueprintId}/thumbnail`]) {
        const response = await TestSetup.request().get(url);
        expect(response.status, url).to.equal(404);
      }
      const page = await TestSetup.request().get(`/b/${blueprintId}`);
      expect(page.status).to.equal(404);
      expect(page.text ?? '').to.not.include('Super Coal Generator Setup');

      const list = await TestSetup.request().get('/api/getblueprints');
      expect(list.status).to.equal(200);
      const ids = list.body.blueprints.map((blueprint: any) => blueprint.id);
      expect(ids).to.not.include(blueprintId.toString());
      expect(list.body.blueprints.every((blueprint: any) => blueprint.ownerName !== leaver.username)).to.equal(true);
    });

    it('are emptied, drafts and already-deleted ones included', async function () {
      const draft = await TestDbHelper.createTestBlueprint(leaver._id, {
        name: 'Secret draft',
        isPublished: false,
      });
      const longGone = new Date('2026-01-01T00:00:00Z');
      const binned = await TestDbHelper.createTestBlueprint(leaver._id, {
        name: 'Binned last year',
        deletedAt: longGone,
      });
      await BlueprintModel.model.updateOne(
        { _id: blueprintId },
        { $set: { description: 'My base, my rules', subcategory: 'spom', rawSource: '{"friendlyname":"x"}', rawSourceFormat: 'json' } }
      );
      await PreviewImageModel.model.create({
        blueprintId,
        variant: 'card.webp',
        bytes: Buffer.from('x'),
        contentType: 'image/webp',
        renderedAt: new Date(),
      });
      expect(await BlueprintSearchModel.model.countDocuments({ blueprintId })).to.be.greaterThan(0);

      await deleteLeaver();

      for (const id of [blueprintId, draft._id, binned._id]) {
        const raw = await BlueprintModel.model.collection.findOne({ _id: id as Types.ObjectId });
        expect(raw!.name).to.equal(ERASED_TEXT);
        expect(raw).to.not.have.property('data');
        expect(raw!.description).to.equal(null);
        expect(raw!.subcategory).to.equal(null);
        expect(raw!.rawSource).to.equal(null);
        expect(raw!.thumbnail).to.equal('svg_nothing');
        expect(raw!.deletedAt).to.be.instanceOf(Date);
        // The row itself survives: other records point at it.
        expect(raw!.owner.toString()).to.equal(leaver._id.toString());
      }
      // A blueprint deleted earlier keeps the date it was deleted on.
      const binnedAfter = await BlueprintModel.model.findById(binned._id).lean();
      expect(binnedAfter!.deletedAt!.getTime()).to.equal(longGone.getTime());

      expect(await PreviewImageModel.model.countDocuments({ blueprintId })).to.equal(0);
      expect(await BlueprintSearchModel.model.countDocuments({ blueprintId })).to.equal(0);

      // One 'deleted' event per blueprint that was live until now.
      const events = await BlueprintEventModel.model.find({ actorId: leaver._id, type: 'deleted' }).lean();
      expect(events.map(event => event.blueprintId.toString()).sort()).to.deep.equal(
        [blueprintId.toString(), draft._id.toString()].sort()
      );
    });

    it('drop the cached translations of their titles and descriptions', async function () {
      const blueprint = await BlueprintModel.model.findById(blueprintId).lean();
      const unit = (text: string) => ({
        textHash: hashSourceText(text),
        sourceLang: 'auto',
        targetLang: 'ru',
        mode: 'standard',
        detectedSourceLang: 'en',
        translatedText: 'перевод',
        provider: 'google',
        charCount: text.length,
      });
      await TranslationUnitModel.model.collection.insertMany([
        unit(blueprint!.name),
        unit("somebody else's title"),
      ]);

      await deleteLeaver();

      expect(await TranslationUnitModel.model.countDocuments({ textHash: hashSourceText(blueprint!.name) })).to.equal(0);
      expect(
        await TranslationUnitModel.model.countDocuments({ textHash: hashSourceText("somebody else's title") })
      ).to.equal(1);
    });

    it('leave a fork someone else made whole, shown as forked from a deleted blueprint', async function () {
      const forked = await TestSetup.request()
        .post(`/api/blueprints/${blueprintId}/fork`)
        .set('Authorization', `Bearer ${stayerToken}`);
      expect(forked.status).to.be.oneOf([200, 201]);
      await drainBackgroundTasks();
      const fork = await BlueprintModel.model.findOne({ owner: stayer._id, 'forkedFrom.blueprintId': blueprintId });
      expect(fork).to.not.equal(null);
      const dataBefore = JSON.stringify(fork!.data);
      expect(dataBefore).to.include('Generator');

      await deleteLeaver();

      const details = await TestSetup.request()
        .get(`/api/blueprints/${fork!._id}`)
        .set('Authorization', `Bearer ${stayerToken}`);
      expect(details.status).to.equal(200);
      expect(details.body.forkedFrom.blueprintId).to.equal(blueprintId.toString());
      expect(details.body.forkedFrom.blueprintName).to.equal(null);
      expect(JSON.stringify(details.body)).to.not.include(leaver.username);

      // The fork's own content and version never depended on the parent's.
      const forkAfter = await BlueprintModel.model.findById(fork!._id);
      expect(JSON.stringify(forkAfter!.data)).to.equal(dataBefore);
      const forkVersion = await BlueprintVersionModel.model.findById(forkAfter!.currentVersionId).lean();
      expect(JSON.stringify(forkVersion!.data)).to.equal(dataBefore);
      const versions = await TestSetup.request()
        .get(`/api/blueprints/${fork!._id}/versions`)
        .set('Authorization', `Bearer ${stayerToken}`);
      expect(versions.status).to.equal(200);

      // The parent's version row is still there for the fork to point at, empty.
      const parentVersion = await BlueprintVersionModel.model.collection.findOne({
        _id: fork!.forkedFrom!.versionId,
      });
      expect(parentVersion).to.not.equal(null);
      expect(parentVersion).to.not.have.property('data');
      expect(parentVersion!.deletedAt).to.be.instanceOf(Date);

      // And the fork can itself still be forked (by its owner: it is a draft).
      const second = await TestSetup.request()
        .post(`/api/blueprints/${fork!._id}/fork`)
        .set('Authorization', `Bearer ${stayerToken}`);
      expect(second.status).to.be.oneOf([200, 201]);
    });

    it('take the forks the account made of other people\'s blueprints with them', async function () {
      const theirs = testData.blueprints.recentBlueprint._id;
      const forked = await TestSetup.request()
        .post(`/api/blueprints/${theirs}/fork`)
        .set('Authorization', `Bearer ${token}`);
      expect(forked.status).to.be.oneOf([200, 201]);
      await drainBackgroundTasks();

      await deleteLeaver();

      const fork = await BlueprintModel.model.collection.findOne({ owner: leaver._id, 'forkedFrom.blueprintId': theirs });
      expect(fork!.deletedAt).to.be.instanceOf(Date);
      expect(fork).to.not.have.property('data');
      // The original is exactly as it was.
      const original = await TestSetup.request().get(`/api/blueprints/${theirs}`);
      expect(original.status).to.equal(200);
    });
  });

  // ─── Everything that pointed at the account ────────────────────────────────

  describe('what other people keep', function () {
    it('keeps replies under a removed comment, and other people\'s comments everywhere', async function () {
      const theirBlueprint = testData.blueprints.recentBlueprint._id;
      const mine = await CommentModel.model.create({
        blueprintId: theirBlueprint,
        authorId: leaver._id,
        body: 'Call me on 555-0100',
      });
      const lonely = await CommentModel.model.create({
        blueprintId: theirBlueprint,
        authorId: leaver._id,
        body: 'nobody answered this one',
      });
      const reply = await CommentModel.model.create({
        blueprintId: theirBlueprint,
        authorId: stayer._id,
        parentId: mine._id,
        body: `thanks {{user:${leaver._id.toString()}}}!`,
      });
      const onTheirs = await CommentModel.model.create({
        blueprintId: testData.blueprints.popularBlueprint._id,
        authorId: stayer._id,
        body: 'nice build',
      });

      await deleteLeaver();

      const list = await TestSetup.request().get(`/api/blueprints/${theirBlueprint}/comments`);
      expect(list.status).to.equal(200);
      // The comment with a reply stays as a placeholder; the one without is gone.
      expect(list.body.threads).to.have.length(1);
      const thread = list.body.threads[0];
      expect(thread.comment.id).to.equal(mine._id.toString());
      expect(thread.comment.deleted).to.equal(true);
      expect(thread.comment.author).to.equal(null);
      expect(thread.comment.segments).to.deep.equal([]);
      expect(thread.replies).to.have.length(1);
      expect(thread.replies[0].id).to.equal(reply._id.toString());
      expect(thread.replies[0].author.username).to.equal(stayer.username);
      // The reply's mention of the deleted account resolves to nobody.
      const mention = thread.replies[0].segments.find((segment: any) => segment.type === 'user');
      expect(mention.name).to.equal(null);
      expect(JSON.stringify(list.body)).to.not.include('555-0100');
      expect(JSON.stringify(list.body)).to.not.include(tombstoneUsername(leaver._id));

      for (const id of [mine._id, lonely._id]) {
        const raw = await CommentModel.model.collection.findOne({ _id: id as Types.ObjectId });
        expect(raw!.body).to.equal(ERASED_TEXT);
        expect(raw!.deletedAt).to.be.instanceOf(Date);
      }
      // What someone else wrote on a blueprint that is now gone is still theirs.
      const kept = await CommentModel.model.findById(onTheirs._id).lean();
      expect(kept!.body).to.equal('nice build');
      expect(kept!.deletedAt ?? null).to.equal(null);
    });

    it('cannot be mentioned by its tombstone name', async function () {
      await deleteLeaver();
      const response = await TestSetup.request()
        .post(`/api/blueprints/${testData.blueprints.recentBlueprint._id}/comments`)
        .set('Authorization', `Bearer ${stayerToken}`)
        .send({ body: `hello @${tombstoneUsername(leaver._id)}` });
      expect(response.status).to.be.oneOf([200, 201]);
      const stored = await CommentModel.model.findOne({ authorId: stayer._id }).lean();
      expect(stored!.body).to.not.include('{{user:');
    });

    it('keeps the votes it cast, cut loose from the account', async function () {
      // The seed has the leaver's 4 stars on the recent blueprint; a second
      // deleted account's vote sits beside it to show the two cannot collide.
      const theirBlueprint = testData.blueprints.recentBlueprint._id;
      const alsoLeaving = testData.users.user3;
      await BlueprintRatingModel.model.create({
        blueprintId: theirBlueprint,
        userId: alsoLeaving._id.toString(),
        value: 2,
      });
      await BlueprintModel.model.updateOne({ _id: theirBlueprint }, { ratingCount: 2, ratingAverage: 3 });

      await deleteLeaver();
      expect((await AccountErasureService.deleteAccount(alsoLeaving._id)).status).to.equal('erased');

      expect(
        await BlueprintRatingModel.model.countDocuments({
          userId: { $in: [leaver._id.toString(), alsoLeaving._id.toString()] },
        })
      ).to.equal(0);
      const votes = await BlueprintRatingModel.model.find({ blueprintId: theirBlueprint }).lean();
      expect(votes.map(vote => vote.value).sort()).to.deep.equal([2, 4]);
      const blueprint = await BlueprintModel.model.findById(theirBlueprint).lean();
      expect(blueprint!.ratingCount).to.equal(2);
      expect(blueprint!.ratingAverage).to.equal(3);
    });

    it('removes bookmarks, follows and notifications in both directions', async function () {
      const third = testData.users.user3;
      await BlueprintBookmarkModel.model.create({
        blueprintId: testData.blueprints.recentBlueprint._id,
        userId: leaver._id.toString(),
      });
      await BlueprintBookmarkModel.model.create({
        blueprintId: testData.blueprints.popularBlueprint._id,
        userId: stayer._id.toString(),
      });
      await FollowModel.model.create({ followerId: leaver._id, followeeId: stayer._id });
      await FollowModel.model.create({ followerId: stayer._id, followeeId: leaver._id });
      await FollowModel.model.create({ followerId: third._id, followeeId: stayer._id });
      await NotificationModel.model.create({ recipientId: leaver._id, actorId: stayer._id, type: 'follow' });
      await NotificationModel.model.create({ recipientId: stayer._id, actorId: leaver._id, type: 'follow' });
      await NotificationModel.model.create({ recipientId: stayer._id, actorId: third._id, type: 'follow' });

      await deleteLeaver();

      expect(await BlueprintBookmarkModel.model.countDocuments({ userId: leaver._id.toString() })).to.equal(0);
      // Someone else's bookmark of a now-deleted blueprint is theirs to keep;
      // their Saved list simply no longer shows it.
      expect(await BlueprintBookmarkModel.model.countDocuments({ userId: stayer._id.toString() })).to.equal(1);
      expect(await FollowModel.model.countDocuments({})).to.equal(1);
      expect(await NotificationModel.model.countDocuments({})).to.equal(1);

      const profile = await TestSetup.request().get(`/api/users/${stayer.username}/profile`);
      expect(profile.body.followerCount).to.equal(1);
      expect(profile.body.followingCount).to.equal(0);

      const inbox = await TestSetup.request()
        .get('/api/notifications')
        .set('Authorization', `Bearer ${stayerToken}`);
      expect(inbox.status).to.equal(200);
      expect(inbox.body.notifications).to.have.length(1);
      expect(inbox.body.unreadCount).to.equal(1);
      expect(inbox.body.notifications[0].actorUsername).to.equal(third.username);
    });

    it('keeps feedback for the admin without the name or address on it', async function () {
      await FeedbackModel.model.create({
        userId: leaver._id,
        userEmail: leaver.email,
        username: leaver.username,
        message: 'the save button is broken',
      });

      await deleteLeaver();

      const feedback = await FeedbackModel.model.findOne({ userId: leaver._id }).lean();
      expect(feedback!.message).to.equal('the save button is broken');
      expect(feedback!.userEmail).to.equal(tombstoneEmail(leaver._id));
      expect(feedback!.username).to.equal(tombstoneUsername(leaver._id));
    });

    it('takes the username out of the page address a report was sent from', async function () {
      const ownProfile = await FeedbackModel.model.create({
        userId: leaver._id,
        userEmail: leaver.email,
        username: leaver.username,
        message: 'my profile looks odd',
        url: `https://blueprintnotincluded.org/profile/${leaver.username}?tab=rated#top`,
      });
      const elsewhere = await FeedbackModel.model.create({
        userId: leaver._id,
        userEmail: leaver.email,
        username: leaver.username,
        message: 'and so does this',
        url: 'https://blueprintnotincluded.org/discover?sort=hot',
      });
      const someoneElses = await FeedbackModel.model.create({
        userId: stayer._id,
        userEmail: stayer.email,
        username: stayer.username,
        message: 'looking at a profile',
        url: `https://blueprintnotincluded.org/profile/${stayer.username}`,
      });

      await deleteLeaver();

      const scrubbed = await FeedbackModel.model.findById(ownProfile._id).lean();
      expect(scrubbed!.url).to.equal('https://blueprintnotincluded.org/profile/[deleted]?tab=rated#top');
      expect(scrubbed!.message).to.equal('my profile looks odd');
      expect((await FeedbackModel.model.findById(elsewhere._id).lean())!.url).to.include('/discover?sort=hot');
      expect((await FeedbackModel.model.findById(someoneElses._id).lean())!.url).to.include(stayer.username);
    });

    it('deletes the photo and what was drawn from it, but not an avatar someone else now wears', async function () {
      const upload = await AvatarSeedUploadModel.model.create({
        userId: leaver._id,
        bytes: Buffer.from('photo'),
        contentType: 'image/jpeg',
        sha256: 'photo-sha',
      });
      const avatar = (fields: Record<string, unknown>) =>
        AvatarModel.model.create({
          providerModel: 'test',
          promptTemplate: 'test',
          prompt: 'test',
          status: 'ready',
          bytes: Buffer.from('png'),
          ...fields,
        });
      const worn = await avatar({ sourceType: 'user-upload', seedUploadId: upload._id, assignedTo: leaver._id });
      const spare = await avatar({ sourceType: 'user-upload', seedUploadId: upload._id });
      const adopted = await avatar({ sourceType: 'user-upload', seedUploadId: upload._id, assignedTo: stayer._id });
      const fromPool = await avatar({ sourceType: 'seed-batch', assignedTo: leaver._id, assignedAt: new Date() });
      const batch = await AvatarBatchModel.model.create({
        providerModel: 'test',
        promptTemplate: 'test',
        prompt: 'test',
        sourceType: 'user-upload',
        seedUploadId: upload._id,
        requestedBy: leaver._id,
        bytes: Buffer.from('grid'),
        contentType: 'image/png',
        sha256: 'grid-sha',
      });
      const randomBatch = await AvatarBatchModel.model.create({
        providerModel: 'test',
        promptTemplate: 'test',
        prompt: 'test',
        sourceType: 'random',
        requestedBy: leaver._id,
        bytes: Buffer.from('grid2'),
        contentType: 'image/png',
        sha256: 'grid2-sha',
      });
      await UserModel.model.updateOne({ _id: leaver._id }, { avatarId: worn._id });

      await deleteLeaver();

      expect(await AvatarSeedUploadModel.model.countDocuments({})).to.equal(0);
      expect(await AvatarModel.model.findById(worn._id)).to.equal(null);
      expect(await AvatarModel.model.findById(spare._id)).to.equal(null);
      expect(await AvatarBatchModel.model.findById(batch._id)).to.equal(null);

      const stillWorn = await AvatarModel.model.findById(adopted._id).lean();
      expect(stillWorn!.assignedTo!.toString()).to.equal(stayer._id.toString());
      expect(stillWorn!.seedUploadId).to.equal(null);
      // It is a likeness of the person who left: its wearer keeps it, but it
      // never goes back to the pool for someone else to be handed.
      expect(stillWorn!.discardOnRelease).to.equal(true);

      const released = await AvatarModel.model.findById(fromPool._id).lean();
      expect(released!.assignedTo).to.equal(null);
      expect(released!.assignedAt).to.equal(null);

      const keptBatch = await AvatarBatchModel.model.findById(randomBatch._id).lean();
      expect(keptBatch!.requestedBy).to.equal(null);

      // The wearer takes it off: gone, not pooled. An ordinary avatar is pooled.
      const log = sinon.stub(console, 'log');
      await UserModel.model.updateOne({ _id: stayer._id }, { avatarId: adopted._id });
      expect(await AvatarService.instance.releaseCurrentAvatar(stayer._id.toString())).to.equal(true);
      await AvatarService.instance.release(fromPool._id.toString());
      log.restore();
      expect(await AvatarModel.model.findById(adopted._id)).to.equal(null);
      expect(await AvatarModel.model.findById(fromPool._id)).to.not.equal(null);
    });

    it('deletes such an avatar when its wearer\'s account is deleted too', async function () {
      const likeness = await AvatarModel.model.create({
        providerModel: 'test',
        promptTemplate: 'test',
        prompt: 'test',
        status: 'ready',
        bytes: Buffer.from('png'),
        sourceType: 'user-upload',
        assignedTo: leaver._id,
        discardOnRelease: true,
      });
      await deleteLeaver();
      expect(await AvatarModel.model.findById(likeness._id)).to.equal(null);
    });
  });

  // ─── WorkOS, and deletions that get interrupted ────────────────────────────

  describe('the WorkOS identity', function () {
    it('is left alone unless this deployment is told to delete it, and still gets no session', async function () {
      await deleteLeaver();
      expect(deleteUserStub.called).to.equal(false);
      // The tombstone keeps the id for as long as the identity exists.
      let raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw!.workosUserId).to.equal(WORKOS_ID);
      expect(raw!.erasedAt).to.be.instanceOf(Date);

      // Which is what refuses a sign-in through it, rather than making the
      // identity a new, empty account.
      const usersBefore = await UserModel.model.countDocuments({});
      const log = sinon.stub(console, 'log');
      const login = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: leaver.email, password: PASSWORD });
      expect(login.status).to.equal(401);
      expect(await UserModel.model.countDocuments({})).to.equal(usersBefore);

      // The second pass keeps it too.
      await AccountErasureService.resumePending(0, 0);
      raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw!.workosUserId).to.equal(WORKOS_ID);
      expect(deleteUserStub.called).to.equal(false);

      // Told to delete identities later on, the deployment removes this one.
      process.env.ACCOUNT_DELETION_WORKOS = 'delete';
      await AccountErasureService.resumePending();
      log.restore();
      expect(deleteUserStub.calledOnceWith(WORKOS_ID)).to.equal(true);
      raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw).to.not.have.property('workosUserId');
    });

    it('is deleted where ACCOUNT_DELETION_WORKOS=delete', async function () {
      process.env.ACCOUNT_DELETION_WORKOS = 'delete';
      await deleteLeaver();
      expect(deleteUserStub.calledOnceWith(WORKOS_ID)).to.equal(true);
      const raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw).to.not.have.property('workosUserId');
    });

    it('an outage there does not undo the deletion; it is finished later', async function () {
      process.env.ACCOUNT_DELETION_WORKOS = 'delete';
      deleteUserStub.rejects(new Error('WorkOS is down'));
      const errors = sinon.stub(console, 'error');

      const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
      // The person is told yes: the account is already unreachable.
      expect(response.status).to.equal(200);
      expect(errors.calledOnce).to.equal(true);
      errors.restore();

      const profile = await TestSetup.request().get(`/api/users/${leaver.username}/profile`);
      expect(profile.status).to.equal(404);
      const details = await TestSetup.request().get(`/api/blueprints/${testData.blueprints.popularBlueprint._id}`);
      expect(details.status).to.equal(404);

      // Interrupted: the id is kept so the identity can still be removed.
      let raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw!.workosUserId).to.equal(WORKOS_ID);
      expect(raw!.erasedAt).to.equal(null);
      expect(raw!.email).to.equal(tombstoneEmail(leaver._id));

      // Signing in through the identity that still exists gets no session.
      sinon.stub(console, 'log');
      const login = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: leaver.email, password: PASSWORD });
      (console.log as sinon.SinonStub).restore();
      expect(login.status).to.equal(401);
      expect(await UserModel.model.countDocuments({ email: leaver.email })).to.equal(0);

      // The sweep leaves a deletion this fresh to the request that owns it…
      deleteUserStub.resolves('absent');
      expect(await AccountErasureService.resumePending()).to.deep.equal({ resumed: 0, failed: 0, settled: 0 });
      // …and finishes it once it is old enough.
      expect(await AccountErasureService.resumePending(0)).to.deep.equal({ resumed: 1, failed: 0, settled: 0 });

      raw = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(raw).to.not.have.property('workosUserId');
      expect(raw!.erasedAt).to.be.instanceOf(Date);
      expect(await AccountErasureService.resumePending(0)).to.deep.equal({ resumed: 0, failed: 0, settled: 0 });
    });

    it('says when the blueprints could not be taken down, and takes them down on the retry', async function () {
      const live = testData.blueprints.popularBlueprint._id;
      // The database goes away between the write that deletes the account and
      // the one that hides what it published.
      const updateMany = sinon.stub(BlueprintModel.model, 'updateMany');
      updateMany.onFirstCall().rejects(new Error('connection lost'));
      updateMany.callThrough();
      const errors = sinon.stub(console, 'error');

      const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
      expect(response.status).to.equal(200);
      // Deleted, and not pretending the rest is done.
      expect(response.body).to.deep.equal({ deleted: true, contentRemoved: false });
      expect(errors.calledOnce).to.equal(true);
      expect(String(errors.firstCall.args[0])).to.include('STILL PUBLIC');
      errors.restore();

      expect((await TestSetup.request().get(`/api/users/${leaver.username}/profile`)).status).to.equal(404);
      expect((await TestSetup.request().get(`/api/blueprints/${live}`)).status).to.equal(200);

      expect(await AccountErasureService.resumePending(0)).to.deep.equal({ resumed: 1, failed: 0, settled: 0 });
      expect((await TestSetup.request().get(`/api/blueprints/${live}`)).status).to.equal(404);
      expect(
        await BlueprintEventModel.model.countDocuments({ blueprintId: live, actorId: leaver._id, type: 'deleted' })
      ).to.equal(1);
    });

    it('records each blueprint\'s deletion once, however often the deletion is retried', async function () {
      const alreadyBinned = await TestDbHelper.createTestBlueprint(leaver._id, {
        name: 'Binned last year',
        deletedAt: new Date('2026-01-01T00:00:00Z'),
      });
      const liveCount = await BlueprintModel.model.countDocuments({ owner: leaver._id, deletedAt: null });
      expect(liveCount).to.be.greaterThan(0);

      // Interrupted after the blueprints are down but before the cleanup that
      // used to come ahead of the events.
      const translations = sinon.stub(TranslationUnitModel.model, 'deleteMany');
      translations.onFirstCall().rejects(new Error('connection lost'));
      translations.callThrough();
      const errors = sinon.stub(console, 'error');
      const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
      errors.restore();
      expect(response.body).to.deep.equal({ deleted: true, contentRemoved: true });
      expect((await UserModel.model.collection.findOne({ _id: leaver._id }))!.erasedAt).to.equal(null);

      const events = () => BlueprintEventModel.model.find({ actorId: leaver._id, type: 'deleted' }).lean();
      for (let run = 0; run < 3; run++) {
        await AccountErasureService.deleteAccount(leaver._id);
        const recorded = await events();
        expect(recorded).to.have.length(liveCount);
        expect(recorded.map(event => event.blueprintId.toString())).to.not.include(alreadyBinned._id.toString());
      }
      // Two runs at the same moment write the same thing.
      await Promise.all([
        AccountErasureService.deleteAccount(leaver._id),
        AccountErasureService.resumePending(0, 0),
      ]);
      expect(await events()).to.have.length(liveCount);
    });

    it('is not finished while preview files are still on disk, though nothing else waits for them', async function () {
      process.env.ACCOUNT_DELETION_WORKOS = 'delete';
      const evict = sinon.stub(PreviewImageService.instance, 'evict');
      evict.onFirstCall().rejects(new Error('EACCES'));
      evict.callThrough();
      const errors = sinon.stub(console, 'error');

      const response = await requestDeletion({ confirmEmail: leaver.email, password: PASSWORD });
      errors.restore();
      expect(response.body).to.deep.equal({ deleted: true, contentRemoved: true });
      // Everything else went ahead, the WorkOS identity included…
      expect(deleteUserStub.calledOnceWith(WORKOS_ID)).to.equal(true);
      expect(await FollowModel.model.countDocuments({ followerId: leaver._id })).to.equal(0);
      // …but the deletion stays open, so the sweep comes back for the files.
      expect((await UserModel.model.collection.findOne({ _id: leaver._id }))!.erasedAt).to.equal(null);

      deleteUserStub.resolves('absent');
      expect(await AccountErasureService.resumePending(0)).to.deep.equal({ resumed: 1, failed: 0, settled: 0 });
      expect((await UserModel.model.collection.findOne({ _id: leaver._id }))!.erasedAt).to.be.instanceOf(Date);
    });

    it('tries every preview directory before reporting the ones it could not remove', async function () {
      const first = new Types.ObjectId().toString();
      const second = new Types.ObjectId().toString();
      const rm = sinon.stub(fs.promises, 'rm');
      rm.onFirstCall().rejects(new Error('EACCES'));
      rm.resolves();
      let failure: Error | null = null;
      sinon.stub(fs.promises, 'readdir').resolves([] as any);
      await PreviewImageService.instance.evict([first, 'not-an-id', second]).catch(err => (failure = err));
      expect(rm.callCount).to.equal(2);
      expect(failure).to.be.instanceOf(Error);
      expect(failure!.message).to.include(first).and.not.include(second);
    });

    it('takes down at once a comment that was posted while the account was being deleted', async function () {
      // The request passed its checks; the account is deleted, start to
      // finish, before its comment is written.
      const create = CommentModel.model.create.bind(CommentModel.model);
      sinon.stub(CommentModel.model, 'create').callsFake((async (doc: any) => {
        const outcome = await AccountErasureService.deleteAccount(leaver._id);
        expect(outcome.status).to.equal('erased');
        return create(doc);
      }) as any);
      const log = sinon.stub(console, 'log');
      const response = await TestSetup.request()
        .post(`/api/blueprints/${testData.blueprints.recentBlueprint._id}/comments`)
        .set('Authorization', `Bearer ${token}`)
        .send({ body: 'posted a moment too late' });
      log.restore();

      expect(response.status).to.equal(401);
      expect(response.body.error).to.equal('account_deleted');
      const written = await CommentModel.model.collection.findOne({ authorId: leaver._id, body: 'posted a moment too late' });
      // Written, and already down: not waiting for the second pass.
      expect(written).to.not.equal(null);
      expect(written!.deletedAt).to.be.instanceOf(Date);
      expect(await NotificationModel.model.countDocuments({ actorId: leaver._id })).to.equal(0);
    });

    it('removes a blueprint\'s preview files from every render version on disk', async function () {
      const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bpni-evict-'));
      try {
        const service = new PreviewImageService({ cacheDir: root, disabled: true });
        const mine = new Types.ObjectId().toString();
        const theirs = new Types.ObjectId().toString();
        // This build's directory, and one a newer build left before a rollback.
        const versions = [path.basename(PreviewImageService.l1VersionDir(root)), 'v99999'];
        for (const version of versions) {
          for (const id of [mine, theirs]) {
            await fs.promises.mkdir(path.join(root, version, id), { recursive: true });
            await fs.promises.writeFile(path.join(root, version, id, 'card.webp'), 'x');
          }
        }
        await fs.promises.mkdir(path.join(root, 'not-a-version', mine), { recursive: true });

        await service.evict([mine]);

        for (const version of versions) {
          expect(fs.existsSync(path.join(root, version, mine)), `${version} mine`).to.equal(false);
          expect(fs.existsSync(path.join(root, version, theirs)), `${version} theirs`).to.equal(true);
        }
        expect(fs.existsSync(path.join(root, 'not-a-version', mine))).to.equal(true);
      } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    });

    it('a second pass removes what a request already under way wrote after the deletion', async function () {
      await deleteLeaver();
      const tombstone = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(tombstone!.settledAt).to.equal(null);
      // Not before requests of that moment must have finished.
      expect(await AccountErasureService.resumePending(0)).to.deep.equal({ resumed: 0, failed: 0, settled: 0 });

      // A save, a comment, a preview render and a follow that had passed their
      // checks before the account was deleted and landed afterwards.
      const late = await TestDbHelper.createTestBlueprint(leaver._id, { name: 'Saved a moment too late' });
      const lateComment = await CommentModel.model.create({
        blueprintId: testData.blueprints.recentBlueprint._id,
        authorId: leaver._id,
        body: 'posted a moment too late',
      });
      await PreviewImageModel.model.create({
        blueprintId: testData.blueprints.popularBlueprint._id,
        variant: 'card.webp',
        bytes: Buffer.from('rendered late'),
        contentType: 'image/webp',
        renderedAt: new Date(),
      });
      await FollowModel.model.collection.insertOne({
        followerId: leaver._id,
        followeeId: stayer._id,
        createdAt: new Date(),
      });
      await UserModel.model.collection.updateOne(
        { _id: leaver._id },
        { $set: { bio: 'saved a moment too late', avatarId: new Types.ObjectId() } }
      );
      // A translation of one of its titles that was being made at the time:
      // stored after the first pass removed the others, and by now there is
      // no title left to find it by.
      const lateHash = hashSourceText(testData.blueprints.popularBlueprint.name);
      await TranslationUnitModel.model.collection.insertOne({
        textHash: lateHash,
        sourceLang: 'en',
        targetLang: 'fr',
        translatedText: 'arrivé trop tard',
      });
      expect((await TestSetup.request().get(`/api/blueprints/${late._id}`)).status).to.equal(200);

      const log = sinon.stub(console, 'log');
      const swept = await AccountErasureService.resumePending(0, 0);
      const logged = log.getCalls().map(call => String(call.args[0]));
      log.restore();
      expect(swept).to.deep.equal({ resumed: 0, failed: 0, settled: 1 });
      // The line that puts every deletion, the operator's too, in the server log.
      expect(logged).to.include(`account-erasure: user=${leaver._id.toString()} settled`);

      expect((await TestSetup.request().get(`/api/blueprints/${late._id}`)).status).to.equal(404);
      const lateRaw = await BlueprintModel.model.collection.findOne({ _id: late._id as Types.ObjectId });
      expect(lateRaw!.name).to.equal(ERASED_TEXT);
      expect(lateRaw).to.not.have.property('data');
      // Taken down by this deletion: stamped with its moment, and recorded.
      expect(lateRaw!.deletedAt.getTime()).to.equal(tombstone!.deletedAt.getTime());
      expect(
        await BlueprintEventModel.model.countDocuments({ blueprintId: late._id, type: 'deleted' })
      ).to.equal(1);
      const commentRaw = await CommentModel.model.collection.findOne({ _id: lateComment._id });
      expect(commentRaw!.body).to.equal(ERASED_TEXT);
      expect(commentRaw!.deletedAt).to.be.instanceOf(Date);
      expect(await PreviewImageModel.model.countDocuments({
        blueprintId: testData.blueprints.popularBlueprint._id,
      })).to.equal(0);
      expect(await FollowModel.model.countDocuments({ followerId: leaver._id })).to.equal(0);

      const settled = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(settled!.settledAt).to.be.instanceOf(Date);
      expect(settled!.erasedAt.getTime()).to.equal(tombstone!.erasedAt.getTime());
      expect(settled).to.not.have.property('bio');
      expect(settled).to.not.have.property('avatarId');
      expect(settled).to.not.have.property('translationHashes');
      // The translation that was cached after the text had been erased.
      expect(await TranslationUnitModel.model.collection.countDocuments({ textHash: lateHash })).to.equal(0);
      // Once.
      expect(await AccountErasureService.resumePending(0, 0)).to.deep.equal({ resumed: 0, failed: 0, settled: 0 });
    });

    it('running the deletion again changes nothing', async function () {
      await deleteLeaver();
      const before = await UserModel.model.collection.findOne({ _id: leaver._id });
      const blueprintBefore = await BlueprintModel.model.collection.findOne({
        _id: testData.blueprints.popularBlueprint._id,
      });

      const outcome = await AccountErasureService.deleteAccount(leaver._id);
      expect(outcome.status).to.equal('erased');

      const after = await UserModel.model.collection.findOne({ _id: leaver._id });
      expect(after!.deletedAt.getTime()).to.equal(before!.deletedAt.getTime());
      expect(after!.username).to.equal(before!.username);
      const blueprintAfter = await BlueprintModel.model.collection.findOne({
        _id: testData.blueprints.popularBlueprint._id,
      });
      expect(blueprintAfter!.deletedAt.getTime()).to.equal(blueprintBefore!.deletedAt.getTime());
      expect(await BlueprintEventModel.model.countDocuments({ actorId: leaver._id, type: 'deleted' })).to.equal(1);
    });

    it('reports an account that does not exist', async function () {
      const outcome = await AccountErasureService.deleteAccount(new Types.ObjectId());
      expect(outcome.status).to.equal('not-found');
    });
  });

  describe('a dev user (local auth mode)', function () {
    it('comes back on the next boot after being deleted', async function () {
      this.timeout(10000);
      process.env.AUTH_MODE = 'local';
      const logs = sinon.stub(console, 'log');
      await ensureDevUsers();
      const spec = BOOT_DEV_USERS[0];
      const devToken = (await UserModel.model.findById(spec._id))!.generateJwt();

      const deleted = await requestDeletion({ confirmEmail: spec.email, password: DEV_PASSWORD }, devToken);
      expect(deleted.status).to.equal(200);
      const refused = await TestSetup.request().get('/api/notifications').set('Authorization', `Bearer ${devToken}`);
      expect(refused.status).to.equal(401);

      await ensureDevUsers();
      logs.restore();

      const revived = await UserModel.model.collection.findOne({ _id: new mongoose.Types.ObjectId(String(spec._id)) });
      expect(revived!.username).to.equal(spec.username);
      expect(revived).to.not.have.property('deletedAt');
      const login = await TestSetup.request()
        .post('/api/auth/login')
        .send({ email: spec.email, password: DEV_PASSWORD });
      expect(login.status).to.equal(200);
      const allowed = await TestSetup.request()
        .get('/api/notifications')
        .set('Authorization', `Bearer ${login.body.token}`);
      expect(allowed.status).to.equal(200);
    });
  });
});
