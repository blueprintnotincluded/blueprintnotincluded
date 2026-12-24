// Campaign tool: what Mongo does for a set of API requests. Turns the profiler
// on for the campaign's dev database, makes each request against the app, and
// reports per request: HTTP ms and, per collection, operations, keys examined,
// documents examined and Mongo ms.
//   node research/perf-bottlenecks/tools/query-probe.js <app base> <label> <path>...
// A path may hold {fork0}..{fork9} (ids that have forks) and {nofork0}..{nofork9}.
require('dotenv').config();
const { MongoClient } = require('mongodb');

(async () => {
  const [base, label, ...paths] = process.argv.slice(2);
  const client = await MongoClient.connect(process.env.DB_URI);
  const db = client.db();
  const withForks = (
    await db
      .collection('blueprints')
      .aggregate([
        {
          $match: {
            'forkedFrom.blueprintId': { $exists: true },
            deletedAt: null,
            isPublished: true,
          },
        },
        { $group: { _id: '$forkedFrom.blueprintId', n: { $sum: 1 } } },
        { $sort: { n: -1, _id: 1 } },
        { $limit: 10 },
      ])
      .toArray()
  ).map(d => String(d._id));
  const without = (
    await db
      .collection('blueprints')
      .find({ forkCount: 0, deletedAt: null, isPublished: true })
      .project({ _id: 1 })
      .sort({ _id: 1 })
      .limit(10)
      .toArray()
  ).map(d => String(d._id));
  const expand = p =>
    p
      .replace(/\{fork(\d)\}/g, (_, i) => withForks[i])
      .replace(/\{nofork(\d)\}/g, (_, i) => without[i]);
  const rows = [];
  for (const raw of paths) {
    const p = expand(raw);
    await db.command({ profile: 0 });
    await db
      .collection('system.profile')
      .drop()
      .catch(() => {});
    await db.command({ profile: 2 });
    // Profiling is the database's state, not this connection's: it must go
    // back off even when the request fails.
    let r, body, ms;
    try {
      const t = process.hrtime.bigint();
      r = await fetch(base + p);
      body = await r.text();
      ms = Number(process.hrtime.bigint() - t) / 1e6;
    } finally {
      await db.command({ profile: 0 });
    }
    const ops = await db
      .collection('system.profile')
      .find({ ns: { $not: /system\.profile/ } })
      .toArray();
    const by = {};
    for (const o of ops) {
      const c = o.ns.split('.').slice(1).join('.');
      const b = (by[c] = by[c] || { ops: 0, keys: 0, docs: 0, ms: 0, plans: new Set() });
      b.ops++;
      b.keys += o.keysExamined || 0;
      b.docs += o.docsExamined || 0;
      b.ms += o.millis || 0;
      if (o.planSummary) b.plans.add(o.planSummary);
    }
    for (const c of Object.keys(by)) by[c].plans = [...by[c].plans];
    let returned = null;
    try {
      const j = JSON.parse(body);
      returned = j.blueprints ? j.blueprints.length : null;
    } catch {}
    rows.push({ path: raw, status: r.status, httpMs: Math.round(ms), returned, mongo: by });
  }
  const sum = k =>
    rows.reduce((s, r) => s + Object.values(r.mongo).reduce((a, b) => a + b[k], 0), 0);
  const sorted = rows.map(r => r.httpMs).sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      label,
      requests: rows.length,
      httpMsMedian: sorted[sorted.length >> 1],
      httpMsMax: sorted[sorted.length - 1],
      docsExaminedPerRequest: Math.round(sum('docs') / rows.length),
      keysExaminedPerRequest: Math.round(sum('keys') / rows.length),
      mongoMsPerRequest: +(sum('ms') / rows.length).toFixed(1),
    })
  );
  if (process.env.PROBE_ROWS) console.log(JSON.stringify(rows, null, 1));
  await client.close();
})().catch(e => {
  console.error(e);
  process.exit(1);
});
