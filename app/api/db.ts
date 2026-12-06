import mongoose from 'mongoose';
import { UserModel } from './models/user';
import { BlueprintModel } from './models/blueprint';
import { BlueprintVersionModel } from './models/blueprint-version';
import { FeedbackModel } from './models/feedback';
import { FollowModel } from './models/follow';
import { CommentModel } from './models/comment';
import { NotificationModel } from './models/notification';
import { PreviewImageModel } from './models/preview-image';
import { BlueprintEventModel } from './models/blueprint-event';
import { BlueprintRatingModel } from './models/blueprint-rating';
import { BlueprintBookmarkModel } from './models/blueprint-bookmark';
import { AvatarModel } from './models/avatar';
import { AvatarSeedUploadModel } from './models/avatar-seed-upload';
import { AvatarBatchModel } from './models/avatar-batch';
import { TranslationUnitModel } from './models/translation-unit';
import { BlueprintSearchModel } from './models/blueprint-search';
import { TranslationBudgetModel } from './models/translation-budget';
import { SearchQueryModel } from './models/search-query';
import { isLocalAuthMode } from './auth-mode';
import { ensureDevUsers } from './dev-users';

/**
 * Compile every Mongoose model. Runs once, synchronously, when the Database is
 * constructed, before the connection opens: Mongoose models need no
 * connection (queries made before it opens wait for it), so every route can
 * use a model from the first request on.
 *
 * It used to run in the connection's `connected` handler. That had two
 * failures, both seen in production on 2026-12-04: requests that arrived
 * before the first connect found `Model.model` still undefined and answered
 * 500, and `connected` fires again on every *re*connect, where compiling
 * `Blueprint` a second time threw OverwriteModelError out of the event
 * emitter and crashed the process — so a Mongo restart took the API with it.
 * Each init() also reuses an already-compiled model, so calling this twice
 * (a batch script that inits models itself and then constructs a Database)
 * is harmless.
 */
export function registerModels(): void {
  UserModel.init();
  BlueprintModel.init();
  BlueprintVersionModel.init();
  FeedbackModel.init();
  FollowModel.init();
  CommentModel.init();
  NotificationModel.init();
  PreviewImageModel.init();
  BlueprintEventModel.init();
  BlueprintRatingModel.init();
  BlueprintBookmarkModel.init();
  AvatarModel.init();
  AvatarSeedUploadModel.init();
  AvatarBatchModel.init();
  TranslationUnitModel.init();
  BlueprintSearchModel.init();
  TranslationBudgetModel.init();
  SearchQueryModel.init();
}

export class Database {
  constructor() {
    // Mongoose 7.x: strictQuery is false by default, but being explicit
    mongoose.set('strictQuery', false);

    registerModels();

    mongoose.connect(process.env.DB_URI as string).catch(reason => {
      if (process.env.NODE_ENV !== 'test') {
        console.log('Mongoose connection error: ' + reason);
      }
    });
    // Fires on the first connect and again after every reconnect, so nothing
    // here may assume it runs once.
    mongoose.connection.on('connected', () => {
      if (process.env.NODE_ENV !== 'test') {
        console.log('Mongoose connected to database');
      }

      if (isLocalAuthMode()) {
        ensureDevUsers().catch(err => console.error('[auth] failed to ensure dev users:', err));
      }
    });
    mongoose.connection.on('error', err => {
      if (process.env.NODE_ENV !== 'test') {
        console.log('Mongoose connection error: ' + err);
      }
    });
    mongoose.connection.on('disconnected', () => {
      if (process.env.NODE_ENV !== 'test') {
        console.log('Mongoose disconnected');
      }
    });
  }
}
