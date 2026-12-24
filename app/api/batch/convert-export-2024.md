# OniExtract2024 import — export contract & converter reference

Reference for `convert-export-2024.ts` (`npm run import:2024`). Covers what a game
export must provide, what the converter produces, and the contract the export side
must honour so re-exports don't silently break rendering.

Game version baseline: **U60-766861-SCRPAN** (all DLC), export dated 2026-12-12.

## Pipeline

```
npm run import:2024            # regenerate DB + assets from ./export
npm run import:2024:dry-run    # validate + report counts, write/copy nothing
# convert:2024 is a kept alias for import:2024
```

Steps:
1. Read `export/database/*.json`, map to the website's consolidated shape (field
   renames, `viewMode` hash → overlay, flat-icon model, build menu).
2. Write `database-2024.json` into **both** asset roots (backend `assets/database/` +
   `frontend/src/assets/database/`). The loose JSON is the only committed runtime DB
   artifact (readable diffs). The backend reads it directly at startup; the frontend
   zips it into the gitignored, content-hashed `database-2024-<hash>.zip` it fetches,
   via its `prebuild`/`prestart` (`frontend/scripts/build-database-zip.js`). The
   converter runs that script so the committed constant naming the zip
   (`frontend/src/app/generated/database-zip.ts`) moves with the JSON; it emits no
   `.zip` itself. Records are written with their default values left out (see
   "Defaults left out of the database" below).
3. Detect connectables (a `connection_sprites/<prefabId>/` dir exists) and take each
   one's render scale from the cell the export declares for it in
   `connection_sprite_cells.json` (canvas ÷ cell, see "Connection-sprite scale" below).
4. Mirror `ui_image/` and `connection_sprites/` into the frontend asset root
   (`frontend/src/assets/`) **content-aware**: a file is rewritten only when it actually
   changed, only removed files are pruned, so unchanged icons keep their mtime (no churn).
   That root is the only copy of the art — the editor fetches it over HTTP and the server
   preview worker resolves it from the built frontend (`resolveAssetBaseDir`), so the
   backend `assets/` carries no sprites. Every PNG written is first **losslessly
   recompressed** (`png-optimize.ts`: zlib 9, adaptive filtering, no palette), which takes
   about 16% off the export's encoding with identical pixels; the perceptual comparison
   below is what makes a re-import of unchanged art see the recompressed file as
   `preserved` rather than a change. The export is **not byte-deterministic**
   across game updates — Klei re-rasterizes untouched art, spraying sub-pixel anti-aliasing
   jitter along icon edges — so a byte-different PNG is additionally compared *perceptually*
   (`pngVisuallyEqual`: alpha-premultiply → 2-pass Gaussian blur → count pixels still
   differing by more than a threshold on a colour plane, or by more than a wider one on the
   alpha plane, which is what shows a black area turning opaque) and **preserved** when visually identical. The blur
   is what separates genuine redraws from re-rasterization jitter even on densely-textured
   sprites (doors, gas blobs), where a raw pixel count cannot. Sync logs report the preserved
   count as `preserved N re-encoded`. The skin and artwork renders (`facade_image/`) are
   converted rather than mirrored: "Skins and artworks" below. `ui_image_facade/` (the game's
   inventory icons for the same skins) is not synced. Last, the converter rewrites
   `lib/src/generated/asset-versions.ts`, the content hash of each art directory, which
   the editor puts in its art urls so a redrawn icon gets a new url and is never served
   from a cache stale (`frontend/scripts/build-asset-versions.js`; CLAUDE.md, "Art urls
   carry a content version").
5. Flatten `database/po_string.json` into `frontend/src/assets/strings/strings.json`
   (the committed source; the editor receives only the families it reads, inside the
   database zip: `frontend/scripts/editor-strings.js`) —
   the English game-string map the website resolves display names against (element,
   building, category names + overlay labels). Keys are prefixed with `STRINGS.` to match
   what the frontend's `GameStringService` queries; values keep their `<link=…>` markup,
   which the service strips at load. Frontend-only (strings aren't used server-side).
   **Without this step, freshly added elements render their raw `<link=…>` markup in the
   build menu** (the lookup misses and falls back to the raw DB name).
6. Validate; exit non-zero on an incomplete import (missing icon, a connection dir
   missing one of `0–15`, a connectable that's neither tile nor utility, `po_string.json`
   absent, etc.).

Re-running on the same export is a near no-op: the JSON and every sprite are written
only when their content actually changed. The export encoder is deterministic, so
unchanged pixels stay byte-identical and git shows only genuine changes.

## What the export ships / what we read

| Export provides | We use it for |
|---|---|
| `database/*.json` (13 files) | building/element data — we read `building.json`, `elements.json`, `uiSpriteInfo.json`, `po_string.json`, plus `geyser.json` + `entities.json` for the terrain catalogue (geysers, and the `Plant`-tagged entities as `kind: 'plant'`) |
| `ui_image_rects.json` (export **root**) | flat-icon placement rects by prefab id — the only delivery path for terrain features' rects (see below) |
| `ui_image/<prefabId>.png` | the single flat icon per building (1,361 files) |
| `connection_sprites/<prefabId>/<0..15>.png` | the 16 tiling states for connectables |
| `category_icons/<categoryIcon>.png` | the build-menu tab icons, one per `buildMenuCategories` entry (OniExtract2024 #27, 16 for U60), copied into `frontend/src/assets/images/ui/`, where `BuildMenuCategory` resolves them. That folder also holds the site's own art, so only the named files are written and nothing is pruned; a missing icon is an import problem. Before the 12-11 export they were not imported, and the Farming tab showed a copy of Food's icon |
| `connection_sprite_cells.json` (export **root**) | where the cell sits on each connectable's sprites — the source of `connectionScale` (see below) |
| `building_image_report.json` (export **root**) | nothing: diagnostic only, never imported. Per icon, the `anim`, `frame`, `render` (`spawned`/`artOnly`) and `candidates` (states weighed, with sizes) the exporter used; diff it between two exports to see why an icon changed |
| `database/items.json` | seed and egg names, and each seed's plant (`plantableSeed.plantId`), for the receptacle-item catalogue |
| `database/building_facades.json`, `database/artable_stages.json` | the skins catalogue: ids, names and `imageRect` of every building skin and artwork |
| `facade_image/<id>.png` | one render per skin and artwork, at the scale of `ui_image/`: converted to `skin_image/<id>.webp` + `skin_thumb/<id>.webp` |
| `facade_image_rects.json`, `facade_image_report.json` (export **root**) | nothing: each rect is already beside its skin as `imageRect`; the report is diagnostic |
| `ui_image_facade/` | nothing (not copied): inventory icons, not renders. Would be the picker thumbnail of a skin the export could not render |
| `database/shape_projector.json`, `shape_projector/` | nothing yet: written only with the Shape Projector mod loaded, and no export so far had it. The import log says which case it saw; see "Shape Projector" below |

Current output (490 buildings: 478 exported plus 12 carried by `RETAINED_MODS`,
U60-766861): 81 terrain features (31 geysers, 50 plants), 212 elements, 405 build-menu
items (the plan-order entries less the 20 deprecated/debug-only ones, plus the 32 rocket
modules), 16 categories, 524 uiSprites (490 building icons + 17 injected element/info
overlays + 17 utility-port indicators registered from the export's `ui_image/` PNGs, nine
of them the radbolt ones), 31 connectables, 313 of the 478 exported buildings with utility
ports, 411 receptacle items, 544 skins and artworks.

## Image model — two kinds, used differently

**1. `ui_image/` flat icons (one per building).** Shown in the build/select menu and as
the picture of a placed non-tiling building. The renderer maps each icon onto the
building's footprint box (1 cell = 100 px on screen). With no placement data it would
*stretch to fill* the footprint, which only looks right when the icon's opaque content
equals the footprint. Tight-cropped animation renders overhang the footprint, so they
need `uiImageRect` (below).

**2. `connection_sprites/<prefabId>/0..15.png` (16 states of a connectable).** Wires,
pipes, rails, tiles. The editor picks one of 16 by neighbour bitmask
(`left=1, right=2, up=4, down=8`; `15.png` = connected all four sides — identical to the
website's existing `tileConnections`/wire convention, no remap). The build/select menu
still uses the single canonical icon; only placed-item rendering uses the 16 states.

## Contract — don't break these (everything else, incl. resolution, can change freely)

The pipeline is **resolution-independent**: ship bigger/sharper images and nothing needs
to change. Icons downscale to the footprint; connection sprites are rendered at the
canvas-to-cell ratio the export declares (see below). What breaks rendering is changing **framing**, not pixel count.

1. **Icon naming:** `ui_image/<prefabId>.png`, filename == `building.json` `name` (the
   prefab tag, e.g. `FabricatedWood.png` — **not** the display name). The import fails if any
   building lacks its PNG (`buildings missing ui_image PNG`); 480/480 on U59-744825.
2. **`uiImageRect`** (per building, cells, footprint-relative): required for any icon whose
   art overhangs its footprint; see next section. Emitted for 462/480 buildings and all 31
   terrain features; the other 18 stretch to the footprint: 17 tiles, whose art fills the
   cell, and `CrewCapsule`, a deprecated 5×19 prefab the menu never offers whose 137×41
   legacy icon would distort if a legacy blueprint still placed it.
   **Every rect must match its own PNG's pixel aspect** — the import fails otherwise.
3. **Connection sprites:** all 16 of `0–15` present, bitmask `left=1/right=2/up=4/down=8`.
4. **Connectable signal:** the `connection_sprites/<prefabId>/` directory exists
   (`building.json` carries no `tileableLeftRight/tileableTopBottom`).
5. **Connection-sprite geometry** is declared, not inferred:
   - All 16 states share **one canvas size** and **one cell registration** (same centre,
     same pixels-per-cell). Scale them up together.
   - `connection_sprite_cells.json` at the export root carries one entry per
     `connection_sprites/<prefabId>/` dir, `{canvas:{w,h}, cell:{x,y,w,h}}` in pixels
     (top-left origin, `+y` down, real numbers): `canvas` is the PNGs' size, `cell` the
     building's one cell on it. Everything outside `cell` is overhang, in any state,
     `15.png` included (a wire's outline, the transit tube's corner fillets).
   - The cell is **centred on the canvas** and lies within it. The renderer anchors on the
     canvas centre, so the import fails on an entry whose cell centre is more than 0.005
     cells off, whose cell reaches past the canvas, whose canvas is not the size of all 16
     of its PNGs (or one of them is unreadable), or that is malformed.
6. **Building fields we read** keep their names/shapes: `name`, `nameString`,
   `isFoundation`, `isKAnimTile`, `isUtility`, `widthInCells`, `heightInCells`,
   `sceneLayer`, `objectLayer`, `viewMode`, `permittedRotations`, `dragBuild`,
   `buildLocationRule`, `materialCategory`, `materialMass`, `utilities`; plus top-level
   `bBuildingDefList`, `buildMenuCategories`, `buildingAndSubcategoryDataPairs` (both
   halves of each pair: `Key` the prefab, `Value` its subcategory). Adding fields is safe.
7. **`utilities[].type`** values stay the `ConnectionType` enum *member name* (string,
   e.g. `"GasInput"`, `"LogicReset"`) and `utilities[].offset` stays in the game's
   CellOffset convention; see "Utility connection ports" below.

We inject 17 element-tile / info overlay sprites of our own (`element_tile_back`,
`*_tile_front`, `info_back`, `info_front_0..11`) — **don't** provide these. The 8
utility-port indicators, by contrast, come from the export: ship them as
`ui_image/<name>.png` and list the names in `building.json`'s root `utilityIndicators`
(see "Utility connection ports" below).

## `uiImageRect` — flat-icon placement

Per building, the rendered PNG's rectangle **in cell units, relative to the footprint**.
Omit it to mean "image == footprint" (legacy stretch-to-footprint fallback).

```jsonc
// on each building.json bBuildingDefList[] entry
"uiImageRect": { "x": 0, "y": -1.24, "w": 5, "h": 4.24 }
```

- Footprint occupies `(0,0)` bottom-left to `(widthInCells, heightInCells)` top-right.
  `+x` right, `+y` **up**. Units = cells, **real numbers** (do not round).
- `x, y` = bottom-left corner of the **image**; `w, h` = image size in cells. The rect
  describes the whole PNG, mapped linearly, so its pixel aspect must equal `w:h`.
- Overhang = going outside the footprint: `y` negative ⇒ art hangs below (e.g. a steam
  turbine's exhaust); `x+w > widthInCells` ⇒ extends right; etc.

Compute (export side), with `ppc` = render pixels-per-cell, origin at footprint bottom-left:

```
w = imgPxW / ppc
h = imgPxH / ppc
x = (artLeft   - footprintLeft)   / cellSize
y = (artBottom - footprintBottom) / cellSize   // flip sign if computed in image space (+y down)
```

This is the same information the 2020/2023 atlas carried as `pivot` + `realSize`. The
converter passes it through and the renderer draws into the rect (unit-tested in
`__tests__/lib/draw-part-placement.test.ts`); buildings without it keep the old behaviour
so nothing regresses mid-rollout. The import log prints
`buildings with uiImageRect placement: N / 480`.

### Two delivery paths

Buildings carry their rect on their `building.json` `bBuildingDefList[]` entry. **Terrain
features cannot** — they are not `BuildingDef`s, so they have no entry there at all. Their
rects arrive instead via `ui_image_rects.json` at the export root: a flat
`prefabId → {x,y,w,h}` map, same units and semantics, covering buildings redundantly (it is
byte-identical to their `building.json` rects) and terrain features exclusively. The
converter reads it only for the terrain catalogue, so there is one source per consumer and
no chance of the two disagreeing about a building.

### The aspect invariant — checked every import

A rect is a claim about a specific image: the PNG maps *linearly* onto it, so `w:h` must
equal the PNG's pixel aspect. When they disagree the icon draws at the wrong size **and**
the wrong offset, silently, for every placement on the site.

That is not hypothetical. The exporter had two passes that both wrote `ui_image/<id>.png` —
a main-menu pass emitting the kanim's authored `ui` atlas sub-rect, and an in-game pass
rendering at ~200 px/cell and measuring the rect from that render. Rects persisted across
runs, images did not, so a main-menu pass after an in-game pass replaced renders with atlas
icons and left the rects describing images no longer on disk. At its worst that affected
302 of 342 buildings on the export side. The exporter now skips prefabs that already have a
measured rect, and runs the check itself at the end of each in-game pass.

The importer checks it too, over what it is about to emit rather than over
`ui_image_rects.json` — buildings source their rects from `building.json`, which is the file
that actually went stale:

```text
for every emitted rect:  |(w/h) - (pngW/pngH)| / (pngW/pngH)  <  0.02
```

Logged as `uiImageRect aspect mismatches: N / M`; a non-zero N fails the import. The 2%
tolerance absorbs the exporter's rounding to 3 decimals. `__tests__/asset-processing/
database-validation.test.ts` asserts the same invariant over the *committed* database, so a
bad import cannot be merged even if someone ignores the exit code.

### Pinned icons — the site's own PNG and rect, kept over the export's

`PINNED_ICONS` (top of the converter) lists prefabs whose flat icon the site keeps in place
of whatever the export ships. It is a manual override in the same family as
`BACK_COLOR_BY_PREFAB`: the export is wrong for the prefab in a way the importer cannot
derive its way out of, so the correction is recorded in the converter and re-applied on every
import instead of being hand-reverted afterwards.

**No icon is pinned today.** The only pin, `FairGasWallPump` (the Wall Pumps mod's kanim
has no frame bounds, so a swoosh effect stretched its render to 1.625×2.0 cells), was
deleted with the 2026-10-18 export, which measures the frames itself and ships the clean
224×220 px render at rect 1.12×1.1. Keep a pin only for a limit the export lists in its
own validator, and name the limit beside the pin. Two such limits are known and unpinned,
because the site has never had better art for them: `SpecialCargoBayCluster` renders only
its window strip, and the three Staterpillar buildings render a bare egg. Both need a pose
override on the export side.

How a pin works:

- The pinned PNG is committed at `assets/manual/ui_image/<prefabId>.png`. The `ui_image/`
  sync mirrors **that file** into the frontend asset root in place of the export's.
- The pinned `rect` replaces the export's `uiImageRect` on the building. Image and rect are
  pinned together because a rect is a claim about one specific image (the aspect invariant
  above) — pinning either alone draws the icon at the wrong size and offset. The uiSprite
  size and the aspect check both read the pinned PNG, so they describe what ships.
- `exportSize` records the export PNG the pin was judged against. When the export ships
  different art for the prefab, the import reports
  `pinned icons whose export art moved: 1 (...)` and exits non-zero: look at the new render,
  then either delete the pin (upstream fixed it) or record the new size (still wrong). A pin
  whose PNG is missing, or whose prefab has left the export, fails the import the same way.

The import log prints `pinned icons : N (...)`. `database-validation.test.ts` asserts that
both served PNGs are byte-identical to the pinned one and that the committed database carries
the pinned rect and sprite size — the guard against a pin being lost by a hand copy of
`ui_image/` rather than by an import.

### Retained mods — a lagging mod's buildings, kept from the previous import

A game update turns off every mod that has not caught up with it, and the exporter can only
list what the game loaded, so the export taken right after an update has no buildings from
those mods. Importing it as it stands would turn each of their buildings in a stored
blueprint into an unknown one. `RETAINED_MODS` (top of the converter) names such mods by
Workshop id. For each one absent from the export, `carryRetainedMods` copies from the
`database-2024.json` the import is replacing: the mod's `mods[]` entry, its building
records, their `uiSprites`, and their build-menu items (each filed after the last entry of
its own subcategory). The ui_image sync keeps those icons instead of pruning them, so their
thumbnails stay too. Nothing is re-derived: the records are a snapshot of the game version
the mod last loaded in.

It audits itself like a pin. The import reports `retained mods` and fails when a listed mod
is in the export again (drop the entry; the fresh records take over), when the previous
database has no such mod, when one of its prefabs now comes from somewhere else, when its
build-menu category is gone, or when a kept icon is missing from `frontend/src/assets/ui_image/`. Any of these stops the import
before it writes anything, because the files it would replace are the only copy the next
run can carry the mod from.

**Retained today** (since the U60 export of 2026-11-22): Airlock Door `2094698134`,
Smart Pumps `1887986467`, Wall Pumps `3113986230`.

A mod that is not coming back is not retained: its buildings would never leave the database.
When another mod has a drop-in for one of them, `REPLACED_PREFAB_IDS`
(`lib/src/blueprint/replaced-prefab-ids.ts`) maps the old prefab id to the new one, and a
stored blueprint loads, saves and exports with the new id; mod and modded derivation read it
the same way. Buildable Natural Tile `1840755803` (no update since 2021, broken on U60) left
that way on 2026-11-29: `NaturalTile` reads as Natural Construction's `NC_NaturalTile`
(`3749231019`), and its record and icon were removed.

Records carried this way go through the same packing as the rest: the previous database is
unpacked before `carryRetainedMods` reads it (it compares and names icons from full records,
`textureName` included), and the merged result is packed again on write.

### Terrain features

The 31 geysers, vents, volcanoes and the oil reservoir ship tight-cropped ~200 px/cell
renders (`GeyserGeneric_big_volcano.png` is 693×725 for a 3×3 footprint), so the stretch
fallback is a visible regression for them rather than a graceful default: the art lands
roughly half a cell low and ~15% small, with the plume overhang cropped away. Every
catalogue entry therefore carries `uiImageRect`, and a test fails if one does not.

The 50 wild plants (`kind: 'plant'`, every `Plant`-tagged entity in `entities.json` minus
the four `*Branch` sub-entities that grow on a parent) are rendered and measured by the
same path since the 2026-11-07 exporter: a spawned, fully grown plant at 200 px/cell, with
its rect in `ui_image_rects.json`. The exporter also writes `width`, `height` and
`footprintOffset` on each plant entity (the box of the game's `OccupyArea`), and the
converter prefers `width`/`height` to the collider rounding when present: they agree for
every plant except the Arbor Tree and Bonbon Tree (`ForestTree`, `SpaceTree`), which are
drawn whole — trunk plus every branch — and so measure 3x3 where the collider says 1x2.
`footprintOffset` is not read: an annotation stores its footprint's bottom-left cell, so
where the plant's own cell sits inside that box (the top, for the five `Hanging` plants)
never matters to the site. An export that predates plant rendering still imports — the
collider gives the footprint and the menu-icon PNG is fitted inside it by `plantIconRect`
(aspect kept, centred, standing on the bottom row) — but the result is the placeholder it
looks like: a plant with no measured rect is a sign of an old export, not a supported state.

## Connection-sprite scale (declared, not measured)

Connection PNGs frame one cell plus overhang into the neighbours, so a PNG's canvas is not
one cell, and the factor varies per building **and** per export framing. The converter reads
the cell from `connection_sprite_cells.json` and stores
`connectionScale {x,y} = {canvas.w ÷ cell.w, canvas.h ÷ cell.h}` in the DB; the renderer
draws each connection part centre-anchored at `100 × connectionScale`, so the cell maps to
one tile and neighbours join flush. The cell must be centred on the canvas (checked; see
contract clause 5), which is what makes the centre anchor right.

| Connectables | `connectionScale` |
|---|---|
| All 16 tiles | 1.5 |
| `Wire`, `WireRefined`, `WireRubber`, the two high-wattage wires, `LogicRibbon`, `SolidConduit` | 1.06 |
| `LogicWire` | 1.04 |
| The 6 gas and liquid conduits | 1.08 |
| `TravelTube` | 2.4 |

Before the 2026-10-18 export the converter *measured* the scale as canvas ÷ the alpha
bounding box of `15.png`, which holds only while the all-connected state is exactly one
cell. It is not: wires and pipes keep a 2–4 px outline (they measured 1.02–1.04, so drew
2–5% small), and the transit tube's corner fillets make its all-connected state 2.4 cells
wide, so it measured ~1.0 and drew at about 40% of its size. That measurement survives only
as a **fallback** for an export without the file, or a connectable the file has no entry
for; the import log names each one (`connection scale measured from 15.png: N (...)`).
Remove it once no export without the sidecar will be imported again.

## Buildings that join to their own kind (`iconParts`)

Not connectables: these have no `connection_sprites/` dir. The game builds them from a body
symbol plus `cap_*` symbols and its `AnimTileable` component hides a cap while the same
building occupies the cell on that side. The export renders one composite icon per building
with every cap showing, so a column of fire poles drew as a stack of complete poles, each
with its own ball, plank and rubber foot.

The 2020 export flagged fourteen of them (`tileableLeftRight` / `tileableTopBottom`, which
the 2024 export does not carry), with these caps:

| caps | buildings |
|---|---|
| top + bottom | `FirePole`, `Ladder`, `LadderFast` |
| top | `LadderBed` |
| left + right | `AlgaeHabitat`, `BeachChair`, `CrownMoulding`, `DiningTable`, `JetSuitLocker`, `PlanterBox`, `SuitLocker`, `SuitMarker` |
| all four | `PixelPack`, `ThermalBlock` |

Buildings added to the game since 2020 may belong on the list; nothing in the current
export says.

**`FirePole` is fixed from the art we have** (`app/api/batch/icon-parts.ts`, `ICON_PARTS`).
Its always-drawn symbol is a bare length of pole, and the composite shows a clean stretch
of it between the plank and the foot. The import cuts three PNGs out of the icon into
`frontend/src/assets/icon_parts/FirePole/` (`body`, `cap_top`, `cap_bottom`; committed,
like `ui_image/`) and writes an `iconParts` array on the building: per piece its `name`,
the `rect` it is drawn into (cells, the `uiImageRect` convention) and `hideWhenConnected`
(`up` / `down` / `left` / `right`). `tileableTopBottom` / `tileableLeftRight` are set from
those sides. `BlueprintItem` builds one draw part per piece in place of the single icon,
back to front, and the existing tileable pass (`updateTileables` →
`applyTileablesToDrawPart`) hides the tagged ones. The body is stretched over the cell and
5% into the one above so two bodies never show a seam. A lone pole looks the same as the
icon; the build menu still shows the icon.

The cuts are pixel rows of one specific render, so `ICON_PARTS` records the icon size they
were measured on and the import fails when the PNG is any other size. `npm run icons:parts`
regenerates the PNGs alone; a test fails when the table, the database and the committed
PNGs disagree.

**The other thirteen still draw every cap.** Cutting works only when the body symbol is
visible on its own somewhere in the composite and is uniform along the joining axis. A
ladder's top plank covers a third of its rails and rungs, a locker's side caps overlap its
front, and a tempshift plate's caps are its whole border, so the capless art is not in the
icon. They need the export to render it: either the cap symbols as separate PNGs with
their placement, or one render per neighbour state the way `connection_sprites/` does
(`<prefabId>/<mask>.png`, same `left=1/right=2/up=4/down=8` bits). `iconParts` can carry
the first form unchanged.

## Utility connection ports (plumbing / power / automation / shipping indicators)

Each building carries `utilities[]` — the input/output ports the editor draws as little
markers when you switch to the matching overlay (plumbing, ventilation, power, automation,
shipping). One entry per port:

```jsonc
// building.json bBuildingDefList[].utilities[]
{ "offset": { "x": -1, "y": 0 }, "type": "GasInput", "isSecondary": false }
```

- **`type`** — the `ConnectionType` enum **member name** as a string (added in U59;
  earlier exports used the int). The converter maps it to the int via
  `CONNECTION_TYPE_BY_NAME` (`PowerInput=0 … LogicRibbonOutput=14`, then the radbolt ports
  `HighEnergyParticleInput=15` and `HighEnergyParticleOutput=16`, OniExtract2024 #29). A
  radbolt output may also carry `direction`, the game's `EightDirection` name it fires in as
  built (`Left`, `UpRight`, …), which the converter passes through and
  `ConnectionHelper.getConnectionSprite` turns into
  `legend_high_energy_particles_<direction>`. Radbolt ports are drawn in the editor's
  Radbolts overlay (`Overlay.Radiation`, the game's Radiation overlay without its per-cell
  radiation) for every building that has them, whatever its viewMode: twice the size of
  other port icons, on a drawn black square (the exported glyphs have none), tinted with
  `RADBOLT_INPUT_TINT` / `RADBOLT_OUTPUT_TINT` (placeholders until the export carries the
  game's two colours). The arrow is picked, not rotated (`BlueprintItem.radboltOutputDirection`):
  a saved `Direction` setting wins, the Radbolt Joint Plate's exported direction turns with
  the building, any other uses the exported prefab default. `NONE` and
  `LogicControlInput` never appear; MUX/DEMUX selector ports come through as plain
  `LogicInput`. An unrecognised name is dropped and counted in the import report
  (`unknown connection types: N`), which also fails the import.
- **`offset`** — cell offset, **pre-rotation, y-up, footprint-relative**. This is the
  game's CellOffset convention and it matches the website's internal coordinates **exactly**
  (verified field-by-field against the pre-2024 DB — LiquidPump/GasFilter/LogicGateAND/etc.
  all identical), so the converter passes offsets through with **no transform**. The
  renderer (`BlueprintItem.drawPixiUtility`) draws each marker at this offset and rotates it
  with the building.
- **`isSecondary`** — true for a building's second port of one conduit type (filter bypass
  output, overflow-valve overflow outlet). The renderer tints these orange (`0xFBB03B`)
  instead of white/green. U59 sets it reliably; earlier exports did not.

**Synthesized power-bridge ports (workaround for an export gap).** The U59 export ships the
power/wire bridges with an **empty** `utilities[]`, even though every other conduit bridge
emits `Input(-1,0)`+`Output(1,0)` (gas/liquid/solid/logic all do, verified). With no ports the
editor draws no connection markers for them. The converter fills the gap for the three 3×1
standard wire bridges — `WireBridge`, `WireRefinedBridge`, `WireRubberBridge` — synthesizing
`PowerInput(-1,0)`+`PowerOutput(1,0)` (`SYNTHESIZED_BRIDGE_PORTS`), the exact offsets the 3×1
conduit bridges use. It fills **only an empty array**, so a fixed future export takes
precedence automatically; the import logs `synthesized power-bridge ports: N`. The two 1×1
HighWattage bridges (`WireBridgeHighWattage`, `WireRefinedBridgeHighWattage`) are **not**
covered — their port geometry isn't derivable from this export. The real fix is export-side
(see "Open items").

**Indicator sprites.** The markers themselves (`input`, `output`,
`electrical_disconnected`, `logicInput`, `logicOutput`, `logicResetUpdate`,
`logic_ribbon_all_in`, `logic_ribbon_all_out`) are resolved by id in
`ConnectionHelper.getConnectionSprite` (tint applied at draw time, no spriteModifier). Since
U59 the export ships each as its own flat PNG in `ui_image/<name>.png`, and since
OniExtract2024 #23 it declares the set: `building.json`'s root `utilityIndicators: string[]`
lists the file names (without `.png`) the run wrote. The converter reads that array rather
than carrying its own copy — the names are a contract between the exporter and the renderer,
which keys on them by id, so there is nothing for the importer to assert beyond their
presence. It registers one whole-image sprite per name (`uvMin 0,0`, `uvSize` = the PNG's
real size) and copies the PNGs into the SpriteInfo image root
(`frontend/src/assets/images/`) — `SpriteInfo` resolves `textureName` there, not under
`ui_image/`. `drawPixiUtility` forces a fixed 0.5×0.5-cell draw size, so the icons render
the same regardless of PNG resolution. The import fails when the array is absent or empty
(`utilityIndicators declared: false` — an export older than #23), when an entry is not a
bare file name (`utility indicator names invalid: N` — a path separator, an empty or
non-string value; such entries are skipped before any file is read or written) and when a
named PNG is missing (`utility indicator PNGs missing: N`). The website side of the contract is checked
by `__tests__/asset-processing/database-validation.test.ts`, which asserts the committed
database registers every id the renderer asks for. This replaces the old approach of slicing
the legacy packed-atlas pages (`hat_role_building1`, `1bed_1toilet_locked`,
`action_follow_cam`, `all_artifacts_locked`, `Animal_friends_locked`); nothing references
those pages anymore.

## Rocket modules and attachment

A rocket in a `.blueprint` is ordinary `buildings[]` entries with no rocket-specific key; the
Blueprints mod recomputes the stacking from the game's `BuildingDef`s at placement time. The
export (OniExtract2024 #9) ships the same facts, and the converter carries them onto the
building record, all omit-when-absent:

| Export field | Database field | Notes |
|---|---|---|
| `attachableTo` | `attachableTo` | Hardpoint tag the building must sit on. `"Rocket"` on the 32 modules and `CrewCapsule`; also `OilWell`, `MonumentMiddle`/`MonumentTop`, `LadderBed`, `ReefGenerator`, `UnderwaterVentDrill` — carried, not modelled. |
| `attachablePosition` | `attachablePosition` | Emitted with `attachableTo`. (0,0) on every vanilla module. |
| `attachPoints[{offset, tag}]` | `attachPoints` | Hardpoints offered. Modules: one `Rocket` point at `(0, heightInCells)`; the three `TopOnly` modules have none. `LaunchPad`: `(0,2)`, derived exporter-side from `LaunchPad.baseModulePosition` (the pad has no real `BuildingAttachPoint`). |
| `isRocketModule`, `rocketModulePerformance`, `moduleBuildConditions`, `rocketEngineCluster.maxHeight` | `rocketModule {burden, enginePower, fuelKilogramPerDistance, buildConditions[], engineMaxHeight?}` | Present exactly on the 32 modules. `engineMaxHeight` on the 8 engines. |

Offsets are from the building's **origin cell** (bottom row, column `floor((width-1)/2)`) —
which is exactly `BlueprintItem.position`, so they pass through with no transform. Gate rocket
logic on `rocketModule`, never on `attachableTo` (seven non-module buildings have one) and
never on `showInBuildMenu: false` (76 buildings, only 32 of them modules).

**`permittedRotations` override.** The export gives every module `permittedRotations: 0`
(Unrotatable), which is the game's own value: a module is picked on the rocket-platform screen
and never rotated by hand. The mod places modules from a blueprint and lets them mirror — its
`RocketModuleVisual.GetAllowedRotations()` returns `FlipH`, and a module in a file carries
orientation `0` or `FlipH` (5). So the converter writes `PermittedRotations.FlipH` (3) for
every `isRocketModule` building (`ROCKET_MODULE_PERMITTED_ROTATIONS`), a manual override in
the family of `BACK_COLOR_BY_PREFAB` and `PINNED_ICONS`: right for the game, wrong for what a
blueprint can hold. The editor's rotate action then cycles Neutral → FlipH on a module, as the
mod does.

**Build menu.** `TUNING.BUILDINGS.PLANORDER` (`buildingAndSubcategoryDataPairs`) never lists a
module — the game offers them on the rocket-platform screen — so the plan-order menu alone
leaves modules importable but unplaceable. The converter appends the export's root
`rocketModuleMenu[]` to `buildMenuItems` under the `rocketry` category (id `104161307`), after
that tab's plan-order entries and in the module screen's own order (engines, crew modules,
nosecones, then tanks and cargo). They are deliberately not filtered on
`showInBuildMenu: false`: every module has it, because that flag describes the plan menu this
list supplements. The deprecated/debug-only filter still applies.

Every `buildMenuItems` entry carries the game's **subcategory** (`ladders`, `tiles`,
`pumps`, …), the `Value` half of its plan-order pair. The editor's build menu groups a
category under subcategory headers in the order each first appears in that category's
entries, which is the game's own order, and titles them from
`STRINGS.UI.NEWBUILDCATEGORIES.<SUBCATEGORY>.BUILDMENUTITLE`. An id is only unique within
its category (`pipes` is under plumbing and ventilation), so consumers key groups by both.
Modules have no game subcategory; they get the site's own `rocketmodules`. A pair with an
empty `Value` is filed as `uncategorized`, as the game does, and counted in the report
without failing the import.

The import checks that the two halves of the export agree and fails otherwise:
`rocketModuleMenu` (root, the game's module-screen order) lists exactly the `isRocketModule`
buildings, and a module offers a `Rocket` hardpoint exactly when it is not `TopOnly`.

## Settings ranges

Which user settings a completed building accepts, and their bounds (OniExtract2024 #9). All
omit-when-absent in the export; the converter gathers them under one `settings` key on the
building record, omitted when the building has none (194 of 480 carry it):

| `settings.*` | Buildings | Notes |
|---|---|---|
| `prioritizable: true` | 168 | The completed building keeps a player-set priority. A blueprint can carry `Prioritizable` for any building regardless: there it is the build priority. |
| `userNameable: true` | 11 | |
| `door {doorType, hasComplexUserControls, allowAutoControl}` | 11 | |
| `valve {conduitType, maxFlow}` | `GasValve` (1 kg/s), `LiquidValve` (10 kg/s) | Not on the shutoffs. |
| `limitValve {conduitType, maxLimitKg, displayUnitsInsteadOfMass}` | 3 | 500 each; the solid one counts units. |
| `userControlledCapacity {minCapacity, maxCapacity, wholeValues, units, source}` | 32 | `units` is `kg` (26), `Critters` (5) or `Radbolts` (1). |

These are static facts about the prefab, not the values a blueprint stores (those live in
`buildings[].buildingData`). The settings catalogue reads them to bound and label a stored
value — see "Range-carrying settings" in `lib/src/blueprint/CLAUDE.md`. The import fails on a
capacity `units` value outside `KNOWN_CAPACITY_UNITS`, because the catalogue turns each unit
into a suffix and an unknown one would render as a bare number.

## `viewMode` mapping

`building.json` `viewMode` is the game-native overlay **name** (e.g. `"Power"`,
`"GasConduit"`, `"Logic"`) or `null` when the building has no special overlay. (U59 changed
this from the old Klei `HashedString` hex; the converter no longer parses hex.) The names are
mapped to the `Overlay` enum in `VIEW_MODE_TO_OVERLAY` at the top of the converter (Power,
LiquidConduit→Liquid, GasConduit→Gas, Logic→Automation, SolidConveyor→Conveyor, Oxygen,
Temperature, Decor, Light, Rooms→Room, Radiation/Disease/Crop→Unknown); `null`/`""`→Base. An
unrecognised name is counted in the import report (`unknown viewMode names: N`) and fails the
import.

## Conduit outline colour (`backColor`)

`BBuildingDef2024` carries no overlay-tint field — OniExtract2024 does not export it — so
every building's `backColor` was hardcoded to `0xffffff` from the start of the 2024 pipeline.
The only live consumer is `BlueprintItemWire.drawPixi`: the conduit-content blob it draws for
gas/liquid pipes (`sceneLayer` 3/5) fills its outline in the building's `backColor`, so every
pipe drew a white outline regardless of plain/insulated/radiant — a regression from the
legacy site, where plain pipes were grey, insulated tan, radiant yellow.

`BACK_COLOR_BY_PREFAB` (next to `CONNECTION_TYPE_BY_NAME`) restores this by prefab id,
recovered from the legacy converter's last output
(`git show aaa378b0^:assets/database/database.json`, the day before that file was deleted).
It covers every conduit/wire/logic-ribbon family, not just the two that draw a blob today,
for parity with the legacy table. Prefabs the legacy export genuinely shipped white —
sensors, overflow/preferential-flow segments, ribbon reader/writer, the two `*HighWattage`
bridge variants — are intentionally left at the `0xffffff` default; this is what the legacy
data itself recorded, not an oversight.

Prefabs added after the legacy table was captured (`HighPressureGasConduit(Bridge)`,
`HighPressureLiquidConduit(Bridge)`, `WireRubber(Bridge)`) have no legacy record; they were
assigned their non-high-pressure/non-rubber sibling's colour by family analogy and are
**unverified in-game** — flagged in a comment at the table's definition.

`__tests__/asset-processing/database-validation.test.ts` asserts every building on a
conduit-drawing `sceneLayer` (3 or 5) has a non-white `backColor`, and that the
plain/insulated/radiant triplet for gas and liquid each get three distinct colours.

## Schema-vs-actual caveats

`EXPORT_SCHEMA.md` (in the export) is idealized in places; the converter handles the real
data:
- `viewMode` shown as a name (`"Default"`); real export is a hex hash.
- Image filenames documented by display name; reality is prefab key.
- `uiSpriteName` shown populated; actually `null` for all 449 buildings.
- `kPrefabID.tags` / `requiredDlcIds` can be a space-separated **string** OR an array.
- Element `state` is inconsistent: the enum *name* (`"Solid"`) for most solids, its raw
  numeric value as a string (`"5"`, `"6"`, `"20"`) for everything else — and the numeric
  form carries flag bits above the phase. `parseElementState()` accepts either and masks
  to the low 2 bits, giving the `ElementState` enum (Vacuum/Gas/Liquid/Solid).

## Element mass and temperature defaults

`elements.json` carries the load-time constants the game seeds its own mass/temperature
pickers with, so the website no longer applies one hardcoded default to every element:

| field                | unit   | notes                                          |
| -------------------- | ------ | ---------------------------------------------- |
| `maxMass`            | kg     | sim cell capacity                              |
| `defaultMass`        | kg     | what the game pre-fills                        |
| `defaultTemperature` | Kelvin | same scale as `lowTemp` / `highTemp`           |
| `lowTemp`/`highTemp` | Kelvin | phase-change bounds, used as the picker's range |

These are independent values, not derivable from each other: Crude Oil defaults to 350 K
inside a 233–673 K range, and Chlorine defaults to 600 kg against a 1000 kg capacity.

Gases are the reason this can't be a static table. `gas.yaml` ships without `maxMass`,
`defaultMass` or `highTemp`; `ElementLoader.CopyEntryToElement` applies `maxMass = 1.8`,
`defaultMass = 1.0` and `highTemp = defaultTemperature + 100` at load time. The converter
asserts both halves of that contract and fails the import on either:

- every gas has `maxMass == 1.8` and `defaultMass == 1.0` — a violation means the exporter
  read the YAML instead of the runtime `Element`, and every gas mass picker is wrong;
- `defaultMass <= maxMass` for every element, which the game enforces itself in
  `ElementLoader.CheckElements()`.

Current export: 32 gas, 52 liquid, 125 solid, 3 vacuum.

## Unused export files (future capabilities, not wired up)

6 of the original 13 JSONs are intentionally unread today; the schema unblocks them if/when we add
the capability: `food`, `recipe`, `multiEntities` (space POIs),
`tags`, `attribute`, `db` (duplicant DB, ~20 MB, case-sensitive parse). `geyser` and
`entities` are read, but only for the terrain-feature catalogue (geysers and `Plant`-tagged
entities) — the rest of `entities` (critters) is still unused. `items` is read for its seeds and
eggs only (the suits are unused). `ui_image_facade/` is also unused. `po_string`
is read (English game strings → `strings.json`); the site is English-only, so the legacy
per-locale `.po` files have been retired — non-English i18n would need translated sources.

## Defaults left out of the database

Every visitor to the editor downloads `database-2024.json` (inside the hashed zip), and every
import renames that zip, so the file stores as little as it can. Four sections write a field
only where it differs from a default, and leave out three names when they follow from the
record's id:

| section | defaults (`lib/src/b-export/…`) | derived when absent |
|---|---|---|
| `buildings` | `BUILDING_DEFAULTS` (`b-building.ts`): every flag `false`, `backColor` `0xffffff`, 1×1, `sceneLayer` Building, `objectLayer` 1, unrotatable, base overlay, `buildLocationRule` Anywhere, `connectionScale` 1×1, empty `dlcIds`/`roomTags`/`utilities`/`uiScreens`/`materialCategory`/`materialMass`, the empty `"all sprites"` group; a utility connection leaves out `isSecondary: false` | `textureName` and `uiImage` = `prefabId`; `kanimPrefix` = `textureName + "_"` |
| `uiSprites` | `SPRITE_INFO_DEFAULTS` (`b-sprite-info.ts`): `isIcon` true, `isInputOutput` false, `uvMin` 0,0, `pivot` 0.5,0.5 | `textureName` = `name`; `realSize` = `uvSize` |
| `elements` | `ELEMENT_DEFAULTS` (`b-element.ts`): `buildMenuSort` 0, `lowTemp` 0 | `icon` = `id` |
| `terrainFeatures` | `TERRAIN_FEATURE_DEFAULTS` (`b-terrain-feature.ts`): 1×1, empty `dlcIds` | — |

The defaults are fixed in code, chosen as what an ordinary record means, never measured on an
import: a shift in one export's majority must not change what the site does. The converter
writes `packDatabase(database)` (`lib/src/b-export/b-database.ts`); the loaders
(`OniItem.load`, `SpriteInfo.load`, `BuildableElement.load`, `TerrainFeature.load`) unpack each
record, so nothing past them sees a missing field. Unpacking is idempotent, so a database
written in full still loads. Anything else that reads the file's records itself (batch
scripts, tests, the editor's repack tools) calls `unpackDatabase(JSON.parse(...))` first.
`items` and `skins` are stored compactly by their own pack/unpack pairs; the other sections
are written as they are.

Two building fields earlier imports wrote and nothing read, `DefaultAnimState` and
`drawSolid`, are no longer written, and packing drops them from a record carried from an
older database. `__tests__/lib/database-defaults.test.ts` checks that the committed file
holds no default-valued field and round-trips exactly.

## Rendering model — how the site uses the converted data

Rendering uses the 2024 flat-icon model, not the retired multi-sprite atlas.

- **Types**: `lib/src/b-export/b-export-2024.ts` — raw 2024 export shapes (13 files).
- **Import**: `convert-export-2024.ts` (`npm run import:2024`) → consolidated
  `database-2024.json` written to both asset roots (committed; the `.zip` is a gitignored
  build derivative); content-aware syncs `ui_image/` (1,361 flat PNGs) and
  `connection_sprites/` into the frontend asset root, losslessly recompressed.
- **Render**: each building is one flat icon — `OniItem.flatIconId`, `DrawPart.flatIconId`,
  no UV slice. `uiImageRect` (when present) places overhanging art relative to the
  footprint; otherwise the icon is stretched to the footprint.
- **Connectables** (31 prefabs): render `connection_sprites/{prefabId}/{bitmask}.png` per
  4-bit neighbour mask (left=1, right=2, up=4, down=8). `OniItem.connectionSprites` is
  derived from dir presence; `BlueprintItem` builds 16 tagged flat-icon draw-parts;
  per-building `connectionScale` is the canvas ÷ cell ratio from the export's
  `connection_sprite_cells.json`, fixed at import time. The build/select
  menu keeps the single canonical icon (`iconUrl`).
- **Icon parts** (`FirePole`): a building the game draws without its end caps when copies
  of it touch. See "Buildings that join to their own kind" below.
- **Utility ports** (316/480 buildings): `BBuildingDef2024.utilities[]` carries each
  input/output port as `{offset, type, isSecondary}`. The U59 export emits `type` as the
  `ConnectionType` enum _name_ (string); the converter maps it to the int via
  `CONNECTION_TYPE_BY_NAME`. Offsets are pre-rotation/y-up/footprint-relative and already
  match the website's internal convention (no transform). `BlueprintItem.drawPixiUtility`
  draws the markers per overlay; the 17 indicator sprites (`input`/`output`/`logicInput`…)
  are registered from the export's own `ui_image/<name>.png` flats (copied into
  `frontend/src/assets/images/` at import) — they no longer slice the legacy atlas pages.
- **Loaders**: backend reads `database-2024.json` directly (and unpacks it, see "Defaults
  left out of the database"); frontend fetches
  `database-2024-<hash>.zip` (regenerated from the committed JSON by its `prebuild`/
  `prestart`, served immutable, named by the committed `generated/database-zip.ts`).
- **Menu thumbnails**: `icon-thumbnails.ts` renders `frontend/src/assets/ui_thumb/<name>.webp`
  (≤128 px a side) for every frontend `ui_image/*.png`, after the sync, content-aware and
  pruned like the sprites. `OniItem.thumbUrl`, `BuildableElement.thumbUrl` and
  `TerrainFeature.thumbUrl` (`StringHelpers.iconThumbUrl`) point at them, and every `<img>`
  of an icon binds those; `iconUrl` stays the full art for the canvas and the preview worker.
- **Editor renditions**: `canvas-art.ts` renders `frontend/src/assets/ui_canvas/<name>.webp`
  for every frontend `ui_image/*.png`, after the sync, content-aware and pruned like the
  thumbnails. The export's art is 200 px per cell and the editor never draws a cell above
  128 px (`CameraService.zoomLevels`; image export has the same cap; the canvas ignores
  `devicePixelRatio`), so each file is scaled until its densest use is 128 px per cell and
  stored as lossless WebP. The scale is read from the database (a building's `uiImageRect`
  or footprint, a terrain feature's `uiImageRect`); a file nothing sizes keeps its pixels.
  The editor's canvas swaps the url in `DrawPixi` (`canvasArtUrl` in `lib/src/asset-url.ts`);
  `flatIconUrl`, the preview worker and the Open Graph image stay on `ui_image/`. If the
  canvas ever draws denser (a higher top zoom, or `resolution: devicePixelRatio`), raise
  `CANVAS_MAX_PX_PER_CELL` and run `npm run icons:canvas`: the top zoom would be soft
  otherwise. A large blueprint's art went from 14.8 MB to 8.2 MB. The same step writes
  `connection_canvas/<id>/<mask>.webp` for every connection sprite, unscaled (they are
  already at or under 128 px per cell): the same pixels as lossless WebP, 6.8 MB to 4.7 MB
  over the set, and what the editor's canvas loads in place of `connection_sprites/`.
- **Canvas textures**: the editor enables PIXI mipmaps (`MIPMAP_MODES.ON`, WebGL2) since the
  icons are drawn at 16–128 px per cell from 128 px-per-cell art, and skips the render
  pass for items whose cell rectangle (plus a 4-cell margin for overhanging art) is outside
  `CameraService.viewportSize` (`BlueprintItem.drawPixi` → `container.renderable`). A camera
  with no viewport — the preview worker, export cameras — culls nothing.
- **DLC data**: each building record now includes `dlcIds: string[]` (e.g. `['EXPANSION1_ID']`
  for Spaced Out buildings). The converter (`import:2024`) populates this from the raw export's
  `kPrefabID.requiredDlcIds`. Used by `BlueprintAnalyzer` to derive metadata.

## Blueprints Expanded data (settings, receptacles, skins)

Three additions of OniExtract2024 #30 and #35, first imported from the 2026-12-12 export.
The field-level contract is the exporter's `docs/EXPORT_SCHEMA.md` ("Blueprint settings",
"Receptacles", "building_facades.json", "artable_stages.json", "facade_image_rects.json");
what the site does with each value is in `lib/src/blueprint/CLAUDE.md` ("Settings the export
describes", "Receptacles", "Skins and artworks"). What the converter does:

- **Settings facts** — `settingsRecord` adds to each building's `settings` trimmed copies of
  `thresholdSwitch`, `filterable`, `spaceHeater`, `activationRange`, `turboMode`,
  `suitLocker` and `receptacle`, each only where the building's `blueprintDataKeys` carry
  its Key (`SETTING_FACT_KEYS`). The Key lists themselves are read and not stored, and
  neither is `treeFilterable` (nothing on the site reads it yet): every visitor downloads
  the database. `handTableKeyProblems` fails the import when a hand-kept settings table
  names a Key a building does not carry. Only the fields the site reads are kept;
  `BuildingSettingsInfo` in `lib/src/b-export/b-building.ts` is the list. The export's label
  **string keys are resolved to English here** (`settingLabel`: po_string lookup, markup and
  the side screens' trailing colon stripped), because the settings panel shows catalogue
  labels as they are. A key that is not in `po_string.json` (another mod's) leaves the label
  out and the site keeps its own.
- **Receptacle items** — `buildGameItems` makes `items`: one entry per prefab id named in
  any building's `receptacle.acceptedEntities` (retained mods' included), named from
  `items.json` (seeds, eggs) or `uiSpriteInfo.json` (everything else), with a seed's
  `plantId` when that plant is in the terrain catalogue. No art is synced for them: the
  icon is the prefab's own `ui_image/<id>.png`, already carried. 411 items from the
  2026-12-12 export (47 seeds, 54 eggs; the rest is what a pedestal or a shelf shows).
  `SEEDS_OF_UNCATALOGUED_PLANTS` names the seeds expected to have no plant: today the
  Wheezewort's, see "Open items to the export side". Stored grouped by kind
  (`packGameItems`). Afterwards `storeReceptaclesCompactly` rewrites a receptacle whose
  refused list is shorter than its accepted one as `acceptsAllItemsExcept` (the Shelf and
  both pedestals).
- **Skins and artworks** — `buildSkins` makes `skins` from the two files, grouped by
  building and stored as building → id → entry (`packBuildingSkins`). A skin keeps its `imageRect` only when `facade_image/<id>.png` is on disk, and
  the rect is checked against the PNG's aspect exactly as `uiImageRect` is.
  `skin-images.ts` then converts each render to **lossy WebP at the same pixel size**
  (`SKIN_IMAGE_QUALITY`, alpha lossless) into `frontend/src/assets/skin_image/`, and makes a
  128 px thumbnail of each into `skin_thumb/` (the same renderer as `ui_thumb/`, reading the
  WebP). The export's set is 544 PNGs and 63 MB for looks most blueprints never use, which
  is why these are not committed as PNG like `ui_image/`; nothing fetches one until a
  building on screen wears that skin or its picker is opened. Content-aware like the sprite
  sync: a render that encodes differently but decodes to visually identical pixels
  (`pixelsVisuallyEqual`, the same comparison as `pngVisuallyEqual`) keeps the committed
  file, and a file whose skin left the catalogue is pruned. Server-side, node-canvas cannot
  decode WebP, so the preview worker reads these through `app/api/canvas-readable.ts`.
  The 2026-12-12 export: 544 (436 skins, 108 artworks), every one rendered; 65 MB of PNG
  became 15 MB of WebP and 3 MB of thumbnails, at a median 42 dB against the source
  (worst 32 dB, on the 1x1 drywall patterns) with alpha untouched.

The import **fails** (non-zero exit, like a missing icon) on: an export with no
`blueprintDataKeys` at all (it predates #30, and importing it would take every fact above
back out of the database), a threshold `storedUnit` the site has no display for, an accepted
entity with no name, a seed whose plant is not in the terrain catalogue (unless
`SEEDS_OF_UNCATALOGUED_PLANTS` names it; an entry there whose plant *is* catalogued fails
too, so the list cannot go stale), `items.json`,
`building_facades.json` or `artable_stages.json` missing, a skin for a building the database
does not have, a repeated or non-file-name skin id, a named render that is not on disk, a
render described by halves (`image` without `imageRect`, or the reverse) or by a rect that
is not four finite numbers with a positive size, and a skin `imageRect` that does not fit
its render. It **reports without failing**: accepted
entities with no icon (the picker shows the name alone) and skins the export did not render
(they keep the building's own icon).

### Shape Projector

`shape_projector.json` and `shape_projector/cell_fixtures.json` are written only by an
export taken with the Shape Projector mod loaded (its Key is
`ShapeProjector_ShapeProjectorLogic` on `SP_PlanShapeProjector`). None has been yet, so
nothing reads them; the import log prints `shape_projector.json : not in this export` or
`present, NOT imported yet`, and the `TODO` beside that line in the converter is the
starting point: import the shape catalogue and icons, then port the mod's shape calculation
and test the port against `cell_fixtures.json`.

## Open items to the export side

- **Where a planted plant sits.** A blueprint says what a farm tile grows
  (`SingleEntityReceptacle.requestedEntityTag`), and the import now maps the seed to its
  plant and that plant has an icon and a footprint. What is missing to draw it is the
  plant's position relative to the receptacle: `SingleEntityReceptacle.occupyingObjectRelativePosition`
  (and whether it turns with a rotated tile). The export has `plantablePlot.occupyingObjectVisualOffset`
  only, which is a visual nudge, not the cell offset. Until it is exported the site names
  the crop in the settings panel and does not draw it.
- **The Wheezewort is not a plant to the export.** `ColdBreather` carries no `Plant` tag
  (the game builds it by hand, not through `ExtendEntityToBasicPlant`), so `entities.json`
  gives it no `width`/`height` and `ui_image_rects.json` no rect, and the terrain catalogue,
  which takes the `Plant`-tagged entities, leaves it out: it cannot be annotated, and
  `ColdBreatherSeed` is the one seed with no plant (`SEEDS_OF_UNCATALOGUED_PLANTS`).
  Wanted: the plant treatment for every `plantableSeed.plantId` target, tagged or not.

Resolved by the 2026-10-11 export (U59-744825): the wire bridges now ship real
`PowerInput(-1,0)`+`PowerOutput(1,0)` ports (all five, the two `*HighWattage` ones
included), so `SYNTHESIZED_BRIDGE_PORTS` no longer fires and stays only as a guard;
`uiImageRect` is emitted for every building whose art deviates from its footprint;
`ui_image_facade/` is no longer shipped.

Resolved by the second 2026-10-11 export (OniExtract2024 #23): the exporter now prunes
its output per run — `ui_image/` and `ui_image_rects.json` to the prefabs loaded at export
time, `connection_sprites/` cleared before each write — so a prefab dropped between runs (a
mod disabled, say) no longer leaves an orphan PNG and rect behind for the sprite sync to
mirror. The eight High Pressure Applications leftovers the morning import deleted by hand are
what the export now omits on its own, so the importer needs no stale-icon handling of its
own. The `RocketEnvelopeWindowTile` connection sprites, stuck at their June date because the
exporter destroyed a texture that tile shared with `GlassTile`, are rewritten every run
again. And the indicator set is declared (`utilityIndicators`, above) rather than assumed.

Resolved by the 2026-10-18 export (OniExtract2024 #24): connection-sprite geometry is
declared (`connection_sprite_cells.json`), so the converter no longer infers the scale from
`15.png` and the transit tube draws at full size; icons are posed in the most active state
whose art stays near the footprint, so effects (steam, sparks, light cones) no longer set an
icon's size; art-only renders of even-width buildings are no longer half a cell left; meter
placeholders are hidden on art-only renders; the render canvas is sized from the art, so no
icon is cut off; and the Wall Pumps mod's kanims are measured from their frames, which
retired the `FairGasWallPump` pin.

Still open:

- **Pose overrides:** `SpecialCargoBayCluster` renders only its window strip and the three
  Staterpillar buildings a bare egg (listed by the export's own validator).

- **Overlay tint (`backColor`):** emit the building's overlay/outline tint so
  `BACK_COLOR_BY_PREFAB` (see above) can be retired in favour of real per-import data instead
  of a hand-recovered table.
- **`conduitColor: 0`:** `Graphite` and `CrudeOil` ship `conduitColor: 0` (and also `color: 0`,
  alongside `Naphtha`/`Aerogel`/`COMPOSITION`) straight through from `elements.json` — not a
  converter mapping slip, since `conduitColor: e.conduitColor` is a direct pass-through. Both
  elements render a solid-black inner blob in a pipe today. Left as-is pending an export-side
  fix or a product decision on a fallback tint.
- **Higher-res `ui_image`:** one test asserts each flat-icon PNG is < 5 MB — flag ahead of
  time if any icon will exceed that.
- **Other unread JSONs:** trim if not coming, or confirm they're for future work.
