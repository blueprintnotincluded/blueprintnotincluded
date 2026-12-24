// Campaign tool: make sure the previews the measured pages can ask for are
// rendered and stored, one request at a time (the server renders one at a time).
//   node warm-previews.mjs <base>
const base = process.argv[2];
const LARGE = '6884f92fad8aab4e9324e8d0';
const get = async p => {
  const r = await fetch(base + p);
  if (!r.ok) throw new Error(`${p}: ${r.status}`);
  return r;
};
const ids = new Set([LARGE]);
// Discover's default list, first two pages at any page size up to 100, and the
// details page's related list.
// The endpoint answers one page a request; the second starts where the first ended.
const first = (await (await get('/api/getblueprints?sort=trending')).json()).blueprints;
const second = (await (await get(`/api/getblueprints?sort=trending&skip=${first.length}`)).json())
  .blueprints;
for (const b of [...first, ...second]) ids.add(b.id);
const related = await (await get(`/api/blueprints/${LARGE}/related`)).json();
for (const b of related.blueprints || related.related || related) if (b && b.id) ids.add(b.id);
let rendered = 0;
const t0 = Date.now();
for (const id of ids) {
  for (const variant of id === LARGE ? ['card.webp', 'hero.webp'] : ['card.webp']) {
    const t = Date.now();
    await (await get(`/api/blueprints/${id}/preview/${variant}`)).arrayBuffer();
    if (Date.now() - t > 300) rendered++;
  }
}
console.log(`${ids.size} blueprints, ${rendered} slow (rendered) responses, ${Date.now() - t0} ms`);
