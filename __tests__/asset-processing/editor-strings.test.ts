import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';

// The editor downloads only the game strings in the families listed in
// frontend/scripts/editor-strings.js (they travel in the database zip). A key
// the code asks for outside those families resolves to nothing, silently: a
// blank tooltip or a fallback label. These tests read the frontend's own
// "STRINGS." literals so that a new one cannot ship without its family.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const editorStrings = require('../../frontend/scripts/editor-strings.js');

const FRONTEND_APP = path.join(__dirname, '../../frontend/src/app');
const STRINGS_JSON = path.join(__dirname, '../../frontend/src/assets/strings/strings.json');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|html)$/.test(entry.name) && !entry.name.endsWith('.spec.ts')) out.push(full);
  }
  return out;
}

/** Every quoted or templated "STRINGS.…" in the frontend, with `${…}` as one segment. */
function stringKeysInSource(): { file: string; key: string }[] {
  const found: { file: string; key: string }[] = [];
  for (const file of sourceFiles(FRONTEND_APP)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/["'`](STRINGS\.(?:\$\{[^}]*\}|[^"'`\s])+)["'`]/g)) {
      found.push({ file: path.relative(FRONTEND_APP, file), key: match[1].replace(/\$\{[^}]*\}/g, 'X') });
    }
  }
  return found;
}

describe('Editor game strings', () => {
  const all: Record<string, string> = JSON.parse(fs.readFileSync(STRINGS_JSON, 'utf8'));

  it('finds the keys the frontend asks for', () => {
    // The scan itself: if it ever stops matching, the test below passes on nothing.
    const keys = stringKeysInSource().map(k => k.key);
    expect(keys.length).to.be.greaterThan(15);
    expect(keys).to.include('STRINGS.BUILDINGS.PREFABS.X.NAME');
    expect(keys).to.include('STRINGS.MISC.PLACERS.DIGPLACER.NAME');
  });

  it('cover every key the frontend asks for', () => {
    const uncovered = stringKeysInSource()
      // A bare prefix in prose ("STRINGS." in a comment) names no key.
      .filter(({ key }) => key !== 'STRINGS.')
      .filter(({ key }) => !editorStrings.isEditorString(key))
      .map(({ file, key }) => `${key} (${file})`);
    expect(uncovered, 'add a family to frontend/scripts/editor-strings.js').to.deep.equal([]);
  });

  it('have no family that matches nothing in the game strings', () => {
    const dead = editorStrings.EDITOR_STRING_FAMILIES.filter(
      (family: RegExp) => !Object.keys(all).some(key => family.test(key))
    ).map(String);
    expect(dead).to.deep.equal([]);
  });

  it('are a small part of the whole map', () => {
    const selected = editorStrings.selectEditorStrings(all);
    const count = Object.keys(selected).length;
    expect(count).to.be.greaterThan(1500);
    // The whole point: a family written too wide would put the map back.
    expect(count).to.be.lessThan(Object.keys(all).length / 4);
    for (const [key, value] of Object.entries(selected)) expect(all[key]).to.equal(value);
  });
});
