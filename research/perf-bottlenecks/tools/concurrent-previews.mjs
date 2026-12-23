// Campaign tool: ask for N not-yet-rendered card previews at once and report
// what each answer was. Ids come from deep in the corpus (never warmed).
//   node concurrent-previews.mjs <base> <n> <first index>
const [base, n, first] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
const id = i => (0x100000 + i).toString(16).padStart(24, '0');
const t0 = Date.now();
const rows = await Promise.all(
  Array.from({ length: n }, async (_, k) => {
    const r = await fetch(`${base}/api/blueprints/${id(first + k)}/preview/card.webp`);
    const body = Buffer.from(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get('content-type'), bytes: body.length, ms: Date.now() - t0 };
  })
);
const real = rows.filter(r => r.type === 'image/webp').length;
console.log(JSON.stringify({ n, rendered: real, fallbackThumbnail: rows.filter(r => r.type === 'image/png').length, other: rows.filter(r => r.status !== 200).length, msEach: rows.map(r => r.ms).sort((a, b) => a - b) }));
