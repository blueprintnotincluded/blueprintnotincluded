// Rebuild script for the `blueprintfacetrows` collection: the slim rows
// /api/blueprintfacets counts on (services/facet-rows-service.ts).
//
// Usage:
//   ts-node app/api/batch/derive-facets.ts [--dry-run]
//
// Compares every row against its blueprint and writes only the differences,
// the same reconcile the server runs at boot and hourly. Rerunnable. Nothing
// needs it in the ordinary course; it is for not waiting on the hourly run
// after a change the model's hooks cannot see (a migration or any other write
// through the raw driver), and --dry-run is the drift report: both counts are
// zero when the rows are in step.
// In the deploy image run the compiled output instead:
//   cd /bpni/build && node app/api/batch/derive-facets.js [--dry-run]

import * as mongoose from 'mongoose';
import * as dotenv from 'dotenv';
import { reconcileFacetRows } from '../services/facet-rows-service';

dotenv.config();

async function run(dryRun: boolean) {
  const mongoUri = process.env.DB_URI;
  if (!mongoUri) throw new Error('DB_URI not set in environment');

  await mongoose.connect(mongoUri);
  const result = await reconcileFacetRows({ dryRun });
  console.log(
    `Live blueprints: ${result.rows}, rows ${dryRun ? 'to write' : 'written'}: ${result.upserted}, ` +
      `rows ${dryRun ? 'to remove' : 'removed'}: ${result.removed} (${result.ms} ms)${dryRun ? ' (dry run)' : ''}`
  );
  await mongoose.disconnect();
}

run(process.argv.includes('--dry-run')).catch(err => {
  console.error(err);
  process.exit(1);
});
