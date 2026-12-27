import crypto from 'crypto';
import mongoose from 'mongoose';
import { LEGACY_ARCHIVE_USER } from '../legacy-archive';
import { BlueprintSearchModel } from '../models/blueprint-search';
import { facetRows } from './facet-rows-service';

// The "From the archive" row on Discover: a few blueprints of the legacy
// archive a day, the same ones for everybody. Their dates keep them out of
// Newest and Trending on purpose (../legacy-archive.ts), so this row is how a
// visitor who is not searching comes across them.

export const ARCHIVE_PICKS = 4;

// Distinct buildings and rooms, as the search index counts them. About two
// thirds of the archive has this many; below it are single rooms and fragments.
const MIN_KINDS = 12;

const DAY_MS = 86_400_000;

// Imported without some of their buildings, because the game no longer has
// them (mostly old rocket parts). Only the import knew; the backup is not
// going to change, so neither is this list.
const INCOMPLETE = new Set([
  '5de646189f97fe56a2f56753',
  '5de803e64113240c0a08ada3',
  '5de9e9424113240c0a08adbf',
  '5decc2f5cb2f0e227cd7ac01',
  '5deffc6e4db0de51a8f15600',
  '5e05567a8c63d94dc8361c6f',
  '5e2d3afbc777b44a92408a67',
  '5e3c6bf0c777b44a92408a89',
  '5e694778c777b44a92408aeb',
  '5f0721dbc777b44a92408d3b',
  '5f3582180509ac1569817a30',
  '5f3970ad0509ac1569817a3d',
  '5f62454636a98a71d782769b',
  '5f7b135636a98a71d782772d',
  '5f80353836a98a71d7827762',
  '5f838d1d36a98a71d7827779',
  '5f85841436a98a71d782778b',
  '5f8e95c336a98a71d78277bf',
  '5fbf708f36a98a71d782793b',
  '5fc029bd36a98a71d782793f',
  '5fc2bcd536a98a71d782794c',
  '5fc460ae36a98a71d782795d',
  '5fd6549836a98a71d7827a13',
  '5fd93c7136a98a71d7827a27',
  '5fe21e8e36a98a71d7827a71',
  '5ffa714a36a98a71d7827b5a',
  '5ffe361836a98a71d7827b8a',
  '60025e4b36a98a71d7827ba8',
  '60071d9c36a98a71d7827bdb',
  '600810ad36a98a71d7827be6',
  '6010e34e36a98a71d7827c31',
  '603d257c36a98a71d7827d9d',
  '60435a9936a98a71d7827dba',
  '60526dc336a98a71d7827e21',
  '60533ef436a98a71d7827e27',
  '6063452336a98a71d7827ea1',
  '6066dfe536a98a71d7827ec5',
  '6066dff036a98a71d7827ec6',
  '607e127e36a98a71d7827f39',
  '608cf77d36a98a71d7827f89',
  '60b0768936a98a71d782805b',
  '60b3c3c036a98a71d7828069',
]);

export interface ArchiveCandidate {
  id: string;
  category: string;
}

/**
 * The candidates in the order the days walk through them. Shuffled by a hash
 * of the id, so the order survives a restart, then each category is spread
 * evenly over the whole list, so a day's picks are rarely all of one kind.
 */
export function archiveOrder(candidates: ArchiveCandidate[]): string[] {
  const hash = (id: string) => crypto.createHash('md5').update(id).digest('hex');
  const byCategory = new Map<string, { id: string; hash: string }[]>();
  for (const { id, category } of candidates) {
    const group = byCategory.get(category) ?? [];
    group.push({ id, hash: hash(id) });
    byCategory.set(category, group);
  }
  const placed: { id: string; hash: string; at: number }[] = [];
  for (const group of byCategory.values()) {
    group.sort((a, b) => a.hash.localeCompare(b.hash));
    group.forEach((entry, index) => placed.push({ ...entry, at: (index + 0.5) / group.length }));
  }
  placed.sort((a, b) => a.at - b.at || a.hash.localeCompare(b.hash));
  return placed.map(entry => entry.id);
}

/** One day's picks: nothing comes back until the whole list has been shown. */
export function picksForDay(order: string[], day: number): string[] {
  const count = Math.min(ARCHIVE_PICKS, order.length);
  return Array.from({ length: count }, (_, i) => order[(day * ARCHIVE_PICKS + i) % order.length]);
}

// Base game only, so the row suits every visitor whatever packs they own or
// hide. Read from the slim rows: the blueprints themselves are 85 KB each.
async function readCandidates(): Promise<ArchiveCandidate[]> {
  const cursor = await facetRows().find(
    {
      owner: LEGACY_ARCHIVE_USER._id,
      isPublished: { $ne: false },
      category: { $ne: null },
      requiredDlcs: { $size: 0 },
      modded: { $ne: true },
    },
    { projection: { category: 1 } }
  );
  const rows = await cursor.toArray();
  const substantial = new Set(
    (
      await BlueprintSearchModel.model
        .find({
          blueprintId: { $in: rows.map(row => row._id as mongoose.Types.ObjectId) },
          lang: 'en',
          [`termIds.${MIN_KINDS - 1}`]: { $exists: true },
        })
        .select('blueprintId')
        .lean()
    ).map(row => String(row.blueprintId))
  );
  return rows
    .map(row => ({ id: String(row._id), category: String(row.category) }))
    .filter(({ id }) => substantial.has(id) && !INCOMPLETE.has(id));
}

let today: { day: number; ids: string[] } | null = null;

export async function archivePickIds(now: number = Date.now()): Promise<string[]> {
  const day = Math.floor(now / DAY_MS);
  if (today?.day === day) return today.ids;
  const ids = picksForDay(archiveOrder(await readCandidates()), day);
  // An empty answer is not kept: at boot the slim rows may not be there yet.
  if (ids.length > 0) today = { day, ids };
  return ids;
}

export function resetArchivePicksForTests(): void {
  today = null;
}
