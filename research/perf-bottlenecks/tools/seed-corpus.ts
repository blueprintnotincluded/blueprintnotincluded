// Campaign tool: fill the campaign's dev database with a production-sized corpus.
//
// The three blueprints scripts/perf/measure-pages.mjs measures keep their
// production ids, so the script's cases resolve locally. Every other document
// is a rectangular crop of one of the three, so previews and canvas art look
// like real blueprints and vary from card to card. Deterministic (fixed seed).
//
// Usage, from the repository root, with DB_URI in .env pointing at a database
// whose name ends in _dev:
//   TS_NODE_TRANSPILE_ONLY=true npx ts-node research/perf-bottlenecks/tools/seed-corpus.ts <dir with the three getblueprint JSON files>
// then: npm run derive-metadata && npm run derive-rooms && npm run derive-facets
//
// The source JSON is public data (GET /api/getblueprint/<id> on production) and
// is not committed.

import * as fs from 'fs';
import * as path from 'path';
import mongoose from 'mongoose';
import * as dotenv from 'dotenv';
import { computeHotScore } from '../../../lib/index';

dotenv.config();

const REAL = [
  { id: '6884f92fad8aab4e9324e8d0', weight: 6 },
  { id: '6a5804ee9fab8c45d50443df', weight: 2 },
  { id: '6a6ca8217bb84f5c761c5950', weight: 2 },
];
const PUBLISHED = 4750; // production examines about 4,747 published documents
const DRAFTS = 200;
const DELETED = 100;
const USERS = 40;
const FORKS = 150;
const NOW = new Date('2026-12-23T00:00:00Z').getTime();
const DAY = 86_400_000;
// 1x1 transparent PNG, as the dev seed uses
const THUMBNAIL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261223);
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const oid = (n: number) => new mongoose.Types.ObjectId(n.toString(16).padStart(24, '0'));

async function run() {
  const dir = process.argv[2];
  if (!dir) throw new Error('usage: seed-corpus.ts <dir with the getblueprint JSON files>');
  const uri = process.env.DB_URI;
  if (!uri || !/_dev$/.test(new URL(uri).pathname)) throw new Error('DB_URI must name a _dev database');

  const sources = REAL.map(r => {
    const j = JSON.parse(fs.readFileSync(path.join(dir, `${r.id}.json`), 'utf8'));
    const items: any[] = j.data.blueprintItems;
    const xs = items.map(i => i.position.x);
    const ys = items.map(i => i.position.y);
    return {
      ...r,
      name: String(j.name).trim(),
      data: j.data,
      items,
      box: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) },
    };
  });
  const weighted = sources.flatMap(s => Array(s.weight).fill(s));

  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  await db.dropDatabase();

  const users = Array.from({ length: USERS }, (_, i) => ({
    _id: oid(0x1000 + i),
    username: `corpus_user_${String(i).padStart(2, '0')}`,
    email: `corpus_user_${i}@bpni.local`,
    authProvider: 'legacy',
  }));
  await db.collection('users').insertMany(users);

  const meta = (createdAt: Date) => {
    const ratingCount = rand() < 0.6 ? 0 : int(1, 30);
    const ratingAverage = ratingCount ? 2 + rand() * 3 : 0;
    const downloadCount = Math.floor(Math.pow(rand(), 4) * 500);
    return {
      ratingCount,
      ratingAverage,
      downloadCount,
      viewCount: downloadCount * int(3, 20),
      forkCount: 0,
      hotScore: computeHotScore({ ratingCount, ratingAverage, downloadCount, createdAt }),
    };
  };

  const docs: any[] = [];
  // The three measured blueprints, newest, so they sit near the top of trending.
  sources.forEach((s, i) => {
    const createdAt = new Date(NOW - i * DAY);
    docs.push({
      _id: new mongoose.Types.ObjectId(s.id),
      owner: users[i]._id,
      name: s.name,
      data: s.data,
      thumbnail: THUMBNAIL,
      thumbnailType: 'png',
      createdAt,
      modifiedAt: createdAt,
      deletedAt: null,
      isPublished: true,
      ...meta(createdAt),
    });
  });

  const total = PUBLISHED + DRAFTS + DELETED;
  for (let n = docs.length; n < total; n++) {
    const s = weighted[int(0, weighted.length - 1)];
    let items: any[] = [];
    for (let attempt = 0; attempt < 20 && items.length < 40; attempt++) {
      const w = int(12, 40);
      const h = int(10, 32);
      const x0 = int(s.box.x0, Math.max(s.box.x0, s.box.x1 - w));
      const y0 = int(s.box.y0, Math.max(s.box.y0, s.box.y1 - h));
      items = s.items.filter(
        (i: any) => i.position.x >= x0 && i.position.x < x0 + w && i.position.y >= y0 && i.position.y < y0 + h
      );
    }
    // Two years of history, denser toward now, like a growing site.
    const createdAt = new Date(NOW - Math.floor(Math.pow(rand(), 1.5) * 730 * DAY) - 3 * DAY);
    const kind = n < PUBLISHED ? 'published' : n < PUBLISHED + DRAFTS ? 'draft' : 'deleted';
    docs.push({
      _id: oid(0x100000 + n),
      owner: users[int(0, USERS - 1)]._id,
      name: `Corpus ${String(n).padStart(4, '0')} from ${s.name}`,
      data: { blueprintItems: items },
      thumbnail: THUMBNAIL,
      thumbnailType: 'png',
      createdAt,
      modifiedAt: createdAt,
      deletedAt: kind === 'deleted' ? new Date(createdAt.getTime() + DAY) : null,
      isPublished: kind !== 'draft',
      ...meta(createdAt),
    });
  }

  // Forks: a few sources with several, most blueprints with none (the median
  // fork list in production is empty).
  const published = docs.slice(3, PUBLISHED);
  for (let f = 0; f < FORKS; f++) {
    const fork = published[int(0, published.length - 1)];
    const source = rand() < 0.4 ? docs[int(0, 2)] : published[int(0, 60)];
    if (fork === source || fork.forkedFrom) continue;
    fork.forkedFrom = {
      blueprintId: source._id,
      versionId: new mongoose.Types.ObjectId(),
      forkedAt: fork.createdAt,
    };
    source.forkCount += 1;
  }

  const coll = db.collection('blueprints');
  for (let i = 0; i < docs.length; i += 200) await coll.insertMany(docs.slice(i, i + 200));
  const stats = await db.command({ collStats: 'blueprints' });
  console.log(
    `inserted ${docs.length} blueprints (${PUBLISHED} published), avg ${Math.round(stats.avgObjSize / 1024)} KB, ` +
      `${docs.filter(d => d.forkedFrom).length} forks, ${users.length} users`
  );
  await mongoose.disconnect();
}

run().catch(e => {
  console.error(e);
  process.exit(1);
});
