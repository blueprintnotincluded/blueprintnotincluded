import path from 'path';
import fs from 'fs';
import { Application, Request, Response, NextFunction } from 'express';
import express from 'express';
import { expressjwt as expressJwt } from 'express-jwt';

import { StaticController, staticCacheHeaders } from './static-controller';
import { BlueprintController } from './api/blueprint-controller';
import { BlueprintVersionController } from './api/blueprint-version-controller';
import { VersionController } from './api/version-controller';
import { AuthController } from './api/auth-controller';
import { MigrationController } from './api/migration-controller';
import { HealthController } from './api/health-controller';
import { FeedbackController } from './api/feedback-controller';
import { UserController } from './api/user-controller';
import { CommentController } from './api/comment-controller';
import { NotificationController } from './api/notification-controller';
import { PreviewController } from './api/preview-controller';
import { AvatarController } from './api/avatar-controller';
import { ModController } from './api/mod-controller';
import { TranslationController } from './api/translation-controller';
import { BookmarkController } from './api/bookmark-controller';
import { AccountController } from './api/account-controller';
import { checkViewerAccount, requireActiveAccount } from './api/middleware/active-account';
import { OBJECT_ID_PARAMS, requireObjectIdParam } from './api/utils/object-id';
export class Routes {
  public staticController = new StaticController();
  public uploadBlueprintController = new BlueprintController();
  public blueprintVersionController = new BlueprintVersionController();
  public versionController = new VersionController();
  public authController = new AuthController();
  public migrationController = new MigrationController();
  public healthController = new HealthController();
  public feedbackController = new FeedbackController();
  public userController = new UserController();
  public commentController = new CommentController();
  public notificationController = new NotificationController();
  public previewController = new PreviewController();
  public avatarController = new AvatarController();
  public modController = new ModController();
  public translationController = new TranslationController();
  public bookmarkController = new BookmarkController();
  public accountController = new AccountController();

  public routes(app: Application): void {
    // A malformed document id is the caller's mistake: 400 on every route
    // that takes one, before the query that would throw a CastError (a 500).
    for (const name of OBJECT_ID_PARAMS) app.param(name, requireObjectIdParam);

    // Before any route: find out whether a request's token belongs to an
    // account that has since been deleted (middleware/active-account.ts).
    app.use(checkViewerAccount);

    // Admin-only middleware: requires role === 'admin' in the JWT (set from WorkOS platform org membership)
    const adminAuth = (req: Request, res: Response, next: NextFunction) => {
      const user = req.user as { role?: string } | undefined;
      if (user?.role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden' });
      }
      return next();
    };

    // Initialize authentication middleware: a valid token, then an account
    // that has not been deleted since the token was issued.
    const jwtAuth = expressJwt({
      secret: process.env.JWT_SECRET as string,
      algorithms: ['HS256'],
      requestProperty: 'user', // This ensures the token is attached to req.user
    }).unless({
      path: [
        '/api/auth/mode',
        '/api/auth/login',
        '/api/auth/register',
        '/api/auth/verify-email',
        '/api/auth/resend-verification',
        '/api/auth/send-magic',
        '/api/auth/verify-magic',
        '/api/auth/forgot-password',
        '/api/auth/reset-password',
      ],
    });
    const auth = [jwtAuth, requireActiveAccount];

    // Auth routes (password + magic link)
    app.route('/api/auth/mode').get(this.authController.mode);
    app.route('/api/auth/login').post(this.authController.login);
    app.route('/api/auth/register').post(this.authController.register);
    app.route('/api/auth/verify-email').post(this.authController.verifyEmail);
    app.route('/api/auth/resend-verification').post(this.authController.resendVerification);
    app.route('/api/auth/send-magic').post(this.authController.sendMagic);
    app.route('/api/auth/verify-magic').post(this.authController.verifyMagic);
    app.route('/api/auth/forgot-password').post(this.authController.forgotPassword);
    app.route('/api/auth/reset-password').post(this.authController.resetPassword);

    // Migration Routes
    app.route('/api/migration/status').get(auth, adminAuth, this.migrationController.getMigrationStatus);
    app.route('/api/migration/migrate').post(auth, this.migrationController.migrateUserToWorkOS);

    // Anonymous access
    app.route('/api/getblueprint/:id').get(this.uploadBlueprintController.getBlueprint);
    app.route('/api/getblueprintmod/:id').get(this.uploadBlueprintController.getBlueprintMod);
    app.route('/api/getblueprints').get(this.uploadBlueprintController.getBlueprints);
    app.route('/api/blueprintfacets').get(this.uploadBlueprintController.getBlueprintFacets);
    app.route('/api/version').get(this.versionController.getVersion);
    app.route('/api/health').get(this.healthController.getHealth);
    app.route('/api/mods').get(this.modController.getMods);
    app.route('/api/users/:username/profile').get(this.userController.getProfile);
    app.route('/api/users/:username/avatar').get(this.avatarController.getAvatar);
    app.route('/api/avatars/:id/image').get(this.avatarController.getAvatarImage);
    app.route('/api/users/:username/followers').get(this.userController.getFollowers);
    app.route('/api/users/:username/following').get(this.userController.getFollowing);
    app.route('/api/blueprints/:id').get(this.uploadBlueprintController.getBlueprintDetails);
    app.route('/api/blueprints/:id/related').get(this.uploadBlueprintController.getRelatedBlueprints);
    app.route('/api/blueprints/:id/summary').get(this.uploadBlueprintController.getBlueprintSummary);
    app.route('/api/blueprints/:id/preview/:variant').get(this.previewController.getPreview);
    // Open Graph card for Discover/profile shares: a collage of stored previews
    app.route('/api/social/collage.jpg').get(this.staticController.getCollage);
    // Fallback image for cards when the preview render errors — the stored
    // save-time thumbnail decoded from its data URI
    app.route('/api/blueprints/:id/thumbnail').get(this.uploadBlueprintController.getBlueprintThumbnail);
    // Verbatim BlueprintsV2 upload, with the blueprint's rocket; 404 when absent
    app.route('/api/blueprints/:id/raw').get(this.uploadBlueprintController.getBlueprintRawSource);
    app.route('/api/blueprints/:id/comments').get(this.commentController.list);
    app.route('/api/blueprints/:id/versions').get(this.blueprintVersionController.listVersions);
    // Download beacon: anonymous (the editor's file export works logged out);
    // dedupe + draft/owner exclusions happen in the counter service path
    app.route('/api/blueprints/:id/downloads').post(this.uploadBlueprintController.trackDownload);

    // Logged in access
    app.route('/api/getblueprintsSecure').get(auth, this.uploadBlueprintController.getBlueprints);
    app.route('/api/blueprintfacetsSecure').get(auth, this.uploadBlueprintController.getBlueprintFacets);
    app.route('/api/uploadblueprint').post(auth, this.uploadBlueprintController.uploadBlueprint);
    app.route('/api/rateblueprint').post(auth, this.uploadBlueprintController.rateBlueprint);
    app.route('/api/deleteblueprint').post(auth, this.uploadBlueprintController.deleteBlueprint);
    app.route('/api/blueprints/:id/publish').post(auth, this.uploadBlueprintController.publishBlueprint);
    app.route('/api/blueprints/:id/unpublish').post(auth, this.uploadBlueprintController.unpublishBlueprint);
    app.route('/api/feedback').post(auth, this.feedbackController.submit);
    app.route('/api/users/:username/profileSecure').get(auth, this.userController.getProfile);
    app.route('/api/follow').post(auth, this.userController.follow);
    app.route('/api/users/me').patch(auth, this.userController.updateBio);
    // POST, not DELETE: the request carries a body (the typed confirmation and
    // a credential), which proxies are free to drop from a DELETE.
    app.route('/api/users/me/delete').post(auth, this.accountController.deleteAccount);
    app.route('/api/users/me/dlc-preferences').get(auth, this.userController.getDlcPreferences);
    app.route('/api/users/me/dlc-preferences').patch(auth, this.userController.updateDlcPreferences);
    app.route('/api/users/me/theme-preference').get(auth, this.userController.getThemePreference);
    app
      .route('/api/users/me/theme-preference')
      .patch(auth, this.userController.updateThemePreference);
    app.route('/api/users/me/locale-preference').get(auth, this.userController.getLocalePreference);
    app
      .route('/api/users/me/locale-preference')
      .patch(auth, this.userController.updateLocalePreference);
    // Optional seed photo arrives as a raw image/* body (no multipart in this
    // API surface); anything else falls through to random generation
    app
      .route('/api/users/me/avatar/generate')
      .post(auth, express.raw({ type: 'image/*', limit: '8mb', inflate: false }), this.avatarController.generate);
    app.route('/api/users/me/avatar/status').get(auth, this.avatarController.getStatus);
    app.route('/api/avatars/available').get(auth, this.avatarController.getAvailable);
    app.route('/api/users/me/avatar/select').post(auth, this.avatarController.select);
    app.route('/api/users/me/avatar/assign').post(auth, this.avatarController.assign);
    app.route('/api/users/me/avatar').delete(auth, this.avatarController.remove);
    app.route('/api/feed').get(auth, this.userController.getFeed);
    app.route('/api/blueprints/:id/comments').post(auth, this.commentController.create);
    app.route('/api/comments/:id').patch(auth, this.commentController.edit);
    app.route('/api/comments/:id').delete(auth, this.commentController.remove);
    app.route('/api/blueprints/:id/fork').post(auth, this.blueprintVersionController.fork);
    app.route('/api/blueprints/:id/bookmark').put(auth, this.bookmarkController.add);
    app.route('/api/blueprints/:id/bookmark').delete(auth, this.bookmarkController.remove);
    app.route('/api/blueprints/:id/translate').post(auth, this.translationController.translateBlueprint);
    app
      .route('/api/blueprints/:id/comments/translate')
      .post(auth, this.translationController.translateComments);
    app.route('/api/notifications').get(auth, this.notificationController.list);
    app.route('/api/notifications/mark-read').post(auth, this.notificationController.markAllRead);
    app.route('/api/blueprints/:id/versions').post(auth, this.blueprintVersionController.createVersion);
    app
      .route('/api/blueprints/:id/versions/:versionId')
      .delete(auth, this.blueprintVersionController.deleteVersion);
    app
      .route('/api/blueprints/:id/versions/:versionId/restore')
      .post(auth, this.blueprintVersionController.restoreVersion);

    // Admin-only API
    app.route('/api/admin/feedback').get(auth, adminAuth, this.feedbackController.list);
    app.route('/api/admin/feedback/:id').patch(auth, adminAuth, this.feedbackController.updateStatus);
    app.route('/api/admin/avatars/batch').post(auth, adminAuth, this.avatarController.adminBatch);

    // Admin app — served at /admin when built; skipped in dev (admin runs on port 4201)
    const adminIndexHtml = path.join(__dirname, 'public', 'admin', 'index.html');
    if (fs.existsSync(adminIndexHtml)) {
      // The admin build pulls in the same stylesheet, so it serves hashed fonts too.
      const adminRoot = path.join(__dirname, 'public', 'admin');
      app.use('/admin', express.static(adminRoot, { setHeaders: staticCacheHeaders(adminRoot) }));
      app.get('/admin', (_req, res) => res.sendFile(adminIndexHtml));
      app.get('/admin/*path', (_req, res) => res.sendFile(adminIndexHtml));
    }

    app.get('/', this.staticController.getHome);
    app.get('/b/:blueprintId', this.staticController.getBlueprint);
    app.get('/b/:blueprintId/thumbnail', this.staticController.getBlueprintThumbnail);
    app.get('/blueprint/:blueprintId', this.staticController.getBlueprint);
    app.get('/discover', this.staticController.getDiscover);
    app.get('/profile/:username', this.staticController.getProfile);
    const publicRoot = path.join(__dirname, 'public');
    app.use(express.static(publicRoot, { setHeaders: staticCacheHeaders(publicRoot) }));
    app.get('/*path', this.staticController.serveHtml);
  }
}
