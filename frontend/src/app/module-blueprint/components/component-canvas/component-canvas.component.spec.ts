import { ComponentFixture, TestBed } from "@angular/core/testing";
import {
  provideHttpClient,
  withInterceptorsFromDi,
} from "@angular/common/http";
import { RouterTestingModule } from "@angular/router/testing";

import { BuildTool } from "src/app/module-blueprint/common/tools/build-tool";
import { ElementReport } from "src/app/module-blueprint/common/tools/element-report";
import {
  ClipboardError,
  ComponentCanvasComponent,
} from "./component-canvas.component";
import { AuthenticationService } from "src/app/module-blueprint/services/authentification-service";
import { SelectTool } from "src/app/module-blueprint/common/tools/select-tool";
import { ScissorsTool } from "src/app/module-blueprint/common/tools/scissors-tool";
import { DrawPixi } from "src/app/module-blueprint/drawing/draw-pixi";
import {
  BlueprintItem,
  BniPlanShape,
  CameraService,
  Overlay,
  Vector2,
} from "../../../../../../lib/index";
import { DrawNotesOverlay } from "src/app/module-blueprint/drawing/draw-notes-overlay";
import { DrawTerrainOverlay } from "src/app/module-blueprint/drawing/draw-terrain-overlay";
import { DrawPlanningOverlay } from "src/app/module-blueprint/drawing/draw-planning-overlay";
import { DrawDigOverlay } from "src/app/module-blueprint/drawing/draw-dig-overlay";
import { DigSelectionService } from "src/app/module-blueprint/services/dig-selection.service";
import { KeyboardShortcutService } from "src/app/module-blueprint/services/keyboard-shortcut.service";
import { HoverCardService } from "src/app/module-blueprint/services/hover-card.service";
import { ToolService } from "src/app/module-blueprint/services/tool-service";
import { ToolType } from "src/app/module-blueprint/common/tools/tool";

// The real DrawPixi constructs a PIXI.Application (WebGL) in Init(), which jsdom
// cannot provide. Inject a mock so the renderer never boots in the unit test.
// DrawRoomOverlay/DrawNotesOverlay/DrawRocketInterior (created in ngOnInit)
// need container/graphics/text/sprite/texture factories and the stage and
// blueprint container to attach to — plain stubs keep them inert.
function mockDrawPixi(): Partial<DrawPixi> {
  return {
    getNewContainer: () => ({ addChild: () => {}, visible: true }) as any,
    getNewGraphics: () => ({ clear: () => {} }) as any,
    getNewText: () => ({ anchor: { set: () => {} }, visible: true }) as any,
    getNewBaseTexture: () => ({}) as any,
    getSpriteFrom: () => ({ anchor: { set: () => {} }, visible: true }) as any,
    Init: () => {},
    InitAnimation: () => {},
    blueprintContainer: { addChild: () => {} } as any,
    pixiApp: {
      stage: { addChild: () => {}, addChildAt: () => {} },
      renderer: { width: 0, height: 0 },
    } as any,
  };
}

describe("ComponentCanvasComponent", () => {
  let component: ComponentCanvasComponent;
  let fixture: ComponentFixture<ComponentCanvasComponent>;
  let hoverCard: {
    show: ReturnType<typeof vi.fn>;
    hide: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    hoverCard = { show: vi.fn(), hide: vi.fn() };
    TestBed.configureTestingModule({
      declarations: [ComponentCanvasComponent],
      imports: [RouterTestingModule.withRoutes([])],
      providers: [
        AuthenticationService,
        BuildTool,
        ElementReport,
        SelectTool,
        ScissorsTool,
        { provide: HoverCardService, useValue: hoverCard },
        provideHttpClient(withInterceptorsFromDi()),
      ],
    });
    TestBed.overrideComponent(ComponentCanvasComponent, {
      set: { providers: [{ provide: DrawPixi, useFactory: mockDrawPixi }] },
    });

    fixture = TestBed.createComponent(ComponentCanvasComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  describe("hover card", () => {
    const pointer = (x: number, y: number, pointerType = "mouse") => ({
      clientX: x,
      clientY: y,
      pointerType,
    });

    beforeEach(() => {
      const camera = component["cameraService"];
      camera.currentZoom = 20;
      camera.cameraOffset.x = 0;
      camera.cameraOffset.y = 5;
    });

    it("describes the cell under the pointer, anchored to that cell", () => {
      component.mouseMove(pointer(45, 10));

      expect(hoverCard.show).toHaveBeenLastCalledWith(
        { x: 2, y: 5 },
        { left: 40, top: 0, width: 20, height: 20 },
        false,
      );
    });

    it("hides when the pointer leaves the canvas", () => {
      component.mouseMove(pointer(45, 10));
      component.mouseOut({});
      expect(hoverCard.hide).toHaveBeenCalled();
    });

    it("stays off for a touch", () => {
      component.mouseMove(pointer(45, 10, "touch"));
      expect(hoverCard.show).not.toHaveBeenCalled();
    });

    it("hides while panning and comes back, re-rendered, when it ends", () => {
      component.mouseMove(pointer(45, 10));
      hoverCard.show.mockClear();

      component.mouseDrag({
        ...pointer(45, 10),
        dragX: 0,
        dragY: 0,
        dragButton: [false, false, true],
      });
      expect(hoverCard.hide).toHaveBeenCalled();
      expect(hoverCard.show).not.toHaveBeenCalled();

      component.mouseStopDrag({});
      expect(hoverCard.show).toHaveBeenLastCalledWith(
        { x: 2, y: 5 },
        expect.anything(),
        true,
      );
    });

    it("is off while a tool with its own ghost is active", () => {
      component.mouseMove(pointer(45, 10));
      hoverCard.show.mockClear();
      const toolService = TestBed.inject(ToolService);
      vi.spyOn(toolService, "currentToolType", "get").mockReturnValue(
        ToolType.build,
      );

      component.toolChanged(ToolType.build);
      component.mouseMove(pointer(65, 10));

      expect(hoverCard.hide).toHaveBeenCalled();
      expect(hoverCard.show).not.toHaveBeenCalled();
    });

    it("follows a zoom under a still pointer", () => {
      component.mouseMove(pointer(45, 10));
      component["followCameraWithHoverCard"]();
      component["cameraService"].currentZoom = 40;
      component["followCameraWithHoverCard"]();

      expect(hoverCard.show).toHaveBeenLastCalledWith(
        { x: 1, y: 5 },
        { left: 40, top: 0, width: 40, height: 40 },
        true,
      );
    });
  });

  describe("dig selection with the Select tool", () => {
    const WIRED = { x: 3, y: 3 };
    const EMPTY = { x: 4, y: 3 };
    let digSelection: DigSelectionService;
    let wire: any;

    // Each click a second apart: two quick clicks on one building are the
    // Select tool's double-click, which selects every building like it.
    let now = Date.parse("2026-10-17T12:00:00Z");
    const click = (tile: { x: number; y: number }) => {
      now += 1000;
      vi.setSystemTime(now);
      vi.spyOn(component, "getCurrentTile").mockReturnValue(
        new Vector2(tile.x, tile.y),
      );
      component.mouseClick({ button: 0 });
    };
    const selectTool = () => TestBed.inject(ToolService).selectTool;
    const key = (name: string) =>
      TestBed.inject(KeyboardShortcutService).handleKeyEvent(
        new KeyboardEvent("keydown", { code: name }),
      );

    afterEach(() => {
      vi.useRealTimers();
    });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      digSelection = TestBed.inject(DigSelectionService);
      wire = {
        oniItem: {
          id: "Wire",
          isElement: false,
          buildableElementsArray: [],
          overlay: Overlay.Base,
        },
        buildableElements: [],
        position: new Vector2(WIRED.x, WIRED.y),
        depth: 10,
        temperature: 293,
      };
      const blueprint = component.blueprint;
      blueprint.digCommands = [
        { x: WIRED.x, y: WIRED.y },
        { x: EMPTY.x, y: EMPTY.y },
      ];
      vi.spyOn(blueprint, "getBlueprintItemsAt").mockImplementation(
        (position: Vector2) =>
          position.x === WIRED.x && position.y === WIRED.y ? [wire] : [],
      );
    });

    it("selects the dug area on a click where nothing is built", () => {
      click(EMPTY);
      expect(digSelection.selected).toHaveLength(2);
      expect(selectTool().hasSelection).toBe(false);
    });

    it("comes to the dig after the buildings on the cell, then back round", () => {
      click(WIRED);
      expect(selectTool().selectedItem).toBe(wire);
      expect(digSelection.selected).toBe(null);

      click(WIRED);
      expect(selectTool().hasSelection).toBe(false);
      expect(digSelection.selected).toHaveLength(2);

      click(WIRED);
      expect(selectTool().selectedItem).toBe(wire);
      expect(digSelection.selected).toBe(null);
    });

    it("drops the dig selection on a click off it", () => {
      click(EMPTY);
      click({ x: 9, y: 9 });
      expect(digSelection.selected).toBe(null);
    });

    it("leaves digs alone under any other tool", () => {
      vi.spyOn(
        TestBed.inject(ToolService),
        "currentToolType",
        "get",
      ).mockReturnValue(ToolType.planning);
      click(EMPTY);
      expect(digSelection.selected).toBe(null);
    });

    it("erases the area on Delete and lets go on Escape", () => {
      click(EMPTY);
      key("Escape");
      expect(digSelection.selected).toBe(null);
      expect(component.blueprint.digCommands).toHaveLength(2);

      click(EMPTY);
      key("Delete");
      expect(component.blueprint.digCommands).toEqual([]);
    });
  });

  // #271. Leaving the editor route destroys the canvas and re-entering builds
  // a new one with a fresh camera. The build tool reaches the camera through
  // the CameraService.cameraService static, so it must be the live canvas's:
  // when it was the previous canvas's, picking Wire switched the dead camera
  // to Power, and new wires drew dimmed against the live one still on Base.
  describe("when the editor is re-entered", () => {
    let reentered: ComponentCanvasComponent;

    beforeEach(() => {
      fixture.destroy();
      const second = TestBed.createComponent(ComponentCanvasComponent);
      reentered = second.componentInstance;
      second.detectChanges();
    });

    it("makes its own camera the one the static hands out", () => {
      // Compared by identity: a failing toBe would try to diff two camera
      // graphs that reach the whole TestBed through their observers.
      expect(CameraService.cameraService === reentered["cameraService"]).toBe(
        true,
      );
    });

    it("draws with the overlay the build tool switches to", () => {
      const wire: any = {
        oniItem: { overlay: Overlay.Power },
        setInvisible: vi.fn(),
        cleanUp: vi.fn(),
        prepareBoundingBox: vi.fn(),
        updateTileables: vi.fn(),
      };

      TestBed.inject(BuildTool).changeItem(wire);

      expect(reentered["cameraService"].overlay).toBe(Overlay.Power);
    });
  });

  // Each overlay of the image export must look like that overlay in the
  // editor. The items once kept the treatment of the first image for the whole
  // zip: only the port markers changed from one image to the next.
  describe("image export", () => {
    let rendered: {
      overlay: Overlay;
      children: any[];
      itemStyledFor: Overlay | null;
      contents: number;
      zIndexes: number[];
      gridZIndexes: number[];
    }[];
    let liveContents: any;
    let portIcon: any;
    let blobs: ((blob: Blob) => void)[];
    let destroyed: boolean[];

    class FakeNode {
      children: any[] = [];
      zIndex = 0;
      circles = 0;
      fill: number | null = null;
      addChild(child: any) {
        this.children.push(child);
      }
      beginFill(color: number) {
        this.fill = color;
      }
      endFill() {}
      drawRect() {}
      drawRoundedRect() {}
      drawPolygon() {}
      lineStyle() {}
      moveTo() {}
      lines = 0;
      lineTo() {
        this.lines++;
      }
      drawCircle() {
        this.circles++;
      }
      clear() {
        this.circles = 0;
      }
    }

    const exportOverlays = (
      selectedOverlays: Overlay[],
      planningToolShapes: BniPlanShape[] = [],
      gridLines = false,
      action: "saveImages" | "saveImage" | "copyImage" = "saveImages",
      blueprintBackground = false,
    ) => {
      let styledFor: Overlay | null = null;
      let drawnOn: Overlay = Overlay.None;
      const item: any = {
        updateTileables: vi.fn(),
        cameraChanged: (camera: CameraService) => {
          styledFor = camera.overlay;
        },
        drawPixi: (camera: CameraService, pixiUtil: any) => {
          drawnOn = camera.overlay;
          // As BlueprintItemWire does for a pipe with an element in it.
          if (camera.overlay == Overlay.Liquid && portIcon != null)
            camera.container.addChild(portIcon);
          if (camera.overlay == Overlay.Liquid)
            pixiUtil.getUtilityGraphicsFront().drawCircle(0, 0, 1);
        },
      };
      vi.spyOn(component.blueprint, "clone").mockReturnValue({
        blueprintItems: [item],
        digCommands: [],
        terrainFeatures: [],
        worldNotes: [],
        planningToolShapes,
        getBoundingBox: () => [new Vector2(0, 1), new Vector2(1, 0)],
      } as any);

      const drawPixi = component["drawPixi"] as any;
      liveContents = new FakeNode();
      drawPixi.getNewGraphics = () => new FakeNode();
      drawPixi.getNewContainer = () => new FakeNode();
      drawPixi.getUtilityGraphicsFront = () => liveContents;
      drawPixi.pixiApp.renderer = {
        render: (container: FakeNode) =>
          rendered.push({
            overlay: drawnOn,
            children: [...container.children],
            itemStyledFor: styledFor,
            contents: container.children.reduce(
              (sum, child) => sum + (child.circles ?? 0),
              0,
            ),
            zIndexes: container.children.map((c) => c.zIndex),
            gridZIndexes: container.children
              .filter((c) => c.lines > 0)
              .map((c) => c.zIndex),
          }),
        extract: { canvas: () => ({ toBlob: (cb: any) => blobs.push(cb) }) },
      };

      return component[action]({
        selectedOverlays,
        pixelsPerTile: 32,
        gridLines,
        blueprintBackground,
      });
    };

    beforeEach(() => {
      rendered = [];
      portIcon = null;
      blobs = [];
      destroyed = [];
      vi.stubGlobal("PIXI", {
        Container: FakeNode,
        Graphics: FakeNode,
        BaseRenderTexture: class {},
        RenderTexture: class {
          destroy(base: boolean) {
            destroyed.push(base);
          }
        },
        SCALE_MODES: { LINEAR: 1 },
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("restyles the buildings for every overlay", () => {
      exportOverlays([Overlay.Base, Overlay.Liquid, Overlay.Gas]);

      expect(rendered.map((image) => image.itemStyledFor)).toEqual([
        Overlay.Base,
        Overlay.Liquid,
        Overlay.Gas,
      ]);
    });

    it("waits for the images only another overlay has asked for", async () => {
      const listeners: Record<string, () => void> = {};
      const icon = {
        valid: false,
        once: (event: string, listener: () => void) =>
          (listeners[event] = listener),
        off: () => {},
      };
      // The port icon of a building, created when its overlay is first drawn.
      portIcon = { texture: { baseTexture: icon } };
      exportOverlays([Overlay.Base, Overlay.Liquid]);
      expect(rendered).toEqual([]);

      icon.valid = true;
      listeners["loaded"]();
      await new Promise((resolve) => setTimeout(resolve));
      expect(rendered.map((image) => image.itemStyledFor)).toEqual([
        Overlay.Base,
        Overlay.Liquid,
      ]);
      expect(rendered.map((image) => image.contents)).toEqual([0, 1]);
    });

    it("keeps the images of two exports apart", async () => {
      const download = vi
        .spyOn(component as any, "downloadZip")
        .mockImplementation(() => {});
      const exports = [
        exportOverlays([Overlay.Base, Overlay.Power]),
        exportOverlays([Overlay.Liquid]),
      ];

      // All encoded only once both exports have started.
      blobs.forEach((done) => done(new Blob(["png"])));
      await Promise.all(exports);

      expect(
        download.mock.calls.map(([zip]: any[]) => Object.keys(zip.files)),
      ).toEqual([
        ["export_Buildings.png", "export_Power.png"],
        ["export_Plumbing.png"],
      ]);
    });

    it("downloads one overlay as a png, without a zip", async () => {
      const download = vi
        .spyOn(component as any, "downloadBlob")
        .mockImplementation(() => {});
      const saved = exportOverlays([Overlay.Power], [], false, "saveImage");
      const png = new Blob(["png"]);
      blobs[0](png);
      await saved;

      expect(download).toHaveBeenCalledExactlyOnceWith(png, "export_Power.png");
    });

    it("starts copying within the click, before the png is ready", async () => {
      let item: any;
      const write = vi.fn(async ([copied]: any[]) => {
        item = copied;
        await copied.data["image/png"];
      });
      vi.stubGlobal(
        "ClipboardItem",
        class {
          constructor(public data: any) {}
        },
      );
      vi.stubGlobal("navigator", { clipboard: { write } });
      const copied = exportOverlays([Overlay.Power], [], false, "copyImage");
      expect(write).toHaveBeenCalledOnce();

      const png = new Blob(["png"]);
      blobs[0](png);
      await copied;
      expect(await item.data["image/png"]).toBe(png);
    });

    it("tells a refused copy from an image that cannot be made", async () => {
      vi.stubGlobal(
        "ClipboardItem",
        class {
          constructor(public data: any) {}
        },
      );
      // As browsers do: the write fails with its own error either way.
      const write = vi.fn(async ([copied]: any[]) => {
        await copied.data["image/png"].catch(() => {});
        throw new Error("NotAllowedError");
      });
      vi.stubGlobal("navigator", { clipboard: { write } });

      const refused = exportOverlays([Overlay.Base], [], false, "copyImage");
      blobs[0](new Blob(["png"]));
      await expect(refused).rejects.toBeInstanceOf(ClipboardError);

      const tooLarge = exportOverlays([Overlay.Base], [], false, "copyImage");
      blobs[1](null as any);
      await expect(tooLarge).rejects.toThrow("export_Buildings.png");
    });

    it("reports art that could not be loaded", async () => {
      const failed = {
        valid: false,
        resource: { source: { complete: true, naturalWidth: 0 } },
      };
      vi.spyOn(component as any, "downloadBlob").mockImplementation(() => {});
      const save = async () => {
        const saved = exportOverlays([Overlay.Liquid], [], false, "saveImage");
        await new Promise((resolve) => setTimeout(resolve));
        blobs.pop()!(new Blob(["png"]));
        return saved;
      };
      expect(await save()).toBe(true);
      portIcon = { texture: { baseTexture: failed } };
      expect(await save()).toBe(false);
    });

    it("gives the memory of every image back", async () => {
      exportOverlays([Overlay.Base, Overlay.Power]);
      expect(destroyed).toEqual([true, true]);

      vi.useFakeTimers();
      const revoke = vi.fn();
      vi.stubGlobal("URL", {
        createObjectURL: () => "blob:png",
        revokeObjectURL: revoke,
      });
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => {});
      try {
        component["downloadBlob"](new Blob(["png"]), "export_Power.png");
        expect(click).toHaveBeenCalledOnce();
        // Not at once: the browser may not have read it yet.
        expect(revoke).not.toHaveBeenCalled();
        vi.advanceTimersByTime(60000);
        expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:png");
      } finally {
        click.mockRestore();
        vi.useRealTimers();
      }
    });

    it("reports an image the browser cannot encode", async () => {
      const saved = exportOverlays([Overlay.Base], [], false, "saveImage");
      blobs[0](null as any);
      await expect(saved).rejects.toThrow("export_Buildings.png");
    });

    it("draws pipe contents into their own image only", () => {
      exportOverlays([Overlay.Base, Overlay.Liquid, Overlay.Gas]);

      expect(rendered.map((image) => image.contents)).toEqual([0, 1, 0]);
      expect(liveContents.circles).toBe(0);
    });

    it("puts notes, shapes, then terrain in front in every image", () => {
      exportOverlays([Overlay.Liquid, Overlay.Base, Overlay.Gas]);

      // Port markers, the highest thing a building draws, are at 200.
      const inFront = rendered.map((image) =>
        image.zIndexes.filter((z) => z > 200),
      );
      expect(inFront).toEqual(
        Array(3).fill([
          DrawNotesOverlay.OVER_BUILDINGS_Z,
          DrawPlanningOverlay.OVER_NOTES_Z,
          DrawTerrainOverlay.OVER_PLANNING_Z,
        ]),
      );
    });

    it("draws Planning Tool shapes into every image", () => {
      // shape 1 is the circle, which the fake graphics counts.
      exportOverlays(
        [Overlay.Base, Overlay.Power],
        [{ x: 0, y: 0, shape: 1, color: 0 }],
      );

      expect(rendered.map((image) => image.contents)).toEqual([1, 1]);
    });

    it("draws grid lines only when asked, right over the background", () => {
      exportOverlays([Overlay.Base]);
      exportOverlays([Overlay.Base, Overlay.Power], [], true);

      const aboveBackground = rendered[0].children[0].zIndex + 1;
      expect(rendered.map((image) => image.gridZIndexes)).toEqual([
        [],
        [aboveBackground],
        [aboveBackground],
      ]);
    });

    it("uses the editor's grey ground, or its blueprint blue when asked", () => {
      exportOverlays([Overlay.Base]);
      exportOverlays([Overlay.Base], [], false, "saveImages", true);

      expect(rendered.map((image) => image.children[0].fill)).toEqual([
        0x909090, 0x007ad9,
      ]);
    });

    it("keeps the background under background buildings and dig cells", () => {
      exportOverlays([Overlay.Base]);

      const background = rendered[0].children[0];
      expect(background.zIndex).toBeLessThan(BlueprintItem.backwallDepth);
      expect(background.zIndex).toBeLessThan(DrawDigOverlay.UNDER_BUILDINGS_Z);
    });
  });
});
