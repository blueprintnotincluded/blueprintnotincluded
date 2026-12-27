import { Component, Output, EventEmitter, OnDestroy } from "@angular/core";
import {
  UntypedFormGroup,
  UntypedFormControl,
  Validators,
} from "@angular/forms";
import { BlueprintService } from "../../../services/blueprint-service";
import { MessageService } from "primeng/api";
import { AuthenticationService } from "../../../services/authentification-service";
import { BlueprintNameValidationDirective } from "src/app/module-blueprint/directives/blueprint-name-validation.directive";
import {
  Display,
  CATEGORIES,
  SUBCATEGORIES,
  OniItem,
  dlcLabel,
  deriveRequiredDlcs,
  deriveModded,
  deriveCategory,
  buildCategoryLookup,
  BuildMenuCategory,
  BuildMenuItem,
  CategoryLookup,
  ROCKET_INTERIOR_MODULES,
} from "../../../../../../../lib/index";
import type { Category } from "../../../../../../../lib/index";
import { rocketInteriorLabel } from "../../../common/rocket-interior-label";
import {
  categoryLabel,
  subcategoryLabel,
} from "../../../utils/category-labels";

@Component({
  selector: "app-component-save-dialog",
  templateUrl: "./component-save-dialog.component.html",
  styleUrls: ["./component-save-dialog.component.css"],
  standalone: false,
})
export class ComponentSaveDialogComponent implements OnDestroy {
  visible: boolean = false;

  @Output() updateThumbnail = new EventEmitter();

  readonly categoryOptions = CATEGORIES.map((c) => ({
    label: categoryLabel(c),
    value: c,
  }));

  // "None" is a real option, not a cleared select: the stored value is null
  // either way, but the author should see that no interior is a choice.
  readonly rocketInteriorOptions = [
    { label: rocketInteriorLabel(null), value: null },
    ...ROCKET_INTERIOR_MODULES.map((m) => ({
      label: rocketInteriorLabel(m),
      value: m,
    })),
  ];

  readonly dlcLabel = dlcLabel;
  /** Derived from the blueprint's content on open; [] = base game only, null =
   * not derivable (the database has not loaded). Same distinction the card and
   * details page make: "needs no DLC" is a fact we must have computed. */
  requiredDlcs: string[] | null = null;

  get subcategoryOptions(): { label: string; value: string }[] {
    const cat = this.saveBlueprintForm.value.category;
    if (!cat) return [];
    const subs = SUBCATEGORIES[cat as keyof typeof SUBCATEGORIES] ?? [];
    return (subs as readonly string[]).map((s) => ({
      label: subcategoryLabel(s),
      value: s,
    }));
  }

  onCategoryChange() {
    this.saveBlueprintForm.patchValue({ subcategory: null });
  }

  // Applied immediately so the canvas behind the dialog shows the facade the
  // moment it is picked; the save then stores what is already on screen.
  onRocketInteriorChange() {
    this.blueprintService.setRocketInterior(
      this.saveBlueprintForm.value.rocketInterior ?? null,
    );
  }

  // The category the dialog last suggested on its own, and the content it
  // derived it from. The suggestion follows the title while the control
  // still holds it: a cooling loop reads as cooling until the author types
  // "Petroleum boiler", and then it is a boiler. A category the author
  // picked themselves (anything other than the live suggestion) stays.
  private suggestedCategory: Category | null = null;
  private suggestionInputs: {
    prefabIds: string[];
    terrainFeatureIds: string[];
  } | null = null;

  saveBlueprintForm = new UntypedFormGroup({
    thumbnailType: new UntypedFormControl("Color", [Validators.required]),
    name: new UntypedFormControl("", [
      Validators.required,
      BlueprintNameValidationDirective.validateBlueprintName,
    ]),
    description: new UntypedFormControl(null),
    category: new UntypedFormControl(null),
    subcategory: new UntypedFormControl(null),
    rocketInterior: new UntypedFormControl(null),
    modded: new UntypedFormControl({ value: null, disabled: true }),
  });

  private readonly nameChanges =
    this.saveBlueprintForm.controls.name.valueChanges.subscribe(() =>
      this.resuggestCategory(),
    );

  ngOnDestroy() {
    this.nameChanges.unsubscribe();
    this.tryClearInterval();
  }

  private deriveSuggestion(): Category | null {
    if (
      this.suggestionInputs == null ||
      BuildMenuCategory.buildMenuCategories == null ||
      BuildMenuItem.buildMenuItems == null
    )
      return null;
    this._categoryLookup ??= buildCategoryLookup(
      BuildMenuCategory.buildMenuCategories,
      BuildMenuItem.buildMenuItems,
    );
    return deriveCategory(
      this.suggestionInputs.prefabIds,
      this._categoryLookup,
      {
        // The control's own value, not the group's: a control's valueChanges
        // fires before its parent group has recomputed `.value`, so reading
        // the group here would derive from the previous title.
        title:
          this.saveBlueprintForm.controls.name.value ??
          this.blueprintService.name,
        terrainFeatureIds: this.suggestionInputs.terrainFeatureIds,
      },
    );
  }

  // On a fresh save the title is typed after the dialog opens, so the
  // suggestion is recomputed as it changes — only while the control holds
  // the suggestion (or nothing); an update restores the stored category and
  // never re-derives it here.
  private resuggestCategory() {
    if (!this.visible || this.isUpdate || this.suggestionInputs == null) return;
    const current = this.saveBlueprintForm.value.category ?? null;
    if (current != null && current !== this.suggestedCategory) return;
    const next = this.deriveSuggestion();
    if (next === this.suggestedCategory) return;
    this.suggestedCategory = next;
    this.saveBlueprintForm.patchValue({ category: next, subcategory: null });
  }

  get f() {
    return this.saveBlueprintForm.controls;
  }
  get isUpdate(): boolean {
    return this.blueprintService.savedBlueprint;
  }
  get isDraft(): boolean {
    return this.blueprintService.isPublished === false;
  }

  get dialogHeader(): string {
    return this.isUpdate
      ? $localize`:dialogHeader:Update blueprint`
      : $localize`:dialogHeader:Save blueprint to the cloud`;
  }

  get icon() {
    return this.working || this.blueprintService.thumbnail == null
      ? "pi pi-spin pi-spinner"
      : "";
  }
  get saveLabel() {
    if (this.isUpdate) return $localize`:saveLabel:Update`;
    return this.blueprintService.thumbnail == null
      ? $localize`:saveLabel:Generating thumbnail`
      : $localize`:saveLabel:Save`;
  }
  // The fun path: publish right from the save dialog
  get publishLabel() {
    if (this.blueprintService.thumbnail == null)
      return $localize`:saveLabel:Generating thumbnail`;
    return this.isUpdate
      ? $localize`:publishLabel:Update & Publish`
      : $localize`:publishLabel:Save & Publish`;
  }
  get draftLabel() {
    return this.isUpdate
      ? $localize`:saveLabel:Update`
      : $localize`:draftLabel:Save as draft`;
  }
  get disabledSaveButton() {
    return (
      !this.saveBlueprintForm.valid ||
      this.saveBlueprintForm.pending ||
      this.working ||
      !this.authService.isLoggedIn() ||
      this.blueprintService.thumbnail == null
    );
  }

  working: boolean = false;
  thumbnailReady: boolean = false;
  overwrite: boolean = false;
  // Publish intent for the in-flight save: true = publish with this save,
  // false/null = keep as draft / keep current state. Reused by the
  // overwrite-confirm flow so "Yes" honors the originally clicked button.
  pendingPublish: boolean | null = null;
  private _originalName: string | null = null;
  private _categoryLookup: CategoryLookup | null = null;

  constructor(
    public blueprintService: BlueprintService,
    private messageService: MessageService,
    //TODO should not be public
    public authService: AuthenticationService,
  ) {}

  // Enter key / form submit triggers the primary action: publish for a new
  // save or a draft update, plain update for an already-published blueprint
  onSubmit() {
    this.submit(!this.isUpdate || this.isDraft ? true : null);
  }

  submit(publish: boolean | null) {
    this.pendingPublish = publish;
    this.working = true;

    const formName = this.saveBlueprintForm.value.name;
    const autoOverwrite =
      this._originalName !== null && formName === this._originalName;
    this.blueprintService.name = formName;
    this.applyMetadataToService();
    this.blueprintService
      .saveBlueprint(autoOverwrite, publish ?? undefined)
      .subscribe({
        next: this.handleSaveNext.bind(this),
        error: this.handleSaveError.bind(this),
      });
  }

  private applyMetadataToService() {
    const v = this.saveBlueprintForm.getRawValue();
    // The rocket-interior choice travels with its resolved origin, which only
    // the service's setter knows how to compute (it reads the live blueprint
    // and camera). The select already routes through it on change; this
    // covers a form value that got there any other way, and keeps the origin
    // the service already holds when the choice is unchanged — rebuilding
    // the metadata without it would reset a station-less hull to the moving
    // bounds fallback on every save.
    const rocketInterior = v.rocketInterior ?? null;
    if (
      rocketInterior !== (this.blueprintService.metadata.rocketInterior ?? null)
    )
      this.blueprintService.setRocketInterior(rocketInterior);
    this.blueprintService.metadata = {
      category: v.category ?? null,
      subcategory: v.subcategory ?? null,
      description: v.description?.trim() || null,
      modded: v.modded ?? null,
      rocketInterior,
      rocketInteriorOrigin:
        rocketInterior != null
          ? (this.blueprintService.metadata.rocketInteriorOrigin ?? null)
          : null,
    };
  }

  // Derives the DLC requirements and modded from the current blueprint
  // content so users see what was computed. The server derives its own
  // requiredDlcs on save — this is the preview, never the source.
  private computeDerivedMetadata() {
    const blueprint = this.blueprintService.blueprint;
    // oniItemsMap may be null in unit tests before the database loads
    if (!OniItem.oniItemsMap) return;

    const buildingDlcIds = blueprint.blueprintItems.map(
      (item) => item.oniItem.dlcIds,
    );
    this.requiredDlcs = deriveRequiredDlcs(buildingDlcIds);

    const knownIds = new Set(OniItem.oniItems.map((i) => i.id));
    const modByPrefabId = new Map(
      OniItem.oniItems.filter((i) => i.mod != null).map((i) => [i.id, i.mod!]),
    );
    const mdbBlueprint = blueprint.toMdbBlueprint();
    const prefabIds = mdbBlueprint.blueprintItems.map((b) => b.id);
    const modded =
      blueprint.hadUnknownBuildings ||
      deriveModded(prefabIds, knownIds, modByPrefabId);

    this.saveBlueprintForm.patchValue({ modded });

    // Pre-fill category only when the control is empty: a fresh save gets
    // the suggestion, but the update flow in showDialog() restores the
    // blueprint's stored category first and must not be clobbered here.
    // The inputs are kept so the suggestion can follow the title
    // (resuggestCategory) without re-exporting the blueprint per keystroke.
    this.suggestionInputs = {
      prefabIds,
      terrainFeatureIds: (blueprint.terrainFeatures ?? []).map(
        (feature) => feature.id,
      ),
    };
    if (!this.saveBlueprintForm.value.category) {
      const category = this.deriveSuggestion();
      this.suggestedCategory = category;
      if (category != null) this.saveBlueprintForm.patchValue({ category });
    }
  }

  // TODO this is ugly, use pipe map instead
  public id!: string;
  handleSaveNext(response: any) {
    if (response.overwrite) {
      this.overwrite = true;
      this.saveBlueprintForm.controls.name.disable();
      this.working = false;
    } else {
      this.hideDialog();

      // TODO move this to the service ?
      let summary: string;
      if (this.pendingPublish === true) {
        summary = $localize`${this.blueprintService.name} published! It's now visible to everyone`;
      } else if (this.blueprintService.isPublished === false) {
        summary = $localize`${this.blueprintService.name} saved as draft`;
      } else {
        summary = $localize`${this.blueprintService.name} saved`;
      }
      const detail: string = "";

      this.messageService.add({
        severity: "success",
        summary: summary,
        detail: detail,
      });
      this.working = false;
    }
  }

  handleSaveError() {
    this.hideDialog();
    this.messageService.add({
      severity: "error",
      summary: $localize`Error saving blueprint`,
    });
    this.working = false;
  }

  intervalId!: number;
  showDialog() {
    this.reset();
    this.visible = true;

    this.saveBlueprintForm.patchValue({ thumbnailType: "Color" });
    if (this.blueprintService.name != null && this.blueprintService.name != "")
      this.saveBlueprintForm.patchValue({ name: this.blueprintService.name });

    // The interior choice can be made live from the Display menu before the
    // first save, so it is restored for new and updated blueprints alike.
    this.saveBlueprintForm.patchValue({
      rocketInterior: this.blueprintService.metadata.rocketInterior ?? null,
    });

    if (this.isUpdate) {
      this._originalName = this.blueprintService.name ?? null;
      const m = this.blueprintService.metadata;
      this.saveBlueprintForm.patchValue({
        category: m.category ?? null,
        subcategory: m.subcategory ?? null,
        description: m.description ?? null,
      });
    } else {
      if (this.blueprintService.metadata.description) {
        // First save of an imported BlueprintsV2 file: its userdesc was mapped
        // onto metadata.description at import — offer it as the description
        this.saveBlueprintForm.patchValue({
          description: this.blueprintService.metadata.description,
        });
      }
      // First save of a rocket interior: offer the habitat the blueprint
      // plainly fits, the way the category is offered. Only while nothing has
      // been chosen — the key is absent until the Display menu (or an earlier
      // offer) sets it, so a module picked there stays, and so does an
      // explicit None — and the setter puts the hull up behind the dialog, so
      // the author sees what is offered.
      if (!("rocketInterior" in this.blueprintService.metadata)) {
        const fit = this.blueprintService.suggestRocketInterior();
        if (fit != null) {
          // Without a hull or digs to go by, the station says which module it
          // is but not where the hull is: the setter works that out.
          if (fit.evidence === "station")
            this.blueprintService.setRocketInterior(fit.module);
          else this.blueprintService.setRocketInterior(fit.module, fit.origin);
          this.saveBlueprintForm.patchValue({ rocketInterior: fit.module });
        }
      }
    }

    this.computeDerivedMetadata();
  }

  tryClearInterval() {
    if (this.intervalId != null) window.clearInterval(this.intervalId);
    this.intervalId = null as any;
  }

  updateThumbnailReady() {
    //console.log('updateThumbnailReady');
    this.thumbnailReady = this.blueprintService.thumbnail != null;

    if (this.thumbnailReady) {
      //this.saveBlueprintForm.controls.thumbnailType.enable();
      this.tryClearInterval();
    }
  }

  changeThumbnail() {
    if (this.saveBlueprintForm.value.thumbnailType != null) {
      const newStyle =
        this.saveBlueprintForm.value.thumbnailType == "Color"
          ? Display.solid
          : Display.blueprint;
      if (newStyle != this.blueprintService.thumbnailStyle) {
        this.blueprintService.thumbnailStyle = newStyle;
        this.updateThumbnail.emit();
        //this.saveBlueprintForm.controls.thumbnailType.disable();
        this.intervalId = window.setInterval(
          this.updateThumbnailReady.bind(this),
          500,
        );
      }
    }
  }

  reset() {
    this.working = false;
    this.suggestedCategory = null;
    this.suggestionInputs = null;
    this.thumbnailReady = false;
    this.requiredDlcs = null;
    this.overwrite = false;
    this.pendingPublish = null;
    this._originalName = null;
    this.saveBlueprintForm.controls.name.enable();
    this.saveBlueprintForm.reset();

    // We add an interval to check the thumbnail status, because it is generated outside angular
    this.tryClearInterval();
    this.intervalId = window.setInterval(
      this.updateThumbnailReady.bind(this),
      500,
    );
  }

  doNotOverwrite() {
    this.overwrite = false;
    this.saveBlueprintForm.controls.name.enable();
  }

  doOverwrite() {
    this.working = true;

    this.blueprintService.name = this.saveBlueprintForm.getRawValue().name; // Use get raw Value because it can be disabled
    this.applyMetadataToService();
    this.blueprintService
      .saveBlueprint(true, this.pendingPublish ?? undefined)
      .subscribe({
        next: this.handleSaveNext.bind(this),
        error: this.handleSaveError.bind(this),
      });
  }

  hideDialog() {
    this.visible = false;
  }
}
