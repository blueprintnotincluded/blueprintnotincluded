// Report: which stored blueprints hold buildings the game could not, i.e. two
// occupants of one cell on one object layer (two liquid pipes on a cell, a
// pump standing in a battery). Read-only; there is no write mode.
//
// Usage:
//   ts-node app/api/batch/report-overlaps.ts [--limit N] [--list N]
//
// --limit N reads a random sample of N documents (see batch-sampling.ts).
// --list N prints the N blueprints with the most overlaps (default 20).
//
// The detector is lib's findOverlaps, over the same parse the editor and the
// preview worker use, with one difference: an import drops exact duplicates as
// it reads, and the report asks for the document as stored, to count them. Buildings
// the database does not know (mods) are dropped by that parse and not judged.
// In the deploy image run the compiled output instead:
//   cd /bpni/build && node app/api/batch/report-overlaps.js [--limit N]

import * as fs from 'fs';
import * as path from 'path';
import * as mongoose from 'mongoose';
import * as dotenv from 'dotenv';
import {
  Blueprint,
  BuildableElement,
  BuildMenuCategory,
  BuildMenuItem,
  ImageSource,
  MdbBlueprint,
  OniItem,
  OverlapKind,
  SpriteInfo,
  SpriteModifier,
  decidingBlocker,
  findOverlaps,
} from '../../../lib/index';
import { BlueprintModel } from '../models/blueprint';
import { BlueprintVersionModel } from '../models/blueprint-version';
import { resolveCurrentData } from '../services/blueprint-version-service';
import { parseBatchArgs, sampledCursor, describeScope } from './batch-sampling';

dotenv.config();

// Same bootstrap as app.ts: OniItem.load needs the static tables populated.
function loadGameDatabase() {
  const dbPath = path.resolve(__dirname, '../../../assets/database/database-2024.json');
  const json = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  ImageSource.init();
  BuildableElement.init();
  BuildableElement.load(json.elements);
  BuildMenuCategory.init();
  BuildMenuCategory.load(json.buildMenuCategories);
  BuildMenuItem.init();
  BuildMenuItem.load(json.buildMenuItems);
  SpriteInfo.init();
  SpriteInfo.load(json.uiSprites);
  SpriteModifier.init();
  SpriteModifier.load(json.spriteModifiers);
  OniItem.init();
  OniItem.load(json.buildings);
}

const NO_SOURCE_FILE = 'none kept';

// The Build tool placed buildings on the last hover's verdict until
// aadb602d (2026-10-03), which let a click land on an occupied cell. A
// blueprint first saved after that and not forked from an older one says
// whether the editor still makes overlaps; a day's margin covers the deploy.
const BUILD_TOOL_FIXED = new Date('2026-10-05T00:00:00Z');

const KINDS: OverlapKind[] = ['duplicate', 'samePrefab', 'differentPrefab', 'elementCell'];

function bump(map: Map<string, number>, key: string, by: number = 1) {
  map.set(key, (map.get(key) ?? 0) + by);
}

function top(map: Map<string, number>, count: number): string {
  const lines = [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, count)
    .map(([key, value]) => `  ${String(value).padStart(7)}  ${key}`);
  return lines.length > 0 ? lines.join('\n') : '  none';
}

function listSize(argv: string[]): number {
  const index = argv.indexOf('--list');
  if (index == -1) return 20;
  const value = Number(argv[index + 1]);
  if (!Number.isInteger(value) || value < 0)
    throw new Error(`--list must be a non-negative integer (got '${argv[index + 1] ?? ''}')`);
  return value;
}

async function run(limit: number | null, list: number) {
  loadGameDatabase();

  const mongoUri = process.env.DB_URI;
  if (!mongoUri) throw new Error('DB_URI not set in environment');

  await mongoose.connect(mongoUri);
  BlueprintModel.init();
  BlueprintVersionModel.init();

  let processed = 0;
  let unreadable = 0;
  let affected = 0;
  let newTotal = 0;
  let newAffected = 0;
  const newItemsByKind = new Map<string, number>();
  const blueprintsByKind = new Map<string, number>();
  const itemsByKind = new Map<string, number>();
  const pairs = new Map<string, number>();
  // The format of the uploaded file the document still serves. A blueprint
  // edited after its import loses it on the next save, so "none kept" is
  // site-built blueprints and edited imports together, not proof of either.
  const bySource = new Map<string, number>();
  const totalBySource = new Map<string, number>();
  const byYear = new Map<string, number>();
  const totalByYear = new Map<string, number>();
  const worst: { id: string; name: string; items: number; overlaps: number; kinds: string }[] = [];

  for await (const doc of sampledCursor(BlueprintModel.model, { deletedAt: null }, limit)) {
    processed++;
    const source = doc.rawSourceFormat ?? NO_SOURCE_FILE;
    const year = doc.createdAt instanceof Date ? String(doc.createdAt.getUTCFullYear()) : 'unknown';
    bump(totalBySource, source);
    const sinceFix =
      doc.createdAt instanceof Date && doc.createdAt >= BUILD_TOOL_FIXED && doc.forkedFrom == null;
    if (sinceFix) newTotal++;
    bump(totalByYear, year);

    let blueprint: Blueprint;
    try {
      blueprint = new Blueprint();
      // What a visitor is shown: after a version restore that is the current
      // version's data, not the copy cached on the blueprint.
      blueprint.importFromMdb((await resolveCurrentData(doc)) as MdbBlueprint, {
        keepDuplicates: true,
      });
    } catch {
      unreadable++;
      continue;
    }

    const overlaps = findOverlaps(blueprint.blueprintItems);
    if (overlaps.length == 0) continue;

    affected++;
    if (sinceFix) {
      newAffected++;
      for (const overlap of overlaps) bump(newItemsByKind, overlap.kind);
    }
    bump(bySource, source);
    bump(byYear, year);
    const kinds = new Map<string, number>();
    for (const overlap of overlaps) {
      bump(kinds, overlap.kind);
      bump(itemsByKind, overlap.kind);
      bump(
        pairs,
        overlap.kind == 'duplicate' || overlap.kind == 'elementCell'
          ? `${overlap.kind}: ${overlap.item.oniItem.id}`
          : `${overlap.kind}: ${overlap.item.oniItem.id} on ${decidingBlocker(overlap).oniItem.id}`
      );
    }
    for (const kind of kinds.keys()) bump(blueprintsByKind, kind);
    worst.push({
      id: String(doc._id),
      name: doc.name,
      items: blueprint.blueprintItems.length,
      overlaps: overlaps.length,
      kinds: KINDS.filter(kind => kinds.has(kind))
        .map(kind => `${kind} ${kinds.get(kind)}`)
        .join(', '),
    });
  }

  const share = (part: number, whole: number) =>
    whole == 0 ? '0%' : `${((100 * part) / whole).toFixed(1)}%`;

  console.log(describeScope(limit, true));
  console.log(
    `Blueprints read: ${processed}, with an overlap: ${affected} (${share(affected, processed)}), unreadable: ${unreadable}`
  );
  console.log('\nBy kind (blueprints / items):');
  for (const kind of KINDS)
    console.log(
      `  ${kind.padEnd(16)} ${String(blueprintsByKind.get(kind) ?? 0).padStart(6)} / ${itemsByKind.get(kind) ?? 0}`
    );
  console.log('\nBy source file kept (with an overlap / all):');
  for (const [source, total] of totalBySource)
    console.log(`  ${source.padEnd(12)} ${bySource.get(source) ?? 0} / ${total}`);
  console.log('\nBy year created (with an overlap / all):');
  for (const [year, total] of [...totalByYear.entries()].sort())
    console.log(`  ${year}  ${byYear.get(year) ?? 0} / ${total}`);
  console.log(
    `\nCreated since ${BUILD_TOOL_FIXED.toISOString().slice(0, 10)} and not a fork (with an overlap / all): ${newAffected} / ${newTotal}`
  );
  console.log(
    `  items: ${KINDS.map(kind => `${kind} ${newItemsByKind.get(kind) ?? 0}`).join(', ')}`
  );
  console.log('\nMost common overlaps (items):');
  console.log(top(pairs, 30));
  if (list > 0) {
    console.log(`\nBlueprints with the most overlaps (up to ${list}):`);
    for (const entry of worst.sort((a, b) => b.overlaps - a.overlaps).slice(0, list))
      console.log(
        `  ${entry.id}  ${entry.overlaps} of ${entry.items} items  (${entry.kinds})  ${entry.name}`
      );
  }

  await mongoose.disconnect();
}

const { limit } = parseBatchArgs(process.argv);
run(limit, listSize(process.argv)).catch(err => {
  console.error(err);
  process.exit(1);
});
