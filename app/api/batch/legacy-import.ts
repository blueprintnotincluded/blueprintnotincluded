// Legacy import: bring blueprints from a backup of the original site (a
// mongoexport of its `blueprints` collection, one document per line) into this
// one. The backup holds no users, only owner ids, so nothing in it says who an
// owner was.
//
// Usage:
//   ts-node app/api/batch/legacy-import.ts --file <path> --dry-run [--out <report.json>]
//
// ONLY THE DRY RUN EXISTS. It reads every document the way the import will
// (the save path's own clean-up and derivations, then a real load), decides
// what would be imported, and writes nothing. The write is the next step and
// is refused until it is built, so a run without --dry-run cannot be mistaken
// for an import.
//
// What a document goes through, in order; the first rule it fails is its
// reason in the report:
//
//   deleted          its owner deleted it on the old site
//   id-on-site       a blueprint with its id is already here (the import keeps
//                    ids, so that old links resolve)
//   bad-name         the name is not one the site accepts today
//   unloadable       the site's loader throws on it
//   junk-name        "new blueprint", "test", a number, one or two characters
//   too-small        fewer than MIN_BUILDINGS buildings once cleaned
//   too-plain        fewer than MIN_BUILDING_TYPES kinds of building
//   content-on-site  a published blueprint here has the same content
//   name-on-site     a published blueprint here has the same name
//   copy-in-backup   the same content is in the backup under an earlier date
//
// Cleaning is what a save does (positions past the old bounds, exact
// duplicates on a cell) plus two things only an old document needs: `Info`
// annotations become world notes, as the 2026-07-30 migration did for stored
// documents, and buildings the game database no longer has are removed.
//
// The site comparison reads whatever database DB_URI names, so the numbers
// that matter come from a run against a copy of production.

import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import * as mongoose from 'mongoose';
import * as dotenv from 'dotenv';
import {
  Blueprint as SharedBlueprint,
  BlueprintHelpers,
  BuildableElement,
  BuildMenuCategory,
  BuildMenuItem,
  CategoryLookup,
  ImageSource,
  MdbBlueprint,
  MdbBuilding,
  OniItem,
  SpriteInfo,
  SpriteModifier,
  Vector2,
  currentPrefabId,
  deriveCategory,
  infoBuildingToWorldNote,
  validateBlueprintName,
} from '../../../lib/index';
import { BlueprintModel } from '../models/blueprint';
import { BlueprintSearchModel } from '../models/blueprint-search';
import { BatchUtils } from './batch-utils';
import { buildLookups } from './derive-blueprint-metadata';
import { dropDuplicateBuildings } from '../services/duplicate-buildings-service';
import { deriveDlcs } from '../services/dlc-derivation-service';
import { deriveRooms } from '../services/room-derivation-service';
import { clusterKeyOfData } from '../services/search-index-service';

dotenv.config();

export const MIN_BUILDINGS = 10;
export const MIN_BUILDING_TYPES = 3;

// Names nobody chose: the old editor's default, a test, a bare number, or too
// short to say anything.
const JUNK_NAME = /^(new blueprint|untitled|blueprint|te?st\w*|asdf\w*|a{3,}|\d+|.{1,2})$/i;

export type SkipReason =
  | 'deleted'
  | 'id-on-site'
  | 'bad-name'
  | 'unloadable'
  | 'junk-name'
  | 'too-small'
  | 'too-plain'
  | 'content-on-site'
  | 'name-on-site'
  | 'copy-in-backup';

export interface LegacyRecord {
  id: string;
  owner: string;
  name: unknown;
  createdAt: Date | null;
  modifiedAt: Date | null;
  deleted: boolean;
  data: unknown;
  thumbnailBytes: number;
}

// mongoexport writes ids as {"$oid": ...} and dates as {"$date": ...}, the
// date as an ISO string or, for one outside the ISO range, {"$numberLong"}.
function oid(value: unknown): string {
  const id = (value as { $oid?: unknown } | null)?.$oid ?? value;
  return typeof id === 'string' ? id : '';
}

function date(value: unknown): Date | null {
  let raw = (value as { $date?: unknown } | null)?.$date ?? value;
  const long = (raw as { $numberLong?: unknown } | null)?.$numberLong;
  if (typeof long === 'string') raw = Number(long);
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** One line of the backup. Throws on a line that is not a JSON object. */
export function parseLegacyLine(line: string): LegacyRecord {
  const doc = JSON.parse(line);
  if (doc == null || typeof doc !== 'object') throw new Error('not a document');
  return {
    id: oid(doc._id),
    owner: oid(doc.owner),
    name: doc.name,
    createdAt: date(doc.createdAt),
    modifiedAt: date(doc.modifiedAt),
    // Documents from before the old site had the flag carry no field at all.
    deleted: doc.deleted === true,
    data: doc.data,
    thumbnailBytes: typeof doc.thumbnail === 'string' ? doc.thumbnail.length : 0,
  };
}

/** The form two names are compared in: case, accents' encoding and punctuation aside. */
export function nameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export interface CleanedData {
  data: MdbBlueprint;
  // Building ids the game database does not have, with how many were removed.
  unknownIds: Map<string, number>;
  notesConverted: number;
  duplicatesDropped: number;
  positionsCorrected: boolean;
}

/**
 * The data as it would be stored. `data` is not modified. Requires the game
 * database to be loaded.
 */
export function cleanLegacyData(data: unknown): CleanedData {
  const source = (data ?? {}) as Partial<MdbBlueprint>;
  const items = Array.isArray(source.blueprintItems) ? source.blueprintItems : [];
  const kept: MdbBuilding[] = [];
  const worldNotes = [...(source.worldNotes ?? [])];
  const unknownIds = new Map<string, number>();
  let notesConverted = 0;

  for (const item of items) {
    if (item == null || typeof item.id !== 'string') continue;
    if (item.id === OniItem.infoId) {
      worldNotes.push(infoBuildingToWorldNote(item));
      notesConverted++;
      continue;
    }
    // createInstance, not getOniItem: that one throws on an id it lacks.
    if (BlueprintHelpers.createInstance(item.id) == null) {
      unknownIds.set(item.id, (unknownIds.get(item.id) ?? 0) + 1);
      continue;
    }
    // A copy, position included: correctPositions below moves it in place.
    // Stored positions are plain { x, y } objects, whatever the type says.
    const position = item.position == null ? item.position : ({ ...item.position } as Vector2);
    // Under the id the site knows the building by (REPLACED_PREFAB_IDS), as
    // the editor saves it: the content key is over stored ids, so an old id
    // would make the same layout a different one.
    kept.push({ ...item, id: currentPrefabId(item.id), position });
  }

  // Only the keys the site stores: an old document can carry others
  // (`distinctElements`) that nothing reads.
  let cleaned: MdbBlueprint = { blueprintItems: kept };
  if (worldNotes.length > 0) cleaned.worldNotes = worldNotes;

  const positionsCorrected = BatchUtils.correctPositions(cleaned);
  const deduplicated = dropDuplicateBuildings(cleaned);
  cleaned = deduplicated.data;

  return {
    data: cleaned,
    unknownIds,
    notesConverted,
    duplicatesDropped: deduplicated.removed,
    positionsCorrected,
  };
}

export interface Candidate {
  id: string;
  owner: string;
  name: string;
  createdAt: Date | null;
  buildings: number;
  buildingTypes: number;
  clusterKey: string | null;
  category: string | null;
  requiredDlcs: string[];
  rooms: string[] | null;
  // Buildings removed because the game database no longer has them, and their ids.
  strippedBuildings: number;
  unknownIds: string[];
  notesConverted: number;
}

export type Prepared =
  | { skip: SkipReason; detail?: string; cleaned?: CleanedData }
  | { skip: null; candidate: Candidate; cleaned: CleanedData };

/**
 * Everything about one document that needs no other document: clean it, load
 * it, derive what a save derives. The checks against the site and against the
 * rest of the backup are `planLegacyImport`'s.
 */
export function prepareLegacyRecord(
  record: LegacyRecord,
  categoryLookup: CategoryLookup
): Prepared {
  if (record.deleted) return { skip: 'deleted' };

  const nameCheck = validateBlueprintName(record.name);
  if (!nameCheck.ok) return { skip: 'bad-name', detail: nameCheck.reason };
  const name = nameCheck.name;

  let cleaned: CleanedData;
  try {
    cleaned = cleanLegacyData(record.data);
    // The load every reader does (editor, preview, room detection). One that
    // throws here would throw for every visitor.
    new SharedBlueprint().importFromMdb(cleaned.data);
  } catch (error) {
    return { skip: 'unloadable', detail: error instanceof Error ? error.message : String(error) };
  }

  if (JUNK_NAME.test(name)) return { skip: 'junk-name', cleaned };

  const prefabIds = cleaned.data.blueprintItems.map(item => currentPrefabId(String(item.id)));
  // Element tiles are an annotation (what a cell holds), not something built.
  const built = prefabIds.filter(id => id !== OniItem.elementId);
  const buildingTypes = new Set(built).size;
  if (built.length < MIN_BUILDINGS) return { skip: 'too-small', cleaned };
  if (buildingTypes < MIN_BUILDING_TYPES) return { skip: 'too-plain', cleaned };

  let stripped = 0;
  for (const count of cleaned.unknownIds.values()) stripped += count;

  return {
    skip: null,
    cleaned,
    candidate: {
      id: record.id,
      owner: record.owner,
      name,
      createdAt: record.createdAt,
      buildings: built.length,
      buildingTypes,
      clusterKey: clusterKeyOfData(cleaned.data),
      category: deriveCategory(prefabIds, categoryLookup, { title: name, terrainFeatureIds: [] }),
      requiredDlcs: deriveDlcs(cleaned.data),
      rooms: deriveRooms(cleaned.data),
      strippedBuildings: stripped,
      unknownIds: [...cleaned.unknownIds.keys()],
      notesConverted: cleaned.notesConverted,
    },
  };
}

export interface SiteState {
  // Cluster keys and name keys of the published blueprints.
  clusterKeys: Set<string>;
  nameKeys: Set<string>;
}

export interface Plan {
  imports: Candidate[];
  skipped: { candidate: Candidate; reason: SkipReason }[];
}

/**
 * Which candidates to import. Against the site first, then one per content
 * within the backup: the earliest upload, the probable original of a build
 * that others saved into their own accounts.
 */
export function planLegacyImport(candidates: Candidate[], site: SiteState): Plan {
  const skipped: Plan['skipped'] = [];
  const survivors: Candidate[] = [];
  for (const candidate of candidates) {
    if (candidate.clusterKey != null && site.clusterKeys.has(candidate.clusterKey))
      skipped.push({ candidate, reason: 'content-on-site' });
    else if (site.nameKeys.has(nameKey(candidate.name)))
      skipped.push({ candidate, reason: 'name-on-site' });
    else survivors.push(candidate);
  }

  const time = (candidate: Candidate) => candidate.createdAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const earliest = new Map<string, Candidate>();
  for (const candidate of survivors) {
    if (candidate.clusterKey == null) continue;
    const current = earliest.get(candidate.clusterKey);
    if (
      current == null ||
      time(candidate) < time(current) ||
      (time(candidate) === time(current) && candidate.id < current.id)
    )
      earliest.set(candidate.clusterKey, candidate);
  }

  const imports: Candidate[] = [];
  for (const candidate of survivors) {
    if (candidate.clusterKey == null || earliest.get(candidate.clusterKey) === candidate)
      imports.push(candidate);
    else skipped.push({ candidate, reason: 'copy-in-backup' });
  }
  return { imports, skipped };
}

// Same bootstrap as app.ts: OniItem.load needs the static tables populated.
export function loadGameDatabase(dbPath: string) {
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

function argValue(argv: string[], flag: string): string | null {
  const inline = argv.find(arg => arg.startsWith(`${flag}=`));
  if (inline != null) return inline.slice(flag.length + 1);
  const index = argv.indexOf(flag);
  const value = index === -1 ? undefined : argv[index + 1];
  return value == null || value.startsWith('--') ? null : value;
}

// A name as the report prints it. Not String(): a name that is an object can
// throw on conversion, and one bad document must not end the run.
export function printableName(name: unknown): string {
  if (typeof name === 'string') return name;
  try {
    return JSON.stringify(name) ?? String(name);
  } catch {
    return '(unprintable)';
  }
}

/** True when the report would be written over the backup it was read from. */
export function sameFile(a: string, b: string): boolean {
  const real = (file: string) => {
    const resolved = path.resolve(file);
    try {
      return fs.realpathSync(resolved);
    } catch {
      return resolved;
    }
  };
  return real(a) === real(b);
}

function tally<K>(counts: Map<K, number>, key: K, by = 1) {
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function ranked<K>(counts: Map<K, number>): [K, number][] {
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

const SAMPLE = 12;

/** What the site holds: read from the connected database, models initialised. */
export async function readSiteState(
  ids: string[]
): Promise<SiteState & { idsOnSite: Set<string> }> {
  const published = { deletedAt: null, isPublished: { $in: [true, null] } };

  // What is published is read from `blueprints`, for names and content
  // alike: a search row's own status is patched after the fact and can be
  // stale, and a row left "published" for a draft must not keep a blueprint out.
  const nameKeys = new Set<string>();
  const publishedIds = new Set<string>();
  const names = BlueprintModel.model.find(published).select('name').lean().cursor();
  for await (const doc of names) {
    publishedIds.add(String(doc._id));
    if (typeof doc.name === 'string') nameKeys.add(nameKey(doc.name));
  }

  const clusterKeys = new Set<string>();
  const rows = BlueprintSearchModel.model
    .find({ lang: 'en', clusterKey: { $ne: null } })
    .select('blueprintId clusterKey')
    .lean()
    .cursor();
  for await (const row of rows)
    if (row.clusterKey != null && publishedIds.has(String(row.blueprintId)))
      clusterKeys.add(row.clusterKey);

  // Any state: a deleted or draft document still holds its id.
  const idsOnSite = new Set<string>();
  const valid = ids.filter(id => mongoose.Types.ObjectId.isValid(id));
  for (let start = 0; start < valid.length; start += 1000) {
    const found = await BlueprintModel.model
      .find({ _id: { $in: valid.slice(start, start + 1000) } })
      .select('_id')
      .lean();
    for (const doc of found) idsOnSite.add(String(doc._id));
  }
  return { clusterKeys, nameKeys, idsOnSite };
}

async function run(file: string, out: string | null) {
  const dbPath = path.resolve(__dirname, '../../../assets/database/database-2024.json');
  loadGameDatabase(dbPath);
  const { categoryLookup } = buildLookups(dbPath);

  const mongoUri = process.env.DB_URI;
  if (!mongoUri) throw new Error('DB_URI not set in environment');

  // First pass, ids only: `id-on-site` is decided before a document is
  // prepared, and the site is read once.
  const lines = () =>
    readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  const ids: string[] = [];
  let unreadable = 0;
  for await (const line of lines()) {
    if (line.trim() === '') continue;
    try {
      ids.push(parseLegacyLine(line).id);
    } catch {
      unreadable++;
    }
  }

  await mongoose.connect(mongoUri);
  BlueprintModel.init();
  BlueprintSearchModel.init();
  const site = await readSiteState(ids);
  await mongoose.disconnect();

  const reasons = new Map<SkipReason, number>();
  const samples = new Map<SkipReason, string[]>();
  const details = new Map<string, number>();
  const decisions: Record<string, unknown>[] = [];
  const skip = (record: LegacyRecord, reason: SkipReason, detail?: string) => {
    tally(reasons, reason);
    const list = samples.get(reason) ?? [];
    if (list.length < SAMPLE) list.push(printableName(record.name));
    samples.set(reason, list);
    if (detail != null) tally(details, `${reason}: ${detail}`);
    decisions.push({
      id: record.id,
      owner: record.owner,
      name: record.name,
      createdAt: record.createdAt,
      import: false,
      reason,
      detail,
    });
  };

  // Room detection and the loader log what they cannot place; thousands of
  // documents of that would bury the report.
  const log = console.log;
  console.log = () => {};

  const candidates: Candidate[] = [];
  let documents = 0;
  let thumbnailBytes = 0;
  try {
    for await (const line of lines()) {
      if (line.trim() === '') continue;
      let record: LegacyRecord;
      try {
        record = parseLegacyLine(line);
      } catch {
        continue;
      }
      documents++;
      thumbnailBytes += record.thumbnailBytes;

      if (!record.deleted && site.idsOnSite.has(record.id)) {
        skip(record, 'id-on-site');
        continue;
      }
      const prepared = prepareLegacyRecord(record, categoryLookup);
      if (prepared.skip != null) {
        skip(record, prepared.skip, prepared.detail);
        continue;
      }
      candidates.push(prepared.candidate);
    }
  } finally {
    console.log = log;
  }

  const plan = planLegacyImport(candidates, site);
  for (const { candidate, reason } of plan.skipped) {
    tally(reasons, reason);
    const list = samples.get(reason) ?? [];
    if (list.length < SAMPLE) list.push(candidate.name);
    samples.set(reason, list);
    decisions.push({ ...candidate, import: false, reason });
  }
  for (const candidate of plan.imports) decisions.push({ ...candidate, import: true });

  const imports = plan.imports;
  console.log(`Legacy import, dry run: ${file}`);
  console.log(
    `Site (${mongoUri.replace(/\/\/[^@/]*@/, '//')}): ${site.nameKeys.size} published names, ${site.clusterKeys.size} content keys`
  );
  console.log(
    `Documents: ${documents}${unreadable > 0 ? ` (+${unreadable} unreadable lines)` : ''}, thumbnails ${(thumbnailBytes / 1e6).toFixed(0)} MB`
  );
  console.log(
    `Would import: ${imports.length} from ${new Set(imports.map(c => c.owner)).size} owners`
  );

  console.log('\nSkipped:');
  const order: SkipReason[] = [
    'deleted',
    'id-on-site',
    'bad-name',
    'unloadable',
    'junk-name',
    'too-small',
    'too-plain',
    'content-on-site',
    'name-on-site',
    'copy-in-backup',
  ];
  for (const reason of order) {
    const count = reasons.get(reason) ?? 0;
    console.log(`  ${String(count).padStart(5)}  ${reason}`);
    // A deleted document's name is not ours to print.
    if (count > 0 && reason !== 'deleted' && reason !== 'copy-in-backup')
      console.log(
        `         e.g. ${(samples.get(reason) ?? []).map(n => JSON.stringify(n)).join(', ')}`
      );
  }
  for (const [detail, count] of ranked(details).slice(0, SAMPLE))
    console.log(`  ${String(count).padStart(5)}  ${detail}`);

  const sum = (pick: (c: Candidate) => number) => imports.reduce((n, c) => n + pick(c), 0);
  const count = (test: (c: Candidate) => boolean) => imports.filter(test).length;
  console.log('\nOf the imports:');
  console.log(
    `  ${count(c => c.strippedBuildings > 0)} lose buildings the game no longer has (${sum(c => c.strippedBuildings)} buildings)`
  );
  const unknownIdDocs = new Map<string, number>();
  for (const candidate of imports) for (const id of candidate.unknownIds) tally(unknownIdDocs, id);
  for (const [id, docs] of ranked(unknownIdDocs))
    console.log(`    ${String(docs).padStart(5)}  ${id}`);
  console.log(
    `  ${count(c => c.notesConverted > 0)} carry Info annotations (${sum(c => c.notesConverted)} become world notes)`
  );
  console.log(`  ${count(c => c.rooms == null)} too large for room detection`);

  const categories = new Map<string, number>();
  const dlcs = new Map<string, number>();
  const years = new Map<string, number>();
  const names = new Map<string, number>();
  for (const candidate of imports) {
    tally(categories, candidate.category ?? 'untagged');
    tally(dlcs, candidate.requiredDlcs.length > 0 ? candidate.requiredDlcs.join('+') : 'base game');
    tally(years, candidate.createdAt?.toISOString().slice(0, 4) ?? 'no date');
    tally(names, nameKey(candidate.name));
  }
  const line = (counts: Map<string, number>) =>
    ranked(counts)
      .map(([key, n]) => `${key}: ${n}`)
      .join(', ');
  console.log(`  Category — ${line(categories)}`);
  console.log(`  DLC — ${line(dlcs)}`);
  console.log(
    `  Year — ${[...years.entries()]
      .sort()
      .map(([y, n]) => `${y}: ${n}`)
      .join(', ')}`
  );
  const shared = ranked(names).filter(([, n]) => n > 1);
  console.log(
    `  ${shared.reduce((n, [, c]) => n + c, 0)} share a name with another import (${shared.length} names): ${shared
      .slice(0, SAMPLE)
      .map(([key, n]) => `${key} ×${n}`)
      .join(', ')}`
  );

  if (out != null) {
    fs.writeFileSync(out, JSON.stringify(decisions, null, 1));
    console.log(`\nEvery decision: ${out} (${decisions.length} documents)`);
  }
}

// Only when run as a script: the pure pieces are imported by the tests.
if (require.main === module) {
  const file = argValue(process.argv, '--file');
  if (file == null) {
    console.error('Usage: legacy-import --file <backup.json> --dry-run [--out <report.json>]');
    process.exit(1);
  }
  if (!process.argv.includes('--dry-run')) {
    console.error(
      'legacy-import only has a dry run so far: pass --dry-run. The import itself is not built.'
    );
    process.exit(1);
  }
  const out = argValue(process.argv, '--out');
  if (out != null && sameFile(file, out)) {
    console.error('--out names the backup itself: the report would replace it.');
    process.exit(1);
  }
  run(file, out).catch(err => {
    console.error(err);
    process.exit(1);
  });
}
