import { promisify } from 'util';
import { gunzip } from 'zlib';
import { encodeBniShareString, withRocketInterior } from '../../../lib/index';
import { Blueprint } from '../models/blueprint';

// Upper bound for the verbatim BlueprintsV2 upload we store for byte-exact
// re-download, and for what a stored share-string may unpack to. Real .blueprint
// files are tens of KB; the cap guards the 16MB Mongo document limit (data +
// thumbnail + rawSource share it) and the server's memory.
export const MAX_RAW_SOURCE_BYTES = 2 * 1024 * 1024;

const gunzipAsync = promisify(gunzip);

// The uploaded file as it is downloaded: with the rocket the site holds for the
// blueprint, as the editor's own export writes it. A file saved before exports
// carried the rocket has none, and `npm run derive-rocket-interiors` only sets
// it on the record. A share-string stays a share-string.
//
// Without a rocket, or when the file already says the same, the text comes back
// byte-exact. So does a file that cannot be read: it is what the author
// uploaded, and nothing checked its content when it was stored. And so it does
// for a rocket with no stored position: writing one can move the file out of its
// negative cells, and only the position in the file tells the editor how far.
export async function rawSourceWithRocket(
  blueprint: Pick<
    Blueprint,
    'rawSource' | 'rawSourceFormat' | 'rocketInterior' | 'rocketInteriorOrigin'
  >
): Promise<string> {
  const text = blueprint.rawSource!;
  const { rocketInterior: module, rocketInteriorOrigin: origin } = blueprint;
  if (module == null || origin == null) return text;

  const isShareString = blueprint.rawSourceFormat === 'bpv2-sharestring';
  try {
    const file = JSON.parse(isShareString ? await decodeCapped(text) : text);
    const withRocket = withRocketInterior(file, { module, origin }, origin);
    if (withRocket == null) return text;
    const json = JSON.stringify(withRocket);
    return isShareString ? await encodeBniShareString(json) : json;
  } catch (error) {
    console.log('Serving a stored file without its rocket:', error);
    return text;
  }
}

// lib's decodeBniShareString with a limit on the result: anyone can upload a
// share-string, and a small one can unpack to gigabytes.
async function decodeCapped(shareString: string): Promise<string> {
  // The gzip data follows a 4-byte length, which is not to be trusted.
  const gzipped = Buffer.from(shareString, 'base64').subarray(4);
  const json = await gunzipAsync(gzipped, { maxOutputLength: MAX_RAW_SOURCE_BYTES });
  return json.toString('utf8');
}
