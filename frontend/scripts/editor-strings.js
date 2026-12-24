// The game strings the editor reads, out of the 20,700 the game has.
//
// frontend/src/assets/strings/strings.json is every English string in the
// export (2.6 MB, 525 KB on the wire). The editor used to download all of it on
// every load, uncached, and held the blueprint request until it arrived. It
// reads nine families of keys, about 2,200 strings; build-database-zip.js puts
// just those in the content-hashed database zip, beside the database they name.
//
// A key the editor asks for that is in no family here comes back undefined, so
// the list must follow the code: __tests__/asset-processing/editor-strings.test.ts
// reads every "STRINGS." literal in the frontend and fails on one no family
// covers, and on a family that matches nothing in strings.json.
const EDITOR_STRING_FAMILIES = [
  // Display names (component-blueprint-parent, fetchDatabase)
  /^STRINGS\.ELEMENTS\.[^.]+\.NAME$/,
  /^STRINGS\.BUILDINGS\.PREFABS\.[^.]+\.(NAME|EFFECT|DESC)$/,
  /^STRINGS\.UI\.BUILDCATEGORIES\.[^.]+\.(NAME|TOOLTIP)$/,
  // Build menu (build-menu.service)
  /^STRINGS\.UI\.NEWBUILDCATEGORIES\.[^.]+\.BUILDMENUTITLE$/,
  /^STRINGS\.MISC\.TAGS\.[^.]+$/,
  // Hover card, dig panel, overlay legends
  /^STRINGS\.ELEMENTS\.STATE\.[^.]+$/,
  /^STRINGS\.MISC\.PLACERS\.DIGPLACER\.NAME$/,
  /^STRINGS\.UI\.OVERLAYS\.TEMPERATURE\.[^.]+$/,
  /^STRINGS\.UI\.OVERLAYS\.OXYGEN\.LEGEND\d+$/,
];

function isEditorString(key) {
  return EDITOR_STRING_FAMILIES.some((family) => family.test(key));
}

/** The entries of the full string map the editor reads, in the map's order. */
function selectEditorStrings(allStrings) {
  const selected = {};
  for (const [key, value] of Object.entries(allStrings))
    if (isEditorString(key)) selected[key] = value;
  return selected;
}

module.exports = {
  EDITOR_STRING_FAMILIES,
  isEditorString,
  selectEditorStrings,
};
