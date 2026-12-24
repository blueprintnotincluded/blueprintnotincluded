import JSZip from "jszip";

import { readZipText, readZipTextNatively } from "./zip-text";

// Zips are built the way frontend/scripts/build-database-zip.js builds the
// database zip, so the reader is tested against what it will be given.
async function zipOf(
  files: Record<string, string>,
  compression: "DEFLATE" | "STORE" = "DEFLATE",
  comment?: string,
): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [name, text] of Object.entries(files))
    zip.file(name, text, { date: new Date(0) });
  return zip.generateAsync({
    type: "arraybuffer",
    compression,
    compressionOptions: { level: 9 },
    comment,
  });
}

describe("readZipTextNatively", () => {
  const database = JSON.stringify({
    buildings: Array.from({ length: 4000 }, (_, i) => ({
      prefabId: `Building${i}`,
      name: `Bâtiment n° ${i} — 建物`,
    })),
  });
  const strings = JSON.stringify({ "STRINGS.ELEMENTS.WATER.NAME": "Water" });

  it("reads deflated entries, in the order asked for", async () => {
    const zip = await zipOf({
      "database.json": database,
      "strings.json": strings,
    });
    // Larger than one inflate chunk, so a partial read would show
    expect(database.length).toBeGreaterThan(150_000);
    expect(
      await readZipTextNatively(zip, ["strings.json", "database.json"]),
    ).toEqual([strings, database]);
  });

  it("reads stored entries", async () => {
    const zip = await zipOf({ "a.json": database, "b.json": strings }, "STORE");
    expect(await readZipTextNatively(zip, ["a.json", "b.json"])).toEqual([
      database,
      strings,
    ]);
  });

  it("finds the directory behind a zip comment", async () => {
    const zip = await zipOf({ "a.json": strings }, "DEFLATE", "x".repeat(300));
    expect(await readZipTextNatively(zip, ["a.json"])).toEqual([strings]);
  });

  it("rejects when an entry is missing", async () => {
    const zip = await zipOf({ "a.json": strings });
    await expect(readZipTextNatively(zip, ["b.json"])).rejects.toThrow(
      "no entry b.json",
    );
  });

  it("rejects what is not a zip", async () => {
    await expect(
      readZipTextNatively(new TextEncoder().encode("not a zip").buffer, ["a"]),
    ).rejects.toThrow("zip:");
    await expect(
      readZipTextNatively(new ArrayBuffer(4096), ["a"]),
    ).rejects.toThrow("no end of central directory");
  });
});

describe("readZipText", () => {
  const strings = JSON.stringify({ KEY: "value" });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads natively when the browser can inflate", async () => {
    const load = vi.spyOn(JSZip, "loadAsync");
    const zip = await zipOf({ "a.json": strings });
    expect(await readZipText(zip, ["a.json"])).toEqual([strings]);
    expect(load).not.toHaveBeenCalled();
    load.mockRestore();
  });

  // Safari before 16.4, Firefox before 113: the editor must still open
  it("falls back to JSZip in a browser without DecompressionStream", async () => {
    const zip = await zipOf({ "a.json": strings, "b.json": "second" });
    vi.stubGlobal("DecompressionStream", undefined);
    expect(await readZipText(zip, ["b.json", "a.json"])).toEqual([
      "second",
      strings,
    ]);
  });

  it("rejects when the entry is in neither reader's zip", async () => {
    const zip = await zipOf({ "a.json": strings });
    await expect(readZipText(zip, ["b.json"])).rejects.toThrow(
      "no entry b.json",
    );
  });
});
