// Delete an account from the operator's shell — for a removal request from
// someone who cannot use the "Delete account" button themselves (no access to
// the mailbox any more, an account from the old site that was never signed in
// to again), and to finish deletions that were interrupted.
//
// Same code path as the button (services/account-erasure-service.ts): the
// account becomes an empty tombstone, its blueprints 404, and nothing here can
// be undone — there is no restore short of a database backup.
//
// Usage:
//   npm run delete-account -- --username <name>            report only
//   npm run delete-account -- --email <address>            report only
//   npm run delete-account -- --id <user id>               report only
//   npm run delete-account -- --username <name> --confirm  delete, for good
//   npm run delete-account -- --resume                     finish interrupted deletions
//
// --resume leaves alone a deletion that started in the last five minutes (the
// request that started it may still be working on it) and also runs the
// second pass over finished deletions that are due one; the server does both
// hourly by itself.
//
// Without --confirm it only reports what the account holds. Establishing that
// the request really comes from the account's owner is the operator's job
// here; the button does it with a password or a mailed code.
//
// The WorkOS identity is deleted only where ACCOUNT_DELETION_WORKOS=delete
// (production). Everywhere else it is left alone: staging shares production's
// WorkOS environment, and deleting there would lock a real person out.

import * as mongoose from 'mongoose';
import * as dotenv from 'dotenv';
import { registerModels } from '../db';
import { UserModel, ACTIVE_USER } from '../models/user';
import { AccountErasureService, workosDisposition } from '../services/account-erasure-service';
import { isObjectIdString } from '../utils/object-id';

dotenv.config();

function argValue(args: string[], flag: string): string | null {
  const index = args.indexOf(flag);
  if (index === -1) return null;
  const value = args[index + 1];
  return value != null && !value.startsWith('--') ? value : null;
}

async function run(args: string[]): Promise<number> {
  const mongoUri = process.env.DB_URI;
  if (!mongoUri) throw new Error('DB_URI not set in environment');

  const resume = args.includes('--resume');
  const confirm = args.includes('--confirm');
  const username = argValue(args, '--username');
  const email = argValue(args, '--email');
  const id = argValue(args, '--id');
  const selectors = [username, email, id].filter(value => value != null).length;

  if (resume ? selectors > 0 : selectors !== 1) {
    console.log(
      'Usage: delete-account (--username <name> | --email <address> | --id <user id>) [--confirm]\n' +
        '       delete-account --resume'
    );
    return 2;
  }
  if (id != null && !isObjectIdString(id)) {
    console.log(`"${id}" is not a user id`);
    return 2;
  }

  await mongoose.connect(mongoUri);
  registerModels();
  console.log(`WorkOS identity on deletion: ${workosDisposition()} (ACCOUNT_DELETION_WORKOS)`);

  if (resume) {
    const { resumed, failed, settled } = await AccountErasureService.resumePending();
    console.log(
      `interrupted deletions: ${resumed} finished, ${failed} still failing; second pass run on ${settled}`
    );
    return failed > 0 ? 1 : 0;
  }

  const user = await UserModel.model
    .findOne({
      ...(username != null ? { username } : email != null ? { email } : { _id: id }),
      ...ACTIVE_USER,
    })
    .select('username email workosUserId authProvider')
    .lean();
  if (!user) {
    console.log('No such account (or it is already deleted).');
    return 1;
  }

  const holdings = await AccountErasureService.holdings(user._id as mongoose.Types.ObjectId);
  console.log(`Account ${String(user._id)}: ${user.username} <${user.email}>`);
  console.log(`  sign-in:       ${user.workosUserId ? 'WorkOS' : `${user.authProvider}, no WorkOS identity`}`);
  for (const [what, count] of Object.entries(holdings)) {
    console.log(`  ${(what + ':').padEnd(14)} ${count}`);
  }

  if (!confirm) {
    console.log('\nNothing was changed. Add --confirm to delete this account for good.');
    return 0;
  }

  const outcome = await AccountErasureService.deleteAccount(user._id as mongoose.Types.ObjectId);
  if (outcome.status === 'erased') {
    console.log(`\nDeleted. WorkOS identity: ${outcome.workos}.`);
    return 0;
  }
  if (outcome.status === 'pending') {
    console.log(
      '\nThe account is gone from the site, but a later step failed (error above). ' +
        (outcome.hidden ? '' : 'ITS BLUEPRINTS AND COMMENTS ARE STILL PUBLIC. ') +
        'Run again with --resume in five minutes; the server also retries hourly.'
    );
    return 1;
  }
  console.log('\nThe account disappeared before it could be deleted.');
  return 1;
}

if (require.main === module) {
  run(process.argv.slice(2))
    .then(async code => {
      await mongoose.disconnect();
      process.exit(code);
    })
    .catch(async err => {
      console.error(err);
      await mongoose.disconnect();
      process.exit(1);
    });
}
