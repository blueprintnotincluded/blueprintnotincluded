// Account deletion: what "delete my account" does to the database.
//
// The user's row is never removed. Other people's records point at it — a fork
// names the blueprint it came from, a reply sits under a comment, a blueprint
// carries a rating count — and removing rows would break theirs. So every row
// that something else refers to stays as a tombstone that holds nothing about
// the person, and everything that only the account referred to is deleted.
//
//   users                 tombstone: email and username overwritten, the rest dropped
//   blueprints            soft-deleted (404 everywhere), then emptied: no content,
//                         title, description, thumbnail or uploaded file
//   blueprintversions     the same, for those blueprints
//   previewimages,        deleted for those blueprints (derived data), with the
//   blueprintsearch         preview files on disk
//   translationunits      cached translations of their titles, descriptions, comments
//   comments              soft-deleted and emptied; replies by others stay, under
//                         the placeholder the comment list already draws
//   blueprintratings      kept as votes, cut loose from the account: each moves to
//                         an id nobody has, so other blueprints keep their scores
//                         and nothing lists "what this account rated"
//   blueprintbookmarks    deleted (private to the account)
//   follows               deleted, both directions
//   notifications         deleted: the account's inbox, and what it sent to others
//   feedbacks             kept for the admin, name and address overwritten
//   avatarseeduploads     deleted (the person's own photo)
//   avatars, avatarbatches  drawn from that photo: deleted, unless someone else
//                         now wears one, and that one is deleted when they take
//                         it off; anything else goes back to the pool
//   blueprintevents       kept: an id and a timestamp
//
// Forks other people made are theirs and are not touched: a fork copies the
// content when it is made, and already shows a deleted parent as deleted.
//
// Order and failure. The first write (`claim`) is atomic and is the deletion as
// the person experiences it: from then on no login, token, profile url or
// username lookup reaches the account. The second (`hide`) soft-deletes the
// blueprints and comments, which is what makes them 404; it reads nothing
// first, so the only way it does not follow the claim is the database going
// away between two writes, and the caller is told when it has not happened.
// Everything after is idempotent and keyed on the user id alone, which is why
// the claim can throw the old email and username away at once. A deletion
// interrupted after the claim leaves a tombstone without `erasedAt`;
// `resumePending` (server boot, then hourly, and `npm run delete-account --
// --resume`) finishes it.
//
// The WorkOS identity. Where this deployment deletes identities, the tombstone
// lets go of the WorkOS id once WorkOS confirms the identity is gone. Where it
// does not (`workosDisposition`), the tombstone keeps the id for as long as
// the identity exists: that is what refuses a sign-in through it
// (auth-controller, resolveLocalUser) instead of handing it a fresh, empty
// account, and what lets the sweep remove the identity later, if the
// deployment is ever told to.
//
// Requests already under way. A request the account made just before the claim
// has passed its checks and may write after the steps here have run: a
// blueprint save, a comment, an avatar that was still being drawn, a preview
// that was still rendering. Nothing can call those back, so the whole cascade
// runs a second time once they must have finished (`SETTLE_AFTER_MS`, by the
// same sweep) and only then is the tombstone marked `settledAt`.

import crypto from 'crypto';
import mongoose from 'mongoose';
import { UserModel, tombstoneEmail, tombstoneUsername } from '../models/user';
import { BlueprintModel } from '../models/blueprint';
import { BlueprintVersionModel } from '../models/blueprint-version';
import { BlueprintSearchModel } from '../models/blueprint-search';
import { BlueprintEventModel } from '../models/blueprint-event';
import { BlueprintRatingModel } from '../models/blueprint-rating';
import { BlueprintBookmarkModel } from '../models/blueprint-bookmark';
import { PreviewImageModel } from '../models/preview-image';
import { CommentModel } from '../models/comment';
import { FollowModel } from '../models/follow';
import { NotificationModel } from '../models/notification';
import { FeedbackModel } from '../models/feedback';
import { AvatarModel } from '../models/avatar';
import { AvatarBatchModel } from '../models/avatar-batch';
import { AvatarSeedUploadModel } from '../models/avatar-seed-upload';
import { TranslationUnitModel } from '../models/translation-unit';
import { hashSourceText } from './translation-service';
import { PreviewImageService } from './preview-image-service';
import { WorkOSService } from './workos-service';

// Stored where a required text field has to keep a value. Never displayed:
// every reader of a soft-deleted blueprint or comment shows its own wording.
export const ERASED_TEXT = '[deleted]';

// An interrupted deletion is left alone this long before the sweep retries
// it, so the sweep never runs alongside the request that is still working.
const RESUME_AFTER_MS = 5 * 60 * 1000;
// How long after a finished deletion the second pass runs. Longer than any
// request can take: the slowest is an avatar generation waiting on the image
// provider, which gives up well inside a few minutes.
const SETTLE_AFTER_MS = 15 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
// Placeholder values already taken (see tombstoneUsername): how many random
// replacements to try before giving up.
const CLAIM_ATTEMPTS = 4;

export interface AccountHoldings {
  blueprints: number;
  comments: number;
  ratings: number;
  bookmarks: number;
  follows: number;
  notifications: number;
  feedback: number;
  avatarUploads: number;
}

// What happened to the WorkOS identity: 'kept' is the deliberate outcome
// everywhere but production (see workosDisposition), 'none' an account that
// never had one.
export type WorkosOutcome = 'deleted' | 'absent' | 'kept' | 'none';

export type DeleteAccountOutcome =
  // Gone, and everything it owned with it.
  | { status: 'erased'; workos: WorkosOutcome }
  // The account is gone, but a later step failed and the sweep retries it.
  // `hidden` says whether its blueprints and comments were taken down before
  // the failure: false means they are still public until the retry.
  | { status: 'pending'; hidden: boolean; error: unknown }
  | { status: 'not-found' };

// Staging runs on a copy of production's database against the *same* WorkOS
// environment (agent/WORKOS_PLAN.md), so a WorkOS user deleted from staging is
// a real person locked out of production. Deleting the identity is therefore
// something only production's app.env asks for; everywhere else the account is
// detached from WorkOS and the identity left alone.
export function workosDisposition(): 'delete' | 'keep' {
  return process.env.ACCOUNT_DELETION_WORKOS === 'delete' ? 'delete' : 'keep';
}

function toObjectId(userId: string | mongoose.Types.ObjectId): mongoose.Types.ObjectId {
  return typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number } | null)?.code === 11000;
}

export class AccountErasureService {
  /** What the account holds right now — the batch task's report. */
  public static async holdings(userId: string | mongoose.Types.ObjectId): Promise<AccountHoldings> {
    const id = toObjectId(userId);
    const idString = id.toString();
    const [blueprints, comments, ratings, bookmarks, follows, notifications, feedback, avatarUploads] =
      await Promise.all([
        BlueprintModel.model.countDocuments({ owner: id, deletedAt: null }),
        CommentModel.model.countDocuments({ authorId: id, deletedAt: null }),
        BlueprintRatingModel.model.countDocuments({ userId: idString }),
        BlueprintBookmarkModel.model.countDocuments({ userId: idString }),
        FollowModel.model.countDocuments({ $or: [{ followerId: id }, { followeeId: id }] }),
        NotificationModel.model.countDocuments({ $or: [{ recipientId: id }, { actorId: id }] }),
        FeedbackModel.model.countDocuments({ userId: id }),
        AvatarSeedUploadModel.model.countDocuments({ userId: id }),
      ]);
    return { blueprints, comments, ratings, bookmarks, follows, notifications, feedback, avatarUploads };
  }

  /**
   * Delete an account, or finish a deletion that was interrupted. Irreversible
   * from the first write. The caller has already established that the request
   * comes from the account's owner (or from the operator's shell).
   */
  public static async deleteAccount(
    userId: string | mongoose.Types.ObjectId
  ): Promise<DeleteAccountOutcome> {
    const id = toObjectId(userId);

    let deletedAt = await AccountErasureService.claim(id);
    if (!deletedAt) {
      const existing = await UserModel.model.findById(id).select('deletedAt').lean();
      if (!existing?.deletedAt) return { status: 'not-found' };
      // A tombstone already: finished or interrupted, the steps below are
      // safe to run again and converge on the same end state.
      deletedAt = existing.deletedAt;
    }

    const progress = { hidden: false };
    try {
      const workos = await AccountErasureService.cascade(id, deletedAt, progress);
      await UserModel.model.updateOne(
        { _id: id },
        { ...AccountErasureService.letGoOfWorkos(workos), $set: { erasedAt: new Date() } }
      );
      // The id only: this line is the record that a deletion happened, and it
      // must not be a place the person's name lives on.
      console.log(`account-erasure: user=${id.toString()} erased workos=${workos}`);
      AccountErasureService.scheduleSecondPass();
      return { status: 'erased', workos };
    } catch (error) {
      // console.error on purpose: it is the level the log alerts read, and a
      // deletion that stopped half-way is exactly what one should fire on.
      console.error(
        `account-erasure: user=${id.toString()} INTERRUPTED (content ${
          progress.hidden ? 'hidden' : 'STILL PUBLIC'
        }), will be retried:`,
        error
      );
      return { status: 'pending', hidden: progress.hidden, error };
    }
  }

  // The tombstone drops its WorkOS id only when there is no identity left for
  // it to name (see the header).
  private static letGoOfWorkos(workos: WorkosOutcome): { $unset?: { workosUserId: '' } } {
    return workos === 'kept' ? {} : { $unset: { workosUserId: '' } };
  }

  // In the server, the second pass comes when it is due rather than at the
  // next hourly sweep: until it runs, something a request wrote after the
  // deletion can still be public. A no-op in a process that exits first (the
  // batch task), where the server's own sweep does it.
  private static scheduleSecondPass(): void {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      AccountErasureService.resumePending().catch(err =>
        console.error('account-erasure: second pass failed:', err)
      );
    }, SETTLE_AFTER_MS + 60 * 1000).unref();
  }

  /**
   * If this account has been deleted, take down whatever it has just
   * published. For the handlers that create something public (a comment, a
   * blueprint, a fork): a request that passed its checks a moment before the
   * deletion writes a moment after it, and would otherwise stay up until the
   * second pass. Returns whether the account was deleted.
   */
  public static async hideIfDeleted(userId: string | mongoose.Types.ObjectId): Promise<boolean> {
    const id = toObjectId(userId);
    const tombstone = await UserModel.model
      .findOne({ _id: id, deletedAt: { $ne: null } })
      .select('deletedAt')
      .lean();
    if (!tombstone?.deletedAt) return false;
    await AccountErasureService.hide(id, tombstone.deletedAt);
    return true;
  }

  /**
   * Finish every interrupted deletion, and run the second pass over the
   * finished ones that are due it. `minAgeMs` keeps the first off deletions a
   * request may still be working on.
   */
  public static async resumePending(
    minAgeMs = RESUME_AFTER_MS,
    settleAfterMs = SETTLE_AFTER_MS
  ): Promise<{ resumed: number; failed: number; settled: number }> {
    const pending = await UserModel.model
      .find({
        deletedAt: { $type: 'date', $lte: new Date(Date.now() - minAgeMs) },
        erasedAt: null,
      })
      .select('_id')
      .lean();

    let resumed = 0;
    let failed = 0;
    for (const user of pending) {
      const outcome = await AccountErasureService.deleteAccount(user._id as mongoose.Types.ObjectId);
      if (outcome.status === 'erased') resumed++;
      else failed++;
    }

    const unsettled = await UserModel.model
      .find({
        deletedAt: { $type: 'date' },
        erasedAt: { $type: 'date', $lte: new Date(Date.now() - settleAfterMs) },
        settledAt: null,
      })
      .select('_id deletedAt')
      .lean();

    let settled = 0;
    for (const user of unsettled) {
      const id = user._id as mongoose.Types.ObjectId;
      try {
        const workos = await AccountErasureService.cascade(id, user.deletedAt as Date, { hidden: false });
        await UserModel.model.updateOne(
          { _id: id },
          {
            // The translation hashes were kept for this pass and no longer.
            $unset: { ...AccountErasureService.letGoOfWorkos(workos).$unset, translationHashes: '' },
            $set: { settledAt: new Date() },
          }
        );
        // Written by whichever process runs the sweep, which is the server:
        // this is what puts a deletion made from the operator's shell (whose
        // own output goes to a terminal) into the server's log.
        console.log(`account-erasure: user=${id.toString()} settled`);
        settled++;
      } catch (error) {
        // Left unsettled, so the next sweep runs it again.
        console.error(`account-erasure: user=${id.toString()} second pass failed, will be retried:`, error);
        failed++;
      }
    }

    // Identities left in place by deletions made while this deployment kept
    // them: removed once it is told to delete (the flag was set afterwards).
    if (workosDisposition() === 'delete') {
      const retained = await UserModel.model
        .find({ deletedAt: { $type: 'date' }, settledAt: { $type: 'date' }, workosUserId: { $type: 'string' } })
        .select('_id')
        .lean();
      for (const user of retained) {
        const id = user._id as mongoose.Types.ObjectId;
        try {
          const workos = await AccountErasureService.eraseWorkosIdentity(id);
          await UserModel.model.updateOne({ _id: id }, { $unset: { workosUserId: '' } });
          console.log(`account-erasure: user=${id.toString()} retained identity removed workos=${workos}`);
        } catch (error) {
          console.error(`account-erasure: user=${id.toString()} retained identity not removed:`, error);
          failed++;
        }
      }
    }
    return { resumed, failed, settled };
  }

  /**
   * Retry interrupted deletions shortly after boot and then hourly, and give
   * finished ones their second pass. A deletion is only ever interrupted by a
   * crash or an outage (Mongo, WorkOS), so the first part almost always finds
   * nothing; it exists so that "almost" never becomes somebody's address
   * sitting in WorkOS until the next person looks.
   */
  public static startSweep(intervalMs = SWEEP_INTERVAL_MS): NodeJS.Timeout | null {
    if (process.env.NODE_ENV === 'test') return null;
    const sweep = () => {
      AccountErasureService.resumePending()
        .then(({ resumed, failed, settled }) => {
          if (resumed + failed + settled > 0) {
            console.log(`account-erasure: sweep resumed=${resumed} settled=${settled} failed=${failed}`);
          }
        })
        .catch(err => console.error('account-erasure: sweep failed:', err));
    };
    setTimeout(sweep, 60 * 1000).unref();
    const timer = setInterval(sweep, intervalMs);
    timer.unref();
    return timer;
  }

  // The one atomic write that turns a live account into a tombstone, returning
  // the moment it happened (null: no live account with this id). A replacement,
  // not a patch: whatever the document held — including fields from schemas
  // older than this code knows about — is gone, because only the fields named
  // here survive. The WorkOS id is carried over until WorkOS confirms the
  // identity is deleted.
  private static async claim(id: mongoose.Types.ObjectId): Promise<Date | null> {
    for (let attempt = 1; ; attempt++) {
      // First the values that derive from the id alone; if some other row
      // already holds one of them, random ones.
      const nonce = attempt === 1 ? '' : crypto.randomBytes(6).toString('base64url');
      try {
        const claimed = await UserModel.model.collection.findOneAndUpdate(
          { _id: id, deletedAt: null },
          [
            {
              $replaceWith: {
                _id: '$_id',
                email: { $literal: tombstoneEmail(id, nonce) },
                username: { $literal: tombstoneUsername(id, nonce) },
                authProvider: { $ifNull: ['$authProvider', 'legacy'] },
                // Omitted from the result when the account has none.
                workosUserId: '$workosUserId',
                deletedAt: '$$NOW',
                erasedAt: null,
                settledAt: null,
              },
            },
          ],
          { projection: { deletedAt: 1 }, returnDocument: 'after' }
        );
        return (claimed?.deletedAt as Date | undefined) ?? null;
      } catch (err) {
        if (!isDuplicateKey(err) || attempt >= CLAIM_ATTEMPTS) throw err;
      }
    }
  }

  // Everything after the claim. Idempotent, and keyed on the id and the
  // claim's timestamp alone, so it can run any number of times. `progress`
  // reports how far it got when it throws.
  private static async cascade(
    id: mongoose.Types.ObjectId,
    deletedAt: Date,
    progress: { hidden: boolean }
  ): Promise<WorkosOutcome> {
    await AccountErasureService.hide(id, deletedAt);
    progress.hidden = true;

    const evictionError = await AccountErasureService.eraseBlueprintsAndComments(id, deletedAt);
    await AccountErasureService.eraseSocialTraces(id);
    await AccountErasureService.eraseAvatars(id);
    await AccountErasureService.seal(id);
    const workos = await AccountErasureService.eraseWorkosIdentity(id);

    // Last, so that a cache directory that will not go away holds up nothing
    // else — but the deletion is not finished while the pictures are on disk.
    if (evictionError) throw evictionError;
    return workos;
  }

  // The write that makes every blueprint and comment 404. No read comes before
  // it. Stamped with the claim's own timestamp rather than "now": that is how
  // a later run tells the rows this deletion took down from the ones their
  // author had deleted earlier.
  private static async hide(id: mongoose.Types.ObjectId, deletedAt: Date): Promise<void> {
    await BlueprintModel.model.updateMany({ owner: id, deletedAt: null }, { $set: { deletedAt } });
    await CommentModel.model.updateMany({ authorId: id, deletedAt: null }, { $set: { deletedAt } });
  }

  // Returns the error from removing preview files from disk, if there was one,
  // for the caller to raise once nothing else is waiting on it.
  private static async eraseBlueprintsAndComments(
    id: mongoose.Types.ObjectId,
    deletedAt: Date
  ): Promise<unknown> {
    let evictionError: unknown = null;
    const [owned, authored] = await Promise.all([
      BlueprintModel.model.find({ owner: id }).select('_id deletedAt name description').lean(),
      CommentModel.model.find({ authorId: id }).select('body').lean(),
    ]);
    const blueprintIds = owned.map(blueprint => blueprint._id as mongoose.Types.ObjectId);

    // One 'deleted' event per blueprint this deletion took down (not for those
    // the author had already deleted). An upsert on the claim's timestamp: a
    // run that was interrupted before this point writes them on the retry, and
    // a run that got past it writes nothing twice.
    const takenDown = owned.filter(
      blueprint => blueprint.deletedAt instanceof Date && blueprint.deletedAt.getTime() === deletedAt.getTime()
    );
    if (takenDown.length > 0) {
      await BlueprintEventModel.model.bulkWrite(
        takenDown.map(blueprint => {
          const event = {
            blueprintId: blueprint._id as mongoose.Types.ObjectId,
            actorId: id,
            type: 'deleted' as const,
            createdAt: deletedAt,
          };
          return { updateOne: { filter: event, update: { $setOnInsert: event }, upsert: true } };
        })
      );
    }

    // Cached machine translations are keyed by a hash of the text, so they
    // have to go while the text is still here to hash. Best effort by nature:
    // a row shared with someone else's identical title is simply translated
    // again when next asked for, and text that was edited away before the
    // deletion left nothing here to hash.
    const texts = new Set<string>();
    for (const blueprint of owned) {
      if (typeof blueprint.name === 'string') texts.add(blueprint.name);
      if (typeof blueprint.description === 'string') texts.add(blueprint.description);
    }
    for (const comment of authored) {
      if (typeof comment.body === 'string') texts.add(comment.body);
    }
    if (blueprintIds.length > 0) {
      const versions = await BlueprintVersionModel.model
        .find({ blueprintId: { $in: blueprintIds }, name: { $type: 'string' } })
        .select('name')
        .lean();
      for (const version of versions) {
        if (typeof version.name === 'string') texts.add(version.name);
      }
    }
    texts.delete(ERASED_TEXT);
    texts.delete('');
    // A translation that was being made when the text was erased stores its
    // row afterwards, and by the second pass the text is no longer here to
    // hash. So the hashes are kept on the tombstone until that pass has run.
    if (texts.size > 0) {
      await UserModel.model.updateOne(
        { _id: id },
        { $addToSet: { translationHashes: { $each: [...texts].map(hashSourceText) } } }
      );
    }
    const tombstone = await UserModel.model.findById(id).select('translationHashes').lean();
    const hashes = tombstone?.translationHashes ?? [];
    if (hashes.length > 0) {
      await TranslationUnitModel.model.deleteMany({ textHash: { $in: hashes } });
    }

    if (blueprintIds.length > 0) {
      await Promise.all([
        PreviewImageModel.model.deleteMany({ blueprintId: { $in: blueprintIds } }),
        BlueprintSearchModel.model.deleteMany({ blueprintId: { $in: blueprintIds } }),
      ]);
      evictionError = await PreviewImageService.instance
        .evict(blueprintIds.map(blueprintId => blueprintId.toString()))
        .then(
          () => null,
          err => err ?? new Error('preview cache eviction failed')
        );

      await BlueprintVersionModel.model.updateMany(
        { blueprintId: { $in: blueprintIds }, deletedAt: null },
        { $set: { deletedAt } }
      );
      await BlueprintVersionModel.model.updateMany(
        { blueprintId: { $in: blueprintIds } },
        { $set: { name: null, thumbnail: null, modVersion: null }, $unset: { data: '' } }
      );
    }

    // The rows stay (forks, comments and ratings elsewhere point at them) with
    // nothing of the author's left in them.
    await BlueprintModel.model.updateMany(
      { owner: id },
      {
        $set: {
          name: ERASED_TEXT,
          thumbnail: 'svg_nothing',
          thumbnailType: 'svg_nothing',
          description: null,
          subcategory: null,
          rawSource: null,
          rawSourceFormat: null,
        },
        $unset: { data: '', sourceLang: '' },
      }
    );
    await CommentModel.model.updateMany(
      { authorId: id },
      { $set: { body: ERASED_TEXT }, $unset: { sourceLang: '' } }
    );
    return evictionError;
  }

  private static async eraseSocialTraces(id: mongoose.Types.ObjectId): Promise<void> {
    const idString = id.toString();

    // Each vote keeps counting, under an id that belongs to nobody. A fresh id
    // per row keeps the (blueprintId, userId) unique index satisfied however
    // many deleted accounts rated the same blueprint.
    const ratings = await BlueprintRatingModel.model.find({ userId: idString }).select('_id').lean();
    if (ratings.length > 0) {
      await BlueprintRatingModel.model.bulkWrite(
        ratings.map(rating => ({
          updateOne: {
            filter: { _id: rating._id },
            update: { $set: { userId: new mongoose.Types.ObjectId().toString() } },
          },
        }))
      );
    }

    // The tombstone's own placeholders, as stored: the claim may have had to
    // pick others than the ones the id alone gives.
    const tombstone = await UserModel.model.findById(id).select('email username').lean();
    // A report sent from the person's own profile page carries the page's
    // address, and with it their username.
    const reports = await FeedbackModel.model
      .find({ userId: id, url: /\/profile\// })
      .select('url')
      .lean();
    if (reports.length > 0) {
      await FeedbackModel.model.bulkWrite(
        reports.map(report => ({
          updateOne: {
            filter: { _id: report._id },
            update: { $set: { url: String(report.url).replace(/\/profile\/[^/?#]+/g, '/profile/[deleted]') } },
          },
        }))
      );
    }

    await Promise.all([
      BlueprintBookmarkModel.model.deleteMany({ userId: idString }),
      FollowModel.model.deleteMany({ $or: [{ followerId: id }, { followeeId: id }] }),
      NotificationModel.model.deleteMany({ $or: [{ recipientId: id }, { actorId: id }] }),
      FeedbackModel.model.updateMany(
        { userId: id },
        {
          $set: {
            userEmail: tombstone?.email ?? tombstoneEmail(id),
            username: tombstone?.username ?? tombstoneUsername(id),
          },
        }
      ),
    ]);
  }

  // Put the tombstone back to the fields a tombstone has. A request that was
  // under way when the account was deleted may have written to the row since
  // (a setting, the avatar it now wears); the claim's replacement is repeated
  // rather than trusting that nothing did.
  private static async seal(id: mongoose.Types.ObjectId): Promise<void> {
    await UserModel.model.collection.updateOne({ _id: id, deletedAt: { $type: 'date' } }, [
      {
        $replaceWith: {
          _id: '$_id',
          email: '$email',
          username: '$username',
          authProvider: { $ifNull: ['$authProvider', 'legacy'] },
          workosUserId: '$workosUserId',
          deletedAt: '$deletedAt',
          erasedAt: { $ifNull: ['$erasedAt', null] },
          settledAt: { $ifNull: ['$settledAt', null] },
          // Omitted when absent, like workosUserId.
          translationHashes: '$translationHashes',
        },
      },
    ]);
  }

  /**
   * For the avatar generation, when it finds on finishing that the account
   * was deleted while the picture was being drawn: remove what it stored.
   */
  public static async discardLateAvatarWork(
    userId: string | mongoose.Types.ObjectId,
    seedUploadId: mongoose.Types.ObjectId | null = null
  ): Promise<void> {
    const id = toObjectId(userId);
    await AccountErasureService.eraseAvatars(id, seedUploadId ? [seedUploadId] : []);
    await AccountErasureService.seal(id);
  }

  // Remove the account's photo and everything drawn from it, and hand back
  // what it wore. `knownUploadIds` names photos whose rows may already be
  // gone: a failed generation leaves a record that points at nothing else.
  private static async eraseAvatars(
    id: mongoose.Types.ObjectId,
    knownUploadIds: mongoose.Types.ObjectId[] = []
  ): Promise<void> {
    const [uploads, photoBatches] = await Promise.all([
      AvatarSeedUploadModel.model.find({ userId: id }).select('_id').lean(),
      // Found by who asked for them as well as by the photo: a generation that
      // was still running when the photo was deleted stores its results with a
      // link to a photo that is no longer there.
      AvatarBatchModel.model.find({ requestedBy: id, sourceType: 'user-upload' }).select('_id').lean(),
    ]);
    const uploadIds = [...uploads.map(upload => upload._id), ...knownUploadIds];
    const batchIds = photoBatches.map(batch => batch._id);

    if (uploadIds.length > 0 || batchIds.length > 0) {
      // 'user-upload' is the generation that was actually shown the photo (a
      // photo with no face in it falls back to 'random' and resembles no one).
      const drawnFromPhoto = {
        sourceType: 'user-upload',
        $or: [{ seedUploadId: { $in: uploadIds } }, { batchId: { $in: batchIds } }],
      };
      await AvatarModel.model.deleteMany({
        $and: [drawnFromPhoto, { $or: [{ assignedTo: null }, { assignedTo: id }] }],
      });
      // The record of an attempt that failed: no picture, but it is the
      // account's, and nothing else would ever remove it.
      await AvatarModel.model.deleteMany({ seedUploadId: { $in: uploadIds }, status: 'failed' });
      // What is left of them is worn by someone else, who picked it from the
      // pool. It stays theirs, but it is still a likeness of the person who
      // left: it must never go back to the pool for a third person to be
      // given, so it is deleted when its wearer lets go of it (AvatarService
      // release, and the release below when that wearer's account is deleted).
      await AvatarModel.model.updateMany(drawnFromPhoto, { $set: { discardOnRelease: true } });
      await AvatarBatchModel.model.deleteMany({
        sourceType: 'user-upload',
        $or: [{ seedUploadId: { $in: uploadIds } }, { _id: { $in: batchIds } }],
      });
      await AvatarModel.model.updateMany(
        { seedUploadId: { $in: uploadIds } },
        { $set: { seedUploadId: null } }
      );
      await AvatarBatchModel.model.updateMany(
        { seedUploadId: { $in: uploadIds } },
        { $set: { seedUploadId: null } }
      );
    }

    await AvatarBatchModel.model.updateMany({ requestedBy: id }, { $set: { requestedBy: null } });
    await AvatarModel.model.deleteMany({ assignedTo: id, discardOnRelease: true });
    // Whatever else the account still wears came from the shared pool: back it goes.
    await AvatarModel.model.updateMany(
      { assignedTo: id },
      { $set: { assignedTo: null, assignedAt: null } }
    );
    // Last, so an interrupted run can still find the avatars drawn from them.
    await AvatarSeedUploadModel.model.deleteMany({ userId: id });
  }

  private static async eraseWorkosIdentity(id: mongoose.Types.ObjectId): Promise<WorkosOutcome> {
    const tombstone = await UserModel.model.findById(id).select('workosUserId').lean();
    const workosUserId = tombstone?.workosUserId;
    if (!workosUserId) return 'none';
    if (workosDisposition() === 'keep') {
      // An opaque id, and the only handle left on the identity once the
      // tombstone lets go of it: named so it can still be removed by hand.
      console.log(
        `account-erasure: user=${id.toString()} WorkOS user ${workosUserId} left in place ` +
          '(ACCOUNT_DELETION_WORKOS is not "delete")'
      );
      return 'kept';
    }
    // Throws on anything but success or "already gone": the tombstone then
    // keeps the id and the sweep tries again.
    return WorkOSService.deleteUser(workosUserId);
  }
}
