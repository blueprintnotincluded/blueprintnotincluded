import { Blueprint } from './blueprint';
import { Vector2 } from '../vector2';
import { DrawHelpers } from '../drawing/draw-helpers';
import { BuildableElement } from '../b-export/b-element';
import { UiSaveSettings } from '../b-export/b-ui-screen';
import { Orientation } from '../enums/orientation';
import { OniItem } from '../oni-item';
import { DrawPart } from '../drawing/draw-part';
import { OniBuilding } from '../io/oni/oni-building';
import { BniBuilding, BniBuildingData } from '../io/bni/bni-building';
import {
  getCreatableSettingDefaults,
  redundantEchoWrite,
  settingFieldFromEcho,
} from './building-settings/settings-catalog';
import { MdbBuilding } from '../io/mdb/mdb-building';
import { SpriteTag } from '../enums/sprite-tag';
import { CameraService } from '../drawing/camera-service';
import { Overlay } from '../enums/overlay';
import { Display } from '../enums/display';
import { Visualization } from '../enums/visualization';
import { ZIndex } from '../enums/z-index';
import { BuildLocationRule } from '../enums/build-location-rule';
import { ConnectionHelper, EIGHT_DIRECTIONS, UtilityConnection } from '../utility-connection';
import { ConnectionType } from '../enums/connection-type';
import { SpriteInfo } from '../drawing/sprite-info';
import { PixiUtil, stableSortChildren } from '../drawing/pixi-util';
import { BuildingSkin, BuildingSkinKind, SKIN_STORAGE } from '../b-export/b-building-skin';

export class BlueprintItem {
  static defaultRotation = 0;
  static defaultScale = Vector2.One;
  static defaultTemperature = 30 + 273.15;

  // Buildings never overlap each other (the game's placement rules forbid it), so the
  // only render-order comparison that can ever be visually observed is "some buildable
  // vs a wall-plane decal placed on the same wall" - never buildable-vs-buildable. Decals
  // (PixelPack, ...) must always lose that comparison, unconditionally, regardless of
  // their own scene layer or overlay boost. A fixed sentinel below every real depth
  // (zIndex range ~-2..34, plus at most a +100 overlay boost) is simpler and more robust
  // than trying to out-rank every other buildable's tier case by case.
  static readonly backwallDepth = -1000;

  public id: string;
  public temperature: number = BlueprintItem.defaultTemperature;
  public get temperatureCelcius() {
    return this.temperature - 273.15;
  }
  public set temperatureCelcius(value: number) {
    this.temperature = value + 273.15;
  }
  public get temperatureScale() {
    return DrawHelpers.temperatureToScale(this.temperature);
  }
  public set temperatureScale(value: number) {
    this.temperature = DrawHelpers.scaleToTemperature(value);
  }

  get header() {
    return this.oniItem.name;
  }

  public buildableElements: BuildableElement[] = [];

  // BlueprintsV2 per-component settings (§3 of the import spec: timer
  // durations, switch state, logic gate delays, ...). Opaque passthrough —
  // undefined/empty for buildings placed in the editor (the mod applies its
  // own defaults on load), preserved verbatim for anything read from a file.
  public buildingData?: BniBuildingData[];

  // BlueprintsV2 `tempDisabled`: the building is kept in the blueprint but the mod
  // skips it on placement (and leaves it out of its building counts). Carried
  // through every hop so a round-trip through the site never silently re-enables
  // a building its author switched off. Drawn dimmed -- see cameraChanged.
  private tempDisabled_: boolean = false;
  get tempDisabled() {
    return this.tempDisabled_;
  }
  set tempDisabled(value: boolean) {
    if (value != this.tempDisabled_) this.reloadCamera = true;
    this.tempDisabled_ = value;
  }
  // How a disabled building is drawn: darkened and see-through, on top of
  // whatever the active overlay already decided. Both, because the overlay's own
  // dimming is alpha alone -- the tint is what tells "switched off" apart from
  // "not part of this overlay".
  static readonly tempDisabledAlpha = 0.55;
  static readonly tempDisabledTint = 0x8a8f99;

  // Creates a Key from scratch using its hand-checked catalogue defaults
  // (settings-catalog.ts CREATABLE_SETTINGS). No-op if the Key is already
  // present. Returns whether an entry now exists (already-present counts).
  public addBuildingSetting(key: string): boolean {
    if (this.buildingData?.some(entry => entry.Key == key)) return true;

    const defaults = getCreatableSettingDefaults(this.id, key);
    if (defaults == null) return false;

    if (this.buildingData == null) this.buildingData = [];
    const value = structuredClone(defaults);
    // An echo of this Key may already be in the file without it (a Tepidizer
    // saved before the mod stored turbo mode holds only the wattage). Creating
    // the Key must leave the two agreeing: start each field from its echo, and
    // where the echo holds something the field cannot say, bring the echo to
    // the field's default instead.
    for (const field of Object.keys(value)) {
      const echo = redundantEchoWrite(this.id, key, field, value[field]);
      if (echo == null) continue;
      const echoValue = this.buildingData.find(entry => entry.Key == echo.key)?.Value;
      if (echoValue == null || typeof echoValue !== 'object' || !(echo.field in echoValue))
        continue;
      const adopted = settingFieldFromEcho(
        this.id,
        key,
        field,
        echoValue[echo.field],
        value[field]
      );
      if (adopted !== undefined) value[field] = adopted;
      else echoValue[echo.field] = echo.value;
    }
    this.buildingData.push({ Key: key, Value: value });
    this.refreshSkin();
    return true;
  }

  // Sets one field of one buildingData Key, matching the mod's own edit
  // contract: every other field of that Key's Value object is left verbatim
  // (TryApplyData requires the whole object present, and most components
  // bail on the whole thing if even one expected field is missing — spec
  // §3). Throws if the Key is absent and not creatable from scratch on this
  // building; the editor UI must only offer fields it has already gated
  // through addBuildingSetting/creatableSettingsKeysFor.
  public setBuildingSetting(key: string, field: string, value: any) {
    if (!this.buildingData?.some(entry => entry.Key == key) && !this.addBuildingSetting(key))
      throw new Error(
        `BlueprintItem.setBuildingSetting: '${key}' is not present on '${this.id}' and has no creatable defaults`
      );

    const entry = this.buildingData!.find(entry => entry.Key == key)!;
    // A pre-existing entry can have a null/malformed Value (hand-edited file,
    // a mod version we don't know about) — repair rather than crash on the
    // write. The editor UI itself never offers a field for that case (see
    // BuildingSettingsComponent.rows), so this only guards a direct caller.
    if (entry.Value == null || typeof entry.Value !== 'object') entry.Value = {};
    entry.Value[field] = value;

    // Keep a redundant echo of this field (the Critter Sensor's
    // IThresholdSwitch mirror of countThreshold/activateOnGreaterThan, the
    // Liquid Tepidizer's wattage for its turbo toggle) in sync
    // if one is present, so the mod's key-apply pass can't overwrite the fresh
    // value from a stale echo. Never creates the echo entry — only updates one
    // the file already carries.
    const echo = redundantEchoWrite(this.id, key, field, value);
    if (echo != null) {
      const echoEntry = this.buildingData!.find(e => e.Key == echo.key);
      if (echoEntry != null && echoEntry.Value != null && typeof echoEntry.Value === 'object')
        echoEntry.Value[echo.field] = echo.value;
    }
    this.refreshSkin();
  }

  // The inverse of addBuildingSetting: drops a Key entirely, returning the
  // building to "this blueprint says nothing about that setting". That is a
  // real, distinct state and not the same as storing a default — the mod only
  // applies keys the file actually carries (ModAPI/API_Methods.cs), so an
  // absent Key leaves the built building on the game's own default. Without
  // an inverse the editor could move a blueprint from unspecified to pinned
  // but never back, silently changing what an older file means.
  //
  // Returns whether anything was removed.
  public removeBuildingSetting(key: string): boolean {
    if (this.buildingData == null) return false;

    const remaining = this.buildingData.filter(entry => entry.Key != key);
    if (remaining.length == this.buildingData.length) return false;

    // Kept as an empty array rather than undefined; toBniBuilding/toMdbBuilding
    // already omit the field when empty, so the exported document is identical
    // either way.
    this.buildingData = remaining;
    this.refreshSkin();
    return true;
  }

  public uiSaveSettings: UiSaveSettings[] = [];
  public getUiSettings(id: string): UiSaveSettings | undefined {
    for (let uiSave of this.uiSaveSettings) if (uiSave.id == id) return uiSave;

    return undefined;
    //throw new Error('BlueprintItem.getUiSettings : uiSave id ('+id+') not found');
  }

  public setElement(elementId: string, index: number) {
    if (this.buildableElements == null) this.buildableElements = [];
    this.buildableElements[index] = BuildableElement.getElement(elementId);

    this.reloadCamera = true;
  }

  // Each template item should remember where it was added, to make removal easier
  public tileIndexes: number[] = [];

  private selected_: boolean = false;
  get selected() {
    return this.selected_;
  }
  set selected(value: boolean) {
    this.selected_ = value;
    if (!this.selected) this.reloadCamera = true;
  }

  public isBuildCandidate: boolean = false;
  public buildCandidateResult: BuildCandidateResult = new BuildCandidateResult();

  // TODO getter setter with prepare bounding box
  position: Vector2 = new Vector2();
  orientation: Orientation = Orientation.Neutral;
  rotation: number = 0;
  scale = Vector2.one();
  //get oniItem() { return OniItem.getOniItem(this.id); };
  oniItem: OniItem;

  topLeft: Vector2 = new Vector2();
  bottomRight: Vector2 = new Vector2();

  drawParts: DrawPart[] = [];

  // Rotated + scaled utility connection offsets (position-independent), indexed to match
  // oniItem.utilityConnections. Recomputed only when rotation/scale change (updateRotationScale),
  // instead of every frame in drawPixiUtility / every hover in BuildTool.updateBuildCandidateResult.
  public utilityConnectionOffsets: Vector2[] = [];

  depth: number = 0;
  alpha: number = 0;
  visible: boolean = false;

  tileable: boolean[] = [false, false, false, false];

  innerYaml: any;

  constructor(id: string = 'Vacuum') {
    this.id = id;
    this.oniItem = OniItem.getOniItem(this.id);
  }

  getName(): string {
    return this.id;
  }

  getDebug1(): string {
    //return '';
    let debug: any = {};
    debug.topLeft = this.topLeft;
    return JSON.stringify(debug);
  }

  getDebug2(): string {
    //return '';
    let debug: any = {};
    debug.bottomRight = this.bottomRight;
    return JSON.stringify(debug);
  }

  getDebug3(): string {
    return '';
    let debug: any = {};
    //if (this.realSpriteModifier != null && this.realSpriteModifier.getLastPart() != null)
    //  debug.scale = this.realSpriteModifier.getLastPart().scale;
    //debug.framebboxMax = this.realSpriteModifier.framebboxMax;
    return JSON.stringify(debug);
  }

  getDebug4(): string {
    return '';
    let debug: any = {};
    //if (this.realSpriteModifier != null)
    //debug.framebboxMin = this.realSpriteModifier.framebboxMin;
    //debug.framebboxMax = this.realSpriteModifier.framebboxMax;
    return JSON.stringify(debug);
  }

  getDebug5(): string {
    return '';
    let debug: any = {};
    //if (this.realSpriteModifier != null)
    //debug.framebboxMax = this.realSpriteModifier.framebboxMax;
    //debug.framebboxMax = this.realSpriteModifier.framebboxMax;
    return JSON.stringify(debug);
  }

  public importOniBuilding(building: OniBuilding) {
    this.position = new Vector2(
      building.location_x == null ? 0 : building.location_x,
      building.location_y == null ? 0 : building.location_y
    );

    switch (building.rotationOrientation) {
      case 'R90':
        this.changeOrientation(Orientation.R90);
        break;
      case 'R180':
        this.changeOrientation(Orientation.R180);
        break;
      case 'R270':
        this.changeOrientation(Orientation.R270);
        break;
      case 'FlipH':
        this.changeOrientation(Orientation.FlipH);
        break;
      case 'FlipV':
        this.changeOrientation(Orientation.FlipV);
        break;
    }

    this.setElement(building.element, 0);
    this.temperature = Math.floor(building.temperature);

    this.cleanUp();
    this.prepareBoundingBox();

    this.innerYaml = building;
  }

  public importBniBuilding(building: BniBuilding) {
    if (building.offset != null)
      this.position = new Vector2(
        building.offset.x == null ? 0 : building.offset.x,
        building.offset.y == null ? 0 : building.offset.y
      );
    else this.position = Vector2.zero();

    this.changeOrientation(building.orientation);

    // Strictly `true`: the mod writes the key only when set, so anything else
    // (absent, false, a stray non-boolean) reads as enabled.
    this.tempDisabled = building.tempDisabled === true;

    // Deep-copied: undo snapshots and the live item must never share
    // references into the same Value objects.
    this.buildingData =
      building.buildingData != null && building.buildingData.length > 0
        ? structuredClone(building.buildingData)
        : undefined;

    // Construction materials: each entry is a Klei tag hash in recipe order
    // (BlueprintsV2 §2.3). Unknown hashes or surplus slots keep the default
    // material — cleanUp() backfills every unset slot.
    if (building.selected_elements != null)
      for (
        let indexElement = 0;
        indexElement < building.selected_elements.length &&
        indexElement < this.oniItem.buildableElementsArray.length;
        indexElement++
      ) {
        let element = BuildableElement.getElementByTag(building.selected_elements[indexElement]);
        if (element != null) this.setElement(element.id, indexElement);
      }

    this.cleanUp();
    this.prepareBoundingBox();
  }

  public importMdbBuilding(original: MdbBuilding) {
    let position = Vector2.clone(original.position);
    if (position == null) position = Vector2.zero();
    this.position = position;

    if (original.elements != null && original.elements.length > 0)
      for (let indexElement = 0; indexElement < original.elements.length; indexElement++)
        if (original.elements[indexElement] != null)
          this.setElement(original.elements[indexElement], indexElement);
        else this.setElement(this.oniItem.defaultElement[indexElement].id, indexElement);

    if (original.settings != null && original.settings.length > 0) {
      this.uiSaveSettings = [];
      for (let setting of original.settings)
        this.uiSaveSettings.push(UiSaveSettings.clone(setting));
    }

    this.buildingData =
      original.buildingData != null && original.buildingData.length > 0
        ? structuredClone(original.buildingData)
        : undefined;

    this.tempDisabled = original.tempDisabled === true;

    // TODO default temperature
    if (original.temperature == undefined) this.temperature = BlueprintItem.defaultTemperature;
    else this.temperature = original.temperature;
    this.changeOrientation(original.orientation);

    this.cleanUp();
    this.prepareBoundingBox();
  }

  private updateRotationScale() {
    switch (this.orientation) {
      case Orientation.R90:
        this.rotation = 90;
        this.scale = Vector2.One;
        break;
      case Orientation.R180:
        this.rotation = 180;
        this.scale = Vector2.One;
        break;
      case Orientation.R270:
        this.rotation = 270;
        this.scale = Vector2.One;
        break;
      case Orientation.FlipH:
        this.rotation = 0;
        this.scale = new Vector2(-1, 1);
        break;
      case Orientation.FlipV:
        this.rotation = 0;
        this.scale = new Vector2(1, -1);
        break;
      case Orientation.Neutral:
      default:
        this.rotation = 0;
        this.scale = Vector2.One;
        break;
    }

    this.updateUtilityConnectionOffsets();
    this.prepareBoundingBox();
  }

  private updateUtilityConnectionOffsets() {
    this.utilityConnectionOffsets = this.oniItem.utilityConnections.map(connection => {
      let offset = DrawHelpers.rotateVector2(
        Vector2.cloneNullToZero(connection.offset),
        Vector2.Zero,
        this.rotation
      );
      return DrawHelpers.scaleVector2(offset, Vector2.Zero, this.scale);
    });
  }

  nextOrientation() {
    let indexCurrentOrientation = this.oniItem.orientations.indexOf(this.orientation);
    indexCurrentOrientation = (indexCurrentOrientation + 1) % this.oniItem.orientations.length;
    this.changeOrientation(this.oniItem.orientations[indexCurrentOrientation]);
  }

  changeOrientation(newOrientation: Orientation | undefined) {
    if (newOrientation == undefined) this.orientation = Orientation.Neutral;
    else this.orientation = newOrientation;
    this.updateRotationScale();
  }

  public cleanUp() {
    if (this.rotation == null) this.rotation = BlueprintItem.defaultRotation;
    if (this.scale == null) this.scale = BlueprintItem.defaultScale;
    if (this.temperature == null) this.temperature = BlueprintItem.defaultTemperature;

    if (this.buildableElements == null) this.buildableElements = [];
    for (
      let indexElement = 0;
      indexElement < this.oniItem.buildableElementsArray.length;
      indexElement++
    )
      if (this.buildableElements[indexElement] == null)
        this.setElement(this.oniItem.defaultElement[indexElement].id, indexElement);

    if (this.uiSaveSettings == null) this.uiSaveSettings = [];
    for (let uiScreen of this.oniItem.uiScreens) {
      if (this.getUiSettings(uiScreen.id) == undefined) {
        let newSaveSettings = new UiSaveSettings(uiScreen.id);

        for (let indexValue = 0; indexValue < uiScreen.inputs.length; indexValue++) {
          newSaveSettings.values[indexValue] = uiScreen.getDefaultValue(indexValue);
        }

        this.uiSaveSettings.push(newSaveSettings);
      }
    }

    if (this.orientation == null || this.orientation == Orientation.Neutral)
      this.changeOrientation(Orientation.Neutral);
    this.selected_ = false;

    this.tileable = [false, false, false, false];

    this.buildDrawParts();
  }

  // The skin or artwork this building wears, when the catalogue has a render
  // of it for this very building. Anything else -- no skin stored, one from a
  // mod or a newer game, one that belongs to another building, one the export
  // could not render -- is undefined, and the building draws its own icon.
  get skin(): BuildingSkin | undefined {
    for (const kind of ['artwork', 'facade'] as const) {
      const { key, field } = SKIN_STORAGE[kind];
      const stored = this.buildingData?.find(entry => entry.Key == key)?.Value?.[field];
      if (typeof stored != 'string') continue;
      const skin = BuildingSkin.get(stored);
      if (skin != null && skin.kind == kind && skin.prefabId == this.id && skin.hasImage)
        return skin;
    }
    return undefined;
  }

  // The id stored for one kind of look, whether or not the catalogue knows it
  // (a mod's skin is kept and shown by its id); undefined when none is stored.
  public storedSkinId(kind: BuildingSkinKind): string | undefined {
    const { key, field } = SKIN_STORAGE[kind];
    const stored = this.buildingData?.find(entry => entry.Key == key)?.Value?.[field];
    return typeof stored == 'string' && stored !== '' ? stored : undefined;
  }

  // Dresses the building in a skin or artwork, or (null) back in its own look.
  // The own look is the Key being absent, which is how the mod writes it: it
  // stores neither "DEFAULT_FACADE" nor "Default". Returns whether anything
  // changed.
  public setSkin(kind: BuildingSkinKind, skinId: string | null): boolean {
    const { key, field, defaultValue } = SKIN_STORAGE[kind];
    if (skinId == null || skinId === '' || skinId === defaultValue)
      return this.removeBuildingSetting(key);
    if (this.storedSkinId(kind) === skinId) return false;

    const entry = this.buildingData?.find(candidate => candidate.Key == key);
    if (entry == null) (this.buildingData ??= []).push({ Key: key, Value: { [field]: skinId } });
    else if (entry.Value == null || typeof entry.Value !== 'object')
      entry.Value = { [field]: skinId };
    else entry.Value[field] = skinId;
    this.refreshSkin();
    return true;
  }

  // The skin the current draw parts were built for (undefined: the plain icon).
  private drawnSkinId: string | undefined;
  // False until cleanUp has built the draw parts: an import fills buildingData
  // first, and there is nothing to rebuild yet.
  private drawPartsBuilt: boolean = false;

  // Rebuilds the draw parts when a settings edit changed the skin. The sprites
  // are made once, when the container is, so a new look needs a new container;
  // the next drawPixi makes it.
  private refreshSkin() {
    if (!this.drawPartsBuilt || this.skin?.id === this.drawnSkinId) return;
    this.buildDrawParts();
    if (this.container != null)
      this.container.destroy({ baseTexture: false, texture: false, children: true });
    this.container = null;
    this.containerCreated = false;
    this.reloadCamera = true;
  }

  // A connection part gets its sprite when it is first shown, not with the
  // container (DrawPart.prepareSprite). A part going from hidden to shown sets
  // this, and the next drawPixi gives every shown part that lacks a sprite its own.
  private connectionPartShown: boolean = false;
  private noteConnectionPartShown = () => {
    this.connectionPartShown = true;
  };
  // The connection part whose sprite is on screen, to stand in for the next one.
  private shownConnectionPart: DrawPart | null = null;
  // The part standing in for it while its image loads, if any. At most one.
  private connectionStandIn: DrawPart | null = null;
  private findShownConnectionPart(): DrawPart | null {
    for (const part of this.drawParts)
      if (part.connectionTag != null && part.visible && part.sprite != null) return part;
    return null;
  }

  private buildDrawParts() {
    this.drawParts = [];
    this.shownConnectionPart = null;
    this.connectionStandIn?.stopStandingIn();
    this.connectionStandIn = null;
    this.drawnSkinId = undefined;
    this.drawPartsBuilt = true;
    let drawPartIndex = 0;
    for (let spriteModifier of this.oniItem.spriteGroup.spriteModifiers) {
      if (spriteModifier.tags.indexOf(SpriteTag.ui) == -1) {
        let newDrawPart = new DrawPart();
        newDrawPart.zIndex =
          1 - drawPartIndex / (this.oniItem.spriteGroup.spriteModifiers.length * 2);
        if (spriteModifier.tags.indexOf(SpriteTag.white) != -1) newDrawPart.zIndex = 1;
        newDrawPart.spriteModifier = spriteModifier;
        newDrawPart.visible = false;
        this.drawParts.push(newDrawPart);
      }

      drawPartIndex++;
    }

    if (this.drawParts.length === 0 && this.oniItem.connectionSprites) {
      // One flat-icon draw-part per 4-bit neighbour bitmask. The wire/tile
      // visibility code shows exactly the part whose connectionTag matches the
      // current connections (mirrors the old 16-sprite atlas behaviour).
      for (let bitmask = 0; bitmask < OniItem.connectionSpriteCount; bitmask++) {
        const part = new DrawPart();
        part.flatIconId = OniItem.connectionSpriteId(this.oniItem.id, bitmask);
        part.connectionTag = DrawHelpers.connectionTag[bitmask];
        part.zIndex = 1.0;
        part.visible = false;
        part.onShown = this.noteConnectionPartShown;
        this.drawParts.push(part);
      }
    } else if (this.drawParts.length === 0 && this.oniItem.iconParts?.length) {
      // The icon in pieces, back to front. A piece tagged with a side is hidden
      // by applyTileablesToDrawPart while the same building is on that side.
      const count = this.oniItem.iconParts.length;
      this.oniItem.iconParts.forEach((iconPart, index) => {
        const part = new DrawPart();
        part.flatIconId = OniItem.iconPartId(this.oniItem.id, iconPart.name);
        part.rect = iconPart.rect;
        part.tileableTag =
          iconPart.hideWhenConnected != null
            ? BlueprintItem.tileableTagBySide[iconPart.hideWhenConnected]
            : null;
        part.zIndex = 1.0 - (count - 1 - index) / (count * 2);
        part.visible = false;
        this.drawParts.push(part);
      });
    } else if (this.drawParts.length === 0 && this.oniItem.flatIconId) {
      // A skin is a render of the whole building, so it stands in for the flat
      // icon and nothing else: a building drawn from connection sprites or icon
      // pieces above keeps them, since one picture cannot join to its neighbours.
      const skin = this.skin;
      const flatPart = new DrawPart();
      if (skin != null) {
        flatPart.flatIconId = BuildingSkin.imageId(skin.id);
        flatPart.rect = { ...skin.imageRect! };
        this.drawnSkinId = skin.id;
      } else flatPart.flatIconId = this.oniItem.flatIconId;
      flatPart.zIndex = 1.0;
      flatPart.visible = false;
      this.drawParts.push(flatPart);
    }
  }

  public toMdbBuilding(): MdbBuilding {
    let returnValue: MdbBuilding = {
      id: this.id,
    };

    let position = Vector2.clone(this.position);
    if (position == null) position = new Vector2(0, 0);

    returnValue.position = position;
    if (this.temperature != BlueprintItem.defaultTemperature)
      returnValue.temperature = this.temperature;

    let elements: string[] = [];
    let exportElements = false;

    for (let indexElement = 0; indexElement < this.buildableElements.length; indexElement++)
      if (this.buildableElements[indexElement] != this.oniItem.defaultElement[indexElement]) {
        elements[indexElement] = this.buildableElements[indexElement].id;
        exportElements = true;
      }

    if (exportElements) returnValue.elements = elements;

    if (this.uiSaveSettings.length > 0) {
      returnValue.settings = [];
      for (let setting of this.uiSaveSettings) {
        returnValue.settings.push(UiSaveSettings.clone(setting));
      }
    }

    if (this.buildingData != null && this.buildingData.length > 0)
      returnValue.buildingData = structuredClone(this.buildingData);

    if (this.orientation != Orientation.Neutral) returnValue.orientation = this.orientation;

    if (this.tempDisabled) returnValue.tempDisabled = true;

    return returnValue;
  }

  public toBniBuilding(): BniBuilding {
    let returnValue: BniBuilding = {
      buildingdef: this.id,
      flags: 0,
      offset: new Vector2(this.position.x, this.position.y),
      orientation: this.orientation,
      selected_elements: this.getSelectedElementsTag(),
    };

    if (this.buildingData != null && this.buildingData.length > 0)
      returnValue.buildingData = structuredClone(this.buildingData);

    // Omitted when false, exactly as the mod's own writer does.
    if (this.tempDisabled) returnValue.tempDisabled = true;

    return returnValue;
  }

  public getSelectedElementsTag(): number[] {
    let returnValue: number[] = [];

    for (let element of this.buildableElements) returnValue.push(element.tag);

    return returnValue;
  }

  public prepareBoundingBox() {
    let realSize = this.oniItem.size;
    if (Vector2.Zero.equals(realSize)) realSize = Vector2.One;

    let originalTopLeft = new Vector2(
      this.position.x + this.oniItem.tileOffset.x,
      this.position.y + this.oniItem.tileOffset.y + realSize.y - 1
    );
    let orignialBottomRight = new Vector2(
      originalTopLeft.x + realSize.x - 1,
      originalTopLeft.y - realSize.y + 1
    );

    let rotatedTopLeft = DrawHelpers.rotateVector2(originalTopLeft, this.position, this.rotation);
    let rotatedBottomRight = DrawHelpers.rotateVector2(
      orignialBottomRight,
      this.position,
      this.rotation
    );
    let flippedTopLeft = DrawHelpers.scaleVector2(rotatedTopLeft, this.position, this.scale);
    let flippedBottomRight = DrawHelpers.scaleVector2(
      rotatedBottomRight,
      this.position,
      this.scale
    );

    // A rotation goes through sin and cos, which leave a corner at 6e-17
    // where 0 is meant. Next to any other coordinate that is absorbed, but on
    // the row or column 0 it survives, and the cell loop below then stops one
    // short: a 2x2 building turned 270 degrees at y = 0 registered two of its
    // four cells, so the Build tool let another building stand in the rest.
    const snap = (value: number) =>
      Math.abs(value - Math.round(value)) < 1e-6 ? Math.round(value) : value;
    this.topLeft = new Vector2(
      snap(Math.min(flippedTopLeft.x, flippedBottomRight.x)),
      snap(Math.max(flippedTopLeft.y, flippedBottomRight.y))
    );
    this.bottomRight = new Vector2(
      snap(Math.max(flippedTopLeft.x, flippedBottomRight.x)),
      snap(Math.min(flippedTopLeft.y, flippedBottomRight.y))
    );

    this.tileIndexes = [];
    for (let x = this.topLeft.x; x <= this.bottomRight.x; x++)
      for (let y = this.topLeft.y; y >= this.bottomRight.y; y--)
        this.tileIndexes.push(DrawHelpers.getTileIndex(new Vector2(x, y)));

    //console.log(this.tileIndexes);
  }

  static tileableTagBySide: { [side: string]: SpriteTag } = {
    left: SpriteTag.tileable_left,
    right: SpriteTag.tileable_right,
    up: SpriteTag.tileable_up,
    down: SpriteTag.tileable_down,
  };

  private updateTileableParts: boolean = false;
  public updateTileables(blueprint: Blueprint) {
    const before = this.tileable.join();
    for (let i = 0; i < 4; i++) this.tileable[i] = false;

    // TODO fix beach chair

    if (this.oniItem.tileableLeftRight) {
      if (
        blueprint
          .getBlueprintItemsAt(new Vector2(this.position.x - 1, this.position.y))
          .filter(b => b.id == this.id).length > 0
      )
        this.tileable[0] = true;

      if (
        blueprint
          .getBlueprintItemsAt(new Vector2(this.position.x + 1, this.position.y))
          .filter(b => b.id == this.id).length > 0
      )
        this.tileable[1] = true;

      this.updateTileableParts = true;
    }

    if (this.oniItem.tileableTopBottom) {
      if (
        blueprint
          .getBlueprintItemsAt(new Vector2(this.position.x, this.position.y + 1))
          .filter(b => b.id == this.id).length > 0
      )
        this.tileable[2] = true;

      if (
        blueprint
          .getBlueprintItemsAt(new Vector2(this.position.x, this.position.y - 1))
          .filter(b => b.id == this.id).length > 0
      )
        this.tileable[3] = true;

      this.updateTileableParts = true;
    }

    // applyTileablesToDrawPart only ever hides. When a neighbour goes away the
    // cap it was hiding has to come back, so have the next draw rebuild every
    // part's visibility from scratch (cameraChanged) before the hides re-apply.
    if (this.tileable.join() !== before) this.reloadCamera = true;
  }

  // This is used by the build tool, TODO something cleaner
  setInvisible() {
    this.position = new Vector2(-99999, -99999);
  }

  // Show or hide what this item has already drawn, without destroying it.
  // setInvisible() only moves the item, and that new position reaches the
  // container on the next drawPixi -- no use to a caller that is about to stop
  // drawing it, which would leave the last frame's sprites parked on screen.
  // The utility sprites live on the camera's container rather than this item's,
  // so they need hiding separately; drawPixiUtility re-applies its own
  // per-overlay visibility on the next frame that draws.
  setDrawnVisible(visible: boolean) {
    if (this.container != null) this.container.visible = visible;
    if (this.utilitySprites != null)
      for (const sprite of this.utilitySprites) if (sprite != null) sprite.visible = visible;
  }

  // This is used by the selection tool to prioritize opaque buildings during selection
  // TODO probably not used anymore, could delete
  isOpaque: boolean = false;
  visualizationTint: number = -1;
  cameraChanged(camera: CameraService) {
    // Special case : we show the buildings in element mode
    // TODO general case for elements
    if (camera.overlay == Overlay.Unknown) Overlay.Base;

    // The Room overlay tints cavities on top of the normal Base render (like the
    // game's F11 view); items themselves keep their Base opacity and depth. So does
    // the Radiation overlay: what it adds is the radbolt port markers, which belong
    // to no building layer, and the per-cell radiation a blueprint cannot compute.
    const itemOverlay =
      camera.overlay == Overlay.Room || camera.overlay == Overlay.Radiation
        ? Overlay.Base
        : camera.overlay;

    this.isOpaque =
      this.oniItem.isOverlayPrimary(itemOverlay) || this.oniItem.isOverlaySecondary(itemOverlay);

    if (this.isOpaque) this.alpha = 1;
    else this.alpha = 0.3;

    // U59's Grid.SceneLayer places LogicWires (13) behind LogicGates (14), which
    // lets logic bridges arch over crossing wires, but non-bridge logic gates
    // (AND, FILTER, Memory, Ribbon Reader, ...) share LogicGates too and their
    // opaque flat icons bury wires routed across or between adjacent gates.
    // Place non-bridge LogicGates items just behind LogicWires (above
    // WireBridgesFront = 12) so wire connections stay visible while
    // LogicWireBridge and LogicRibbonBridge still arch over wires.
    const baseDepth =
      this.oniItem.zIndex == ZIndex.LogicGates &&
      this.oniItem.buildLocationRule != BuildLocationRule.LogicBridge
        ? ZIndex.LogicWires - 0.5
        : this.oniItem.zIndex;

    if (this.oniItem.isOverlayPrimary(itemOverlay)) this.depth = baseDepth + 100;
    else if (this.oniItem.isOverlaySecondary(itemOverlay)) this.depth = baseDepth + 50;
    else this.depth = baseDepth;

    // Wall-plane decals always render behind whatever they're placed against -
    // see BlueprintItem.backwallDepth above. Except in their own overlay, whose point is
    // to bring them out from behind the buildings that hide them: there they keep the
    // primary depth set above, over every dimmed building.
    if (
      this.oniItem.objectLayer == OniItem.objectLayerBackwall &&
      camera.overlay != Overlay.Backwall
    )
      this.depth = BlueprintItem.backwallDepth;

    if (this.isBuildCandidate) this.depth = 199;

    if (this.tempDisabled) this.alpha *= BlueprintItem.tempDisabledAlpha;

    this.visualizationTint = -1;
    for (let drawPart of this.drawParts) {
      drawPart.prepareVisibilityBasedOnDisplay(camera.display);

      drawPart.tint = this.tempDisabled ? BlueprintItem.tempDisabledTint : 0xffffff;
      drawPart.alpha = 1;

      drawPart.makeInvisibileIfHasTag(SpriteTag.white);

      if (this.isOpaque && (this.oniItem.isWire || this.oniItem.isBridge)) {
        if (drawPart.hasTag(SpriteTag.white)) {
          drawPart.visible = true;
          drawPart.zIndex = 1;
          this.visualizationTint = this.oniItem.backColor;
          drawPart.alpha = 0.7;
        }

        if (camera.display == Display.blueprint) {
          drawPart.makeInvisibileIfHasTag(SpriteTag.place);
          drawPart.makeVisibileIfHasTag(SpriteTag.solid);
        }
      }

      if (camera.visualization == Visualization.temperature) {
        if (drawPart.hasTag(SpriteTag.white)) {
          drawPart.visible = true;
          drawPart.zIndex = 1;
          this.visualizationTint = DrawHelpers.temperatureToColor(this.temperature);
          drawPart.alpha = 0.7;
        }
      }

      if (camera.visualization == Visualization.elements) {
        if (drawPart.hasTag(SpriteTag.white)) {
          drawPart.visible = true;
          drawPart.zIndex = 1;
          this.visualizationTint = this.buildableElements[0].color;
          drawPart.alpha = 0.8;
        }
      }

      if (drawPart.hasTag(SpriteTag.white)) {
        drawPart.tint = this.visualizationTint;
      }

      this.applyTileablesToDrawPart(drawPart);
    }
  }

  modulateBuildCandidateTint(camera: CameraService) {
    for (let drawPart of this.drawParts) {
      if (camera.display == Display.solid) {
        if (drawPart.hasTag(SpriteTag.white)) {
          if (this.buildCandidateResult.canBuild) {
            drawPart.visible = false;
          } else {
            drawPart.visible = true;
            drawPart.zIndex = 1;
            drawPart.tint = 0xef0000;
            drawPart.alpha = 0.7;
          }
        }
      } else if (camera.display == Display.blueprint) {
        if (drawPart.hasTag(SpriteTag.place)) {
          if (this.buildCandidateResult.canBuild) {
            drawPart.tint = 0xffffff;
          } else {
            drawPart.tint = 0xea3333;
          }
        } else if (drawPart.hasTag(SpriteTag.white)) {
          if (this.buildCandidateResult.canBuild) {
            drawPart.tint = this.oniItem.backColor;
          } else {
            drawPart.tint = 0xea3333;
          }
        }
      }

      this.applyTileablesToDrawPart(drawPart);
    }
  }

  modulateSelectedTint(camera: CameraService) {
    for (let drawPart of this.drawParts) {
      if (camera.display == Display.solid) {
        if (drawPart.hasTag(SpriteTag.white)) {
          if (this.visualizationTint != -1) {
            // If the drawPart is visible, we assume the code before already set the correct values, and we just modulate the tint
            drawPart.tint = DrawHelpers.blendColor(
              this.visualizationTint,
              0x4cff00,
              camera.sinWave
            );
          } else {
            drawPart.visible = true;
            drawPart.zIndex = 1;
            drawPart.tint = 0x4cff00;
            drawPart.alpha = camera.sinWave * 0.8;
          }
        } else if (drawPart.hasTag(SpriteTag.solid) && this.visualizationTint == -1) {
          // Most buildings, tiles, and pipes have no white overlay sprite.
          // Pulse the solid sprite itself — cameraChanged sets its tint to 0xffffff so
          // the base is stable and the blend does not accumulate across frames.
          drawPart.tint = DrawHelpers.blendColor(0xffffff, 0x4cff00, camera.sinWave);
        }
      } else if (camera.display == Display.blueprint) {
        if (drawPart.hasTag(SpriteTag.place)) {
          drawPart.tint = DrawHelpers.blendColor(0xffffff, 0x4cff00, camera.sinWave);
        } else if (drawPart.hasTag(SpriteTag.white) && this.visualizationTint !== -1) {
          drawPart.tint = DrawHelpers.blendColor(this.visualizationTint, 0x4cff00, camera.sinWave);
        }
      }

      this.applyTileablesToDrawPart(drawPart);
    }
  }

  applyTileablesToDrawPart(drawPart: DrawPart) {
    if (this.tileable[0]) drawPart.makeInvisibileIfHasTag(SpriteTag.tileable_left);
    if (this.tileable[1]) drawPart.makeInvisibileIfHasTag(SpriteTag.tileable_right);
    if (this.tileable[2]) drawPart.makeInvisibileIfHasTag(SpriteTag.tileable_up);
    if (this.tileable[3]) drawPart.makeInvisibileIfHasTag(SpriteTag.tileable_down);
  }

  // Pixi stuff
  utilitySprites: any[] = [];
  // The sprite id each utility marker was built from, to rebuild one whose sprite changes.
  utilitySpriteIds: string[] = [];
  container: any;
  containerCreated: boolean = false;
  reloadCamera: boolean = true;
  public drawPixi(camera: CameraService, pixiUtil: PixiUtil) {
    // Never draw a destroyed item. Without this, destroy() clearing the
    // container would make the next draw silently build a fresh one and
    // resurrect an item that is supposed to be gone -- and before destroy()
    // cleared it, the same draw threw on the dead container instead. Callers
    // are expected to drop their references; this is the safety net for the
    // ones that don't.
    if (this.destroyed) return;

    this.drawPixiUtility(camera, pixiUtil);

    if (this.reloadCamera) {
      this.cameraChanged(camera);
      this.reloadCamera = false;
    }

    if (this.updateTileableParts) {
      for (let drawPart of this.drawParts) this.applyTileablesToDrawPart(drawPart);
      this.updateTileableParts = false;
    }

    if (this.selected) this.modulateSelectedTint(camera);
    if (this.isBuildCandidate) this.modulateBuildCandidateTint(camera);

    // Create the container
    if (!this.containerCreated) {
      this.container = pixiUtil.getNewContainer();
      //this.container.sortableChildren = true;
      camera.addToContainer(this.container);
      this.containerCreated = true;

      for (let drawPart of this.drawParts)
        drawPart.prepareSprite(this.container, this.oniItem, pixiUtil);
      this.shownConnectionPart = this.findShownConnectionPart();
    } else if (this.connectionPartShown) {
      // Its connections changed (a neighbour was built or removed), or the
      // camera did: the part now shown may never have been shown before.
      for (let drawPart of this.drawParts)
        if (drawPart.sprite == null) drawPart.prepareSprite(this.container, this.oniItem, pixiUtil);
      // The part shown until now stays on screen until the new one's image is
      // in, which for a part that has been shown before is at once.
      const shown = this.findShownConnectionPart();
      if (shown != null && shown !== this.shownConnectionPart) {
        // What is on screen now: the part still standing in for an image that
        // has not arrived, or else the part shown until this frame.
        const onScreen = this.connectionStandIn?.isStandingIn
          ? this.connectionStandIn
          : this.shownConnectionPart;
        if (this.connectionStandIn !== onScreen) this.connectionStandIn?.stopStandingIn();
        this.connectionStandIn = null;
        if (onScreen === shown) onScreen.stopStandingIn();
        else if (onScreen?.standInUntilLoaded(shown.sprite.texture?.baseTexture))
          this.connectionStandIn = onScreen;
        this.shownConnectionPart = shown;
      }
    }
    this.connectionPartShown = false;

    let sizeCorrected = new Vector2((camera.currentZoom / 100) * 1, (camera.currentZoom / 100) * 1);

    let positionCorrected = new Vector2(
      (this.position.x + camera.cameraOffset.x + 0.5) * camera.currentZoom,
      (-this.position.y + camera.cameraOffset.y + 0.5) * camera.currentZoom
    );

    // If the texture has not loaded, draw a debug rectangle
    // TODO draw debug until all drawParts are ready
    //if (!sprite.texture.baseTexture.valid) this.drawPixiDebug(camera, drawPixi, positionCorrected);

    // Debug
    //this.drawPixiDebug(camera, drawPixi, positionCorrected);

    this.container.x = positionCorrected.x;
    this.container.y = positionCorrected.y;

    //this.container.x = Math.floor(this.container.x);
    //this.container.y = Math.floor(this.container.y);

    this.container.scale.x = this.scale.x * sizeCorrected.x;
    this.container.scale.y = this.scale.y * sizeCorrected.y;
    this.container.angle = this.rotation;

    // Overlay stuff
    this.container.zIndex = this.depth;
    this.container.alpha = this.alpha;

    // Off-screen items keep their container (position, tint, selection state
    // all stay current above) but are left out of the render pass. PIXI
    // otherwise batches every sprite of every item each frame, which is what
    // makes a large blueprint slow to pan at the zoom levels where only a
    // fraction of it fits the canvas. `renderable` rather than `visible`,
    // which setDrawnVisible owns. The margin covers art that overhangs its
    // footprint: a uiImageRect icon, a connection sprite's cap, a rotated
    // multi-cell building.
    this.container.renderable = camera.isCellRectVisible(
      this.topLeft,
      this.bottomRight,
      BlueprintItem.offscreenMarginCells
    );
    // The port markers sit on the camera's container, not this one, so the
    // flag has to reach each of them directly — and be restored the same way.
    if (this.utilitySprites != null)
      for (const sprite of this.utilitySprites)
        if (sprite != null) sprite.renderable = this.container.renderable;
  }

  // Cells of slack around an item's footprint before it is culled.
  static offscreenMarginCells = 4;

  // The way a radbolt output fires, as an EightDirection name. The Radbolt Generator,
  // Manual Radbolt Generator and Radbolt Reflector fire the way the player set them, saved
  // in the blueprint as a `Direction` (an EightDirection index, absolute: the building's
  // rotation does not turn it); the export's `direction` is only the prefab default. The
  // Radbolt Joint Plate has no setting: the game derives its direction from the building's
  // rotation, so the exported one turns with the building. With neither, undefined, and the
  // game draws the Up arrow.
  radboltOutputDirection(connection: UtilityConnection): string | undefined {
    for (const entry of this.buildingData ?? []) {
      const saved = entry.Value?.Direction;
      if (Number.isInteger(saved) && saved >= 0 && saved < EIGHT_DIRECTIONS.length)
        return EIGHT_DIRECTIONS[saved];
    }
    if (connection.direction == null) return undefined;
    if (!BlueprintItem.radboltDirectionTurnsWithBuilding.has(this.id)) return connection.direction;
    return ConnectionHelper.transformEightDirection(connection.direction, v =>
      DrawHelpers.scaleVector2(
        DrawHelpers.rotateVector2(v, Vector2.Zero, this.rotation),
        Vector2.Zero,
        this.scale
      )
    );
  }

  static radboltDirectionTurnsWithBuilding = new Set(['HEPBridgeTile']);

  // A radbolt port marker: the glyph on the black rounded square the gas, liquid and power
  // port icons have baked into their art (the radbolt sprites are the bare glyph). Built in
  // a 100-unit box whose bounds start at 0: PIXI scales a container's width and height
  // from its local bounds without moving them to the origin, so an inset background would
  // shift the marker off its cell.
  static radboltMarker(pixiUtil: PixiUtil, texture: any, spriteInfo: SpriteInfo, tint: number) {
    const box = 100;
    const marker = pixiUtil.getNewContainer();
    const background = pixiUtil.getNewGraphics();
    background.beginFill(0x000000);
    background.drawRoundedRect(0, 0, box, box, 8);
    background.endFill();
    marker.addChild(background);

    const glyph = pixiUtil.getSpriteFrom(texture);
    const glyphSize = spriteInfo.uvSize;
    const fit = (box * 0.78) / Math.max(glyphSize.x, glyphSize.y, 1);
    glyph.width = glyphSize.x * fit;
    glyph.height = glyphSize.y * fit;
    glyph.x = (box - glyph.width) / 2;
    glyph.y = (box - glyph.height) / 2;
    glyph.tint = tint;
    marker.addChild(glyph);
    return marker;
  }

  private drawPixiUtility(camera: CameraService, pixiUtil: PixiUtil) {
    if (this.utilitySprites == null) this.utilitySprites = [];

    for (
      let connexionIndex = 0;
      connexionIndex < this.oniItem.utilityConnections.length;
      connexionIndex++
    ) {
      let connection = this.oniItem.utilityConnections[connexionIndex];

      //console.log(camera.overlay)
      // Pass to the next connection if this one should not be displayed on this overlay
      if (camera.overlay != ConnectionHelper.getConnectionOverlay(connection.type)) {
        // First we disable the sprites if they are created, then we move on the the next connection
        if (this.utilitySprites[connexionIndex] != null)
          this.utilitySprites[connexionIndex].visible = false;
        continue;
      } else if (this.utilitySprites[connexionIndex] != null)
        this.utilitySprites[connexionIndex].visible = true;

      let connectionPosition = this.utilityConnectionOffsets[connexionIndex];

      // A port icon is half a cell, centred on its cell; a radbolt port's is twice that.
      const iconCells = 0.5 * ConnectionHelper.getConnectionIconScale(connection.type);
      const iconMargin = (1 - iconCells) / 2;
      let drawPos = new Vector2(
        (this.position.x + connectionPosition.x + camera.cameraOffset.x + iconMargin) *
          camera.currentZoom,
        (-this.position.y - connectionPosition.y + camera.cameraOffset.y + iconMargin) *
          camera.currentZoom
      );
      let drawSize = new Vector2(iconCells * camera.currentZoom, iconCells * camera.currentZoom);

      let connectionSprite = ConnectionHelper.getConnectionSprite(
        connection.type == ConnectionType.HIGH_ENERGY_PARTICLE_OUTPUT
          ? { ...connection, direction: this.radboltOutputDirection(connection) }
          : connection
      );
      let tint = connectionSprite.color;

      // A radbolt output's arrow is a different sprite per direction, and the direction
      // follows a setting or the building's rotation: rebuild the marker when it changes.
      const builtFrom = this.utilitySpriteIds[connexionIndex];
      if (
        this.utilitySprites[connexionIndex] != null &&
        builtFrom != null &&
        builtFrom != connectionSprite.spriteInfoId
      ) {
        this.utilitySprites[connexionIndex].destroy({ children: true });
        this.utilitySprites[connexionIndex] = null;
      }

      if (this.utilitySprites[connexionIndex] == null) {
        let connectionSpriteInfo = SpriteInfo.getSpriteInfo(connectionSprite.spriteInfoId);
        if (connectionSpriteInfo != null) {
          let connectionTexture = connectionSpriteInfo.getTexture(pixiUtil);
          if (connectionTexture != null) {
            const marker = ConnectionHelper.isRadbolt(connection.type)
              ? BlueprintItem.radboltMarker(pixiUtil, connectionTexture, connectionSpriteInfo, tint)
              : pixiUtil.getSpriteFrom(connectionTexture);
            if (!ConnectionHelper.isRadbolt(connection.type)) marker.tint = tint;
            marker.zIndex = 200;
            this.utilitySprites[connexionIndex] = marker;
            this.utilitySpriteIds[connexionIndex] = connectionSprite.spriteInfoId;
            camera.addToContainer(marker);
          }
        }
      }

      // TODO correct sizes pour incons
      if (this.utilitySprites[connexionIndex] != null) {
        this.utilitySprites[connexionIndex].x = drawPos.x;
        this.utilitySprites[connexionIndex].y = drawPos.y;
        this.utilitySprites[connexionIndex].width = drawSize.x;
        this.utilitySprites[connexionIndex].height = drawSize.y;
        // The port markers live on the camera's container, not this item's, so
        // the container alpha a disabled building gets in cameraChanged never
        // reaches them. Set every frame, like the position: toggling the flag
        // has to take effect on markers that already exist.
        this.utilitySprites[connexionIndex].alpha = this.tempDisabled
          ? BlueprintItem.tempDisabledAlpha
          : 1;

        if (this.utilitySprites[connexionIndex].texture?.baseTexture?.valid === false) {
          /* TODO Add colored squares event if the images have not yet loaded
          let delta = 0.25;
          let rectanglePosition = new Vector2(
            this.position.x + connectionPosition.x + 0.5,
            this.position.y + connectionPosition.y - 0.5
          );
          drawPixi.drawTileRectangle(camera, 
            new Vector2(rectanglePosition.x - delta, rectanglePosition.y + delta),
            new Vector2(rectanglePosition.x + delta, rectanglePosition.y - delta),
            true, 2, tint, 0, 1, 1);
            */
        }
      }

      //drawPixi.FillRect(0xFFFF00, drawPos.x, drawPos.y, drawSize.x, drawSize.y)
    }
  }

  /* 
  // TODO Add debug drwaing if the image has not loaded yet
  private drawPixiDebug(camera: CameraService, drawPixi: DrawPixi, positionCorrected: Vector2)
  {
    let delta = 0.2;
    drawPixi.drawTileRectangle(
      camera,
      new Vector2(this.topLeft.x + delta, this.topLeft.y + 0 - delta),
      new Vector2(this.bottomRight.x + 1 - delta, this.bottomRight.y - 1 + delta),
      false,
      2,
      0xFF0000,
      0x000000,
      0.5,
      0.5
    );

    
    drawPixi.backGraphics.lineStyle(2, 0x000000, 1);
    drawPixi.backGraphics.moveTo(positionCorrected.x - 5, positionCorrected.y);
    drawPixi.backGraphics.lineTo(positionCorrected.x + 5, positionCorrected.y);
    drawPixi.backGraphics.moveTo(positionCorrected.x, positionCorrected.y - 5);
    drawPixi.backGraphics.lineTo(positionCorrected.x, positionCorrected.y + 5);
  }
  */

  sortChildren() {
    if (this.container != null) stableSortChildren(this.container);
  }

  destroyed: boolean = false;
  public destroy() {
    // Return if this is already destoryed
    if (this.destroyed) {
      return;
    }

    // Its listeners sit on a texture that is shared and outlives this item.
    this.connectionStandIn?.stopStandingIn();
    this.connectionStandIn = null;

    // Destroy the main sprite
    if (this.container != null)
      this.container.destroy({ baseTexture: false, texture: false, children: true });

    // And the utility sprites
    if (this.utilitySprites != null) for (let s of this.utilitySprites) if (s != null) s.destroy();

    // Drop the PIXI references rather than leaving destroyed objects reachable.
    // A destroyed PIXI container has a null transform, so a later `container.x =`
    // throws -- and drawPixi runs inside the PIXI ticker, where one throw kills
    // every subsequent frame and the editor stops repainting altogether. Leaving
    // containerCreated = true made a destroyed item look fully initialised to
    // every drawing path; clearing both means the only thing that distinguishes
    // it is the `destroyed` flag drawPixi now checks.
    this.container = null;
    this.containerCreated = false;
    this.utilitySprites = [];
    this.utilitySpriteIds = [];

    this.destroyed = true;
  }
}

export class BuildCandidateResult {
  public canBuild: boolean = true;
  public cantBuildReason: string = '';
}
