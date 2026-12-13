// Local-auth-mode dev users (specs/local-auth-mode-plan.md). Fixed ids and a
// shared known password so a fresh devcontainer has working logins with no
// seed step. Only ever written by ensureDevUsers(), which db.ts calls at
// boot in local mode — never reachable in production (see auth-mode.ts).
//
// Two rosters: BOOT_DEV_USERS is what ensureDevUsers() provisions at boot and
// what the login picker offers — one admin and one ordinary user is all a dev
// login needs. DEV_USERS is the full six-account social-graph fixture that
// seed-dev-blueprints.ts creates on demand; it imports DEV_USERS so the fixture
// still points at these same ids/usernames.
import mongoose from 'mongoose';
import { UserModel } from './models/user';

export const DEV_PASSWORD = 'dev_password';

export interface DevUserSpec {
  _id: mongoose.Types.ObjectId;
  username: string;
  email: string;
  bio: string;
  localRole?: 'admin';
}

// `dev_you` keeps the fixed _id the old seed:dev-user script used
// (d0d0d0d0d0d0d0d0d0d0d0d0), so existing minted tokens and any blueprint
// ownership tied to that id keep working.
export const DEV_USERS: DevUserSpec[] = [
  {
    _id: new mongoose.Types.ObjectId('d0d0d0d0d0d0d0d0d0d0d0d0'),
    username: 'dev_you',
    email: 'dev_you@bpni.local',
    bio: 'Durable dev validation account — survives DB resets.',
    localRole: 'admin',
  },
  {
    _id: new mongoose.Types.ObjectId('d0d0d0d0d0d0d0d0d0d0d0d1'),
    username: 'dev_admin',
    email: 'dev_admin@bpni.local',
    bio: 'Platform admin — moderates comments and triages feedback.',
    localRole: 'admin',
  },
  {
    _id: new mongoose.Types.ObjectId('d0d0d0d0d0d0d0d0d0d0d0d2'),
    username: 'dev_creator_alpha',
    email: 'dev_creator_alpha@bpni.local',
    bio: 'Prolific builder. Posts a lot of single-purpose reference builds.',
  },
  {
    _id: new mongoose.Types.ObjectId('d0d0d0d0d0d0d0d0d0d0d0d3'),
    username: 'dev_creator_beta',
    email: 'dev_creator_beta@bpni.local',
    bio: 'Automation enthusiast.',
  },
  {
    _id: new mongoose.Types.ObjectId('d0d0d0d0d0d0d0d0d0d0d0d4'),
    username: 'dev_forker',
    email: 'dev_forker@bpni.local',
    bio: "Forks and remixes other people's builds.",
  },
  {
    _id: new mongoose.Types.ObjectId('d0d0d0d0d0d0d0d0d0d0d0d5'),
    username: 'dev_lurker',
    email: 'dev_lurker@bpni.local',
    bio: 'Mostly here to like and follow.',
  },
];

// The accounts that exist at boot. `dev_you` is the durable admin identity;
// `dev_creator_alpha` is the ordinary user the plan's manual test logs in as.
const BOOT_DEV_USERNAMES = ['dev_you', 'dev_creator_alpha'];
export const BOOT_DEV_USERS: DevUserSpec[] = DEV_USERS.filter(u => BOOT_DEV_USERNAMES.includes(u.username));

// Server startup does not wait on ensureDevUsers (it runs fire-and-forget
// from db.ts), so there is a short window right after boot — a couple of
// hundred milliseconds of PBKDF2 — where the server is already accepting
// requests but a dev user doesn't exist yet. login() checks this instead of
// returning a misleading invalid_credentials.
let provisioningInFlight = false;

export function isDevUserProvisioningInFlight(): boolean {
  return provisioningInFlight;
}

// Idempotent: upserts each user by fixed _id and (re)applies the shared known
// password, so it is safe to run on every boot regardless of DB state.
export async function ensureDevUsers(): Promise<void> {
  provisioningInFlight = true;
  try {
    await ensureDevUsersUnguarded();
  } finally {
    provisioningInFlight = false;
  }
}

async function ensureDevUsersUnguarded(): Promise<void> {
  for (const spec of BOOT_DEV_USERS) {
    const setFields: Record<string, unknown> = {
      username: spec.username,
      email: spec.email,
      bio: spec.bio,
      authProvider: 'legacy',
    };
    // A dev user deleted through the account-deletion flow comes back on the
    // next boot: the tombstone has this _id, and without clearing its markers
    // the seeded login would be refused as a deleted account.
    const unsetFields: Record<string, ''> = { deletedAt: '', erasedAt: '' };
    const updateOp: Record<string, unknown> = { $set: setFields, $unset: unsetFields };
    if (spec.localRole) {
      setFields.localRole = spec.localRole;
    } else {
      unsetFields.localRole = '';
    }

    const user = await UserModel.model.findOneAndUpdate({ _id: spec._id }, updateOp, {
      upsert: true,
      new: true,
      setDefaultsOnInsert: true,
    });
    // Re-hashing on every boot keeps this idempotent regardless of DB state;
    // verifying would cost the same PBKDF2 call, so there is nothing cheaper.
    user!.setPassword(DEV_PASSWORD);
    await user!.save();
  }
  console.log(`[auth] dev users ensured (${BOOT_DEV_USERS.length})`);
}
