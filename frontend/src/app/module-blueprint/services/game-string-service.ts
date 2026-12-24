import { Injectable } from "@angular/core";

// English game strings, generated from the export's po_string.json by
// `npm run import:2024` (app/api/batch/convert-export-2024.ts). The map is keyed by the
// Klei string id under a "STRINGS." prefix (e.g. "STRINGS.ELEMENTS.MOLTENZINC.NAME") and
// values still carry Klei rich-text markup, which is stripped on load. The site is
// English-only; the legacy per-locale .po files have been retired.
//
// The service holds the strings the editor reads, not the game's whole map: the
// families listed in frontend/scripts/editor-strings.js, which the build puts in
// the database zip as "strings.json". The editor hands them over with `load` once
// it has the zip (ComponentBlueprintParentComponent.fetchDatabase). A key from a
// new family must be added to that list, or it resolves to nothing here; a
// backend test reads the frontend's "STRINGS." literals to catch one that is not.

// Klei's strings are TextMeshPro rich text. Display keeps the words and drops
// the tags: every opening or closing tag below, with or without a `=value`,
// wherever it sits — so a wrapper that spans lines, nests, or closes with a
// different tag (`<alpha=#AA>…</color>` is common) needs no case of its own.
// An allowlist of the tag names, not "anything in angle brackets": the codex
// strings carry `<name@gravitas.nova>` addresses and the odd `<DESC>`
// placeholder, which are text. Applied once per value at load time. Global, so
// only ever used with String.replace, which ignores and resets lastIndex.
const TMP_TAGS = [
  "b",
  "i",
  "u",
  "s",
  "sub",
  "sup",
  "mark",
  "smallcaps",
  "lowercase",
  "uppercase",
  "allcaps",
  "color",
  "alpha",
  "size",
  "font",
  "style",
  "sprite",
  "link",
  "indent",
  "line-indent",
  "line-height",
  "margin",
  "pos",
  "voffset",
  "width",
  "align",
  "cspace",
  "mspace",
  "nobr",
  "noparse",
  "page",
];
const MARKUP_PATTERN = new RegExp(
  `</?(?:${TMP_TAGS.join("|")})(?:=[^>]*)?>`,
  "gi",
);

function stripMarkup(value: string): string {
  if (!value) return value;
  return value.replace(MARKUP_PATTERN, "");
}

@Injectable({ providedIn: "root" })
export class GameStringService {
  private resolveStringData!: (dict: Record<string, string>) => void;
  private stringData = new Promise<Record<string, string>>((resolve) => {
    this.resolveStringData = resolve;
  });
  // Empty until the database zip has been read: the temperature legend reads
  // it from a template that can render before then.
  public dict: Record<string, string> = {};

  /**
   * Take the string map out of the database zip. `getStr` and `getStrOr` wait
   * for the first call; a later one (the editor opened again in the same tab)
   * replaces `dict` with the same strings.
   */
  load(data: Record<string, string>) {
    const dict: Record<string, string> = {};
    for (const [key, value] of Object.entries(data))
      dict[key] = stripMarkup(value);
    this.dict = dict;
    this.resolveStringData(dict);
  }

  async getStr(msgctxt: string) {
    return (await this.stringData)[msgctxt];
  }

  // The display name for an id, falling back to the catalogue's own name when the game
  // has no string for it. Modded content is the reason this exists: strings.json is
  // flattened from Klei's po_string.json, which no mod writes into, so every modded
  // prefab misses its STRINGS.*.NAME key.
  //
  // The fallback goes through stripMarkup because catalogue names keep their Klei
  // rich-text wrappers — the converter leaves buildings and elements wrapped precisely
  // because this service was meant to resolve and strip them. A fallback that skipped
  // it would render `<link="X">Name</link>` on screen instead.
  async getStrOr(msgctxt: string, fallback: string): Promise<string> {
    const value = (await this.stringData)[msgctxt];
    if (value) return value;
    console.warn("Missing game string, using the catalogue name", msgctxt);
    return stripMarkup(fallback);
  }
}
