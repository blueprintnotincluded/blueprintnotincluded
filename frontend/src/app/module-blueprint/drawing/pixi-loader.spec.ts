import { PIXI_SCRIPT_PATH } from "../../generated/pixi-script";
import { routes } from "../../app-routing.module";
import { ComponentBlueprintParentComponent } from "../components/component-blueprint-parent/component-blueprint-parent.component";
import { pixiReadyGuard } from "../guards/pixi-ready.guard";
import { isEditorPath, loadPixi, resetPixiLoaderForTest } from "./pixi-loader";

describe("loadPixi", () => {
  const scripts = () =>
    Array.from(document.head.querySelectorAll("script")).filter((s) =>
      s.getAttribute("src")?.startsWith("pixi-legacy."),
    );

  beforeEach(() => {
    resetPixiLoaderForTest();
    delete (window as any).PIXI;
    scripts().forEach((s) => s.remove());
  });
  afterEach(() => {
    delete (window as any).PIXI;
    scripts().forEach((s) => s.remove());
  });

  it("adds the script once, however often it is asked for", async () => {
    const first = loadPixi();
    const second = loadPixi();
    expect(second).toBe(first);
    expect(scripts().length).toBe(1);
    expect(scripts()[0].getAttribute("src")).toBe(PIXI_SCRIPT_PATH);

    let done = false;
    first.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);

    scripts()[0].onload!(new Event("load"));
    await first;
    expect(scripts().length).toBe(1);
  });

  it("adds nothing when PIXI is already there", async () => {
    (window as any).PIXI = {};
    await loadPixi();
    expect(scripts().length).toBe(0);
  });

  it("can be tried again after a failed load", async () => {
    const failed = loadPixi();
    (scripts()[0].onerror as any)(new Event("error"));
    await expect(failed).rejects.toThrow();
    expect(scripts().length).toBe(0);

    const retry = loadPixi();
    expect(retry).not.toBe(failed);
    expect(scripts().length).toBe(1);
    scripts()[0].onload!(new Event("load"));
    await retry;
  });

  it("names a script the server can serve immutable", () => {
    expect(PIXI_SCRIPT_PATH).toMatch(/^pixi-legacy\.[0-9a-f]{16}\.js$/);
  });
});

describe("editor routes and PIXI", () => {
  it("every route that shows the editor waits for PIXI, and no other does", () => {
    for (const route of routes) {
      const guards = route.canActivate ?? [];
      const redirectsAway = route.path === "";
      const isEditor =
        route.component === ComponentBlueprintParentComponent && !redirectsAway;
      expect(guards.includes(pixiReadyGuard), `route "${route.path}"`).toBe(
        isEditor,
      );
    }
  });

  it("main.ts starts the download early for exactly those addresses", () => {
    const sample = (path: string) =>
      "/" + path.replace(/:(\w+)/g, "x").replace(/^\//, "");
    for (const route of routes) {
      if (route.path == null || route.redirectTo != null) continue;
      const guarded = (route.canActivate ?? []).includes(pixiReadyGuard);
      expect(isEditorPath(sample(route.path)), `route "${route.path}"`).toBe(
        guarded,
      );
    }
    expect(isEditorPath("/")).toBe(false);
    expect(isEditorPath("/blueprint/abc")).toBe(false);
    expect(isEditorPath("/b/abc")).toBe(true);
    expect(isEditorPath("/aboutus")).toBe(false);
  });
});
