// Gives one blueprint of the local measurement corpus a set of world notes
// (text notes with several symbols and tints, and element notes for a solid, a
// liquid and a gas), so the note layer has something to draw in screenshots.
//   node research/perf-bottlenecks/tools/add-notes.js <mongo uri> <blueprint id>
// Local corpus only: it rewrites the stored blueprint.
const { MongoClient, ObjectId } = require('mongodb');
const fs = require('fs');
const path = require('path');
const { assertLocalMongoUri } = require('./local-mongo');

(async () => {
  const [uri, id] = process.argv.slice(2);
  assertLocalMongoUri(uri);
  const db = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../../../assets/database/database-2024.json'), 'utf8')
  );
  const tagOf = name => {
    const element = db.elements.find(e => e.id === name);
    if (!element) throw new Error('no element ' + name);
    return element.tag;
  };
  const client = await MongoClient.connect(uri);
  const blueprints = client.db().collection('blueprints');
  const doc = await blueprints.findOne({ _id: new ObjectId(id) });
  const items = doc.data.blueprintItems;
  const xs = items.map(i => i.position.x),
    ys = items.map(i => i.position.y);
  const cx = Math.round((Math.min(...xs) + Math.max(...xs)) / 2),
    cy = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
  const worldNotes = [
    { x: cx - 6, y: cy + 3, type: 0, title: 'Default', text: 'no symbol' },
    {
      x: cx - 3,
      y: cy + 3,
      type: 0,
      title: 'Info',
      text: 'info',
      symbol: 'note_info',
      tinthex: 'FFD23FFF',
    },
    {
      x: cx,
      y: cy + 3,
      type: 0,
      title: 'Warn',
      text: 'warn',
      symbol: 'note_warn',
      tinthex: 'FF5A5AFF',
    },
    {
      x: cx + 3,
      y: cy + 3,
      type: 0,
      title: 'Arrow',
      text: 'right',
      symbol: 'note_arrow_r',
      tinthex: '5AC8FFFF',
    },
    { x: cx + 6, y: cy + 3, type: 0, title: 'Three', text: '3', symbol: 'note_num_3' },
    { x: cx - 3, y: cy - 3, type: 1, id: tagOf('Water'), mass: 1000, temp: 300 },
    { x: cx, y: cy - 3, type: 1, id: tagOf('Oxygen'), mass: 2, temp: 300 },
    { x: cx + 3, y: cy - 3, type: 1, id: tagOf('Granite'), mass: 500, temp: 300 },
  ];
  await blueprints.updateOne({ _id: doc._id }, { $set: { 'data.worldNotes': worldNotes } });
  // The API serves the current version's copy of the data when there is one.
  if (doc.currentVersionId != null) {
    const versions = (await client.db().listCollections().toArray())
      .map(c => c.name)
      .filter(n => /version/i.test(n));
    for (const name of versions)
      await client
        .db()
        .collection(name)
        .updateOne({ _id: doc.currentVersionId }, { $set: { 'data.worldNotes': worldNotes } });
  }
  console.log('added', worldNotes.length, 'notes around', cx, cy, 'to', id);
  await client.close();
})().catch(e => {
  console.error(e);
  process.exit(1);
});
