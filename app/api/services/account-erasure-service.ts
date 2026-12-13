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
//                         now wears one; anything else goes back to the pool
//   blueprintevents       kept: an id and a timestamp
//
// Forks other people made are theirs and are not touched: a fork copies the
// content when it is made, and already shows a deleted parent as deleted.
//
// Order and failure. The first write (`claim`) is atomic and is the deletion as
// the person experiences it: from then on no login, token, profile url or
// username lookup reaches the account. Everything after is idempotent and
// keyed on the user id alone, which is why the claim can throw the old email
// and username away at once. A deletion interrupted after the claim leaves a
// tombstone without `erasedAt`; `resumePending` (server boot, then hourly, and
// `npm run delete-account -- --resume`) finishes it.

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
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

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
  // Gone as far as anyone can see, but a later step failed; the sweep retries.
  | { status: 'pending'; error: unknown }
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

    const claimed = await AccountErasureService.claim(id);
    if (!claimed) {
      const existing = await UserModel.model.findById(id).select('_id').lean();
      if (!existing) return { status: 'not-found' };
      // A tombstone already: finished or interrupted, the steps below are
      // safe to run again and converge on the same end state.
    }

    try {
      const workos = await AccountErasureService.finish(id);
      return { status: 'erased', workos };
    } catch (error) {
      // console.error on purpose: it is the level the log alerts read, and a
      // deletion that stopped half-way is exactly what one should fire on.
      console.error(`account-erasure: user=${id.toString()} INTERRUPTED, will be retried:`, error);
      return { status: 'pending', error };
    }
  }

  /**
   * Finish every interrupted deletion. `minAgeMs` keeps it off deletions a
   * request may still be working on; the batch task passes 0.
   */
  public static async resumePending(
    minAgeMs = RESUME_AFTER_MS
  ): Promise<{ resumed: number; failed: number }> {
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
    return { resumed, failed };
  }

  /**
   * Retry interrupted deletions shortly after boot and then hourly. A deletion
   * is only ever interrupted by a crash or an outage (Mongo, WorkOS), so this
   * almost always finds nothing; it exists so that "almost" never becomes
   * somebody's address sitting in WorkOS until the next person looks.
   */
  public static startSweep(intervalMs = SWEEP_INTERVAL_MS): NodeJS.Timeout | null {
    if (process.env.NODE_ENV === 'test') return null;
    const sweep = () => {
      AccountErasureService.resumePending()
        .then(({ resumed, failed }) => {
          if (resumed + failed > 0) {
            console.log(`account-erasure: sweep resumed=${resumed} failed=${failed}`);
          }
        })
        .catch(err => console.error('account-erasure: sweep failed:', err));
    };
    setTimeout(sweep, 60 * 1000).unref();
    const timer = setInterval(sweep, intervalMs);
    timer.unref();
    return timer;
  }

  // The one atomic write that turns a live account into a tombstone. A
  // replacement, not a patch: whatever the document held — including fields
  // from schemas older than this code knows about — is gone, because only the
  // fields named here survive. The WorkOS id is carried over until WorkOS
  // confirms the identity is deleted (finish).
  private static async claim(id: mongoose.Types.ObjectId): Promise<boolean> {
    const claimed = await UserModel.model.collection.findOneAndUpdate(
      { _id: id, deletedAt: null },
      [
        {
          $replaceWith: {
            _id: '$_id',
            email: { $literal: tombstoneEmail(id) },
            username: { $literal: tombstoneUsername(id) },
            authProvider: { $ifNull: ['$authProvider', 'legacy'] },
            // Omitted from the result when the account has none.
            workosUserId: '$workosUserId',
            deletedAt: '$$NOW',
            erasedAt: null,
          },
        },
      ],
      { projection: { _id: 1 } }
    );
    return claimed != null;
  }

  private static async finish(id: mongoose.Types.ObjectId): Promise<WorkosOutcome> {
    await AccountErasureService.eraseBlueprintsAndComments(id);
    await AccountErasureService.eraseSocialTraces(id);
    await AccountErasureService.eraseAvatars(id);
    const workos = await AccountErasureService.eraseWorkosIdentity(id);

    await UserModel.model.updateOne(
      { _id: id },
      { $unset: { workosUserId: '' }, $set: { erasedAt: new Date() } }
    );
    // The id only: this line is the record that a deletion happened, and it
    // must not be a place the person's name lives on.
    console.log(`account-erasure: user=${id.toString()} erased workos=${workos}`);
    return workos;
  }

  private static async eraseBlueprintsAndComments(id: mongoose.Types.ObjectId): Promise<void> {
    const now = new Date();
    const [owned, authored] = await Promise.all([
      BlueprintModel.model.find({ owner: id }).select('_id deletedAt name description').lean(),
      CommentModel.model.find({ authorId: id }).select('body').lean(),
    ]);
    const blueprintIds = owned.map(blueprint => blueprint._id as mongoose.Types.ObjectId);
    const newlyDeleted = owned
      .filter(blueprint => blueprint.deletedAt == null)
      .map(blueprint => blueprint._id as mongoose.Types.ObjectId);

    // Soft-delete first: this single write is what makes every blueprint 404,
    // so it happens before anything slower.
    await BlueprintModel.model.updateMany({ owner: id, deletedAt: null }, { $set: { deletedAt: now } });
    await CommentModel.model.updateMany({ authorId: id, deletedAt: null }, { $set: { deletedAt: now } });

    // Cached machine translations are keyed by a hash of the text, so they
    // have to go while the text is still here to hash. Best effort by nature:
    // a row shared with someone else's identical title is simply translated
    // again when next asked for.
    const texts = new Set<string>();
    for (const blueprint of owned) {
      if (typeof blueprint.name === 'string') texts.add(blueprint.name);
      if (typeof blueprint.description === 'string') texts.add(blueprint.description);
    }
    for (const comment of authored) {
      if (typeof comment.body === 'string') texts.add(comment.body);
    }
    texts.delete(ERASED_TEXT);
    texts.delete('');
    if (texts.size > 0) {
      await TranslationUnitModel.model.deleteMany({
        textHash: { $in: [...texts].map(hashSourceText) },
      });
    }

    if (blueprintIds.length > 0) {
      await Promise.all([
        PreviewImageModel.model.deleteMany({ blueprintId: { $in: blueprintIds } }),
        BlueprintSearchModel.model.deleteMany({ blueprintId: { $in: blueprintIds } }),
      ]);
      await PreviewImageService.instance
        .evict(blueprintIds.map(blueprintId => blueprintId.toString()))
        .catch(err => console.log('account-erasure: preview cache eviction failed:', err));

      await BlueprintVersionModel.model.updateMany(
        { blueprintId: { $in: blueprintIds }, deletedAt: null },
        { $set: { deletedAt: now } }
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

    if (newlyDeleted.length > 0) {
      await BlueprintEventModel.model.insertMany(
        newlyDeleted.map(blueprintId => ({ blueprintId, actorId: id, type: 'deleted', createdAt: now }))
      );
    }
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

    await Promise.all([
      BlueprintBookmarkModel.model.deleteMany({ userId: idString }),
      FollowModel.model.deleteMany({ $or: [{ followerId: id }, { followeeId: id }] }),
      NotificationModel.model.deleteMany({ $or: [{ recipientId: id }, { actorId: id }] }),
      FeedbackModel.model.updateMany(
        { userId: id },
        { $set: { userEmail: tombstoneEmail(id), username: tombstoneUsername(id) } }
      ),
    ]);
  }

  private static async eraseAvatars(id: mongoose.Types.ObjectId): Promise<void> {
    const uploads = await AvatarSeedUploadModel.model.find({ userId: id }).select('_id').lean();
    const uploadIds = uploads.map(upload => upload._id);

    if (uploadIds.length > 0) {
      // 'user-upload' is the generation that was actually shown the photo (a
      // photo with no face in it falls back to 'random' and resembles no one).
      const drawnFromPhoto = { seedUploadId: { $in: uploadIds }, sourceType: 'user-upload' };
      await AvatarModel.model.deleteMany({
        ...drawnFromPhoto,
        // One of the four may since have been picked from the pool by someone
        // else. It is their avatar now; it only loses the link to the photo.
        $or: [{ assignedTo: null }, { assignedTo: id }],
      });
      await AvatarBatchModel.model.deleteMany(drawnFromPhoto);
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
    // Whatever the account still wears came from the shared pool: back it goes.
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
