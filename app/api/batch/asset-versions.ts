import { execFileSync } from 'child_process';
import path from 'path';

// Rewrites lib/src/generated/asset-versions.ts, the content hash of each art
// directory the editor puts in its art urls (frontend/scripts/build-asset-versions.js
// says why). Every batch task that writes art calls it last, so the hashes land in
// the same commit as the files they describe; a backend test fails when they don't.
export function regenerateAssetVersions(): void {
  execFileSync(
    process.execPath,
    [path.join(__dirname, '../../../frontend/scripts/build-asset-versions.js')],
    { stdio: 'inherit' }
  );
}
