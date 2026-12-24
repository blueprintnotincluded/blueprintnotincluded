import { PIXI_SCRIPT_PATH } from "../../generated/pixi-script";

// PIXI draws the editor's canvas and nothing else. It used to be a script in
// index.html, so Discover and a blueprint's page downloaded and ran 117 KB
// (gzip) of it without drawing. It is now fetched when an editor route is
// entered (pixiReadyGuard), or as soon as the page starts when the address is
// an editor route (main.ts). The script assigns the global `PIXI` the drawing
// code reads, as it did from index.html.

let loading: Promise<void> | null = null;

/** Resolves once the global `PIXI` exists. Safe to call any number of times. */
export function loadPixi(doc: Document = document): Promise<void> {
  if ((doc.defaultView as any)?.PIXI != null) return Promise.resolve();
  if (loading == null)
    loading = new Promise<void>((resolve, reject) => {
      const script = doc.createElement("script");
      script.src = PIXI_SCRIPT_PATH;
      script.onload = () => resolve();
      script.onerror = () => {
        // Leave nothing behind, so the next attempt fetches it again.
        loading = null;
        script.remove();
        reject(new Error("The editor's drawing library could not be loaded"));
      };
      doc.head.appendChild(script);
    });
  return loading;
}

// The first path segment of every route that shows the editor
// (app-routing.module.ts). "/" is not one: it redirects to Discover.
const EDITOR_ROUTE = /^\/(editor|b|openfromurl|about)(\/|$)/;

export function isEditorPath(pathname: string): boolean {
  return EDITOR_ROUTE.test(pathname);
}

/** For tests: forget a load in progress. */
export function resetPixiLoaderForTest() {
  loading = null;
}
