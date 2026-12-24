// Server preview bytes for the three case blueprints, rendered afresh: removes
// their stored and cached previews in the local corpus, asks the running server
// for each variant and prints a SHA-256. Run before and after a change to the
// drawing code; identical lines mean identical preview output.
//   node research/perf-bottlenecks/tools/preview-hashes.js <base> <mongo uri> <preview cache dir> [ids…]
// Local corpus only. Restart the server first so nothing is held in memory.
const { MongoClient, ObjectId } = require('mongodb');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { assertLocalMongoUri } = require('./local-mongo');

(async () => {
  const [base, uri, cacheRoot, ...rest] = process.argv.slice(2);
  assertLocalMongoUri(uri);
  const ids = rest.length
    ? rest
    : ['6884f92fad8aab4e9324e8d0', '6a5804ee9fab8c45d50443df', '6a6ca8217bb84f5c761c5950'];
  const client = await MongoClient.connect(uri);
  const removed = await client
    .db()
    .collection('previewimages')
    .deleteMany({ blueprintId: { $in: ids.map(i => new ObjectId(i)) } });
  await client.close();
  let files = 0;
  if (fs.existsSync(cacheRoot))
    for (const version of fs.readdirSync(cacheRoot))
      for (const id of ids) {
        const dir = path.join(cacheRoot, version, id);
        if (fs.existsSync(dir)) {
          files += fs.readdirSync(dir).length;
          fs.rmSync(dir, { recursive: true });
        }
      }
  console.error(`removed ${removed.deletedCount} stored and ${files} cached previews`);
  const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  let notRendered = 0;
  for (const id of ids)
    for (const variant of ['card.webp', 'hero.webp', 'og.png']) {
      let line = '';
      let rendered = false;
      for (let attempt = 0; attempt < 30 && !rendered; attempt++) {
        const res = await fetch(`${base}/api/blueprints/${id}/preview/${variant}`);
        const bytes = Buffer.from(await res.arrayBuffer());
        line = `${id} ${variant} ${res.status} ${bytes.length} ${sha(bytes).slice(0, 20)}`;
        // The stored thumbnail is served, with 200, while a render is queued and
        // when one fails. Every preview row was deleted above, so only bytes equal
        // to the row this request made the server store are a fresh render.
        const check = await MongoClient.connect(uri);
        const row = await check
          .db()
          .collection('previewimages')
          .findOne({ blueprintId: new ObjectId(id), variant });
        await check.close();
        const stored = row && row.bytes ? Buffer.from(row.bytes.buffer || row.bytes) : null;
        rendered = res.status === 200 && stored != null && sha(stored) === sha(bytes);
        if (!rendered) await new Promise(r => setTimeout(r, 2000));
      }
      if (!rendered) notRendered++;
      console.log(line + (rendered ? '' : ' NOT-RENDERED'));
    }
  if (notRendered)
    throw new Error(
      `${notRendered} response(s) were not freshly rendered previews: the comparison proves nothing`
    );
})().catch(e => {
  console.error(e);
  process.exit(1);
});
