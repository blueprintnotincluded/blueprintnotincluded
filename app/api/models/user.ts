import mongoose, { Document, Model } from 'mongoose';
import { CustomThemeColors } from '../../../lib/index';
import { pbkdf2Sync, randomBytes, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';

// Password hashing parameters. These are exactly what crypto-js 4.2 (the
// previous implementation) defaulted to — sha256, 250k iterations, a 64-byte
// key, and the salt consumed as its 32-char hex *string* — so Node's native
// PBKDF2 produces byte-identical hashes and every stored legacy row keeps
// validating. Only the implementation moved: OpenSSL does this in ~90 ms
// where crypto-js's pure-JS loop took ~3 s per hash on the same machine,
// which used to stall the event loop for 20 s at boot in local auth mode.
const PBKDF2_ITERATIONS = 250_000;
const PBKDF2_KEY_BYTES = 64;
const PBKDF2_DIGEST = 'sha256';

function hashPassword(password: string, salt: string): string {
  return pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_BYTES, PBKDF2_DIGEST).toString('hex');
}

export interface User extends Document {
  email?: string;
  username?: string;

  // Legacy authentication (will be deprecated)
  password?: string;
  hash?: string;
  salt?: string;

  // WorkOS integration
  workosUserId?: string;
  workosSessionId?: string;
  authProvider: 'legacy' | 'workos';
  migratedToWorkosAt?: Date;

  // Local-auth-mode only (specs/local-auth-mode-plan.md): the role a dev
  // user's JWT carries when AUTH_MODE=local. Never set by any production
  // code path — the WorkOS flow sources role from platform org membership,
  // not from a document field.
  localRole?: 'admin';

  resetToken?: string;
  resetTokenExpiration?: Date;


  bio?: string;
  avatarId?: mongoose.Types.ObjectId | null;

  // Packs the user doesn't want to see in Discover ("?excludeDlc="), raw Klei
  // ids like requiredDlcs. Never set until the user interacts with the DLC
  // filters — [] and "never touched" are the same state, so no separate flag
  // is needed. Private account data: never include in ProfileResponse or any
  // other response reachable by another user.
  dlcPreferences?: {
    excludedDlcs: string[];
  };

  // Chosen site theme (the discover skin's palette id). Absent means "never
  // chosen", which resolves to DEFAULT_THEME_ID rather than being written
  // eagerly, so changing the default later still reaches those accounts.
  // Cosmetic, but still account state: not part of ProfileResponse.
  themePreference?: string;

  // The user's hand-picked palette (token name → #rrggbb), present only after
  // they save a custom theme. Kept even while a prefab is selected, so
  // switching back to "custom" restores their colours. Every value is
  // validated as strict hex before it is written — it reaches a CSS custom
  // property on the client. Same privacy rule as themePreference.
  customThemeColors?: CustomThemeColors;

  // Which language the user reads blueprint CONTENT in (base ISO tag —
  // spec/search-followups.md Part 2). Not the UI locale: the chrome is
  // English for everyone regardless. Absent means "never chosen", which
  // resolves to DEFAULT_CONTENT_LOCALE at read time rather than being written
  // eagerly — same rule as themePreference/dlcPreferences, and for the same
  // reason: a default that writes itself is indistinguishable from a choice,
  // which would make the §2.10 "who actually reads in what language"
  // measurement meaningless. Private account data: never in ProfileResponse
  // or any other payload another user can reach.
  localePreference?: string;

  // Account deletion (services/account-erasure-service.ts). The row is never
  // removed: blueprints, comments, ratings and events elsewhere point at this
  // _id, so it stays as a tombstone that holds nothing about the person.
  // deletedAt is set — and email/username overwritten, everything else unset
  // — in the one write that starts a deletion; from that instant no lookup by
  // name or address finds the account. erasedAt is set once everything the
  // account owned elsewhere (and its WorkOS identity) is gone too; a tombstone
  // without it is a deletion that was interrupted and is retried. settledAt is
  // set by a second pass a while later, which removes anything a request that
  // was already under way wrote after the first.
  deletedAt?: Date | null;
  erasedAt?: Date | null;
  settledAt?: Date | null;
  // Between the two passes only: hashes of the account's erased text, by which
  // its cached translations are found once the text itself is gone.
  translationHashes?: string[];

  setPassword(password: string): void;
  validPassword(password: string): boolean;
  generateJwt(role?: string): string;
}

export class UserModel {
  static model: Model<User>;
  public static init() {
    let userSchema = new mongoose.Schema({
      email: {
        type: String,
        unique: true,
        required: true,
        match: [/.+@.+\..+/, 'Invalid email format'],
        maxlength: [254, 'Email must be 254 characters or fewer'],
      },
      username: {
        type: String,
        unique: true,
        required: true,
        match: [/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, hyphens, and underscores'],
        maxlength: [30, 'Username must be 30 characters or fewer'],
        minlength: [1, 'Username is required'],
      },
      // Legacy auth fields (will be removed after full migration)
      hash: String,
      salt: String,
      // WorkOS fields
      workosUserId: {
        type: String,
        sparse: true,  // Allows null during migration
        unique: true,  // But must be unique when set
      },
      workosSessionId: String,
      authProvider: {
        type: String,
        enum: ['legacy', 'workos'],
        default: 'legacy',
      },
      migratedToWorkosAt: Date,
      localRole: {
        type: String,
        enum: ['admin'],
      },
      resetToken: String,
      resetTokenExpiration: Date,
      bio: { type: String, maxlength: [500, 'Bio must be 500 characters or fewer'], default: '' },
      avatarId: { type: mongoose.Schema.Types.ObjectId, ref: 'Avatar', default: null },
      dlcPreferences: {
        excludedDlcs: { type: [String], default: [] },
      },
      themePreference: { type: String },
      localePreference: { type: String },
      // Written whole on every save (findByIdAndUpdate $set), validated in the
      // controller via sanitizeCustomThemeColors — Mixed here is just storage.
      customThemeColors: { type: mongoose.Schema.Types.Mixed },
      deletedAt: { type: Date, default: null },
      erasedAt: { type: Date, default: null },
      settledAt: { type: Date, default: null },
      translationHashes: { type: [String], default: undefined },
    });

    // Password reset lookup: findOne({ resetToken, resetTokenExpiration: { $gt: ... } })
    userSchema.index({ resetToken: 1 });
    // Migration tracking
    userSchema.index({ authProvider: 1 });

    userSchema.methods.setPassword = function (password: string): void {
      (this as any).salt = randomBytes(16).toString('hex');
      (this as any).hash = hashPassword(password, (this as any).salt);
    };

    userSchema.methods.validPassword = function (password: string): boolean {
      if (!(this as any).hash || !(this as any).salt) {
        return false;
      }
      const stored = Buffer.from((this as any).hash, 'hex');
      const candidate = Buffer.from(hashPassword(password, (this as any).salt), 'hex');
      return stored.length === candidate.length && timingSafeEqual(stored, candidate);
    };

    userSchema.methods.generateJwt = function (role?: string): string {
      var expiry = new Date();
      if (role) {
        // Role-bearing tokens expire in 24 hours — shorter window limits stale admin access
        expiry.setHours(expiry.getHours() + 24);
      } else {
        expiry.setDate(expiry.getDate() + 7);
      }

      let userJwt: UserJwt = {
        _id: (this as any)._id,
        email: (this as any).email!,
        username: (this as any).username!,
        exp: expiry.getTime() / 1000,
        ...(role ? { role } : {}),
      };
      return jwt.sign(userJwt, process.env.JWT_SECRET as string); // DO NOT KEEP YOUR SECRET IN THE CODE!
    };

    UserModel.model = (mongoose.models['User'] as Model<User>) || mongoose.model<User>('User', userSchema);
  }

  public static isUser(obj: User | any): obj is User {
    return obj && obj.username && typeof obj.username === 'string';
  }
}

// Every lookup that can reach a user by something other than a live session
// — a username in a URL, an id in a comment token or a follow request — adds
// this, so a tombstone is indistinguishable from an account that never
// existed. `null` also matches documents that predate the field.
export const ACTIVE_USER = { deletedAt: null } as const;

// What a tombstone holds in the two required, unique fields. Both derive from
// the _id, so they say nothing about the person and cannot collide with each
// other.
//
// The username is deliberately one no account can hold: every username the
// site has ever accepted matches [A-Za-z0-9_-]+, and this one has a colon in
// it. Were it an ordinary name, anyone who knew an account's id could register
// its tombstone name first and that account could then never be deleted (the
// unique index would refuse the write). An address cannot be made unregistrable
// the same way — any `x@y.z` is a valid one — so the write that creates the
// tombstone retries with a random `nonce` when either value is taken
// (account-erasure-service.ts, claim), and readers take both from the
// tombstone itself rather than computing them again.
//
// `.invalid` is reserved (RFC 2606): mail to it can never be delivered.
export function tombstoneUsername(userId: mongoose.Types.ObjectId | string, nonce = ''): string {
  const id = Buffer.from(userId.toString(), 'hex').toString('base64url');
  return nonce ? `deleted:${id}:${nonce}` : `deleted:${id}`;
}

export function tombstoneEmail(userId: mongoose.Types.ObjectId | string, nonce = ''): string {
  return `deleted-${userId.toString()}${nonce ? `-${nonce}` : ''}@deleted.invalid`;
}

export interface UserJwt {
  _id: string;
  email: string;
  username: string;
  exp: number;
  role?: string; // 'admin' | undefined — sourced from WorkOS platform org membership
}
