import { CATEGORIES, Category } from './blueprint-metadata';
import { DlcId } from './dlc';
import { TerrainFeature } from '../b-export/b-terrain-feature';

// The set of DLCs a blueprint needs in order to be built: the union of every
// placed building's dlcIds, deduped and sorted so storage and diffs are stable.
// [] means base game only.
//
// Multiple ids on one building are AND ("needs all" — RoboPilotModule requires
// both Spaced Out and the Bionic Booster Pack), which makes a plain union the
// correct composition across buildings, with no special cases: EXPANSION1_ID is
// treated exactly like every other id. Requirements come from the blueprint's
// content, never from the author's own setup.
//
export function deriveRequiredDlcs(buildingDlcIds: DlcId[][]): DlcId[] {
  const required = new Set<DlcId>();
  for (const dlcIds of buildingDlcIds) for (const dlcId of dlcIds) required.add(dlcId);
  return [...required].sort();
}

// Distinct, sorted workshop ids of the mods a blueprint's buildings come from.
// modByPrefabId: prefabId -> workshop id, built from the loaded database
// (entries whose building has `mod` set). Unknown prefab ids contribute nothing
// here — they're the unknown-id leg of deriveModded.
export function deriveBlueprintMods(
  prefabIds: string[],
  modByPrefabId: Map<string, string>
): string[] {
  const mods = new Set<string>();
  for (const id of prefabIds) {
    const mod = modByPrefabId.get(id);
    if (mod !== undefined) mods.add(mod);
  }
  return [...mods].sort();
}

// True when the blueprint uses any known-mod building OR contains ids unknown
// to the database (mods we don't ship, or buildings stripped at import — the
// caller may also OR in Blueprint.hadUnknownBuildings for the stripped case).
export function deriveModded(
  prefabIds: string[],
  knownIds: Set<string>,
  modByPrefabId: Map<string, string>
): boolean {
  return (
    deriveBlueprintMods(prefabIds, modByPrefabId).length > 0 ||
    prefabIds.some(id => !knownIds.has(id))
  );
}

// --- Trending "hot score" ----------------------------------------------
//
// A materialized, indexable trending score: "new but also good". Unlike a
// time-decay score that references the current clock, time enters here only as
// the blueprint's own createdAt, so the value is STATIC per document and only
// needs recomputing when engagement (ratings/downloads) changes — which lets
// it be stored and sorted on a plain index instead of a full-collection
// aggregation. Newer blueprints are minted with a higher recency term and
// naturally sort above older ones as content flows in; nothing has to decay.
//
// Design rationale, worked examples, and calibration: spec/trending-hotscore-plan.md.

export interface HotScoreInputs {
  ratingCount: number; // number of ratings (v)
  ratingAverage: number; // mean rating 1..5 (R)
  downloadCount: number; // lifetime downloads (d)
  createdAt: Date;
}

// All tunables live here — changing any is a one-line edit; re-run the backfill
// migration (blueprint-hotscore-backfill) to re-materialize stored scores.
export const HOT_SCORE = {
  // Bayesian shrinkage: blend each blueprint's average toward a prior so a
  // brand-new 1-vote 5★ can't rocket to the top. PRIOR_MEAN is provisional —
  // ratings are too new to have a meaningful mean yet (see spec §6).
  PRIOR_MEAN: 3.5, // C — prior/global mean rating
  SHRINK_VOTES: 3, // m — prior votes blended in
  // Signal weights.
  W_RATING: 1.0, // bayesianRating spans ~2.5–5
  W_DOWNLOAD: 0.5, // log10(downloads+1) spans ~0–3.5
  // Recency in quality-points per day of newness. 0.18 gives a ~2-week
  // visibility window for a great blueprint (spec §3).
  W_RECENCY: 0.18,
  // Convert createdAt to epoch-days for the (static) recency term.
  MS_PER_DAY: 86_400_000,
} as const;

// Noise-resistant quality: an IMDb-style weighted rating that pulls
// low-vote-count averages toward the prior mean. 0 votes → exactly PRIOR_MEAN.
export function bayesianRating(ratingCount: number, ratingAverage: number): number {
  const v = Math.max(0, ratingCount);
  const m = HOT_SCORE.SHRINK_VOTES;
  return (v / (v + m)) * ratingAverage + (m / (v + m)) * HOT_SCORE.PRIOR_MEAN;
}

// Materialized trending score. Higher = more "trending". See HotScoreInputs.
export function computeHotScore(i: HotScoreInputs): number {
  const quality =
    HOT_SCORE.W_RATING * bayesianRating(i.ratingCount, i.ratingAverage) +
    HOT_SCORE.W_DOWNLOAD * Math.log10(Math.max(0, i.downloadCount) + 1);
  const recency = HOT_SCORE.W_RECENCY * (i.createdAt.getTime() / HOT_SCORE.MS_PER_DAY);
  return quality + recency;
}

// --- Category derivation -----------------------------------------------
//
// The game's own buildMenuCategories/buildMenuItems taxonomy is a build-menu
// grouping, not a function grouping (e.g. AirConditioner and SteamTurbine2 —
// both used for cooling in practice — land in "utilities" and "power"
// respectively). A pure "dominant game category" vote misclassifies exactly
// the categories users care about, so signature prefabs (hardcoded below)
// are scored first and the game-category vote is only a fallback for
// prefabs with no signature match.

export interface CategoryLookup {
  // buildingId -> game buildMenuCategories.categoryName
  gameCategoryByPrefabId: Map<string, string>;
}

interface BuildMenuCategoryLike {
  category: number;
  categoryName: string;
}
interface BuildMenuItemLike {
  category: number;
  buildingId: string;
}

// Joins the raw buildMenuCategories/buildMenuItems tables (as loaded from
// database-2024.json, on frontend or backend) into a CategoryLookup.
export function buildCategoryLookup(
  buildMenuCategories: BuildMenuCategoryLike[],
  buildMenuItems: BuildMenuItemLike[]
): CategoryLookup {
  const categoryNameById = new Map<number, string>();
  for (const c of buildMenuCategories) categoryNameById.set(c.category, c.categoryName);

  const gameCategoryByPrefabId = new Map<string, string>();
  for (const item of buildMenuItems) {
    const name = categoryNameById.get(item.category);
    if (name !== undefined) gameCategoryByPrefabId.set(item.buildingId, name);
  }

  return { gameCategoryByPrefabId };
}

interface SignatureVote {
  category: Category;
  weight: number;
}

// Hardcoded, weighted map of prefabs that strongly signal a function-based
// category regardless of which build-menu tab the game puts them under.
// Weight defaults to 3 (a strong signal on its own); weight 1 marks prefabs
// shared with another category, or building types that appear in almost
// every blueprint of that function but aren't unique to it.
export const SIGNATURE_PREFABS: Record<string, SignatureVote[]> = {
  // oxygenGen
  Electrolyzer: [{ category: 'oxygenGen', weight: 3 }],
  MineralDeoxidizer: [{ category: 'oxygenGen', weight: 3 }],
  AlgaeHabitat: [{ category: 'oxygenGen', weight: 3 }],
  RustDeoxidizer: [{ category: 'oxygenGen', weight: 3 }],
  SublimationStation: [{ category: 'oxygenGen', weight: 3 }],
  Oxysconce: [{ category: 'oxygenGen', weight: 3 }],

  // cooling
  AirConditioner: [{ category: 'cooling', weight: 3 }],
  LiquidConditioner: [{ category: 'cooling', weight: 3 }],
  SteamTurbine2: [
    { category: 'cooling', weight: 3 },
    { category: 'power', weight: 1 },
  ],
  IceCooledFan: [{ category: 'cooling', weight: 3 }],
  IceMachine: [{ category: 'cooling', weight: 3 }],
  ThermalBlock: [{ category: 'cooling', weight: 1 }],

  // power
  Generator: [{ category: 'power', weight: 3 }],
  ManualGenerator: [{ category: 'power', weight: 3 }],
  HydrogenGenerator: [{ category: 'power', weight: 3 }],
  MethaneGenerator: [{ category: 'power', weight: 3 }],
  PetroleumGenerator: [{ category: 'power', weight: 3 }],
  WoodGasGenerator: [{ category: 'power', weight: 3 }],
  SolarPanel: [{ category: 'power', weight: 3 }],
  Battery: [{ category: 'power', weight: 1 }],
  BatteryMedium: [{ category: 'power', weight: 1 }],
  BatterySmart: [{ category: 'power', weight: 1 }],
  BatteryModule: [{ category: 'power', weight: 1 }],

  // ranching
  RanchStation: [{ category: 'ranching', weight: 3 }],
  ShearingStation: [{ category: 'ranching', weight: 3 }],
  EggIncubator: [{ category: 'ranching', weight: 3 }],
  EggCracker: [{ category: 'ranching', weight: 1 }],
  CreatureFeeder: [{ category: 'ranching', weight: 1 }],
  CreatureDeliveryPoint: [{ category: 'ranching', weight: 3 }],
  FishFeeder: [{ category: 'ranching', weight: 3 }],
  FishDeliveryPoint: [{ category: 'ranching', weight: 3 }],

  // food
  FarmTile: [{ category: 'food', weight: 1 }],
  HydroponicFarm: [{ category: 'food', weight: 1 }],
  PlanterBox: [{ category: 'food', weight: 1 }],
  MicrobeMusher: [{ category: 'food', weight: 3 }],
  CookingStation: [{ category: 'food', weight: 3 }],
  GourmetCookingStation: [{ category: 'food', weight: 3 }],
  Refrigerator: [{ category: 'food', weight: 1 }],
  FarmStation: [{ category: 'food', weight: 3 }],

  // transit — duplicant transit only.
  //
  // SolidTransferArm (auto-sweeper) and SolidConduit (conveyor rail) used to
  // sit here at weight 3 and 1, and between them they turned transit into the
  // site's junk bucket: 624 blueprints containing paku farms, boilers, ranches,
  // research labs and geyser tamers. Conveyor logistics is a *supporting*
  // system — a sweeper feeds a ranch, a rail carries ore out of a refinery — so
  // its presence says nothing about what a blueprint is for, and stacked
  // (3 + 1 + the capped conveyance fallback) it out-scored the appliance that
  // actually defined the build.
  //
  // Both are still conveyance in the game's own menu, so they keep voting via
  // FALLBACK_GAME_CATEGORY: a blueprint that is genuinely nothing but rails and
  // sweepers reaches the capped 2 and still tags transit, but it now loses to
  // any real appliance. Travel tubes stay at 3 — moving duplicants IS the
  // purpose of the build that contains them.
  TravelTube: [{ category: 'transit', weight: 3 }],
  TravelTubeEntrance: [{ category: 'transit', weight: 3 }],

  // water: purification is its own function, not cooling — a sieve loop
  // with an aquatuner AND a steam turbine on it is still a sieve loop, so
  // the weight has to clear the two of them together (3 + 3), not tie.
  WaterPurifier: [{ category: 'water', weight: 6 }],
  Desalinator: [{ category: 'water', weight: 6 }],

  // storage. Reservoirs appear in cooling loops too (weight 2, so a loop's
  // aquatuner + turbine still wins); a bare infinite-storage build of
  // reservoirs, valves and doors has nothing else to score on.
  LiquidReservoir: [{ category: 'storage', weight: 2 }],
  GasReservoir: [{ category: 'storage', weight: 2 }],
  StorageLockerSmart: [{ category: 'storage', weight: 2 }],
  StorageLocker: [{ category: 'storage', weight: 1 }],

  // refining
  MetalRefinery: [{ category: 'refining', weight: 3 }],
  GlassForge: [{ category: 'refining', weight: 3 }],
  OilRefinery: [{ category: 'refining', weight: 3 }],
  Polymerizer: [{ category: 'refining', weight: 3 }],
  RockCrusher: [{ category: 'refining', weight: 3 }],
  Kiln: [{ category: 'refining', weight: 3 }],
  SludgePress: [{ category: 'refining', weight: 3 }],

  // rooms
  LuxuryBed: [{ category: 'rooms', weight: 3 }],
  Bed: [{ category: 'rooms', weight: 3 }],
  MedicalCot: [{ category: 'rooms', weight: 3 }],
  DoctorStation: [{ category: 'rooms', weight: 3 }],
  Apothecary: [{ category: 'rooms', weight: 3 }],
  WaterCooler: [{ category: 'rooms', weight: 1 }],
  ArcadeMachine: [{ category: 'rooms', weight: 3 }],
  SodaFountain: [{ category: 'rooms', weight: 3 }],
};

// Fallback: game buildMenuCategories.categoryName -> our Category, weight 1.
// Only mapped where the game's grouping reliably tracks function; base,
// plumbing, utilities, equipment, rocketry and hep are infrastructure or too
// ambiguous (see SIGNATURE_PREFABS caveats above) and contribute nothing.
//
// hvac is deliberately absent: in the 2024 export it's gas-conduit plumbing
// (GasPump, GasConduit, GasVent, valves/sensors — verified against
// database-2024.json), not temperature control, so mapping it to cooling
// misclassified any gas-plumbing-heavy blueprint (e.g. a bare SPOM with no
// actual cooling building) as cooling. Real cooling appliances are covered
// by SIGNATURE_PREFABS instead.
const FALLBACK_GAME_CATEGORY: Partial<Record<string, Category>> = {
  oxygen: 'oxygenGen',
  power: 'power',
  refining: 'refining',
  automation: 'automation',
  conveyance: 'transit',
  furniture: 'decor',
  food: 'food',
  medical: 'rooms',
};

// A single weak fallback vote (weight 1) shouldn't tag a mostly-tile/wire
// blueprint; require the winning category to clear this score.
const MIN_CATEGORY_SCORE = 2;

// Fallback votes are worth 1 per unique prefab and used to accumulate without
// limit, so incidental infrastructure could out-vote a real appliance: a
// blueprint carrying a dozen distinct logic pieces scored 12 on automation and
// beat a petroleum generator's signature 3. On the live corpus that made
// automation and transit — the two most incidental systems in the game — the
// two largest buckets.
//
// Capping the per-category fallback total at MIN_CATEGORY_SCORE keeps a
// genuinely fallback-only build taggable (an all-logic blueprint still reaches
// the threshold and tags automation, as do the decor-only fixtures) while
// guaranteeing a signature building always wins when one is present. Signature
// votes are deliberately left uncapped — they're curated per prefab.
//
// The fallback speaks only for a category nothing curated spoke for; it does
// not add to a signature or context score. It used to, and the two points
// decided contests they had no business in: "Wheat Farm (Left Entry)", 33
// hydroponic farms with a short travel tube at the door and rails to carry
// the harvest out, scored transit 3 (the tube) + 2 (the rails) = 5 and was
// filed under Transit, past the ranch at its entrance (4) and its farms (1).
// The rails are the supporting system the comment on TravelTube describes;
// they must not top up the tube's vote any more than cast one of their own.
const MAX_FALLBACK_SCORE = MIN_CATEGORY_SCORE;

// Every habitat interior has exactly one, and the game captures it with the
// interior. Defined here rather than in rocket-interior.ts, which re-exports
// it, so this module stays free of the Blueprint model.
export const ROCKET_CONTROL_STATION_ID = 'RocketControlStation';

// --- Context signals: what the buildings alone cannot say ------------------
//
// Nearly a quarter of the corpus landed in "cooling", because a volcano
// tamer, a petroleum boiler and a cooling loop are the same appliances —
// aquatuner, steam turbine, metal tiles — arranged to a different end. The
// end is stated in two places the building list is not: the terrain
// annotation a build is anchored on (a tamer, by definition, sits on a
// geyser or volcano) and the author's own title ("Petroleum boiler", "Cool
// steam vent tamer"). Both are content, derived the same way as the rest;
// neither is a hand-asserted tag.
//
// The weights are set so a context vote beats the appliances it is always
// found with: aquatuner (3) + steam turbine (3) = 6 on cooling, so a tamer or
// boiler signal scores CONTEXT_WEIGHT and a tie breaks by CATEGORIES order,
// where both sit ahead of cooling. A title alone can carry a category that
// has no signature building at all (there is no "boiler" prefab).

export interface CategoryContext {
  // The blueprint's title, in whatever language the author wrote it.
  // Keyword rules are English today; a translated-title pass is a follow-up.
  title?: string | null;
  // Terrain annotation ids ("GeyserGeneric_steam", "OilWell"): any one of
  // them is the tamer signal, whatever it is. Wild plants share the
  // annotation list but say nothing about taming, so callers pass the list
  // as stored and the analyzer drops the plant ids itself — one rule, every
  // caller (save dialog, derive batch).
  terrainFeatureIds?: readonly string[] | null;
}

export const CONTEXT_WEIGHT = 6;

interface TitleSignature {
  category: Category;
  pattern: RegExp;
  weight: number;
}

// Word-bounded, case-insensitive. "vent" is deliberately absent: the gas vent
// is a building, and "vent" titles name it as often as a geyser.
export const TITLE_SIGNATURES: readonly TitleSignature[] = [
  {
    category: 'tamer',
    pattern: /\b(?:tamers?|taming|tamed|volcano(?:es|s)?|geysers?|fissures?)\b/i,
    weight: CONTEXT_WEIGHT,
  },
  {
    category: 'boiler',
    pattern: /\b(?:boilers?|boiling)\b|\bsour\s*gas\b/i,
    weight: CONTEXT_WEIGHT,
  },
  // Water purification has signature buildings of its own; the title only
  // confirms what a sieve already says, so it carries a building's weight.
  {
    category: 'water',
    pattern: /\b(?:sieves?|desalinat\w*|purif\w*)\b/i,
    weight: 3,
  },
  // "Storage" names the function outright; "infinite liquid/gas" is the
  // community's name for the reservoir-and-door trick.
  {
    category: 'storage',
    pattern: /\b(?:storage|stockpiles?)\b|\binfinite\s+(?:liquid|gas|fluid)s?\b/i,
    weight: 4,
  },
  // A farm's buildings cannot say it is a farm. A plot is worth 1 however
  // many there are (prefabs count once), and counting plots instead files
  // ranches under food: a hatch ranch grows its own feed on dozens of them.
  // What tells a crop farm with a ranch at the door from a ranch with feed
  // plots is the crop's name in the title. "Farm" itself is absent for the
  // same reason: "Hatch Farm" and "Drecko Farm" are ranches. CONTEXT_WEIGHT,
  // because a cooled farm carries an aquatuner and a steam turbine (6 on
  // cooling, which precedes food in CATEGORIES), and the plot's own 1 breaks
  // the tie.
  {
    category: 'food',
    pattern:
      /\b(?:mealwood|meal\s*lice|bristle\s*(?:blossoms?|berr(?:y|ies))|(?:sleet\s*)?wheat|nosh(?:\s*(?:sprouts?|beans?))?|pincha|pepper(?:nut|plant)?s?|dusk\s*caps?|mushrooms?|waterweed|lettuce|grubfruit|bog\s*buckets?|plume\s*squash|sweatcorn|pikeapples?|crops?|greenhouses?|kitchens?)\b/i,
    weight: CONTEXT_WEIGHT,
  },
];

function contextVotes(context: CategoryContext | undefined): SignatureVote[] {
  if (context == null) return [];
  const votes: SignatureVote[] = [];
  const tamerIds = (context.terrainFeatureIds ?? []).filter(
    id => TerrainFeature.getFeature(id)?.isPlant !== true
  );
  if (tamerIds.length > 0) {
    votes.push({ category: 'tamer', weight: CONTEXT_WEIGHT });
  }
  const title = context.title ?? '';
  if (title.length > 0) {
    for (const signature of TITLE_SIGNATURES) {
      if (signature.pattern.test(title)) {
        votes.push({ category: signature.category, weight: signature.weight });
      }
    }
  }
  return votes;
}

// Returns the best-scoring function category for a blueprint's buildings, or
// null ("Untagged") when there isn't enough signal. Duplicate prefabs count
// once — a SPOM with 4 electrolyzers isn't 4x more oxygen-y than one with 1.
export function deriveCategory(
  prefabIds: string[],
  lookup: CategoryLookup,
  context?: CategoryContext
): Category | null {
  const uniqueIds = new Set(prefabIds);
  // A rocket interior is a place, not a function, and it is the one thing the
  // file says outright: the game captures the control station with every
  // habitat interior (and a rocket cannot launch without exactly one). Whatever
  // the cabin holds — beds, a research station, a scrubber — it is a rocket.
  if (uniqueIds.has(ROCKET_CONTROL_STATION_ID)) return 'rocketInterior';
  const signatureScores = new Map<Category, number>();
  const fallbackScores = new Map<Category, number>();
  const addScore = (target: Map<Category, number>, category: Category, weight: number) =>
    target.set(category, (target.get(category) ?? 0) + weight);

  // Context votes score like curated signatures: uncapped, and never
  // outweighed by incidental fallback infrastructure.
  for (const vote of contextVotes(context)) addScore(signatureScores, vote.category, vote.weight);

  for (const id of uniqueIds) {
    const signature = SIGNATURE_PREFABS[id];
    if (signature) {
      for (const vote of signature) addScore(signatureScores, vote.category, vote.weight);
      continue;
    }

    const gameCategory = lookup.gameCategoryByPrefabId.get(id);
    const mapped = gameCategory !== undefined ? FALLBACK_GAME_CATEGORY[gameCategory] : undefined;
    if (mapped !== undefined) addScore(fallbackScores, mapped, 1);
  }

  const scores = new Map<Category, number>();
  for (const category of CATEGORIES) {
    const signatureScore = signatureScores.get(category) ?? 0;
    const fallbackScore =
      signatureScore > 0 ? 0 : Math.min(fallbackScores.get(category) ?? 0, MAX_FALLBACK_SCORE);
    if (signatureScore + fallbackScore > 0) scores.set(category, signatureScore + fallbackScore);
  }

  let best: Category | null = null;
  let bestScore = 0;
  for (const category of CATEGORIES) {
    const score = scores.get(category) ?? 0;
    if (score > bestScore) {
      bestScore = score;
      best = category;
    }
  }

  return bestScore >= MIN_CATEGORY_SCORE ? best : null;
}

// --- Rocket stack validation --------------------------------------------
//
// A rocket in a blueprint is a stack of ordinary buildings; nothing in the file
// says so, and nothing stops the editor (or a hand-edited file) from holding a stack
// the game will not build. The Blueprints mod refuses the bad placements in game.
// These checks say so beforehand, as warnings and never as blockers: the blueprint
// still saves and exports exactly as it is.
//
// Pure, like the rest of this module: the geometry is resolved by the caller
// (rocketStackParts in rocket-stack.ts) into the plain records below.

export interface RocketStackPart {
  prefabId: string;
  // The origin cell.
  x: number;
  y: number;
  width: number;
  height: number;
  // True for a rocket module; false for anything else that offers a rocket
  // hardpoint (the Rocket Platform).
  isModule: boolean;
  // The cell this part has to sit on a hardpoint with. null for a non-module.
  attachCell: { x: number; y: number } | null;
  // The rocket hardpoint this part offers. null when nothing can be stacked on it.
  hardpointCell: { x: number; y: number } | null;
  // The game's SelectModuleCondition names for a module; [] otherwise.
  buildConditions: string[];
  // Engines only.
  engineMaxHeight?: number;
}

export interface RocketStackPartRef {
  prefabId: string;
  x: number;
  y: number;
}

export type RocketStackWarning =
  // Sits right beside a free hardpoint without being on it. `offset` is how far the
  // module would have to move to land on it.
  | {
      kind: 'misaligned';
      module: RocketStackPartRef;
      hardpointOwner: RocketStackPartRef;
      offset: { x: number; y: number };
    }
  // Stacked on a module nothing can be stacked on (a nosecone, the Solo Spacefarer
  // Nosecone): the game's TopOnly condition.
  | { kind: 'onTopOnly'; module: RocketStackPartRef; below: RocketStackPartRef }
  // An engine with a module beneath it: EngineOnBottom.
  | { kind: 'engineNotOnBottom'; module: RocketStackPartRef; below: RocketStackPartRef }
  // More than one of a part a rocket may have only one of: LimitOneEngine,
  // LimitOneCommandModule, LimitOneRoboPilotModule.
  | {
      kind: 'multipleEngines' | 'multipleCommandModules' | 'multipleRoboPilots';
      modules: RocketStackPartRef[];
    }
  // Taller than its engine can lift: RocketHeightLimit.
  | { kind: 'tooTall'; engine: RocketStackPartRef; height: number; maxHeight: number };

const CONDITION_ENGINE_ON_BOTTOM = 'EngineOnBottom';
const LIMIT_ONE_CONDITIONS: {
  condition: string;
  kind: 'multipleEngines' | 'multipleCommandModules' | 'multipleRoboPilots';
}[] = [
  { condition: 'LimitOneEngine', kind: 'multipleEngines' },
  { condition: 'LimitOneCommandModule', kind: 'multipleCommandModules' },
  { condition: 'LimitOneRoboPilotModule', kind: 'multipleRoboPilots' },
];

const cellKey = (cell: { x: number; y: number }) => cell.x + ',' + cell.y;
const refOf = (part: RocketStackPart): RocketStackPartRef => ({
  prefabId: part.prefabId,
  x: part.x,
  y: part.y,
});

export function analyzeRocketStacks(parts: RocketStackPart[]): RocketStackWarning[] {
  const warnings: RocketStackWarning[] = [];
  const modules = parts.filter(part => part.isModule && part.attachCell != null);
  if (modules.length === 0) return warnings;

  // Who offers each hardpoint, and what sits on it.
  const ownerByHardpoint = new Map<string, RocketStackPart>();
  for (const part of parts)
    if (part.hardpointCell != null) ownerByHardpoint.set(cellKey(part.hardpointCell), part);

  const parentOf = new Map<RocketStackPart, RocketStackPart>();
  const childrenOf = new Map<RocketStackPart, RocketStackPart[]>();
  for (const module of modules) {
    const parent = ownerByHardpoint.get(cellKey(module.attachCell!));
    if (parent == null || parent === module) continue;
    parentOf.set(module, parent);
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), module]);
  }

  // Where a hardpoint WOULD be on a part that has none: directly above its origin,
  // one part-height up, which is where every vanilla module's is.
  const topOnlyByCell = new Map<string, RocketStackPart>();
  for (const part of modules)
    if (part.hardpointCell == null)
      topOnlyByCell.set(cellKey({ x: part.x, y: part.y + part.height }), part);

  for (const module of modules) {
    const parent = parentOf.get(module);

    if (parent != null) {
      if (parent.isModule && module.buildConditions.includes(CONDITION_ENGINE_ON_BOTTOM))
        warnings.push({ kind: 'engineNotOnBottom', module: refOf(module), below: refOf(parent) });
      continue;
    }

    // No hardpoint under it. That alone is not a fault: a stack with no Rocket
    // Platform in the blueprint is pasted onto one that already exists. What IS a
    // fault is sitting on something that cannot carry it, or just missing a
    // hardpoint that is right there.
    const topOnly = topOnlyByCell.get(cellKey(module.attachCell!));
    if (topOnly != null && topOnly !== module) {
      warnings.push({ kind: 'onTopOnly', module: refOf(module), below: refOf(topOnly) });
      continue;
    }

    let nearest: { owner: RocketStackPart; offset: { x: number; y: number } } | null = null;
    for (const owner of parts) {
      if (owner === module || owner.hardpointCell == null) continue;
      if ((childrenOf.get(owner) ?? []).length > 0) continue; // taken
      const offset = {
        x: owner.hardpointCell.x - module.attachCell!.x,
        y: owner.hardpointCell.y - module.attachCell!.y,
      };
      // Beside it: at most a row off, and the two footprints share a column.
      if (Math.abs(offset.y) > 1) continue;
      if (Math.abs(offset.x) > Math.floor(module.width / 2) + Math.floor(owner.width / 2)) continue;
      const distance = Math.abs(offset.x) + Math.abs(offset.y);
      if (nearest == null || distance < Math.abs(nearest.offset.x) + Math.abs(nearest.offset.y))
        nearest = { owner, offset };
    }
    if (nearest != null)
      warnings.push({
        kind: 'misaligned',
        module: refOf(module),
        hardpointOwner: refOf(nearest.owner),
        offset: nearest.offset,
      });
  }

  // Each stack: a module with no module beneath it, and everything attached above.
  for (const base of modules) {
    const parent = parentOf.get(base);
    if (parent != null && parent.isModule) continue;

    const stack: RocketStackPart[] = [];
    const queue = [base];
    const seen = new Set<RocketStackPart>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      stack.push(current);
      queue.push(...(childrenOf.get(current) ?? []));
    }

    for (const { condition, kind } of LIMIT_ONE_CONDITIONS) {
      const limited = stack.filter(part => part.buildConditions.includes(condition));
      if (limited.length > 1) warnings.push({ kind, modules: limited.map(refOf) });
    }

    // Judged only when the stack has exactly one engine: with none there is no
    // limit to read, and with several the stack is already reported above.
    const engines = stack.filter(part => part.engineMaxHeight != null);
    if (engines.length === 1) {
      const height = stack.reduce((total, part) => total + part.height, 0);
      const maxHeight = engines[0].engineMaxHeight!;
      if (height > maxHeight)
        warnings.push({ kind: 'tooTall', engine: refOf(engines[0]), height, maxHeight });
    }
  }

  return warnings;
}
