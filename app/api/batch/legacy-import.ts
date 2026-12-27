// Legacy import: bring blueprints from a backup of the original site (a
// mongoexport of its `blueprints` collection, one document per line) into this
// one. The backup holds no users, only owner ids, so nothing in it says who an
// owner was.
//
// Usage:
//   npm run legacy-import:dry-run -- --file <path> [--out <report.json>]
//   npm run legacy-import -- --file <path> --confirm [--out <report.json>]
//   npm run legacy-import:undo [-- --confirm]
//
// The dry run reads every document the way the import does (the save path's
// own clean-up and derivations, then a real load), decides what would be
// imported, and writes nothing. The import makes the same decisions against
// the connected database, prints the same report, then writes. It can be
// rerun: a blueprint already imported is skipped by its id, and a document is
// written after everything that hangs off it, so an interrupted one is redone.
//
// Everything goes to one account (../legacy-archive.ts), published, under its
// original id and dates. Nothing records who owned it on the old site, and
// likes are dropped. The undo deletes what that account owns, and the account;
// it refuses once people have commented on, rated, bookmarked or forked any of it.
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
//   copy-in-backup   the same content is in the backup under an earlier date
//
// Cleaning is what a save does (positions past the old bounds, exact
// duplicates on a cell) plus two things only an old document needs: `Info`
// annotations become world notes, as the 2026-07-30 migration did for stored
// documents, and buildings the game database no longer has are removed.
//
// A name the site already has is no reason to leave a blueprint out: on a copy
// of production that rule cost about 400 distinct builds called "SPOM" or
// "Power Room".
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
  computeHotScore,
  currentPrefabId,
  deriveCategory,
  infoBuildingToWorldNote,
  validateBlueprintName,
} from '../../../lib/index';
import { registerModels } from '../db';
import { LEGACY_ARCHIVE_USER, ensureLegacyArchiveUser } from '../legacy-archive';
import { BlueprintModel, thumbnailTypeOf } from '../models/blueprint';
import { BlueprintBookmarkModel } from '../models/blueprint-bookmark';
import { BlueprintRatingModel } from '../models/blueprint-rating';
import { BlueprintSearchModel } from '../models/blueprint-search';
import { BlueprintVersionModel } from '../models/blueprint-version';
import { CommentModel } from '../models/comment';
import { FollowModel } from '../models/follow';
import { PreviewImageModel } from '../models/preview-image';
import { UserModel } from '../models/user';
import { BatchUtils } from './batch-utils';
import { buildLookups } from './derive-blueprint-metadata';
import { dropDuplicateBuildings } from '../services/duplicate-buildings-service';
import { deriveDlcs } from '../services/dlc-derivation-service';
import { detectLanguage } from '../services/language-detection-service';
import { deriveMods } from '../services/mod-derivation-service';
import { deriveRooms } from '../services/room-derivation-service';
import { clusterKeyOfData, upsertSearchRow } from '../services/search-index-service';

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
  | 'copy-in-backup';

export interface LegacyRecord {
  id: string;
  owner: string;
  name: unknown;
  createdAt: Date | null;
  modifiedAt: Date | null;
  deleted: boolean;
  data: unknown;
  thumbnail: string | null;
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
    thumbnail: typeof doc.thumbnail === 'string' ? doc.thumbnail : null,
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
  // Cluster keys of the published blueprints.
  clusterKeys: Set<string>;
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
): Promise<SiteState & { idsOnSite: Set<string>; published: number }> {
  const published = { deletedAt: null, isPublished: { $in: [true, null] } };

  // What is published is read from `blueprints`: a search row's own status is patched after the fact and can be
  // stale, and a row left "published" for a draft must not keep a blueprint out.
  const publishedIds = new Set<string>();
  const live = BlueprintModel.model.find(published).select('_id').lean().cursor();
  for await (const doc of live) publishedIds.add(String(doc._id));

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
  return { clusterKeys, idsOnSite, published: publishedIds.size };
}

/** The original dates; an id carries the time it was made when a date is missing. */
export function legacyDates(record: LegacyRecord): { createdAt: Date; modifiedAt: Date } {
  const createdAt = record.createdAt ?? new mongoose.Types.ObjectId(record.id).getTimestamp();
  return { createdAt, modifiedAt: record.modifiedAt ?? createdAt };
}

/**
 * Write one candidate as a save would, published and owned by the archive. The
 * blueprint itself goes last: it is what a rerun looks for, so whatever an
 * interruption leaves behind is replaced. No lifecycle event: nobody created
 * or published it today.
 *
 * The version has the blueprint's own id, which no other version does. Two
 * runs at once therefore write the same version rather than delete each
 * other's, and the undo can find one whose blueprint was never written.
 */
export async function writeLegacyBlueprint(
  record: LegacyRecord,
  candidate: Candidate,
  data: MdbBlueprint
): Promise<void> {
  const _id = new mongoose.Types.ObjectId(record.id);
  const { createdAt, modifiedAt } = legacyDates(record);
  const thumbnail = record.thumbnail ?? 'svg_nothing';
  const mods = deriveMods(data);

  const blueprint = new BlueprintModel.model({
    _id,
    owner: LEGACY_ARCHIVE_USER._id,
    name: candidate.name,
    data,
    thumbnail,
    thumbnailType: thumbnailTypeOf(thumbnail),
    createdAt,
    modifiedAt,
    deletedAt: null,
    isPublished: true,
    currentVersionId: _id,
    category: candidate.category,
    requiredDlcs: candidate.requiredDlcs,
    rooms: candidate.rooms,
    mods,
    modded: mods.length > 0,
    sourceLang: detectLanguage(candidate.name).lang,
    // From the original date, so the import does not fill Trending.
    hotScore: computeHotScore({ ratingCount: 0, ratingAverage: 0, downloadCount: 0, createdAt }),
  });
  await blueprint.validate();
  await BlueprintVersionModel.model.replaceOne(
    { _id },
    { blueprintId: _id, data, thumbnail, createdAt },
    { upsert: true }
  );
  await upsertSearchRow(blueprint);
  await blueprint.save();
}

export interface UndoReport {
  blueprints: number;
  // What other people have added since. Any of it stops the undo.
  engagement: Record<string, number>;
  undone: boolean;
}

// How long a request that already found a blueprint published gets to finish
// writing its comment, rating, bookmark or fork before they are counted.
const DRAIN_MS = 5000;

/**
 * Delete everything the archive account owns, and the account. The blueprints
 * are made drafts first: the site then answers 404 to anyone who would comment
 * on, rate, bookmark or fork one, so the count that allows the deletion still
 * holds when it happens. They are published again if it does not allow it.
 */
export async function undoLegacyImport(
  confirm: boolean,
  drainMs: number = DRAIN_MS
): Promise<UndoReport> {
  const owner = LEGACY_ARCHIVE_USER._id;
  const setPublished = (isPublished: boolean) =>
    BlueprintModel.model.updateMany({ owner }, { $set: { isPublished } });
  if (confirm) {
    await setPublished(false);
    await new Promise(resolve => setTimeout(resolve, drainMs));
  }

  const ids = (await BlueprintModel.model.find({ owner }).select('_id').lean()).map(doc => doc._id);
  const ofThese = { blueprintId: { $in: ids } };
  const engagement = {
    comments: await CommentModel.model.countDocuments(ofThese),
    ratings: await BlueprintRatingModel.model.countDocuments(ofThese),
    bookmarks: await BlueprintBookmarkModel.model.countDocuments(ofThese),
    forks: await BlueprintModel.model.countDocuments({ 'forkedFrom.blueprintId': { $in: ids } }),
    followers: await FollowModel.model.countDocuments({ followeeId: owner }),
  };
  const engaged = Object.values(engagement).some(count => count > 0);
  if (!confirm || engaged) {
    if (confirm) await setPublished(true);
    return { blueprints: ids.length, engagement, undone: false };
  }

  // With what an interrupted import wrote before its blueprint: only an
  // imported version has its blueprint's id (writeLegacyBlueprint).
  const imported = await BlueprintVersionModel.model
    .find({ $expr: { $eq: ['$_id', '$blueprintId'] } })
    .select('_id')
    .lean();
  const all = { blueprintId: { $in: [...ids, ...imported.map(version => version._id)] } };

  // Versions after the other rows and blueprints after them, so an interrupted
  // undo still finds what is left; the account last.
  await PreviewImageModel.model.deleteMany(all);
  await BlueprintSearchModel.model.deleteMany(all);
  await BlueprintVersionModel.model.deleteMany(all);
  await BlueprintModel.model.deleteMany({ owner });
  await UserModel.model.deleteOne({ _id: owner });
  return { blueprints: ids.length, engagement, undone: true };
}

async function runUndo(confirm: boolean) {
  const mongoUri = process.env.DB_URI;
  if (!mongoUri) throw new Error('DB_URI not set in environment');
  await mongoose.connect(mongoUri);
  registerModels();
  const report = await undoLegacyImport(confirm);
  await mongoose.disconnect();

  const added = Object.entries(report.engagement).map(([what, count]) => `${count} ${what}`);
  console.log(`Site: ${mongoUri.replace(/\/\/[^@/]*@/, '//')}`);
  console.log(`Imported blueprints: ${report.blueprints}. Added by others: ${added.join(', ')}`);
  if (report.undone) console.log('Deleted, with the archive account.');
  else if (confirm) {
    console.error('Nothing deleted: people have used these blueprints.');
    process.exitCode = 1;
  } else console.log('Nothing deleted. Pass --confirm to delete them and the archive account.');
}

async function run(file: string, out: string | null, write: boolean) {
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
  registerModels();
  // Before the long part, so an account that cannot be made stops the run early.
  if (write) await ensureLegacyArchiveUser();
  const site = await readSiteState(ids);
  if (!write) await mongoose.disconnect();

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
      thumbnailBytes += record.thumbnail?.length ?? 0;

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
  console.log(`Legacy import${write ? '' : ', dry run'}: ${file}`);
  console.log(
    `Site (${mongoUri.replace(/\/\/[^@/]*@/, '//')}): ${site.published} published blueprints, ${site.clusterKeys.size} content keys`
  );
  console.log(
    `Documents: ${documents}${unreadable > 0 ? ` (+${unreadable} unreadable lines)` : ''}, thumbnails ${(thumbnailBytes / 1e6).toFixed(0)} MB`
  );
  console.log(
    `${write ? 'To import' : 'Would import'}: ${imports.length} from ${new Set(imports.map(c => c.owner)).size} owners`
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

  if (!write) return;

  // The documents were not kept: the file is read again for the ones to write.
  const chosen = new Map(imports.map(candidate => [candidate.id, candidate]));
  const failures: string[] = [];
  let written = 0;
  console.log(`\nWriting ${chosen.size} blueprints to ${LEGACY_ARCHIVE_USER.username}`);
  for await (const line of lines()) {
    if (line.trim() === '') continue;
    let record: LegacyRecord;
    try {
      record = parseLegacyLine(line);
    } catch {
      continue;
    }
    const candidate = chosen.get(record.id);
    if (candidate == null) continue;
    chosen.delete(record.id);
    try {
      await writeLegacyBlueprint(record, candidate, cleanLegacyData(record.data).data);
      written++;
      if (written % 250 === 0) console.log(`  ${written}`);
    } catch (error) {
      failures.push(`${record.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await mongoose.disconnect();
  console.log(`Imported: ${written}`);
  if (failures.length > 0) {
    console.error(`Failed: ${failures.length} (a rerun tries them again)`);
    for (const failure of failures.slice(0, SAMPLE)) console.error(`  ${failure}`);
    process.exitCode = 1;
  }
}

// Only when run as a script: the pure pieces are imported by the tests.
if (require.main === module) {
  const fail = (message: string): never => {
    console.error(message);
    process.exit(1);
  };
  const has = (flag: string) => process.argv.includes(flag);
  const crash = (err: unknown) => {
    console.error(err);
    process.exit(1);
  };

  if (has('--undo')) {
    runUndo(has('--confirm')).catch(crash);
  } else {
    const file =
      argValue(process.argv, '--file') ??
      fail(
        'Usage: legacy-import --file <backup.json> (--dry-run | --confirm) [--out <report.json>]'
      );
    if (has('--dry-run') === has('--confirm'))
      fail('Pass --dry-run to see what would be imported, or --confirm to import it.');
    const out = argValue(process.argv, '--out');
    if (out != null && sameFile(file, out))
      fail('--out names the backup itself: the report would replace it.');
    run(file, out, has('--confirm')).catch(crash);
  }
}
