// Angular imports
import {
  Component,
  OnInit,
  OnDestroy,
  ViewChild,
  ElementRef,
  NgZone,
  Input,
} from "@angular/core";

// Engine imports
import {
  Blueprint,
  BlueprintItem,
  CameraService,
  IObsCameraChanged,
  SpriteInfo,
  DrawHelpers,
  ImageSource,
  OniItem,
  SpriteModifier,
  Overlay,
  Display,
  BExport,
  BSpriteInfo,
  BSpriteModifier,
  Vector2,
  SpriteTag,
  BniWorldNote,
  BniTerrainFeature,
  expandBoundsForRocketInterior,
  placeRocketInterior,
  PixiUtil,
  ZIndex,
  stableSortChildren,
  versionedAssetUrl,
} from "../../../../../../lib/index";

import { DrawPixi } from "../../drawing/draw-pixi";
import { DrawMiniUi } from "../../drawing/draw-mini-ui";
import { DrawRoomOverlay } from "../../drawing/draw-room-overlay";
import { DrawNotesOverlay } from "../../drawing/draw-notes-overlay";
import { DrawPlanningOverlay } from "../../drawing/draw-planning-overlay";
import { DrawDigOverlay } from "../../drawing/draw-dig-overlay";
import { DrawDigSelection } from "../../drawing/draw-dig-selection";
import { DrawTerrainOverlay } from "../../drawing/draw-terrain-overlay";
import { waitForTextures } from "../../drawing/wait-for-textures";
import { drawGridLines } from "../../drawing/draw-grid-lines";
import { DrawRocketInterior } from "../../drawing/draw-rocket-interior";
import { drawAreaOfEffects } from "../../drawing/draw-area-of-effect";
import { RoomDetectionService } from "../../services/room-detection-service";
import {
  WorldNoteService,
  findNoteAt,
} from "../../services/world-note.service";
import {
  TerrainAnnotationService,
  findTerrainFeatureAt,
} from "../../services/terrain-annotation.service";
import { GoogleAnalyticsService } from "ngx-google-analytics";
import JSZip from "jszip";
import {
  BlueprintService,
  ExportImageOptions,
} from "../../services/blueprint-service";
import { ToolService, IObsToolChanged } from "../../services/tool-service";
import { HoverCardService } from "../../services/hover-card.service";
import { DigSelectionService } from "../../services/dig-selection.service";
import { cellScreenRect } from "../hover-card/hover-card-placement";
import { ToolType } from "../../common/tools/tool";
import { KeyboardShortcutService } from "../../services/keyboard-shortcut.service";
import {
  ShortcutAction,
  ShortcutActionId,
} from "../../keybindings/shortcut-actions";

import {} from "pixi.js-legacy";
declare let PIXI: any;

// Hotspot is the sprite's center (32x54 baked cursor image).
const SCISSORS_CURSOR = `url(${versionedAssetUrl(
  "assets/images/disconnect-none-cursor.png",
)}) 16 27, auto`;

// Which overlay each overlay shortcut switches to. Adding an overlay means one
// entry here plus one entry in the shortcut action catalogue.
const OVERLAY_BY_ACTION: [ShortcutActionId, Overlay][] = [
  [ShortcutAction.overlayBuildings, Overlay.Base],
  [ShortcutAction.overlayPower, Overlay.Power],
  [ShortcutAction.overlayPlumbing, Overlay.Liquid],
  [ShortcutAction.overlayVentilation, Overlay.Gas],
  [ShortcutAction.overlayAutomation, Overlay.Automation],
  [ShortcutAction.overlayShipment, Overlay.Conveyor],
  [ShortcutAction.overlayRooms, Overlay.Room],
  [ShortcutAction.overlayRadiation, Overlay.Radiation],
  [ShortcutAction.overlayBackwall, Overlay.Backwall],
];

// Tool-scoped actions the active tool gets a chance to handle. The tool
// decides whether it applies; anything it declines falls through.
const TOOL_ACTIONS: ShortcutActionId[] = [
  ShortcutAction.toolSelect,
  ShortcutAction.toolBuild,
  ShortcutAction.toolPlanning,
  ShortcutAction.toolScissors,
  ShortcutAction.toolDig,
  ShortcutAction.buildRotate,
  ShortcutAction.editDelete,
  ShortcutAction.interfaceCancel,
];

// One tile per keypress, matching the arrow-key panning this replaced.
const PAN_TILES = 1;

// The flat ground of the editor for each display, which the image export offers too.
const SOLID_GROUND = 0x909090;
const BLUEPRINT_GROUND = 0x007ad9;

// How long a download has to read its blob before the memory is given back.
const DOWNLOAD_GRACE_MS = 60000;

/** The browser has no usable clipboard, or refused the copy. */
export class ClipboardError extends Error {}

@Component({
  selector: "app-component-canvas",
  templateUrl: "./component-canvas.component.html",
  styleUrls: ["./component-canvas.component.css"],
  standalone: false,
  providers: [DrawPixi],
})
export class ComponentCanvasComponent
  implements OnInit, OnDestroy, IObsCameraChanged, IObsToolChanged
{
  width!: number;
  height!: number;

  debug: any;

  @ViewChild("blueprintCanvas", { static: true })
  canvasRef!: ElementRef;

  @ViewChild("divCalcHeight", { static: true })
  divCalcHeight!: ElementRef;

  @Input()
  forceSize!: boolean;
  @Input()
  forcedSize!: Vector2;

  drawPixi: DrawPixi;
  drawRoomOverlay!: DrawRoomOverlay;
  drawNotesOverlay!: DrawNotesOverlay;
  drawPlanningOverlay!: DrawPlanningOverlay;
  // Dig cells sit under the buildings, except while the Dig tool is active,
  // when the same cells draw over them (see drawAll).
  drawDigOverlay!: DrawDigOverlay;
  drawDigOverlayOnTop!: DrawDigOverlay;
  // A dig area selected from the Select tool, highlighted over the buildings.
  drawDigSelection!: DrawDigSelection;
  drawTerrainOverlay!: DrawTerrainOverlay;
  drawRocketInterior!: DrawRocketInterior;

  private cameraService: CameraService;

  public get blueprint() {
    return this.blueprintService.blueprint;
  }
  constructor(
    private ngZone: NgZone,
    private blueprintService: BlueprintService,
    private toolService: ToolService,
    private gaService: GoogleAnalyticsService,
    private roomDetectionService: RoomDetectionService,
    private worldNoteService: WorldNoteService,
    private terrainService: TerrainAnnotationService,
    private shortcutService: KeyboardShortcutService,
    private hoverCardService: HoverCardService,
    private digSelection: DigSelectionService,
    drawPixi: DrawPixi,
  ) {
    this.drawPixi = drawPixi;
    this.cameraService = new CameraService(this.drawPixi.getNewContainer());
    this.cameraService.makeCurrent();
    this.cameraService.subscribeCameraChange(this);
    this.toolService.subscribeToolChanged(this);
  }

  toolChanged(toolType: ToolType) {
    if (!this.forceSize)
      this.canvasRef.nativeElement.style.cursor =
        toolType == ToolType.scissors ? SCISSORS_CURSOR : "";
    // Only Select selects digs; another tool must not leave one selected and
    // erasable by the Delete key.
    if (this.toolService.currentToolType != ToolType.select)
      this.digSelection.clear();
    this.updateHoverCard(true);
  }

  private running!: boolean;
  ngOnInit() {
    // Init the camera service (maybe this should be elsewhere?)

    // Start the rendering loop
    this.running = true;
    this.ngZone.runOutsideAngular(() => {
      this.drawPixi.Init(this.canvasRef, this);
      this.drawPixi.InitAnimation();
      this.cameraService.container = this.drawPixi.blueprintContainer;
      this.drawRoomOverlay = new DrawRoomOverlay(this.drawPixi);
      // Before the other stage overlays, so planning shapes, terrain and
      // notes still draw over it.
      this.drawDigOverlayOnTop = new DrawDigOverlay(
        this.drawPixi,
        this.drawPixi.pixiApp.stage,
        1,
      );
      this.drawDigSelection = new DrawDigSelection(this.drawPixi);
      this.drawNotesOverlay = new DrawNotesOverlay(this.drawPixi);
      this.drawPlanningOverlay = new DrawPlanningOverlay(this.drawPixi);
      this.drawTerrainOverlay = new DrawTerrainOverlay(this.drawPixi);
      // Hull into the blueprint container (sorted under every building);
      // backdrop under the grid lines, as the stage's first child.
      this.drawRocketInterior = new DrawRocketInterior(
        this.drawPixi,
        this.drawPixi.blueprintContainer,
        this.drawPixi.pixiApp.stage,
        true,
      );
      // Over the hull, under the buildings: after the hull, so the order is
      // right even before the container's first zIndex sort.
      this.drawDigOverlay = new DrawDigOverlay(
        this.drawPixi,
        this.drawPixi.blueprintContainer,
      );

      if (this.forceSize) {
        const miniUi = new DrawMiniUi();
        miniUi.init(this.drawPixi.pixiApp.stage);
        this.cameraService.subscribeCameraChange(miniUi);
      }
    });

    // A box-drag selection never produces a click, so the click-side clearing
    // below can't see it. Watch the select tool instead: any new building
    // selection supersedes an annotation selection, keeping Delete unambiguous
    // whichever way round the user selected things.
    this.toolService.selectTool.subscribeSelectionChanged({
      selectionChanged: () => {
        if (this.toolService.selectTool.hasSelection) {
          this.terrainService.clear();
          this.digSelection.clear();
        }
      },
    });

    this.registerShortcuts();

    // No hover on a touch screen, and nothing to inspect in an embed.
    this.hoverCardEnabled =
      !this.forceSize &&
      !(window.matchMedia?.("(pointer: coarse)").matches ?? false);

    //this.drawAbstraction.Init(this.canvasRef, this)
  }

  ngOnDestroy() {
    this.running = false;
    this.hoverCardService.hide();
    for (const unregister of this.shortcutSubscriptions) unregister();
    this.shortcutSubscriptions = [];
  }

  private shortcutSubscriptions: (() => void)[] = [];

  private registerShortcuts() {
    const register = (
      action: ShortcutActionId,
      handler: () => boolean | void,
    ) => {
      this.shortcutSubscriptions.push(
        this.shortcutService.register(action, handler),
      );
    };

    // Registration order is priority order, lowest first: the dispatcher runs
    // the most recently registered handler of an action first.

    // Tool-scoped actions are the fallback layer - anything the active tool
    // declines can still be claimed by a handler registered below.
    if (!this.forceSize)
      for (const action of TOOL_ACTIONS)
        register(action, () => this.toolService.handleShortcut(action));

    register(ShortcutAction.cameraPanUp, () => {
      this.cameraService.cameraOffset.y += PAN_TILES;
    });
    register(ShortcutAction.cameraPanDown, () => {
      this.cameraService.cameraOffset.y -= PAN_TILES;
    });
    register(ShortcutAction.cameraPanLeft, () => {
      this.cameraService.cameraOffset.x += PAN_TILES;
    });
    register(ShortcutAction.cameraPanRight, () => {
      this.cameraService.cameraOffset.x -= PAN_TILES;
    });
    register(ShortcutAction.cameraZoomIn, () => {
      this.cameraService.zoom(1, this.previousMouse);
    });
    register(ShortcutAction.cameraZoomOut, () => {
      this.cameraService.zoom(-1, this.previousMouse);
    });
    register(ShortcutAction.cameraHome, () => {
      this.frameBlueprint();
    });

    for (const [action, overlay] of OVERLAY_BY_ACTION)
      register(action, () => {
        this.cameraService.overlay = overlay;
      });

    if (this.forceSize) return;

    register(ShortcutAction.editUndo, () => {
      this.blueprintService.undo();
    });
    register(ShortcutAction.editRedo, () => {
      this.blueprintService.redo();
    });

    // The note layer sits on top of the tools, so it gets first refusal on
    // cancel - registered last, which puts it ahead of the tool handler.
    register(ShortcutAction.interfaceCancel, () => {
      if (this.worldNoteService.selected == null) return false;
      this.worldNoteService.clear();
      return true;
    });

    // Terrain annotations are the other top-of-stack selection, registered
    // after the note handler so it gets first refusal on cancel.
    register(ShortcutAction.interfaceCancel, () => {
      if (this.terrainService.selected == null) return false;
      this.terrainService.clear();
      return true;
    });

    // Delete is the ordinary editor delete, not a separate control: a selected
    // annotation is deleted by the same action that deletes a selected
    // building. Registered above the tool layer so it gets first refusal, and
    // declines when nothing is selected so the key falls straight through to
    // SelectTool's building delete.
    register(ShortcutAction.editDelete, () => {
      const selected = this.terrainService.selected;
      if (selected == null) return false;
      this.terrainService.delete(selected);
      return true;
    });

    // A selected dig area is the third such selection, with the same Escape
    // and Delete, declining when there is none.
    register(ShortcutAction.interfaceCancel, () => {
      if (this.digSelection.selected == null) return false;
      this.digSelection.clear();
      return true;
    });
    register(ShortcutAction.editDelete, () => {
      if (this.digSelection.selected == null) return false;
      this.digSelection.erase();
      return true;
    });
  }

  // Render-time telemetry: how long it takes from "a blueprint is handed to the
  // canvas" to "every item has a PIXI container", reported to GA so we have some
  // real signal on client-side render performance in prod. Best-effort only -
  // any failure here must never affect actual loading/rendering.
  private pendingRenderMetric: {
    startTime: number;
    itemCount: number;
    generation: number;
  } | null = null;
  private renderMetricGeneration = 0;

  private startRenderMetric(source: Blueprint) {
    try {
      this.renderMetricGeneration++;
      this.pendingRenderMetric = {
        startTime: performance.now(),
        itemCount: source.blueprintItems?.length ?? 0,
        generation: this.renderMetricGeneration,
      };
    } catch (error) {
      console.warn("startRenderMetric failed", error);
      this.pendingRenderMetric = null;
    }
  }

  private static readonly RENDER_METRIC_TIMEOUT_MS = 20000;
  private checkRenderMetric() {
    const pending = this.pendingRenderMetric;
    if (pending == null) return;

    try {
      // A newer blueprint was loaded before this one finished rendering; drop it.
      if (pending.generation !== this.renderMetricGeneration) {
        this.pendingRenderMetric = null;
        return;
      }

      const elapsedMs = performance.now() - pending.startTime;
      const items = this.blueprint?.blueprintItems;
      if (items == null) {
        this.pendingRenderMetric = null;
        return;
      }

      if (elapsedMs > ComponentCanvasComponent.RENDER_METRIC_TIMEOUT_MS) {
        this.reportRenderMetric(
          "blueprint_render_timeout",
          pending.itemCount,
          elapsedMs,
        );
        this.pendingRenderMetric = null;
        return;
      }

      const allReady = items.every((item) => item?.containerCreated);
      if (allReady) {
        this.reportRenderMetric(
          "blueprint_render_complete",
          pending.itemCount,
          elapsedMs,
        );
        this.pendingRenderMetric = null;
      }
    } catch (error) {
      console.warn("checkRenderMetric failed", error);
      this.pendingRenderMetric = null;
    }
  }

  private reportRenderMetric(
    action: string,
    itemCount: number,
    durationMs: number,
  ) {
    try {
      this.gaService?.event(
        action,
        "blueprint_performance",
        undefined,
        Math.round(durationMs),
        false,
        {
          item_count: itemCount,
        },
      );
    } catch (error) {
      console.warn("reportRenderMetric failed", error);
    }
  }

  public loadNewBlueprint(source: Blueprint) {
    // TODO make sure nothing creates a "real  blueprint" before this
    // TODO fixme
    this.startRenderMetric(source);
    this.worldNoteService.clear();
    this.terrainService.clear();
    this.digSelection.clear();
    this.blueprint.destroyAndCopyItems(source);

    this.cameraService.overlay = Overlay.Base;

    this.frameBlueprint();
  }

  // One zoom level in (+1) or out (-1) around the middle of the canvas: the
  // menu's zoom, which has no cursor to zoom around the way the wheel and the
  // keyboard do.
  zoomStep(delta: number) {
    const rect = this.canvasRef.nativeElement.getBoundingClientRect();
    this.cameraService.zoom(
      delta,
      new Vector2(rect.width / 2, rect.height / 2),
    );
  }

  // Zooms and centers the camera so the whole blueprint is in view - used both
  // when a blueprint loads and by the "center on blueprint" shortcut and menu
  // item.
  frameBlueprint() {
    //let cameraOffset = new Vector2(-topLeft.x + 1, bottomRight.y + 1);

    const rect = this.canvasRef.nativeElement.getBoundingClientRect();
    this.cameraService.resetZoom(
      new Vector2(rect.width - rect.left, rect.height - rect.top),
    );

    if (
      this.blueprint.blueprintItems.length > 0 ||
      this.blueprint.planningToolShapes.length > 0 ||
      this.blueprint.digCommands.length > 0
    ) {
      const boundingBox = this.blueprint.getBoundingBox();
      const topLeft = boundingBox[0];
      const bottomRight = boundingBox[1];

      const totalTileSize = new Vector2(
        bottomRight.x - topLeft.x + 3,
        bottomRight.y - topLeft.y + 3,
      );
      const maxTotalSize = Math.max(totalTileSize.x, totalTileSize.y);
      const minCanvasSize = Math.min(
        this.canvasRef.nativeElement.width,
        this.canvasRef.nativeElement.height,
      );
      const thumbnailTileSize = minCanvasSize / maxTotalSize;

      this.cameraService.cameraOffset.x = -topLeft.x + 1;
      this.cameraService.cameraOffset.y = bottomRight.y + 1; // (add 2 instead of 1, one tile will probably be hidden by the menu)

      if (totalTileSize.x > totalTileSize.y)
        this.cameraService.cameraOffset.y +=
          totalTileSize.x / 2 - totalTileSize.y / 2;
      if (totalTileSize.y > totalTileSize.x)
        this.cameraService.cameraOffset.x +=
          totalTileSize.y / 2 - totalTileSize.x / 2;

      this.cameraService.setHardZoom(thumbnailTileSize);
    }
  }

  getCursorPosition(event: any): Vector2 {
    const rect = this.canvasRef.nativeElement.getBoundingClientRect();
    return new Vector2(event.clientX - rect.left, event.clientY - rect.top);
  }

  getCurrentTile(event: any): Vector2 {
    const returnValue = this.cameraService.getTileCoords(
      this.getCursorPosition(event),
    );

    returnValue.x = Math.floor(returnValue.x);
    returnValue.y = Math.ceil(returnValue.y);

    return returnValue;
  }

  mouseWheel(event: any) {
    this.cameraService.zoom(event.delta, this.getCursorPosition(event));
  }

  mouseUp(event: any) {
    if (event.button == 0) {
      this.storePreviousTileFloat = null;
    }
  }

  mouseDown(event: any) {
    if (event.button == 0) {
      this.toolService.mouseDown(
        this.getCurrentTile(event),
        this.cameraService.getTileCoords(this.getCursorPosition(event)),
      );
    }
  }

  mouseOut(_event: any) {
    this.hoverPointer = null;
    this.hoverCardService.hide();
    this.toolService.mouseOut();
  }

  mouseClick(event: any) {
    // Don't send the clicks to the tools if we are in an iframe
    if (!this.forceSize) {
      if (event.button == 0) {
        const tile = this.getCurrentTile(event);
        // World notes are a top annotation layer: a left click on a note
        // selects it for editing and is consumed, so it never falls through
        // to the tool. Skipped while the Notes tool is active — its own
        // mouseDown already resolved this exact click (selecting an existing
        // note, or deliberately leaving a fresh placement unselected as the
        // pending brush), and redoing the hit-test here would immediately
        // re-select the note it just placed. Also skipped while the layer is
        // hidden, so an invisible pin never swallows a click meant for the
        // building underneath.
        const notesToolActive = this.toolService.notesTool.visible;
        if (!notesToolActive && this.worldNoteService.visible) {
          const note = this.findNoteAt(tile);
          if (note != null) {
            this.worldNoteService.select(note);
            this.terrainService.clear();
            this.digSelection.clear();
            return;
          }
          this.worldNoteService.clear();
        }

        // Terrain annotations are the layer under the note pins and above the
        // buildings: a click on one selects it for editing and is consumed.
        // Skipped while the layer is hidden — an invisible annotation must not
        // swallow clicks meant for the building underneath.
        const feature = this.terrainService.visible
          ? this.findTerrainFeatureAt(tile)
          : null;
        if (feature != null) {
          // Building and annotation selection are mutually exclusive, so that
          // "Delete" is never ambiguous about which one it means.
          this.toolService.selectTool.deselectAll();
          this.digSelection.clear();
          this.terrainService.select(feature);
          return;
        }
        this.terrainService.clear();
        if (this.selectDigOnClick(tile)) return;
        this.toolService.leftClick(tile);
      } else if (event.button == 2) {
        this.worldNoteService.clear();
        this.terrainService.clear();
        this.digSelection.clear();
        this.toolService.rightClick(this.getCurrentTile(event));
      }
    }
  }

  // Dig cells are the layer under the buildings, so with Select they join the
  // end of its click cycle: a click on a dug cell selects the frontmost
  // building as before, and the click after the last building on that cell
  // selects the dig area (straight away when nothing is built there). The
  // next click goes back round to the top. Returns true when the click was
  // spent on the dig; false hands it to the tool as before.
  private selectDigOnClick(tile: Vector2): boolean {
    if (
      this.toolService.currentToolType != ToolType.select ||
      !this.toolService.digTool.showDigCommands ||
      !this.blueprint.digCommands.some(
        (dig) => dig.x === tile.x && dig.y === tile.y,
      )
    ) {
      this.digSelection.clear();
      return false;
    }

    const itemsHere = this.blueprint.getBlueprintItemsAt(tile);
    if (this.digSelection.isSelected(tile)) {
      if (itemsHere.length === 0) return true;
      this.digSelection.clear();
      return false;
    }
    if (itemsHere.length > 0 && !this.selectCycleEndsAt(itemsHere))
      return false;

    this.toolService.selectTool.deselectAll();
    this.digSelection.select(tile);
    return true;
  }

  // Whether the Select tool's current group is on this cell and its next
  // click would wrap back to the first group, or leave the cell.
  private selectCycleEndsAt(itemsHere: BlueprintItem[]): boolean {
    const selectTool = this.toolService.selectTool;
    const groups = selectTool.sameItemCollections;
    const index = selectTool.currentMultipleSelectionIndex;
    if (index == -1) return false;
    const onCell = (group: { items: BlueprintItem[] }) =>
      group.items.some((item) => itemsHere.includes(item));
    if (!onCell(groups[index])) return false;
    const next = (index + 1) % groups.length;
    return next == 0 || !onCell(groups[next]);
  }

  private findNoteAt(tile: Vector2): BniWorldNote | null {
    return findNoteAt(this.blueprint?.worldNotes, tile);
  }

  private findTerrainFeatureAt(tile: Vector2): BniTerrainFeature | null {
    return findTerrainFeatureAt(this.blueprint?.terrainFeatures, tile);
  }

  storePreviousTileFloat: Vector2 | null = null;
  mouseDrag(event: any) {
    // No card while a selection box is dragged or the view is panned.
    this.hoverCardDragging = true;
    this.hoverPointer = this.getCursorPosition(event);
    this.hoverCardService.hide();

    const previousTileFloat = Vector2.clone(
      this.storePreviousTileFloat ?? undefined,
    );
    const currentTileFloat = this.cameraService.getTileCoords(
      this.getCursorPosition(event),
    );

    if (event.dragButton[2]) {
      //console.log('camera drag');
      this.cameraService.cameraOffset.x +=
        event.dragX / this.cameraService.currentZoom;
      this.cameraService.cameraOffset.y +=
        event.dragY / this.cameraService.currentZoom;
    } else if (event.dragButton[0]) {
      // Don't send the clicks to the tools if we are in an iframe
      if (!this.forceSize)
        this.toolService.drag(previousTileFloat!, currentTileFloat!);
    }

    this.storePreviousTileFloat = Vector2.clone(currentTileFloat);
  }

  // Every pointer-up ends here, a plain click included, after the click
  // itself was handled: re-rendering now puts the selected card's border on
  // the click that selected it.
  mouseStopDrag(_event: any) {
    this.storePreviousTileFloat = null;
    this.hoverCardDragging = false;
    this.toolService.dragStop();
    this.updateHoverCard(true);
  }

  // Two-finger touch gesture: pans and zooms the camera together, mirroring
  // desktop's right-drag-to-pan + wheel-to-zoom since touch has no
  // equivalent buttons/wheel. Single-finger touch drives the active tool
  // exactly like a left-button mouse drag (see mouseDrag/mouseDown above).
  multiTouchGesture(event: any) {
    this.cameraService.cameraOffset.x +=
      event.panX / this.cameraService.currentZoom;
    this.cameraService.cameraOffset.y +=
      event.panY / this.cameraService.currentZoom;

    if (event.zoomScale && event.zoomScale != 1) {
      const rect = this.canvasRef.nativeElement.getBoundingClientRect();
      const centerPos = new Vector2(
        event.centerClientX - rect.left,
        event.centerClientY - rect.top,
      );
      this.cameraService.pinchZoom(event.zoomScale, centerPos);
    }
  }

  // previousMouse is used by the keyboard zoom
  previousMouse: Vector2 = new Vector2();
  previousTileUnderMouse: Vector2 | null = null;
  mouseMove(event: any) {
    this.previousMouse = this.getCursorPosition(event);
    const currentTileUnderMouse = this.getCurrentTile(event);

    if (
      this.previousTileUnderMouse == null ||
      !this.previousTileUnderMouse.equals(currentTileUnderMouse)
    )
      this.toolService.hover(currentTileUnderMouse);

    this.previousTileUnderMouse = currentTileUnderMouse;

    // A touch "hover" is a finger on the glass, synthesized at touch-down.
    this.hoverPointer =
      event.pointerType === "touch" ? null : this.previousMouse;
    this.updateHoverCard();
  }

  // Every key in the editor goes through the shortcut dispatcher, which maps
  // it to an action via the (user-customizable) bindings.
  keyPress(event: KeyboardEvent) {
    this.shortcutService.handleKeyEvent(event);
    // Escape, Delete and undo change what the card says without a click.
    this.updateHoverCard(true);
  }

  // The hover card: what is on the cell under the pointer. On for Select
  // (the Element Report included, which is a view, not a tool) and off while
  // any tool with its own ghost is active, as is the game's.
  private hoverCardEnabled = false;
  private hoverCardDragging = false;
  // Canvas pixels; null while the pointer is off the canvas.
  private hoverPointer: Vector2 | null = null;
  private hoverCardCameraKey = "";

  private updateHoverCard(force = false) {
    if (
      !this.hoverCardEnabled ||
      this.hoverPointer == null ||
      this.hoverCardDragging ||
      this.toolService.currentToolType != ToolType.select
    ) {
      this.hoverCardService.hide();
      return;
    }

    const coords = this.cameraService.getTileCoords(this.hoverPointer);
    const tile = { x: Math.floor(coords.x), y: Math.ceil(coords.y) };
    const rect = cellScreenRect(tile, this.cameraService);
    const canvas = this.canvasRef.nativeElement.getBoundingClientRect();
    this.hoverCardService.show(
      tile,
      { ...rect, left: rect.left + canvas.left, top: rect.top + canvas.top },
      force,
    );
  }

  // Zoom and pan move the cell under a still pointer, and an overlay change
  // reorders the buildings, so the card follows the camera, not just the
  // pointer. Polled per frame: the camera eases toward its target over
  // several frames and announces none of them.
  private followCameraWithHoverCard() {
    if (this.hoverPointer == null) return;
    const camera = this.cameraService;
    const key = `${camera.currentZoom}|${camera.cameraOffset.x}|${camera.cameraOffset.y}|${camera.overlay}`;
    if (key == this.hoverCardCameraKey) return;
    this.hoverCardCameraKey = key;
    this.updateHoverCard(true);
  }

  prepareOverlayInfo() {
    if (this.blueprint != null)
      this.blueprint.prepareOverlayInfo(this.cameraService.overlay);
  }

  /*
   *
   * Sprite repackaging
   *
   */
  fetchIcons() {
    for (const k of ImageSource.keys)
      ImageSource.getBaseTexture(k, this.drawPixi);
    for (const k of SpriteInfo.keys)
      SpriteInfo.getSpriteInfo(k).getTexture(this.drawPixi);
  }

  downloadUtility(database: BExport) {
    const allWhiteFilter = new PIXI.filters.ColorMatrixFilter();
    // 1 1 1 0 1
    // 1 1 1 0 1
    // 1 1 1 0 1
    // 1 1 1 1 1
    allWhiteFilter.matrix[0] = 1;
    allWhiteFilter.matrix[1] = 1;
    allWhiteFilter.matrix[2] = 1;
    allWhiteFilter.matrix[4] = 1;
    allWhiteFilter.matrix[5] = 1;
    allWhiteFilter.matrix[6] = 1;
    allWhiteFilter.matrix[7] = 1;
    allWhiteFilter.matrix[9] = 1;
    allWhiteFilter.matrix[10] = 1;
    allWhiteFilter.matrix[11] = 1;
    allWhiteFilter.matrix[12] = 1;
    allWhiteFilter.matrix[14] = 1;

    const sourceSpriteModifiers = database.spriteModifiers.filter((s) => {
      return s.tags.indexOf(SpriteTag.solid) != -1;
    });

    const sourceTextures: string[] = [];

    for (const sourceSpriteModifier of sourceSpriteModifiers) {
      const sourceSpriteInfo = database.uiSprites.find((s) => {
        return s.name == sourceSpriteModifier.spriteInfoName;
      });

      if (sourceTextures.indexOf(sourceSpriteInfo!.textureName) == -1)
        sourceTextures.push(sourceSpriteInfo!.textureName);

      const spriteModifierWhite = BSpriteModifier.clone(sourceSpriteModifier);
      spriteModifierWhite.name = spriteModifierWhite.name + "_white";
      spriteModifierWhite.spriteInfoName =
        spriteModifierWhite.spriteInfoName + "_white";
      spriteModifierWhite.tags.push(SpriteTag.white);
      database.spriteModifiers.push(spriteModifierWhite);

      let spriteInfoWhite: BSpriteInfo | null = null;
      for (const spriteInfo of database.uiSprites)
        if (spriteInfo.name == sourceSpriteModifier.spriteInfoName)
          spriteInfoWhite = BSpriteInfo.clone(spriteInfo);

      if (spriteInfoWhite != null) {
        spriteInfoWhite.name = spriteModifierWhite.spriteInfoName;
        spriteInfoWhite.textureName = spriteInfoWhite.textureName + "_white";
        database.uiSprites.push(spriteInfoWhite);
      }

      for (const building of database.buildings)
        if (
          building.sprites.spriteNames.indexOf(sourceSpriteModifier.name) != -1
        )
          building.sprites.spriteNames.push(spriteModifierWhite.name);
    }

    ComponentCanvasComponent.zip = new JSZip();
    ComponentCanvasComponent.nbBlob = 0;
    ComponentCanvasComponent.downloadFile = "solidSprites.zip";
    ComponentCanvasComponent.nbBlobMax = sourceTextures.length;

    ComponentCanvasComponent.zip.file(
      "database_white.json",
      JSON.stringify(database, null, 2),
    );

    for (const sourceTexture of sourceTextures) {
      const baseTexture = ImageSource.getBaseTexture(
        sourceTexture,
        this.drawPixi,
      );

      const texture = new PIXI.Texture(baseTexture);

      const brt = new PIXI.BaseRenderTexture({
        width: texture.width,
        height: texture.height,
      });
      const rt = new PIXI.RenderTexture(brt);

      const sprite = PIXI.Sprite.from(texture);
      sprite.filters = [allWhiteFilter];

      this.drawPixi.pixiApp.renderer.render(sprite, rt);

      this.drawPixi.pixiApp.renderer.extract.canvas(rt).toBlob((b) => {
        this.addBlob(b!, sourceTexture + "_white.png");
      }, "image/png");
    }
  }

  downloadGroups(database: BExport) {
    const renderTextures: PIXI.RenderTexture[] = [];
    const textureNames: string[] = [];

    for (const oniItem of OniItem.oniItems) {
      const buildingInDatabase = database.buildings.find((building) => {
        return building.prefabId == oniItem.id;
      });

      const spritesToGroup: SpriteModifier[] = [];
      for (const spriteModifier of oniItem.spriteGroup.spriteModifiers) {
        if (
          spriteModifier.tags.indexOf(SpriteTag.solid) != -1 &&
          spriteModifier.tags.indexOf(SpriteTag.tileable) == -1 &&
          spriteModifier.tags.indexOf(SpriteTag.connection) == -1
        )
          spritesToGroup.push(spriteModifier);
      }

      if (spritesToGroup.length > 1) {
        const container: PIXI.Container = new PIXI.Container();
        container.sortableChildren = true;

        const modifierId = oniItem.id + "_group_modifier";
        const spriteInfoId = oniItem.id + "_group_sprite";
        const textureName = oniItem.id + "_group_sprite";

        let indexDrawPart = 0;
        for (const spriteModifier of oniItem.spriteGroup.spriteModifiers) {
          if (
            spriteModifier.tags.indexOf(SpriteTag.solid) == -1 ||
            spriteModifier.tags.indexOf(SpriteTag.tileable) != -1 ||
            spriteModifier.tags.indexOf(SpriteTag.connection) != -1
          )
            continue;

          // Remove from the database building sprite list
          let indexToRemove = buildingInDatabase!.sprites.spriteNames.indexOf(
            spriteModifier.spriteModifierId,
          );
          buildingInDatabase!.sprites.spriteNames.splice(indexToRemove, 1);

          // Then from the sprite modifiers
          const spriteModifierToRemove = database.spriteModifiers.find((s) => {
            return s.name == spriteModifier.spriteModifierId;
          });
          if (spriteModifierToRemove != null) {
            indexToRemove = database.spriteModifiers.indexOf(
              spriteModifierToRemove,
            );
            database.spriteModifiers.splice(indexToRemove, 1);
          }

          const spriteInfoToRemove = database.uiSprites.find((s) => {
            return s.name == spriteModifier.spriteInfoName;
          });
          if (spriteInfoToRemove != null) {
            indexToRemove = database.uiSprites.indexOf(spriteInfoToRemove);
            database.uiSprites.splice(indexToRemove, 1);
          }

          const spriteInfo = SpriteInfo.getSpriteInfo(
            spriteModifier.spriteInfoName,
          );
          const texture = spriteInfo.getTexture(this.drawPixi);
          const sprite = PIXI.Sprite.from(texture);
          sprite.anchor.set(spriteInfo.pivot.x, 1 - spriteInfo.pivot.y);
          sprite.x = 0 + spriteModifier.translation.x;
          sprite.y = 0 - spriteModifier.translation.y;
          sprite.width = spriteInfo.realSize.x;
          sprite.height = spriteInfo.realSize.y;
          sprite.scale.x = spriteModifier.scale.x;
          sprite.scale.y = spriteModifier.scale.y;
          sprite.angle = -spriteModifier.rotation;
          sprite.zIndex -= indexDrawPart / 50;

          container.addChild(sprite);

          indexDrawPart++;
        }

        buildingInDatabase!.sprites.spriteNames.push(modifierId);

        container.calculateBounds();
        const bounds = container.getBounds();
        bounds.x = Math.floor(bounds.x);
        bounds.y = Math.floor(bounds.y);
        bounds.width = Math.ceil(bounds.width);
        bounds.height = Math.ceil(bounds.height);

        const diff = new Vector2(bounds.x, bounds.y);
        for (const child of container.children) {
          child.x -= diff.x;
          child.y -= diff.y;
        }

        const pivot = new Vector2(
          1 - (bounds.width + bounds.x) / bounds.width,
          (bounds.height + bounds.y) / bounds.height,
        );
        //console.log(pivot);

        const brt = new PIXI.BaseRenderTexture({
          width: bounds.width,
          height: bounds.height,
          scaleMode: PIXI.SCALE_MODES.NEAREST,
        });
        const rt = new PIXI.RenderTexture(brt);

        this.drawPixi.pixiApp.renderer.render(container, rt);

        renderTextures.push(rt);
        textureNames.push(textureName);

        // Create and add the new sprite modifier to replace the group
        const newSpriteModifier = new BSpriteModifier();
        newSpriteModifier.name = modifierId;
        newSpriteModifier.spriteInfoName = spriteInfoId;
        newSpriteModifier.rotation = 0;
        newSpriteModifier.scale = new Vector2(1, 1);
        newSpriteModifier.translation = new Vector2(0, 0);
        newSpriteModifier.tags = [SpriteTag.solid];
        database.spriteModifiers.push(newSpriteModifier);

        // Create and add the new spriteInfo
        const newSpriteInfo = new BSpriteInfo();
        newSpriteInfo.name = spriteInfoId;
        newSpriteInfo.textureName = textureName;
        newSpriteInfo.pivot = pivot;
        newSpriteInfo.uvMin = new Vector2(0, 0);
        newSpriteInfo.realSize = new Vector2(bounds.width, bounds.height);
        newSpriteInfo.uvSize = new Vector2(bounds.width, bounds.height);
        database.uiSprites.push(newSpriteInfo);
      }
    }

    ComponentCanvasComponent.zip = new JSZip();
    ComponentCanvasComponent.nbBlob = 0;
    ComponentCanvasComponent.downloadFile = "solidGroups.zip";
    ComponentCanvasComponent.nbBlobMax = renderTextures.length;

    ComponentCanvasComponent.zip.file(
      "database_groups.json",
      JSON.stringify(database, null, 2),
    );

    for (let indexRt = 0; indexRt < renderTextures.length; indexRt++)
      this.drawPixi.pixiApp.renderer.extract
        .canvas(renderTextures[indexRt])
        .toBlob((b) => {
          this.addBlob(b!, textureNames[indexRt] + ".png");
        }, "image/png");
  }

  repackTextures(_database: any) {
    /*
    // Tests bintrays
    let traySize = 1024;
    let textureBaseString = 'repack_';
    let binController = new BinController(new Vector2(traySize, traySize));

    let bleed = new Vector2(10, 10);
    /*
    // Tests
    binController.addItem('test_0', new Vector2(50, 50), bleed);
    binController.addItem('test_1', new Vector2(50, 50), bleed);
    binController.addItem('test_2', new Vector2(10, 50), bleed);
    binController.addItem('test_3', new Vector2(10, 50), bleed);
    */
    /*
    // First, we clone the existing spriteInfos into a new array :
    let newSpriteInfos: BSpriteInfo[] = [];

    for (let spriteInfo of SpriteInfo.spriteInfos) {
      // Copy the sprite info into the BSpriteInfo.
      // We need to start from the start info because some of them are generated (tiles)
      let newSpriteInfo = new BSpriteInfo();
      newSpriteInfo.name = spriteInfo.spriteInfoId;
      newSpriteInfo.uvMin = Vector2.clone(spriteInfo.uvMin);
      newSpriteInfo.uvSize = Vector2.clone(spriteInfo.uvSize);
      newSpriteInfo.realSize = Vector2.clone(spriteInfo.realSize);
      newSpriteInfo.pivot = Vector2.clone(spriteInfo.pivot);
      newSpriteInfo.isIcon = spriteInfo.isIcon;
      newSpriteInfos.push(newSpriteInfo);
    }

    // Sort our new array of BSpriteInfo by descending height
    newSpriteInfos = newSpriteInfos.sort((i1, i2) => { return i2.uvSize.y - i1.uvSize.y; });

    for (let spriteInfo of newSpriteInfos) {
      let itemAdded  = binController.addItem(spriteInfo.name, Vector2.clone(spriteInfo.uvSize), bleed);
      if (itemAdded != null) {
        spriteInfo.uvMin = Vector2.clone(itemAdded.uvStart);
        spriteInfo.textureName = textureBaseString + itemAdded.trayIndex;
      }
    }


    database.uiSprites = newSpriteInfos;

    ComponentCanvasComponent.zip = new JSZip();
    ComponentCanvasComponent.nbBlob = 0;
    ComponentCanvasComponent.downloadFile = 'repackedTextureAndDatabase.zip';
    ComponentCanvasComponent.nbBlobMax = binController.binTrays.length;

    ComponentCanvasComponent.zip.file('database_repacked.json', JSON.stringify(database, null, 2));


    for (let trayIndex = 0; trayIndex < binController.binTrays.length; trayIndex++) {
      let brt = new PIXI.BaseRenderTexture({width: binController.binTrays[trayIndex].binSize.x, height: binController.binTrays[trayIndex].binSize.y});
      let rt = new PIXI.RenderTexture(brt);

      let graphics = new PIXI.Graphics();
      let container = new PIXI.Container();
      container.addChild(graphics);

      for (let spriteInfo of newSpriteInfos.filter((s) => { return s.textureName == textureBaseString + trayIndex; })) {
        let repackBleed = 5;
        let realBleed = new Vector2();
        let texture = SpriteInfo.getSpriteInfo(spriteInfo.name).getTextureWithBleed(repackBleed, realBleed, this.drawPixi);
        let sprite = PIXI.Sprite.from(texture);

        sprite.x = spriteInfo.uvMin.x - realBleed.x;
        sprite.y = spriteInfo.uvMin.y - realBleed.y;
        container.addChild(sprite);

        //graphics.beginFill(0x007AD9);
        //graphics.drawRect(spriteInfo.uvMin.x, spriteInfo.uvMin.y, spriteInfo.uvSize.x, spriteInfo.uvSize.y);
        //graphics.endFill();
      }

      this.drawPixi.pixiApp.renderer.render(container, rt, true);

      this.drawPixi.pixiApp.renderer.extract.canvas(rt).toBlob((b) =>
      {
        this.addBlob(b, textureBaseString + trayIndex + '.png');
      }, 'image/png');
    }
    */
  }

  downloadIcons() {
    ComponentCanvasComponent.zip = new JSZip();
    ComponentCanvasComponent.nbBlob = 0;
    ComponentCanvasComponent.downloadFile = "icons.zip";
    ComponentCanvasComponent.nbBlobMax = SpriteInfo.keys.filter(
      (s) => SpriteInfo.getSpriteInfo(s).isIcon,
    ).length;

    for (const k of SpriteInfo.keys.filter(
      (s) => SpriteInfo.getSpriteInfo(s).isIcon,
    )) {
      const uiSpriteInfo = SpriteInfo.getSpriteInfo(k);
      const texture = uiSpriteInfo.getTexture(this.drawPixi);
      const uiSprite = PIXI.Sprite.from(texture);

      const size = Math.max(texture.width, texture.height);

      const container = new PIXI.Container();
      container.addChild(uiSprite);

      uiSprite.x = 0;
      uiSprite.y = 0;

      if (texture.width > texture.height)
        uiSprite.y += texture.width / 2 - texture.height / 2;
      if (texture.height > texture.width)
        uiSprite.x += texture.height / 2 - texture.width / 2;

      const brt = new PIXI.BaseRenderTexture({
        width: size,
        height: size,
        scaleMode: PIXI.SCALE_MODES.LINEAR,
      });
      const rt = new PIXI.RenderTexture(brt);

      this.drawPixi.pixiApp.renderer.render(container, rt, true);
      this.drawPixi.pixiApp.renderer.extract.canvas(rt).toBlob((blob) => {
        this.addBlob(blob!, k + ".png");
      }, "image/png");
    }
  }

  private static downloadFile: string;
  private static nbBlobMax: number;
  private static nbBlob: number;
  private static zip: JSZip;
  addBlob(blob: Blob, filename: string) {
    ComponentCanvasComponent.nbBlob++;
    ComponentCanvasComponent.zip.file(filename, blob);

    if (ComponentCanvasComponent.nbBlob == ComponentCanvasComponent.nbBlobMax)
      this.downloadZip(
        ComponentCanvasComponent.zip,
        ComponentCanvasComponent.downloadFile,
      );
  }

  private downloadZip(zip: JSZip, filename: string) {
    return zip
      .generateAsync({ type: "blob" })
      .then((blob) => this.downloadBlob(blob, filename));
  }

  private downloadBlob(blob: Blob, filename: string) {
    const a = document.createElement("a");
    document.body.append(a);
    a.download = filename;
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_GRACE_MS);
  }

  updateThumbnail() {
    //console.log('updateThumbnail')
    this.blueprintService.thumbnail = null!;

    const clone = this.blueprint.clone();
    if (clone.blueprintItems.length == 0)
      throw new Error("No buildings to export");

    // A rocket blueprint is framed with its hull, not just its buildings.
    const rocketInterior = this.blueprintService.metadata.rocketInterior;
    const rocketOrigin = this.blueprintService.metadata.rocketInteriorOrigin;
    const rocketPlacement =
      rocketInterior != null
        ? placeRocketInterior(rocketInterior, clone, rocketOrigin)
        : null;
    const boundingBox = expandBoundsForRocketInterior(
      clone.getBoundingBox(),
      rocketPlacement,
    );
    const topLeft = boundingBox[0];
    const bottomRight = boundingBox[1];

    const totalTileSize = new Vector2(
      bottomRight.x - topLeft.x + 3,
      bottomRight.y - topLeft.y + 3,
    );

    const thumbnailSize = 200;
    const maxTotalSize = Math.max(totalTileSize.x, totalTileSize.y);
    const thumbnailTileSize = thumbnailSize / maxTotalSize;
    const cameraOffset = new Vector2(-topLeft.x + 1, bottomRight.y + 1);
    if (totalTileSize.x > totalTileSize.y)
      cameraOffset.y += totalTileSize.x / 2 - totalTileSize.y / 2;
    if (totalTileSize.y > totalTileSize.x)
      cameraOffset.x += totalTileSize.y / 2 - totalTileSize.x / 2;

    const exportCamera = new CameraService(this.drawPixi.getNewContainer());
    exportCamera.setHardZoom(thumbnailTileSize);
    exportCamera.cameraOffset = cameraOffset;
    exportCamera.overlay = Overlay.Base;
    exportCamera.display = this.cameraService.display;
    exportCamera.container = new PIXI.Container();
    exportCamera.container.sortableChildren = true;

    const graphics = new PIXI.Graphics();
    exportCamera.container.addChild(graphics);

    //graphics.beginFill(0x00000000);
    //graphics.drawRect(0, 0, thumbnailSize, thumbnailSize);
    //graphics.endFill();

    // The rocket-interior facade, under the buildings — its containers carry
    // the lowest zIndex in this sortable scratch container.
    new DrawRocketInterior(this.drawPixi, exportCamera.container).draw(
      rocketInterior,
      clone,
      exportCamera,
      { width: thumbnailSize, height: thumbnailSize },
      rocketOrigin,
    );

    // Dig cells, between the hull and the buildings by zIndex.
    new DrawDigOverlay(this.drawPixi, exportCamera.container).draw(
      clone.digCommands,
      exportCamera,
    );

    clone.blueprintItems.map((item) => {
      item.updateTileables(clone);
      item.drawPixi(exportCamera, this.drawPixi);
    });

    // World-note pins are saved content now, so the stored thumbnail should
    // show them too. This snapshot has its own scratch container (never the
    // app stage), so the overlay must render into it explicitly. Notes,
    // Planning Tool shapes and terrain each carry the zIndex that gives the
    // editor's order (buildings < notes < shapes < terrain).
    new DrawTerrainOverlay(this.drawPixi, exportCamera.container).draw(
      clone.terrainFeatures,
      exportCamera,
      null,
    );
    new DrawPlanningOverlay(this.drawPixi, exportCamera.container).draw(
      clone.planningToolShapes,
      exportCamera,
    );
    new DrawNotesOverlay(this.drawPixi, exportCamera.container).draw(
      clone.worldNotes,
      exportCamera,
      null,
    );

    const brt = new PIXI.BaseRenderTexture({
      width: thumbnailSize,
      height: thumbnailSize,
      scaleMode: PIXI.SCALE_MODES.LINEAR,
    });
    const rt = new PIXI.RenderTexture(brt);

    this.drawPixi.pixiApp.renderer.render(exportCamera.container, rt, false);
    this.drawPixi.pixiApp.renderer.extract.canvas(rt).toBlob((blob) => {
      const reader = new FileReader();
      reader.onload = () => {
        this.blueprintService.thumbnail = reader.result as string;
      };
      reader.readAsDataURL(blob!);

      /*
      // Test download
      let a = document.createElement('a');
        document.body.append(a);
        a.download = ComponentCanvasComponent.downloadFile;
        a.href = URL.createObjectURL(blob);
        a.click();
        a.remove();
      */
    });
  }

  // The three below resolve to false when some of the art could not be loaded,
  // and so is missing from the images.

  /** Downloads the selected overlays, in one zip. */
  async saveImages(exportOptions: ExportImageOptions): Promise<boolean> {
    const { images, complete } = await this.renderImages(exportOptions);
    const zip = new JSZip();
    for (const { filename, blob } of images) zip.file(filename, blob);
    await this.downloadZip(zip, "export.zip");
    return complete;
  }

  /** Downloads the first selected overlay, as a png. */
  async saveImage(exportOptions: ExportImageOptions): Promise<boolean> {
    const { images, complete } = await this.renderImages(exportOptions);
    this.downloadBlob(images[0].blob, images[0].filename);
    return complete;
  }

  /**
   * Puts the first selected overlay on the clipboard, as a png. Rejects with a
   * ClipboardError when the copy itself is what failed.
   */
  async copyImage(exportOptions: ExportImageOptions): Promise<boolean> {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write)
      throw new ClipboardError("Clipboard API unavailable");

    // Handed over while still pending: Safari only honours a write that starts
    // inside the click.
    const rendering = this.renderImages(exportOptions);
    const png = rendering.then(({ images }) => images[0].blob);
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": png }),
      ]);
    } catch (error) {
      // The write also fails when the image does: that error comes first.
      await png;
      throw new ClipboardError(String(error));
    }
    return (await rendering).complete;
  }

  private async renderImages(exportOptions: ExportImageOptions): Promise<{
    images: { filename: string; blob: Blob }[];
    complete: boolean;
  }> {
    const clone = this.blueprint.clone();
    if (clone.blueprintItems.length == 0)
      throw new Error("No buildings to export");

    const rocketInterior = this.blueprintService.metadata.rocketInterior;
    const rocketOrigin = this.blueprintService.metadata.rocketInteriorOrigin;
    const rocketPlacement =
      rocketInterior != null
        ? placeRocketInterior(rocketInterior, clone, rocketOrigin)
        : null;
    const boundingBox = expandBoundsForRocketInterior(
      clone.getBoundingBox(),
      rocketPlacement,
    );
    const topLeft = boundingBox[0];
    const bottomRight = boundingBox[1];

    // Copied: the dialog can change its selection while images load.
    const overlays = [...exportOptions.selectedOverlays];
    const tileSize = exportOptions.pixelsPerTile;
    const totalTileSize = new Vector2(
      bottomRight.x - topLeft.x + 3,
      bottomRight.y - topLeft.y + 3,
    );
    const sizeInPixels = new Vector2(
      totalTileSize.x * tileSize,
      totalTileSize.y * tileSize,
    );

    const exportCamera = new CameraService(this.drawPixi.getNewContainer());
    exportCamera.setHardZoom(tileSize);
    exportCamera.cameraOffset = new Vector2(-topLeft.x + 1, bottomRight.y + 1);
    exportCamera.container = new PIXI.Container();
    exportCamera.container.sortableChildren = true;

    // Under everything else: background buildings and dig cells have a
    // negative zIndex, and a background left at 0 would cover them.
    const graphics = new PIXI.Graphics();
    graphics.zIndex = DrawRocketInterior.BACKDROP_Z;
    exportCamera.container.addChild(graphics);

    // Pipe contents are painted on a graphics shared by all the pipes, which
    // for the editor belongs to the live canvas. The export brings its own, at
    // the same depth, so they land in the image.
    const pipeContents = new PIXI.Graphics();
    pipeContents.zIndex = ZIndex.LiquidConduits + 100 + 1;
    exportCamera.container.addChild(pipeContents);
    const exportPixi: PixiUtil = Object.create(this.drawPixi, {
      getUtilityGraphicsFront: { value: () => pipeContents },
    });

    // With a rocket interior the star field is the background instead.
    if (rocketPlacement == null) {
      graphics.beginFill(
        exportOptions.blueprintBackground ? BLUEPRINT_GROUND : SOLID_GROUND,
      );
      graphics.drawRect(0, 0, sizeInPixels.x, sizeInPixels.y);
      graphics.endFill();
    }

    // Over the background or the star field, under everything else, as in the
    // editor.
    if (exportOptions.gridLines) {
      const grid = new PIXI.Graphics();
      grid.zIndex = DrawRocketInterior.BACKDROP_Z + 1;
      drawGridLines(grid, exportCamera, sizeInPixels.x, sizeInPixels.y);
      exportCamera.container.addChild(grid);
    }

    // World-note pins are saved content now, so downloaded exports should
    // show them too — same reasoning as updateThumbnail(). One overlay
    // instance is reused across every selected overlay pass below: notes
    // don't change with the overlay, and DrawNotesOverlay already skips
    // recomputing markers when the note array is unchanged. Notes,
    // Planning Tool shapes and terrain each carry the zIndex that gives the
    // editor's order (buildings < notes < shapes < terrain).
    const terrainOverlay = new DrawTerrainOverlay(
      this.drawPixi,
      exportCamera.container,
    );
    const notesOverlay = new DrawNotesOverlay(
      this.drawPixi,
      exportCamera.container,
    );
    const planningOverlay = new DrawPlanningOverlay(
      this.drawPixi,
      exportCamera.container,
    );
    const rocketOverlay = new DrawRocketInterior(
      this.drawPixi,
      exportCamera.container,
    );
    // Between the hull and the buildings by zIndex, like the thumbnail.
    const digOverlay = new DrawDigOverlay(
      this.drawPixi,
      exportCamera.container,
    );

    const drawOverlay = (overlay: Overlay) => {
      exportCamera.overlay = overlay;

      // Under the buildings; follows the overlay like they do.
      rocketOverlay.draw(
        rocketInterior,
        clone,
        exportCamera,
        { width: sizeInPixels.x, height: sizeInPixels.y },
        rocketOrigin,
      );
      digOverlay.draw(clone.digCommands, exportCamera);

      // An item restyles itself (opacity, depth) only when told the overlay
      // changed. The editor does that from its camera subscription; without
      // it every image would keep the look of the first one.
      pipeContents.clear();
      clone.blueprintItems.forEach((item) => {
        item.cameraChanged(exportCamera);
        item.updateTileables(clone);
        item.drawPixi(exportCamera, exportPixi);
      });

      terrainOverlay.draw(clone.terrainFeatures, exportCamera, null);
      planningOverlay.draw(clone.planningToolShapes, exportCamera);
      notesOverlay.draw(clone.worldNotes, exportCamera, null);

      // Same tie-break as the editor, whatever overlays came before.
      stableSortChildren(exportCamera.container);
    };

    const renderOverlay = (overlay: Overlay) => {
      drawOverlay(overlay);

      const brt = new PIXI.BaseRenderTexture({
        width: sizeInPixels.x,
        height: sizeInPixels.y,
        scaleMode: PIXI.SCALE_MODES.LINEAR,
      });
      const rt = new PIXI.RenderTexture(brt);

      let canvas: HTMLCanvasElement;
      try {
        this.drawPixi.pixiApp.renderer.render(
          exportCamera.container,
          rt,
          false,
        );
        canvas = this.drawPixi.pixiApp.renderer.extract.canvas(rt);
      } finally {
        // The canvas has its own copy of the pixels.
        rt.destroy(true);
      }
      const filename = "export_" + DrawHelpers.overlayString[overlay] + ".png";
      return new Promise<{ filename: string; blob: Blob }>((resolve, reject) =>
        // No blob when the image is too large for the browser.
        canvas.toBlob((blob) =>
          blob != null
            ? resolve({ filename, blob })
            : reject(new Error("Could not encode " + filename)),
        ),
      );
    };

    // An image is fetched the first time something draws it, and the port
    // icons of an overlay the user never opened have not been. Draw every
    // overlay once so that all are asked for, then render when they are in.
    overlays.forEach(drawOverlay);
    const loading = waitForTextures(exportCamera.container);
    const complete = loading == null || (await loading);
    return { images: await Promise.all(overlays.map(renderOverlay)), complete };
  }

  drawAll() {
    //console.log(this.running);
    //console.log('tick');
    // Check that we're still running.
    if (!this.running) {
      return;
    }

    // Whole page dimensions
    this.width = window.innerWidth;
    this.height = window.innerHeight;

    //console.log('tick');
    // TODO ugly
    //if (this.canvasRef == null) return;

    //console.log(this.divCalcHeight.nativeElement.offsetHeight)

    //this.canvasRef.nativeElement.height = 500;

    //this.canvasRef.nativeElement.height = this.divCalcHeight.nativeElement.offsetHeight - 7;

    // Assigning a canvas's width or height resets its drawing buffer even
    // when the value is unchanged, so only touch them on a real resize.
    const canvas: HTMLCanvasElement = this.canvasRef.nativeElement;
    const targetWidth = this.forceSize ? this.forcedSize.x : window.innerWidth;
    const targetHeight = this.forceSize
      ? this.forcedSize.y
      : window.innerHeight;
    if (canvas.width != targetWidth) canvas.width = targetWidth;
    if (canvas.height != targetHeight) canvas.height = targetHeight;
    if (
      this.cameraService.viewportSize == null ||
      this.cameraService.viewportSize.x != targetWidth ||
      this.cameraService.viewportSize.y != targetHeight
    )
      this.cameraService.viewportSize = new Vector2(targetWidth, targetHeight);

    this.cameraService.updateZoom();

    //console.log('tick');
    //this.drawAbstraction.Init(this.canvasRef, this);

    //let ctx: CanvasRenderingContext2D = this.canvasRef.nativeElement.getContext('2d');

    this.drawPixi.clearGraphics();

    // The rocket-interior facade, when the open blueprint has one: drawn
    // first, under the grid and the buildings. It replaces the flat
    // background fill (the star field is opaque); the grid lines still draw
    // over it so the editor stays an editor.
    const rocketInterior = this.drawRocketInterior.draw(
      this.blueprintService.metadata.rocketInterior,
      this.blueprint,
      this.cameraService,
      { width: this.width, height: this.height },
      this.blueprintService.metadata.rocketInteriorOrigin,
    );

    //if (this.cameraService.visualization == Visualization.temperature) this.drawPixi.FillRect(0x909090, 0, 0, this.width, this.height);
    if (rocketInterior != null) {
      // no fill: the backdrop is the background
    } else if (this.cameraService.display == Display.blueprint)
      this.drawPixi.FillRect(BLUEPRINT_GROUND, 0, 0, this.width, this.height);
    else this.drawPixi.FillRect(SOLID_GROUND, 0, 0, this.width, this.height);

    drawGridLines(
      this.drawPixi.backGraphics,
      this.cameraService,
      this.width,
      this.height,
    );

    if (this.blueprint != null) {
      const buildTool = this.toolService.buildTool;
      const buildCandidate = buildTool?.templateItemToBuild;
      drawAreaOfEffects(
        this.drawPixi,
        this.blueprint.blueprintItems,
        buildCandidate,
        buildTool?.visible ?? false,
        this.cameraService,
      );

      for (const templateItem of this.blueprint.blueprintItems) {
        //templateItem.updateTileables(this.blueprint);
        this.drawPixi.drawTemplateItem(templateItem, this.cameraService);
        //templateItem.draw(ctx, this.camera);
      }

      this.toolService.draw(this.drawPixi, this.cameraService);

      // Dig cells. At rest they sit under the buildings: a capture carries a
      // dig on every empty cell of its selection, and over the buildings
      // that would hatch the whole picture. While the Dig tool is active
      // they draw on top instead, so a dig painted under a building can
      // still be seen and erased. The visibility toggle is view-only and
      // live-editor-only, like the terrain and note toggles below.
      const digTool = this.toolService.digTool;
      const digs = this.blueprint.digCommands;
      if (!this.forceSize && !digTool.showDigCommands) {
        this.drawDigOverlay.clear();
        this.drawDigOverlayOnTop.clear();
      } else if (!this.forceSize && digTool.visible) {
        this.drawDigOverlay.clear();
        this.drawDigOverlayOnTop.draw(digs, this.cameraService);
      } else {
        this.drawDigOverlayOnTop.clear();
        this.drawDigOverlay.draw(digs, this.cameraService);
      }
      if (!this.forceSize)
        this.drawDigSelection.draw(
          this.digSelection.selected,
          this.cameraService,
        );

      // Planning Tool cells are blueprint content, so include them in the
      // editor, thumbnails, and exported images.
      this.drawPlanningOverlay.draw(
        this.blueprint.planningToolShapes,
        this.cameraService,
      );

      // Room overlay: cavity tints + labels above everything. Only the main
      // editor canvas drives detection activity — export/thumbnail canvases
      // (forceSize) never show the Room overlay and must not fight the flag.
      if (!this.forceSize) {
        const roomOverlayActive = this.cameraService.overlay == Overlay.Room;
        this.roomDetectionService.active = roomOverlayActive;
        if (roomOverlayActive)
          this.drawRoomOverlay.draw(
            this.roomDetectionService.result,
            this.cameraService,
          );
        else this.drawRoomOverlay.clear();
      }

      // World-note pins are saved blueprint content now (not editor-only
      // decoration), so they must draw on export/thumbnail canvases too, like
      // the Planning Tool overlay above. forceSize canvases never have a
      // selection to highlight. The visibility toggle is a view-only concern
      // (mirrors the terrain toggle below), so it hides the layer here rather
      // than anywhere near what gets stored or exported — and only in the
      // live editor, so a hidden layer never silently omits itself from an
      // export.
      if (!this.forceSize && !this.worldNoteService.visible) {
        this.drawNotesOverlay.clear();
        this.drawNotesOverlay.requestMarkers(this.blueprint.worldNotes);
      } else
        this.drawNotesOverlay.draw(
          this.blueprint.worldNotes,
          this.cameraService,
          this.forceSize ? null : this.worldNoteService.selected,
        );

      // Terrain annotations are saved blueprint content too. The visibility
      // toggle is a view-only concern, so it hides the layer here rather than
      // anywhere near what gets stored or exported — and only in the live
      // editor, so a hidden layer never silently omits itself from an export.
      if (!this.forceSize && !this.terrainService.visible)
        this.drawTerrainOverlay.clear();
      else
        this.drawTerrainOverlay.draw(
          this.blueprint.terrainFeatures,
          this.cameraService,
          this.forceSize ? null : this.terrainService.selected,
        );
    }

    if (this.pendingRenderMetric != null) this.checkRenderMetric();

    this.followCameraWithHoverCard();

    if (this.cameraService.triggerSortChildren) {
      this.drawPixi.sortChildren();
      this.blueprint.sortChildren();
      this.cameraService.triggerSortChildren = false;
    }

    // Schedule next
    //requestAnimationFrame(() => this.drawAll());
  }

  animateAll() {
    this.cameraService.updateAnimations(this.drawPixi.pixiApp.ticker.elapsedMS);
  }

  drawBlueprintLine(
    ctx: CanvasRenderingContext2D,
    xStart: number,
    yStart: number,
    xEnd: number,
    yEnd: number,
    lineWidth: number,
    alpha: number,
  ) {
    const offset: number = (lineWidth % 2) / 2;

    ctx.beginPath();
    ctx.moveTo(Math.floor(xStart) + offset, Math.floor(yStart) + offset);
    ctx.strokeStyle = "rgba(255,255,255, " + alpha + ")";
    ctx.lineWidth = lineWidth;
    ctx.lineTo(Math.floor(xEnd) + offset, Math.floor(yEnd) + offset);
    ctx.stroke();
  }

  cameraChanged(camera: CameraService) {
    if (this.blueprint != null)
      for (const blueprintItem of this.blueprint.blueprintItems)
        blueprintItem.cameraChanged(camera);

    if (
      this.toolService != null &&
      this.toolService.buildTool != null &&
      this.toolService.buildTool.templateItemToBuild != null
    )
      this.toolService.buildTool.templateItemToBuild.cameraChanged(camera);
  }
}
