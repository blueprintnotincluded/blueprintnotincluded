import { HttpClient } from "@angular/common/http";
import {
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  Renderer2,
  ViewChild,
} from "@angular/core";
// Library imports
import { ActivatedRoute, Params, Router, UrlSegment } from "@angular/router";
import { readZipText } from "../../common/zip-text";
import { MessageService } from "primeng/api";
import {
  BBuilding,
  Blueprint,
  BSpriteInfo,
  BSpriteModifier,
  BuildableElement,
  BuildMenuCategory,
  BuildMenuItem,
  BuildingSkin,
  CameraService,
  GameItem,
  ImageSource,
  OniItem,
  Overlay,
  SpriteInfo,
  TerrainFeature,
  SpriteModifier,
  Vector2,
  dlcLabel,
  rocketStackWarnings,
  unpackDatabase,
} from "../../../../../../lib/index";
import { describeRocketStackWarnings } from "../../utils/rocket-stack-messages";
import { ToolType } from "../../common/tools/tool";
import { AuthenticationService } from "../../services/authentification-service";
import {
  BlueprintService,
  ExportImageOptions,
  IObsBlueprintChanged,
} from "../../services/blueprint-service";
import { GameStringService } from "../../services/game-string-service";
import { BuildMenuService } from "../../services/build-menu.service";
import { KeyboardShortcutService } from "../../services/keyboard-shortcut.service";
import { KeybindingService } from "../../services/keybinding.service";
import {
  ShortcutAction,
  ShortcutActionId,
} from "../../keybindings/shortcut-actions";
import { ToolService } from "../../services/tool-service";
import { UserService } from "../../services/user-service";
import {
  describeAge,
  UnsavedWorkService,
  UnsavedWorkSnapshot,
} from "../../services/unsaved-work.service";
import { PendingImportService } from "../../services/pending-import.service";
import {
  ClipboardError,
  ComponentCanvasComponent,
} from "../component-canvas/component-canvas.component";
import {
  BrowseData,
  MenuCommand,
  MenuCommandType,
} from "../component-menu/component-menu.component";
import { ComponentSaveDialogComponent } from "../dialogs/component-save-dialog/component-save-dialog.component";
import { DialogAboutComponent } from "../dialogs/dialog-about/dialog-about.component";
import { DialogKeybindingsComponent } from "../dialogs/dialog-keybindings/dialog-keybindings.component";
import { DialogBrowseComponent } from "../dialogs/dialog-browse/dialog-browse.component";
import { DialogExportImagesComponent } from "../dialogs/dialog-export-images/dialog-export-images.component";
import { DialogShareUrlComponent } from "../dialogs/dialog-share-url/dialog-share-url.component";
import { FeedbackDialogComponent } from "../dialogs/feedback-dialog/feedback-dialog.component";
import { DialogImportStringComponent } from "../dialogs/dialog-import-string/dialog-import-string.component";
import { ComponentSideBuildToolComponent } from "../side-bar/build-tool/build-tool.component";
import { ComponentSideSelectionToolComponent } from "../side-bar/selection-tool/selection-tool.component";
import { DATABASE_ZIP_PATH } from "../../../generated/database-zip";

/*
TODO Feature List before release :

 * Filter author on browse
 * Toast on blueprint error, nb item skipped
 * save camera offset and zoom on save + shared code on save
 *

 Less important stuff :
 * Unify returns in backend
 * dragBuild is not used
 * build drag on move with keyboard
 *
 *

*/

@Component({
  selector: "app-component-blueprint-parent",
  templateUrl: "./component-blueprint-parent.component.html",
  styleUrls: ["./component-blueprint-parent.component.css"],
  providers: [MessageService],
  standalone: false,
})
export class ComponentBlueprintParentComponent
  implements OnInit, OnDestroy, IObsBlueprintChanged
{
  @ViewChild("canvas", { static: true })
  canvas!: ComponentCanvasComponent;

  @ViewChild("buildTool", { static: false })
  buildTool!: ComponentSideBuildToolComponent;

  @ViewChild("saveDialog", { static: false })
  saveDialog!: ComponentSaveDialogComponent;

  @ViewChild("browseDialog", { static: false })
  browseDialog!: DialogBrowseComponent;

  @ViewChild("exportImagesDialog", { static: false })
  exportImagesDialog!: DialogExportImagesComponent;

  @ViewChild("shareUrlDialog", { static: false })
  shareUrlDialog!: DialogShareUrlComponent;

  @ViewChild("aboutDialog")
  aboutDialog!: DialogAboutComponent;

  @ViewChild("keybindingsDialog", { static: false })
  keybindingsDialog!: DialogKeybindingsComponent;

  @ViewChild("feedbackDialog", { static: false })
  feedbackDialog!: FeedbackDialogComponent;

  @ViewChild("importStringDialog", { static: false })
  importStringDialog!: DialogImportStringComponent;

  // The left ui panel is not static, because when in a iframe we don't load it
  @ViewChild("sidePanel", { static: false })
  sidePanel!: ElementRef;

  @ViewChild("selectionTool", { static: false })
  selectionTool!: ComponentSideSelectionToolComponent;

  public readonly ToolType = ToolType;
  public readonly ShortcutAction = ShortcutAction;

  constructor(
    private messageService: MessageService,
    private route: ActivatedRoute,
    private authService: AuthenticationService,
    private blueprintService: BlueprintService,
    public toolService: ToolService,
    private renderer: Renderer2,
    private http: HttpClient,
    public gameStringService: GameStringService,
    private shortcutService: KeyboardShortcutService,
    public keybindings: KeybindingService,
    private userService: UserService,
    private unsavedWork: UnsavedWorkService,
    private pendingImport: PendingImportService,
    private router: Router,
    public buildMenuService: BuildMenuService,
  ) {}

  // Undone on destroy: shortcut registrations and window listeners
  private teardowns: (() => void)[] = [];

  get showElementReport() {
    if (CameraService.cameraService == null) return false;
    else return CameraService.cameraService.showElementReport;
  }

  get showTemperatureScale() {
    if (CameraService.cameraService == null) return false;
    else return CameraService.cameraService.showTemperatureScale;
  }

  get scissorsDisabled() {
    return this.toolService.scissorsDisabled;
  }

  forceSize: boolean = false;
  forcedSize: Vector2 = Vector2.zero();

  ngOnInit() {
    this.route.params.subscribe((params: Params): void => {
      const width = Number(params.width);
      const height = Number(params.height);
      if (Number.isInteger(width) && Number.isInteger(height)) {
        this.forceSize = true;
        this.forcedSize = new Vector2(width, height);
      } else this.forceSize = false;
    });

    SpriteModifier.init();
    OniItem.init();
    ImageSource.init();
    SpriteInfo.init();
    BuildMenuCategory.init();
    BuildMenuItem.init();
    BuildableElement.init();

    this.blueprintService.subscribeBlueprintChanged(this);
    this.blueprintService.subscribeImportError(this.onImportError);
    this.blueprintService.subscribeNotFound(this.onNotFound);

    this.requestRouteBlueprintEarly();

    this.fetchDatabase().then(() => {
      if (!this.forceSize) {
        this.buildTool.oniItemsLoaded();
        this.buildMenuService.load();
        // "load" has long fired when the editor is reached in-app.
        this.resizeTools();
      }

      this.route.url.subscribe((url: UrlSegment[]) => {
        if (url != null && url.length > 0 && url[0].path == "browse") {
          this.browseDialog.showDialog();
        } else if (url != null && url.length > 0 && url[0].path == "about") {
          this.aboutDialog.visible = true;
        } else if (
          url != null &&
          url.length > 1 &&
          url[0].path == "openfromurl"
        ) {
          this.blueprintService.loadUrlBlueprint(url[1].path);
        }
      });

      this.route.params.subscribe((params: Params): void => {
        const routeId: string | null = params.id ?? null;
        if (!this.started) {
          this.started = true;
          this.startEditor(routeId);
        } else if (routeId != null) {
          // In-tab navigation to another saved blueprint (browse dialog,
          // details page): never a confirm, the URL has already moved. The
          // slot is left behind and offered back instead.
          this.unsavedWork.release();
          this.blueprintService.openBlueprintFromId(routeId);
          this.offerUnsavedWork(this.unsavedWork.peek(), routeId);
        }
      });
    }); /*
      .catch((error) => {
        this.messageService.add({
          severity: 'error',
          summary: $localize`Error loading database`,
          detail: error,
          sticky: true
        });
      });
    */
    this.teardowns.push(
      this.renderer.listen("window", "load", () => {
        this.resizeTools();
      }),
      this.renderer.listen("window", "resize", () => {
        this.resizeTools();
      }),
    );

    this.registerShortcuts();
  }

  resizeTools() {
    if (!this.forceSize) {
      const sidePanelPosition: number =
        this.sidePanel.nativeElement.getBoundingClientRect().y;
      this.selectionTool.setMaxHeight(sidePanelPosition);
      this.buildMenuService.navBottom = sidePanelPosition;
    }
  }

  ngOnDestroy() {
    this.blueprintService.unsubscribeBlueprintChanged(this);
    this.blueprintService.unsubscribeImportError(this.onImportError);
    this.blueprintService.unsubscribeNotFound(this.onNotFound);
    for (const teardown of this.teardowns) teardown();
    this.teardowns = [];
  }

  // A /b/:id link to a blueprint that is gone: say so rather than leave an
  // empty editor unexplained
  private onNotFound = () => {
    this.messageService.add({
      severity: "warn",
      summary: $localize`Blueprint not found.`,
    });
  };

  // File-upload imports fail inside a FileReader callback — the service
  // surfaces them here so the user sees more than a console line
  private onImportError = (_error: unknown) => {
    this.messageService.add({
      severity: "error",
      summary: $localize`Could not import blueprint`,
      detail: $localize`The file is not a valid .blueprint file or blueprint share string`,
    });
  };

  blueprintChanged(blueprint: Blueprint) {
    this.loadTemplateIntoCanvas(blueprint);
  }

  // ─── Unsaved work recovery ──────────────────────────────────────────────

  private started = false;
  static readonly recoveryToastKey = "unsaved-work";

  // What the editor opens with, decided once the game database is loaded
  // (a snapshot cannot be imported before it). Three sources, in order:
  //  - the blueprint still in memory: the singleton service outlives this
  //    component, so the login round-trip and a trip to /discover and back
  //    come home to the same canvas, storage or not;
  //  - the recovery slot in localStorage, for a closed tab or a reload;
  //  - the route's saved blueprint, which always wins when there is one.
  // A slot that cannot be resumed here is offered back, never silently
  // dropped: see offerUnsavedWork.
  private startEditor(routeId: string | null) {
    try {
      this.chooseStartingContent(routeId);
    } finally {
      // An early request nothing opened (the route changed while the database
      // loaded) must not answer a later open with what the server said then.
      this.blueprintService.discardEarlyBlueprintRequest();
    }
  }

  // Ask for the route's blueprint while the game database downloads: the two
  // are independent requests, and the blueprint used to wait for the database
  // (and, before that, the string map) before it was even asked for. Skipped
  // in the one case startEditor opens something else for a route id, the tab's
  // own unsaved edits to the same blueprint. openBlueprintFromId picks the
  // response up.
  private requestRouteBlueprintEarly() {
    const routeId: string | null = this.route.snapshot.params["id"] ?? null;
    if (routeId == null) return;
    if (!this.forceSize) {
      const snapshot = this.unsavedWork.peek();
      if (
        snapshot != null &&
        this.unsavedWork.owns(snapshot) &&
        snapshot.id === routeId
      )
        return;
    }
    this.blueprintService.requestBlueprintEarly(routeId);
  }

  private chooseStartingContent(routeId: string | null) {
    if (this.forceSize) {
      if (routeId != null) this.blueprintService.openBlueprintFromId(routeId);
      return;
    }
    const snapshot = this.unsavedWork.peek();
    const owned = this.unsavedWork.owns(snapshot);

    if (routeId == null) {
      if (this.blueprintService.blueprint.blueprintItems.length > 0) {
        this.restoreFromMemory();
        if (snapshot != null && !owned)
          this.offerUnsavedWork(snapshot, routeId);
      } else if (snapshot != null) {
        this.resumeUnsavedWork(snapshot);
      }
      this.openSaveDialogIfRequested();
      this.importPendingIfAny();
      return;
    }

    if (snapshot != null && owned && snapshot.id === routeId) {
      // Same tab reloaded on the blueprint it was editing (F5, a locale
      // switch): the edits are more recent than the server, so just carry on
      this.resumeUnsavedWork(snapshot);
      return;
    }
    if (owned) this.unsavedWork.release();
    this.blueprintService.openBlueprintFromId(routeId);
    this.offerUnsavedWork(snapshot, routeId);
  }

  private restoreFromMemory() {
    // The canvas copies into the service's blueprint, so the source must be
    // a copy of it; and redrawing is not an edit, so no undo state for it
    const copy = this.blueprintService.blueprint.clone();
    this.blueprintService.suppressChanges = true;
    try {
      this.loadTemplateIntoCanvas(copy);
    } finally {
      this.blueprintService.suppressChanges = false;
    }
  }

  private resumeUnsavedWork(snapshot: UnsavedWorkSnapshot) {
    this.blueprintService.resumeUnsavedWork(snapshot);
    this.messageService.clear(
      ComponentBlueprintParentComponent.recoveryToastKey,
    );
    this.messageService.add({
      key: ComponentBlueprintParentComponent.recoveryToastKey,
      severity: "info",
      summary: $localize`Restored your unsaved work`,
      detail: $localize`From ${describeAge(snapshot.savedAt)}:age:. It is not saved to the site yet.`,
      data: { actions: ["discard"] },
      sticky: true,
    });
  }

  // The slot holds work this editor is not showing. Same blueprint: offer
  // to swap the edits in. Different one: offer a new tab, so the blueprint
  // just opened here is never mangled. Discard is always available.
  private offerUnsavedWork(
    snapshot: UnsavedWorkSnapshot | null,
    routeId: string | null,
  ) {
    if (snapshot == null) return;
    const sameBlueprint = snapshot.id != null && snapshot.id === routeId;
    this.messageService.clear(
      ComponentBlueprintParentComponent.recoveryToastKey,
    );
    this.messageService.add({
      key: ComponentBlueprintParentComponent.recoveryToastKey,
      severity: "warn",
      summary: sameBlueprint
        ? $localize`You have unsaved changes to this blueprint`
        : $localize`You have unsaved work`,
      detail: $localize`"${snapshot.name}:name:", from ${describeAge(snapshot.savedAt)}:age:.`,
      data: { actions: [sameBlueprint ? "resume" : "newTab", "discard"] },
      sticky: true,
    });
  }

  // Toast buttons (see the template's recovery toast)
  recoveryAction(action: string) {
    this.messageService.clear(
      ComponentBlueprintParentComponent.recoveryToastKey,
    );
    const snapshot = this.unsavedWork.peek();
    if (action === "discard") {
      this.unsavedWork.discard();
    } else if (action === "newTab") {
      // The new tab resumes the slot on its own (startEditor, no route id)
      window.open("/editor", "_blank");
    } else if (action === "resume" && snapshot != null) {
      this.resumeUnsavedWork(snapshot);
    }
  }

  // ─── Saving while logged out ────────────────────────────────────────────

  loginPromptVisible = false;

  // Park the work and go log in; the login page brings the user straight
  // back here with the save dialog open.
  goToLogin() {
    this.loginPromptVisible = false;
    // The in-app round trip keeps the blueprint in memory regardless; the
    // stash is what survives a reload or a closed tab in the meantime
    if (!this.blueprintService.stashForLogin())
      this.messageService.add({
        severity: "warn",
        summary: $localize`Your work could not be kept in this browser`,
        detail: $localize`It stays as long as this tab is open. Download it first if you want to be safe.`,
        sticky: true,
      });
    this.router.navigate(["/login"], {
      queryParams: { returnTo: "/editor?save=1" },
    });
  }

  // A share string or .blueprint parked by the Discover page's "Open a
  // blueprint" box (PendingImportService). Runs after the in-memory /
  // recovery-slot restore on purpose: the import goes through the same
  // discard-unsaved-work confirmation as a paste in the editor, so work
  // that was here first is never silently replaced — and a declined
  // confirmation leaves it on the canvas.
  private importPendingIfAny() {
    const text = this.pendingImport.take();
    if (text == null) return;
    this.blueprintService
      .openBlueprintFromShareString(text)
      .catch((error: unknown) => this.onImportError(error));
  }

  private openSaveDialogIfRequested() {
    if (this.route.snapshot.queryParams["save"] == null) return;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { save: null },
      queryParamsHandling: "merge",
      replaceUrl: true,
    });
    if (this.blueprintService.blueprint.blueprintItems.length > 0)
      this.saveBlueprint();
  }

  database: any;
  fetchDatabase(): Promise<any> {
    const promise = new Promise((resolve, reject) => {
      // Start comment here
      this.http
        .get(DATABASE_ZIP_PATH, {
          responseType: "arraybuffer",
        })
        .subscribe((data) => {
          // Not JSZip: it took 500-700 ms to hand these two over (zip-text.ts)
          readZipText(data, ["database.json", "strings.json"])
            .then(async ([text, stringsText]) => {
              {
                // The names for what the database lists travel in the same
                // zip (frontend/scripts/editor-strings.js). They were a
                // separate 525 KB download that start-up waited on.
                this.gameStringService.load(JSON.parse(stringsText));

                // The file leaves default values out of its records; unpacked
                // once here so this.database (the repack tools read it) holds
                // full records too. The loaders below would fill them either way.
                const json: any = unpackDatabase(JSON.parse(text));

                this.database = json;

                const elements: BuildableElement[] = json.elements;
                for (const e of elements) {
                  e.name = await this.gameStringService.getStrOr(
                    `STRINGS.ELEMENTS.${e.id.toUpperCase()}.NAME`,
                    e.name,
                  );
                }
                BuildableElement.load(elements);

                const buildMenuCategories: BuildMenuCategory[] =
                  json.buildMenuCategories;
                for (const bm of buildMenuCategories) {
                  bm.categoryShowName = await this.gameStringService.getStrOr(
                    `STRINGS.UI.BUILDCATEGORIES.${bm.categoryName.toUpperCase()}.NAME`,
                    bm.categoryName,
                  );
                }
                BuildMenuCategory.load(buildMenuCategories);

                const buildMenuItems: BuildMenuItem[] = json.buildMenuItems;
                BuildMenuItem.load(buildMenuItems);

                const uiSprites: BSpriteInfo[] = json.uiSprites;
                SpriteInfo.load(uiSprites);

                const spriteModifiers: BSpriteModifier[] = json.spriteModifiers;
                SpriteModifier.load(spriteModifiers);

                const buildings: BBuilding[] = json.buildings;
                for (const b of buildings) {
                  // Falls back to the catalogue name, which the element and category
                  // loops above already did and this one did not: an unresolved key
                  // wrote `undefined` straight over a name the database was carrying
                  // correctly. Every modded building hits that path, since no mod
                  // writes into Klei's po_string.json.
                  b.name = await this.gameStringService.getStrOr(
                    `STRINGS.BUILDINGS.PREFABS.${b.prefabId.toUpperCase()}.NAME`,
                    b.name,
                  );
                }
                OniItem.load(buildings);

                // Terrain-feature catalogue (geysers/vents/volcanoes). Names are
                // already plain text in the database, so unlike buildings and
                // elements there is no per-entry string lookup to do here.
                TerrainFeature.init();
                TerrainFeature.load(json.terrainFeatures);

                // What receptacles hold (seeds, eggs, pedestal items) and the
                // skins and artworks buildings wear. Plain-text names, like the
                // terrain catalogue. Loading the skins registers one image URL
                // each and fetches nothing: a skin's art is requested the first
                // time a building on the canvas wears it.
                GameItem.init();
                GameItem.load(json.items);
                BuildingSkin.init();
                BuildingSkin.load(json.skins);

                resolve(0);
              }
            })
            .catch((error) => {
              reject(error);
            });
        });
      // End comment here

      /*
      // Dead code: direct JSON fetch, replaced by the zip approach above.
      // The loose database.json in frontend/src/assets/database/ is a legacy copy
      // of database-repack.json and is NOT the same file that lives inside the zip.
      // The zip is now generated from database-2024.json (frontend/scripts/build-database-zip.js)
      // under a content-hashed name the generated DATABASE_ZIP_PATH carries.
      fetch("/assets/database/database.json")
        .then(response => { return response.json(); })
        .then(json => {

          this.database = json;

          let elements: BuildableElement[] = json.elements;
          BuildableElement.load(elements);

          let buildMenuCategories: BuildMenuCategory[] = json.buildMenuCategories;
          BuildMenuCategory.load(buildMenuCategories);

          let buildMenuItems: BuildMenuItem[] = json.buildMenuItems;
          BuildMenuItem.load(buildMenuItems);

          let uiSprites: BSpriteInfo[] = json.uiSprites;
          SpriteInfo.load(uiSprites)

          let spriteModifiers: BSpriteModifier[] = json.spriteModifiers;
          SpriteModifier.load(spriteModifiers);

          let buildings: BBuilding[] = json.buildings;
          OniItem.load(buildings);

          resolve(0);
      })
      .catch((error) => {
        reject(error);
      });
      // End comment here
      */
    });

    return promise;
  }

  menuCommand(menuCommand: MenuCommand) {
    if (menuCommand.type == MenuCommandType.newBlueprint)
      this.blueprintService.newBlueprint();
    else if (menuCommand.type == MenuCommandType.browseBlueprints)
      this.browseBlueprints(menuCommand.data);
    else if (menuCommand.type == MenuCommandType.about)
      this.aboutDialog.toggleDialog();
    else if (menuCommand.type == MenuCommandType.getShareableUrl)
      this.shareUrl();
    else if (menuCommand.type == MenuCommandType.exportImages)
      this.exportImages();
    else if (menuCommand.type == MenuCommandType.saveBlueprint)
      this.saveBlueprint();
    else if (menuCommand.type == MenuCommandType.exportBlueprint)
      this.exportBlueprint();
    else if (menuCommand.type == MenuCommandType.exportBlueprintText)
      this.copyBlueprintText();
    // Technical (repack, generate solid sprites, etc)
    else if (menuCommand.type == MenuCommandType.fetchIcons)
      this.canvas.fetchIcons();
    else if (menuCommand.type == MenuCommandType.downloadIcons)
      this.canvas.downloadIcons();
    else if (menuCommand.type == MenuCommandType.downloadGroups)
      this.canvas.downloadGroups(this.database);
    else if (menuCommand.type == MenuCommandType.downloadUtility)
      this.canvas.downloadUtility(this.database);
    else if (menuCommand.type == MenuCommandType.repackTextures)
      this.canvas.repackTextures(this.database);
    else if (menuCommand.type == MenuCommandType.addElementsTiles)
      this.addElementsTiles();
    else if (menuCommand.type == MenuCommandType.sendFeedback)
      this.feedbackDialog.open();
    else if (menuCommand.type == MenuCommandType.importBlueprintText)
      this.importStringDialog.showDialog();
    else if (menuCommand.type == MenuCommandType.keyboardShortcuts)
      this.keybindingsDialog.toggleDialog();
    else if (menuCommand.type == MenuCommandType.cameraHome)
      this.canvas.frameBlueprint();
    else if (menuCommand.type == MenuCommandType.zoomIn)
      this.canvas.zoomStep(1);
    else if (menuCommand.type == MenuCommandType.zoomOut)
      this.canvas.zoomStep(-1);
  }

  // Editor-wide actions that live on this component (they open dialogs it
  // owns). Registered once the shortcut service exists; see
  // ComponentCanvasComponent for the camera/tool half of the catalogue.
  private registerShortcuts() {
    // The embedded (iframe) editor has none of these dialogs.
    if (this.forceSize) return;

    const register = (
      action: ShortcutActionId,
      handler: () => boolean | void,
    ) => {
      this.teardowns.push(this.shortcutService.register(action, handler));
    };

    register(ShortcutAction.blueprintNew, () => {
      this.blueprintService.newBlueprint();
    });
    register(ShortcutAction.blueprintSave, () => {
      this.saveBlueprint();
    });
    register(ShortcutAction.blueprintBrowse, () => {
      this.browseDialog.showDialog();
    });
    register(ShortcutAction.blueprintExportImages, () => {
      this.exportImages();
    });
    register(ShortcutAction.interfaceKeyboardShortcuts, () => {
      this.keybindingsDialog.toggleDialog();
    });
  }

  saveImages(exportOptions: ExportImageOptions) {
    this.canvas
      .saveImages(exportOptions)
      .then(this.warnIfIncomplete)
      .catch(this.exportImageFailed);
  }

  saveImage(exportOptions: ExportImageOptions) {
    this.canvas
      .saveImage(exportOptions)
      .then(this.warnIfIncomplete)
      .catch(this.exportImageFailed);
  }

  copyImage(exportOptions: ExportImageOptions) {
    this.canvas
      .copyImage(exportOptions)
      .then((complete) => {
        if (complete)
          this.messageService.add({
            severity: "success",
            summary: $localize`Image copied`,
            detail: $localize`Paste it wherever you want to share it`,
          });
        else this.warnIfIncomplete(complete);
      })
      .catch((error) => {
        // Downloading would fail too: only suggest it when the copy is at fault.
        if (!(error instanceof ClipboardError)) return this.exportImageFailed();
        this.messageService.add({
          severity: "error",
          summary: $localize`Could not copy image`,
          detail: $localize`Your browser did not allow it, try the download button`,
        });
      });
  }

  private warnIfIncomplete = (complete: boolean) => {
    if (!complete)
      this.messageService.add({
        severity: "warn",
        summary: $localize`Image incomplete`,
        detail: $localize`Some of the art did not load, try again`,
      });
  };

  private exportImageFailed = () =>
    this.messageService.add({
      severity: "error",
      summary: $localize`Could not export images`,
      detail: $localize`Try again with fewer pixels per tile`,
    });

  loadTemplateIntoCanvas(template: Blueprint) {
    this.canvas.loadNewBlueprint(template);
    CameraService.cameraService.overlay = Overlay.Base;
    this.toolService.changeTool(ToolType.select);

    // TODO error handling
    this.messageService.add({
      severity: "success",
      summary: $localize`Loaded blueprint: ${this.blueprintService.displayName}:blueprintTitle:`,
      detail: $localize`${template.blueprintItems.length} items loaded`,
    });

    // Q8: unknown (modded) buildings are skipped in the render but retained
    // in the stored raw file — tell the user instead of dropping silently
    if (template.unknownBuildingDefs.length > 0)
      this.messageService.add({
        severity: "warn",
        summary: $localize`Unrecognized buildings`,
        detail: $localize`${template.unknownBuildingDefs.length} building types are not in our database (probably from mods) and are not shown: ${template.unknownBuildingDefs.join(", ")}`,
        sticky: true,
      });

    const modTitles = [
      ...new Set(
        this.blueprintService.blueprint.blueprintItems
          .map((item) => item.oniItem)
          .filter((oniItem) => oniItem.mod != null)
          .map((oniItem) => oniItem.modTitle ?? oniItem.mod!),
      ),
    ].sort();
    if (modTitles.length > 0)
      this.messageService.add({
        severity: "info",
        summary: $localize`This blueprint uses mods`,
        detail: modTitles.join(", "),
      });

    this.noticeHiddenDlcs(this.blueprintService.requiredDlcs);
    // A different blueprint: whatever was said about the last one's rocket is
    // no reason to stay quiet about this one's.
    this.lastRocketNotice = null;
  }

  // Rocket stacks the game will not build as drawn: a module off its hardpoint,
  // something stacked on a nosecone, two engines, a stack taller than its engine
  // lifts (lib analyzeRocketStacks). The Blueprints mod refuses those placements
  // in game, so the user hears it here first.
  //
  // Deliberately quiet. It is a heads-up for someone about to take a rocket into
  // the game, so it is raised only when they do that -- a file export or a
  // share-string copy -- and never on merely opening a blueprint, where it would
  // greet a reader with a complaint about someone else's build. It is an info
  // toast that goes away by itself, it names at most two problems, it never
  // blocks the export it follows, and it is not repeated while the problems are
  // the same ones already shown.
  private lastRocketNotice: string | null = null;
  noticeRocketStacks() {
    const warnings = rocketStackWarnings(
      this.blueprintService.blueprint.blueprintItems,
    );
    const signature = warnings.length === 0 ? null : JSON.stringify(warnings);
    if (signature === this.lastRocketNotice) return;
    this.lastRocketNotice = signature;
    if (signature === null) return;
    this.messageService.add({
      severity: "info",
      summary: $localize`:editor.rocketStack.summary:Heads up: this rocket may not build as drawn`,
      detail: describeRocketStackWarnings(warnings),
      life: 12000,
    });
  }

  // #14 option (c): the site never knows which packs a user owns, so the only
  // honest signal is the packs they chose to hide on Discover. A blueprint
  // that needs one of those gets a notice, nothing more — it still opens and
  // edits normally. Read-only on the preference: it is written only by real
  // interaction on Discover (lib/src/blueprint/CLAUDE.md), never from here.
  // Skipped outright for a logged-out visitor (no preference to read) and for
  // a base-game or non-server blueprint (nothing to compare).
  noticeHiddenDlcs(requiredDlcs: string[] | null) {
    if (!requiredDlcs?.length || !this.authService.isLoggedIn()) return;
    const openedId = this.blueprintService.id;
    this.userService.getDlcPreferences().subscribe({
      next: (prefs) => {
        // The user may have opened something else while the request was out
        if (this.blueprintService.id !== openedId) return;
        const hidden = requiredDlcs.filter((id) =>
          prefs.excludedDlcs.includes(id),
        );
        if (hidden.length === 0) return;
        this.messageService.add({
          severity: "warn",
          summary: $localize`:editor.hiddenDlc.summary:Needs a DLC you hide`,
          detail: $localize`:editor.hiddenDlc.detail:This blueprint requires ${hidden.map(dlcLabel).join(", ")}, which you chose to hide on Discover.`,
          sticky: true,
        });
      },
      error: () => {},
    });
  }

  saveBlueprint() {
    if (this.blueprintService.blueprint.blueprintItems.length == 0)
      this.messageService.add({
        severity: "error",
        summary: $localize`Empty blueprint`,
        detail: $localize`Add some buildings before trying to save`,
      });
    else if (!this.authService.isLoggedIn()) this.loginPromptVisible = true;
    else {
      this.updateThumbnail();
      this.saveDialog.showDialog();
    }
  }

  exportBlueprint() {
    if (this.blueprintService.blueprint.blueprintItems.length == 0)
      this.messageService.add({
        severity: "error",
        summary: $localize`Empty blueprint`,
        detail: $localize`Add some buildings before trying to save`,
      });
    else {
      let friendlyname = "new blueprint";
      if (this.blueprintService.name != undefined)
        friendlyname = this.blueprintService.name;

      // Serves the byte-exact imported file when the blueprint is an
      // unedited import; otherwise generates from the parsed model
      this.blueprintService.exportBlueprintFile(friendlyname);
      this.noticeRocketStacks();
    }
  }

  // Copies the mod's share-string to the clipboard — the inverse of
  // "Upload → Blueprint (paste text)". Needs no dialog: there is nothing for
  // the user to type, unlike the paste side.
  copyBlueprintText() {
    if (this.blueprintService.blueprint.blueprintItems.length == 0) {
      this.messageService.add({
        severity: "error",
        summary: $localize`Empty blueprint`,
        detail: $localize`Add some buildings before trying to save`,
      });
      return;
    }

    let friendlyname = "new blueprint";
    if (this.blueprintService.name != undefined)
      friendlyname = this.blueprintService.name;

    this.blueprintService
      .copyBlueprintShareString(friendlyname)
      .then(() => {
        this.messageService.add({
          severity: "success",
          summary: $localize`Blueprint copied`,
          detail: $localize`Paste it into the game with the BlueprintsV2 mod`,
        });
        this.noticeRocketStacks();
      })
      .catch(() => {
        this.messageService.add({
          severity: "error",
          summary: $localize`Could not copy blueprint`,
          detail: $localize`Your browser did not allow writing to the clipboard`,
        });
      });
  }

  updateThumbnail() {
    this.canvas.updateThumbnail();
  }

  shareUrl() {
    if (this.blueprintService.id == null)
      this.messageService.add({
        severity: "error",
        summary: $localize`Blueprint not saved`,
        detail: $localize`Save this blueprint to share it with others`,
      });
    else this.shareUrlDialog.showDialog();
  }

  browseBlueprints(data: any) {
    const browseData = data as BrowseData;
    if (browseData != null)
      this.browseDialog.showDialog(
        browseData.filterUserId,
        browseData.filterUserName,
      );
    else this.browseDialog.showDialog();
  }

  // TODO toast on save and generate url also
  exportImages() {
    if (this.blueprintService.blueprint.blueprintItems.length == 0)
      this.messageService.add({
        severity: "error",
        summary: $localize`Empty blueprint`,
        detail: $localize`Add some buildings before trying to export images`,
      });
    else this.exportImagesDialog.showDialog();
  }

  addElementsTiles() {
    /*

    Ui Sprites
  {
      "name": "gas_tile_front",
      "uvMin": {
        "x": 0,
        "y": 0
      },
      "uvSize": {
        "x": 128,
        "y": 128
      },
      "realSize": {
        "x": 100,
        "y": 100
      },
      "pivot": {
        "x": 1,
        "y": 0
      },
      "isIcon": false,
      "textureName": "gas_tile_front"
    },
  {
      "name": "liquid_tile_front",
      "uvMin": {
        "x": 0,
        "y": 0
      },
      "uvSize": {
        "x": 128,
        "y": 128
      },
      "realSize": {
        "x": 100,
        "y": 100
      },
      "pivot": {
        "x": 1,
        "y": 0
      },
      "isIcon": false,
      "textureName": "liquid_tile_front"
    },
  {
      "name": "vacuum_tile_front",
      "uvMin": {
        "x": 0,
        "y": 0
      },
      "uvSize": {
        "x": 128,
        "y": 128
      },
      "realSize": {
        "x": 100,
        "y": 100
      },
      "pivot": {
        "x": 1,
        "y": 0
      },
      "isIcon": false,
      "textureName": "vacuum_tile_front"
    },
  {
      "name": "gas_tile",
      "uvMin": {
        "x": 0,
        "y": 0
      },
      "uvSize": {
        "x": 128,
        "y": 128
      },
      "realSize": {
        "x": 100,
        "y": 100
      },
      "pivot": {
        "x": 1,
        "y": 0
      },
      "isIcon": false,
      "textureName": "gas_tile"
    },



    // Sprite Modifiers
    {
      "name": "gas_tile",
      "type": 0,
      "spriteInfoName": "gas_tile",
      "translation": {
        "x": 0,
        "y": 0
      },
      "scale": {
        "x": 1,
        "y": 1
      },
      "rotation": 0,
      "multColour": {
        "r": 1,
        "g": 1,
        "b": 1,
        "a": 1
      },
      "tags": [
        27
      ]
    },
  {
      "name": "gas_tile_front",
      "type": 0,
      "spriteInfoName": "gas_tile_front",
      "translation": {
        "x": 0,
        "y": 0
      },
      "scale": {
        "x": 1,
        "y": 1
      },
      "rotation": 0,
      "multColour": {
        "r": 1,
        "g": 1,
        "b": 1,
        "a": 1
      },
      "tags": [
        28
      ]
    },
  {
      "name": "liquid_tile_front",
      "type": 0,
      "spriteInfoName": "liquid_tile_front",
      "translation": {
        "x": 0,
        "y": 0
      },
      "scale": {
        "x": 1,
        "y": 1
      },
      "rotation": 0,
      "multColour": {
        "r": 1,
        "g": 1,
        "b": 1,
        "a": 1
      },
      "tags": [
        30
      ]
    },
  {
      "name": "vacuum_tile_front",
      "type": 0,
      "spriteInfoName": "liquid_tile_front",
      "translation": {
        "x": 0,
        "y": 0
      },
      "scale": {
        "x": 1,
        "y": 1
      },
      "rotation": 0,
      "multColour": {
        "r": 1,
        "g": 1,
        "b": 1,
        "a": 1
      },
      "tags": [
        30
      ]
    },
    */
  }
}
