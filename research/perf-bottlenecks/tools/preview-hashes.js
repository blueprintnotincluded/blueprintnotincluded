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

(async () => {
  const [base, uri, cacheRoot, ...rest] = process.argv.slice(2);
  if (!/127\.0\.0\.1|localhost/.test(uri)) throw new Error('local databases only');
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
  for (const id of ids)
    for (const variant of ['card.webp', 'hero.webp', 'og.png']) {
      let line = '';
      for (let attempt = 0; attempt < 30; attempt++) {
        const res = await fetch(`${base}/api/blueprints/${id}/preview/${variant}`);
        const bytes = Buffer.from(await res.arrayBuffer());
        const rendered =
          res.headers.get('x-preview-source') || res.headers.get('cache-control') || '';
        line = `${id} ${variant} ${res.status} ${bytes.length} ${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 20)} ${rendered}`;
        // A fallback thumbnail is served short-lived while the render is queued.
        if (res.status === 200 && !/max-age=(0|[1-9]\d?)(\D|$)|no-store|no-cache/.test(rendered))
          break;
        await new Promise(r => setTimeout(r, 2000));
      }
      console.log(line);
    }
})().catch(e => {
  console.error(e);
  process.exit(1);
});
