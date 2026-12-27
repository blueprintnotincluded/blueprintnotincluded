import mongoose from 'mongoose';
import { ACTIVE_USER, UserModel } from './models/user';

// The account that owns every blueprint brought over from the original site
// (batch/legacy-import.ts). The backup names no one, so nobody can show that a
// blueprint in it was theirs: the blueprints stay with this account, and there
// is no way to take one over. Owner and marker are the same thing: what this
// account owns is what was imported.
//
// Nobody signs in as it. It has no password and no WorkOS identity, its address
// is in `.invalid` (RFC 2606, never deliverable), and resolveLocalUser refuses
// an identity that turns up with that address. `authProvider: 'workos'` is what
// keeps it out of the paths that give a 'legacy' account an identity (password
// reset, scripts/provision-workos-users.ts).

export const LEGACY_ARCHIVE_USER = {
  // Fixed, so a rerun finds the same account. The profile's "Member since"
  // comes from an id's timestamp: this one says midday UTC on 1 November 2019, the month of
  // the oldest blueprint in the backup. Discover's archive tab names it too
  // (ARCHIVE_USER_ID in browse-page.component.ts).
  _id: new mongoose.Types.ObjectId('5dbc1e400000000000000001'),
  username: 'legacy-archive',
  email: 'legacy-archive@blueprintnotincluded.invalid',
  // The profile page's explanation of what this account is. 500 characters at most.
  bio:
    'This is an archive, not a person. It holds blueprints shared on the original ' +
    'Blueprint Not Included site from 2019 to early 2022, recovered from a backup. ' +
    'The backup did not say who made them, so they are all kept here. Nobody signs in ' +
    'to this account, so comments may go unanswered, and some builds may need changes ' +
    'for the current game. Thank you to everyone who shared them, and to the creator ' +
    'of the original site.',
} as const;

export function isLegacyArchiveUser(id: unknown): boolean {
  return String(id) === LEGACY_ARCHIVE_USER._id.toString();
}

/** Create the account, or bring its name and bio up to date. */
export async function ensureLegacyArchiveUser(): Promise<void> {
  const { _id, username, email, bio } = LEGACY_ARCHIVE_USER;
  const taken = await UserModel.model
    .findOne({ _id: { $ne: _id }, $or: [{ username }, { email }] })
    .select('_id')
    .lean();
  if (taken != null)
    throw new Error(`Another account (${taken._id}) already holds "${username}" or its address`);
  const existing = await UserModel.model.findById(_id).select('deletedAt').lean();
  if (existing != null && existing.deletedAt != ACTIVE_USER.deletedAt)
    throw new Error('The legacy archive account was deleted: nothing can be imported into it');

  await UserModel.model.updateOne(
    { _id },
    { $set: { username, email, bio, authProvider: 'workos' } },
    { upsert: true, runValidators: true }
  );
}
