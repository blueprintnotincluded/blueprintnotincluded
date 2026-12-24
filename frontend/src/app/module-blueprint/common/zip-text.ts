// Reads text entries out of a zip in one pass.
//
// The editor's database arrives as a zip (frontend/scripts/build-database-zip.js)
// and used to be read with JSZip, which inflates 16 KB at a time and hands the
// event loop back after every chunk: 1.2 MB of JSON took 500-700 ms of mostly
// idle main thread, the longest wait in the editor's start-up once the file was
// down. The browser's own inflater does the same work in a few milliseconds.
//
// Only what that zip uses is understood: stored and deflated entries, no
// encryption, no zip64. Anything else throws, and `readZipText` in the caller
// falls back to JSZip, as it does in a browser without `DecompressionStream`
// ("deflate-raw": Chrome 103, Firefox 113, Safari 16.4).

import JSZip from "jszip";

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

interface ZipEntry {
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function centralDirectory(view: DataView): Map<string, ZipEntry> {
  // The end record is the last thing in the file but for an optional comment
  // of up to 65,535 bytes: search back from the end for its signature.
  let end = -1;
  const lowest = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let i = view.byteLength - 22; i >= lowest; i--) {
    if (view.getUint32(i, true) === END_OF_CENTRAL_DIRECTORY) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("zip: no end of central directory");
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  if (count === 0xffff || offset === 0xffffffff)
    throw new Error("zip: zip64 is not supported");

  const names = new TextDecoder();
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== CENTRAL_ENTRY)
      throw new Error("zip: bad central directory entry");
    if (view.getUint16(offset + 8, true) & 1)
      throw new Error("zip: encrypted entry");
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const name = names.decode(
      new Uint8Array(view.buffer, view.byteOffset + offset + 46, nameLength),
    );
    entries.set(name, {
      method: view.getUint16(offset + 10, true),
      compressedSize: view.getUint32(offset + 20, true),
      localHeaderOffset: view.getUint32(offset + 42, true),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function entryBytes(view: DataView, entry: ZipEntry): Uint8Array {
  const at = entry.localHeaderOffset;
  if (view.getUint32(at, true) !== LOCAL_ENTRY)
    throw new Error("zip: bad local header");
  // The local header repeats the name and carries its own extra field, whose
  // length need not match the central directory's.
  const start =
    at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  if (start + entry.compressedSize > view.byteLength)
    throw new Error("zip: entry runs past the end of the file");
  return new Uint8Array(
    view.buffer,
    view.byteOffset + start,
    entry.compressedSize,
  );
}

async function inflateToText(bytes: Uint8Array): Promise<string> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const inflated = source.pipeThrough(
    new DecompressionStream("deflate-raw") as unknown as ReadableWritablePair<
      Uint8Array,
      Uint8Array
    >,
  );
  return new Response(inflated).text();
}

/**
 * The text of each named entry of `zip`, in the order asked for. Rejects when
 * an entry is missing, the zip uses something this reader does not handle, or
 * the browser cannot inflate.
 */
export async function readZipTextNatively(
  zip: ArrayBuffer,
  names: string[],
): Promise<string[]> {
  if (typeof DecompressionStream === "undefined")
    throw new Error("zip: no DecompressionStream");
  const view = new DataView(zip);
  const entries = centralDirectory(view);
  return Promise.all(
    names.map((name) => {
      const entry = entries.get(name);
      if (entry == null) throw new Error(`zip: no entry ${name}`);
      const bytes = entryBytes(view, entry);
      if (entry.method === STORED) return new TextDecoder().decode(bytes);
      if (entry.method === DEFLATED) return inflateToText(bytes);
      throw new Error(`zip: compression method ${entry.method}`);
    }),
  );
}

/**
 * The text of each named entry of `zip`: read natively when the browser can,
 * with JSZip (slow, and already in the bundle for the repack tools) when it
 * cannot or the native read fails for any reason.
 */
export async function readZipText(
  zip: ArrayBuffer,
  names: string[],
): Promise<string[]> {
  try {
    return await readZipTextNatively(zip, names);
  } catch {
    const zipped = await JSZip.loadAsync(zip);
    return Promise.all(
      names.map((name) => {
        const file = zipped.files[name];
        if (file == null) throw new Error(`zip: no entry ${name}`);
        return file.async("text");
      }),
    );
  }
}
