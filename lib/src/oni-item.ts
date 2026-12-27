import { Orientation } from './enums/orientation';
import { Vector2 } from './vector2';
import { UtilityConnection, ConnectionHelper } from './utility-connection';
import { BuildableElement } from './b-export/b-element';
import { BUiScreen } from './b-export/b-ui-screen';
import { SpriteModifierGroup } from './drawing/sprite-modifier-group';
import { PermittedRotations } from './enums/permitted-rotations';
import { ZIndex } from './enums/z-index';
import { Overlay } from './enums/overlay';
import {
  BBuilding,
  BBuildingStored,
  unpackBuilding,
  BIconPart,
  BuildingAttachPoint,
  BuildingSettingsInfo,
  RocketModuleInfo,
  ROCKET_ATTACH_TAG,
} from './b-export/b-building';
import { StringHelpers } from './string-helpers';
import { SpriteModifier } from './drawing/sprite-modifier';
import { BuildMenuItem, BuildMenuCategory } from './b-export/b-build-order';
import { BuildLocationRule } from './enums/build-location-rule';
import { ConnectionType } from './enums/connection-type';
import { ImageSource } from './drawing/image-source';
import { AreaOfEffect, dedupeAreasOfEffect } from './area-of-effect';

export class OniItem {
  static elementId = 'Element';
  // The retired website annotation type. No OniItem is registered for it any
  // more — the id survives only so stored blueprints can be recognised and
  // converted to world notes on read (see note-conversion.ts), and so the
  // metadata backfill keeps treating it as synthetic rather than modded.
  static infoId = 'Info';
  static defaultColor = '#696969';

  id: string;
  name: string = '';
  dlcIds: string[] = [];
  // Room-system tags (see BBuilding.roomTags) — consumed by the room detector.
  roomTags: string[] = [];
  // Steam workshop id of the source mod; undefined ⇒ vanilla building.
  mod?: string;
  modTitle?: string;
  get isModded(): boolean {
    return this.mod != null;
  }

  // Attachment model (see BBuilding). A rocket is a stack: each module's origin cell
  // sits on the `Rocket` hardpoint of the module (or LaunchPad) beneath it.
  attachableTo?: string;
  attachablePosition: Vector2 = new Vector2();
  attachPoints: BuildingAttachPoint[] = [];
  rocketModule?: RocketModuleInfo;
  // Which user settings the completed building accepts, with their ranges (see
  // BuildingSettingsInfo). Read by the settings catalogue to bound a stored value.
  settings?: BuildingSettingsInfo;
  get isRocketModule(): boolean {
    return this.rocketModule != null;
  }
  // The offset (from the origin cell, unrotated) of the hardpoint this building
  // offers to a rocket module, or undefined when nothing can stack on it -- a
  // nosecone, or anything that is not part of a rocket.
  get rocketAttachPoint(): BuildingAttachPoint | undefined {
    return this.attachPoints.find(point => point.tag == ROCKET_ATTACH_TAG);
  }

  // imageId here is used for some stuff (generating white background textures)
  imageId: string = '';
  iconUrl: string = '';
  // Menu-sized rendition of iconUrl for <img> tags; equals iconUrl when the
  // building has no flat icon to thumbnail.
  thumbUrl: string = '';
  flatIconId: string = '';
  spriteModifierId: string = '';
  isWire: boolean = false;
  isTile: boolean = false;
  // Solid foundation (bounds rooms) — see BBuilding.isFoundation. isTile alone
  // can't be used for room boundaries: it's also true for kanim-tiled wires/pipes.
  isFoundation: boolean = false;
  isBridge: boolean = false;
  isElement: boolean = false;
  size: Vector2 = new Vector2();
  tileOffset: Vector2 = new Vector2();
  utilityConnections: UtilityConnection[] = [];
  areasOfEffect: AreaOfEffect[] = [];
  backColor: number = 0x000000;
  frontColor: number = 0xffffff;
  orientations: Orientation[] = [];
  dragBuild: boolean = false;
  objectLayer: number = 0; // TODO import enum?
  buildableElementsArray: BuildableElement[][] = [];
  defaultElement: BuildableElement[] = [];
  materialMass: number[] = [0];
  // The construction-material tags, one per materialMass slot ("Metal",
  // "RefinedMetal", "BuildableRaw&Metal"): what the build menu's tooltip names.
  materialCategory: string[] = [];
  secondaryMaterialCosts: { element: BuildableElement; mass: number; category?: string }[] = [];
  uiScreens: BUiScreen[] = [];
  spriteGroup: SpriteModifierGroup = new SpriteModifierGroup();

  tileableLeftRight: boolean = false;
  tileableTopBottom: boolean = false;

  // True when this building has per-connection-state sprites (16 PNGs, one per
  // 4-bit neighbour bitmask). When set, the item renders connectionSpriteId(mask)
  // instead of the single flat icon.
  connectionSprites: boolean = false;
  // canvas/cell scale per axis for connection sprites (see BBuilding.connectionScale)
  connectionScale: Vector2 = new Vector2(1, 1);
  // optional flat-icon placement rectangle in cells (see BBuilding.uiImageRect)
  uiImageRect?: { x: number; y: number; w: number; h: number };
  // pieces drawn instead of the flat icon when placed (see BBuilding.iconParts)
  iconParts: BIconPart[] = [];
  public static iconPartId(prefabId: string, name: string): string {
    return 'iconpart_' + prefabId + '_' + name;
  }
  static connectionSpriteCount = 16;
  public static connectionSpriteId(prefabId: string, bitmask: number): string {
    return 'connection_' + prefabId + '_' + bitmask;
  }

  get isPartOfCircuit(): boolean {
    for (let utility of this.utilityConnections)
      if (utility.type == ConnectionType.POWER_INPUT || utility.type == ConnectionType.POWER_OUTPUT)
        return true;

    if (this.zIndex == ZIndex.Wires) return true;

    return false;
  }

  private permittedRotations_: PermittedRotations = PermittedRotations.Unrotatable;
  get permittedRotations() {
    return this.permittedRotations_;
  }
  set permittedRotations(value: PermittedRotations) {
    this.permittedRotations_ = value;

    if (value == PermittedRotations.Unrotatable) this.orientations = [Orientation.Neutral];
    else if (value == PermittedRotations.FlipH)
      this.orientations = [Orientation.Neutral, Orientation.FlipH];
    else if (value == PermittedRotations.FlipV)
      this.orientations = [Orientation.Neutral, Orientation.FlipV];
    else if (value == PermittedRotations.R90)
      this.orientations = [Orientation.Neutral, Orientation.R90];
    else if (value == PermittedRotations.R360)
      this.orientations = [
        Orientation.Neutral,
        Orientation.R90,
        Orientation.R180,
        Orientation.R270,
      ];
  }

  buildLocationRule: BuildLocationRule = BuildLocationRule.Anywhere;

  // Overlay
  zIndex: ZIndex = ZIndex.Building;
  overlay: Overlay = Overlay.Base;

  constructor(id: string) {
    this.id = id;
    this.cleanUp();
  }

  public copyFrom(original: BBuilding) {
    this.id = original.prefabId;
    this.name = original.name;
    this.dlcIds = original.dlcIds ?? [];
    this.roomTags = original.roomTags ?? [];
    this.mod = original.mod;
    this.modTitle = original.modTitle;
    this.size = original.sizeInCells;
    this.isWire = original.isUtility;
    this.isBridge = original.isBridge;
    this.isTile = original.isTile;
    this.isFoundation = original.isFoundation ?? false;
    this.areasOfEffect = dedupeAreasOfEffect(original.areasOfEffect);

    this.attachableTo = original.attachableTo;
    this.attachablePosition = original.attachablePosition
      ? new Vector2(original.attachablePosition.x, original.attachablePosition.y)
      : new Vector2();
    this.attachPoints = (original.attachPoints ?? []).map(point => ({
      offset: { x: point.offset.x, y: point.offset.y },
      tag: point.tag,
    }));
    this.settings = original.settings ? structuredClone(original.settings) : undefined;
    this.rocketModule = original.rocketModule
      ? { ...original.rocketModule, buildConditions: [...original.rocketModule.buildConditions] }
      : undefined;

    this.spriteModifierId = original.kanimPrefix;
    if (original.uiImage) {
      const flatUrl = StringHelpers.flatIconUrl(original.uiImage);
      this.iconUrl = flatUrl;
      this.thumbUrl = StringHelpers.iconThumbUrl(original.uiImage);
      this.flatIconId = original.uiImage;
      ImageSource.AddImagePixi(original.uiImage, flatUrl);
    } else {
      this.iconUrl = StringHelpers.createUrl(original.kanimPrefix + 'ui_0', true);
      this.thumbUrl = this.iconUrl;
      this.flatIconId = '';
    }

    // Per-connection-state sprites: register one image source per bitmask so the
    // renderer can swap them based on neighbour connections. The build/select menu
    // keeps using the single canonical iconUrl above.
    this.connectionSprites = original.connectionSprites;
    this.connectionScale = original.connectionScale
      ? new Vector2(original.connectionScale.x, original.connectionScale.y)
      : new Vector2(1, 1);
    this.uiImageRect = original.uiImageRect ? { ...original.uiImageRect } : undefined;
    this.iconParts = (original.iconParts ?? []).map(part => ({ ...part, rect: { ...part.rect } }));
    for (const part of this.iconParts)
      ImageSource.AddImagePixi(
        OniItem.iconPartId(this.id, part.name),
        StringHelpers.iconPartUrl(this.id, part.name)
      );
    if (this.connectionSprites) {
      for (let bitmask = 0; bitmask < OniItem.connectionSpriteCount; bitmask++) {
        const id = OniItem.connectionSpriteId(this.id, bitmask);
        ImageSource.AddImagePixi(
          id,
          'assets/connection_sprites/' + this.id + '/' + bitmask + '.png'
        );
      }
    }
    this.zIndex = original.sceneLayer;
    this.overlay = this.getRealOverlay(original.viewMode);
    this.backColor = original.backColor;
    this.frontColor = original.frontColor;

    this.dragBuild = original.dragBuild;
    this.objectLayer = original.objectLayer;
    this.permittedRotations = original.permittedRotations;

    this.tileableLeftRight = original.tileableLeftRight;
    this.tileableTopBottom = original.tileableTopBottom;
    this.buildLocationRule = original.buildLocationRule;

    // TODO not sure if this is usefull still
    let imageId: string = original.textureName;
    StringHelpers.createUrl(imageId, false);
    //ImageSource.AddImagePixi(imageId, imageUrl);

    // Map material categories to selectable elements; ignore non-selectable categories
    // and drop empty slots so UI shows only real construction materials.
    const allMaterialElements = BuildableElement.getElementsFromTags(original.materialCategory);
    this.buildableElementsArray = allMaterialElements.filter(elements => elements.length > 0);

    this.defaultElement = [];
    for (
      let indexElements = 0;
      indexElements < this.buildableElementsArray.length;
      indexElements++
    ) {
      const buildableElements = this.buildableElementsArray[indexElements];
      if (buildableElements.length > 0) this.defaultElement[indexElements] = buildableElements[0];
    }

    // Collect secondary material costs (non-selectable materials like BuildingFiber)
    this.secondaryMaterialCosts = [];
    for (let i = 0; i < original.materialCategory.length; i++) {
      const category = original.materialCategory[i];
      const mass = original.materialMass[i];

      // If this category was filtered out (empty elements), it's a secondary cost
      if (i >= allMaterialElements.length || allMaterialElements[i].length === 0) {
        // Try to find a representative element for display purposes
        let displayElement: BuildableElement | null = null;
        if (category === 'BuildingFiber') {
          // Look for reed fiber or similar fiber element
          for (const element of BuildableElement.elements) {
            if (
              element.id.toLowerCase().includes('reed') ||
              element.id.toLowerCase().includes('fiber') ||
              element.oreTags.includes('Fiber')
            ) {
              displayElement = element;
              break;
            }
          }

          // If no fiber element found, create a text-only placeholder
          // Better to show no icon than the wrong icon
          if (!displayElement) {
            displayElement = new BuildableElement();
            displayElement.id = 'BuildingFiber';
            displayElement.name = 'Reed Fiber';
            displayElement.color = 0x8b4513; // Brown color
            displayElement.uiColor = 0x8b4513;
            displayElement.conduitColor = 0x8b4513;
            displayElement.icon = ''; // No icon
            displayElement.iconUrl = ''; // No icon URL
            displayElement.oreTags = ['Fiber', 'BuildableAny'];
            displayElement.buildMenuSort = 999;
          }
        }

        if (displayElement) {
          this.secondaryMaterialCosts.push({ element: displayElement, mass, category });
        }
      }
    }

    this.materialMass = [];
    for (let mass of original.materialMass) this.materialMass.push(mass);
    this.materialCategory = [...(original.materialCategory ?? [])];

    this.uiScreens = [];
    for (let uiScreen of original.uiScreens) this.uiScreens.push(BUiScreen.clone(uiScreen));

    this.spriteGroup = new SpriteModifierGroup();
    this.spriteGroup.importFrom(original.sprites);
    /*
    for (let spriteGroup of original.sprites) {
      let newGroup = SpriteModifierGroup.copyFrom(spriteGroup);
      this.spriteGroups.set(newGroup.groupName, newGroup);
    }
    */

    this.imageId = imageId;

    this.utilityConnections = [];
    if (original.utilities != null)
      for (let connection of original.utilities)
        this.utilityConnections.push({
          type: connection.type,
          offset: connection.offset && new Vector2(connection.offset.x, connection.offset.y),
          isSecondary: connection.isSecondary,
          ...(connection.direction != null ? { direction: connection.direction } : {}),
        });
  }

  public getRealOverlay(overlay: Overlay) {
    let returnValue: Overlay = overlay;

    switch (overlay) {
      case Overlay.Decor:
      case Overlay.Light:
      case Overlay.Oxygen:
      case Overlay.Room:
      case Overlay.Temperature:
      case Overlay.Unknown:
      case Overlay.Radiation:
      case Overlay.Backwall:
        returnValue = Overlay.Base;
    }

    return returnValue;
  }

  public cleanUp() {
    if (this.isTile == null) this.isTile = false;
    if (this.isFoundation == null) this.isFoundation = false;
    if (this.isWire == null) this.isWire = false;
    if (this.isBridge == null) this.isBridge = false;
    if (this.isElement == null) this.isElement = false;
    if (this.size == null) this.size = new Vector2();
    if (this.utilityConnections == null) this.utilityConnections = [];
    if (this.areasOfEffect == null) this.areasOfEffect = [];
    if (this.attachPoints == null) this.attachPoints = [];
    if (this.attachablePosition == null) this.attachablePosition = new Vector2();
    if (this.zIndex == null) this.zIndex = ZIndex.Building;
    if (this.permittedRotations == null) this.permittedRotations = PermittedRotations.Unrotatable;
    if (this.backColor == null) this.backColor = 0x000000;
    if (this.frontColor == null) this.frontColor = 0xffffff;
    if (this.buildableElementsArray == null || this.buildableElementsArray.length == 0)
      this.buildableElementsArray = [[BuildableElement.getElement('Vacuum')]];
    if (this.materialMass == null) this.materialMass = [0];
    if (this.materialCategory == null) this.materialCategory = [];
    if (this.secondaryMaterialCosts == null) this.secondaryMaterialCosts = [];
    if (this.uiScreens == null) this.uiScreens = [];
    if (this.spriteGroup == null) this.spriteGroup = new SpriteModifierGroup();
    if (this.flatIconId == null) this.flatIconId = '';
    if (this.dlcIds == null) this.dlcIds = [];
    if (this.roomTags == null) this.roomTags = [];
    if (this.tileableLeftRight == null) this.tileableLeftRight = false;
    if (this.tileableTopBottom == null) this.tileableTopBottom = false;
    if (this.connectionSprites == null) this.connectionSprites = false;
    if (this.connectionScale == null) this.connectionScale = new Vector2(1, 1);
    if (this.defaultElement == null || this.defaultElement.length == 0)
      this.defaultElement = [BuildableElement.getElement('Vacuum')];
    if (this.overlay == null) this.overlay = Overlay.Base;
    if (this.buildLocationRule == null) this.buildLocationRule = BuildLocationRule.Anywhere;

    if (Vector2.Zero.equals(this.size)) this.tileOffset = Vector2.Zero;
    else {
      this.tileOffset = new Vector2(1 - (this.size.x + (this.size.x % 2)) / 2, 0);
    }
  }

  public static oniItemsMap: Map<string, OniItem>;
  public static get oniItems() {
    return Array.from(OniItem.oniItemsMap.values());
  }
  public static init() {
    OniItem.oniItemsMap = new Map<string, OniItem>();
  }

  // Takes the stored shape (BBuildingStored); a full record loads the same.
  public static load(buildings: BBuildingStored[]) {
    for (let building of buildings.map(unpackBuilding)) {
      let oniItem = new OniItem(building.prefabId);
      oniItem.copyFrom(building);
      oniItem.cleanUp();

      // If the building is a tile, we need to generate its spriteInfos and sprite modifiers
      if (oniItem.isTile) {
        //SpriteInfo.addSpriteInfoArray(DrawHelpers.generateTileSpriteInfo(building.kanimPrefix, building.textureName));
        //SpriteModifier.addTileSpriteModifier(building.kanimPrefix);
      }

      SpriteModifier.AddSpriteModifier(building);

      OniItem.oniItemsMap.set(oniItem.id, oniItem);
    }

    let elementOniItem = new OniItem(OniItem.elementId);
    elementOniItem.name = OniItem.elementId;
    elementOniItem.isElement = true;
    elementOniItem.zIndex = ZIndex.GasFront;
    elementOniItem.spriteGroup = new SpriteModifierGroup();
    elementOniItem.spriteGroup.spriteModifiers.push(
      SpriteModifier.getSpriteModifer('element_tile_back')
    );
    elementOniItem.spriteGroup.spriteModifiers.push(
      SpriteModifier.getSpriteModifer('gas_tile_front')
    );
    elementOniItem.spriteGroup.spriteModifiers.push(
      SpriteModifier.getSpriteModifer('liquid_tile_front')
    );
    elementOniItem.spriteGroup.spriteModifiers.push(
      SpriteModifier.getSpriteModifer('vacuum_tile_front')
    );
    elementOniItem.cleanUp();
    OniItem.oniItemsMap.set(elementOniItem.id, elementOniItem);
  }

  // ObjectLayer.Building in the game's grid; buildings on this layer are physical
  // structures even when their sceneLayer is a wire/conduit render layer.
  static readonly objectLayerBuilding = 1;

  // ObjectLayer.Backwall: wall-plane props (ExteriorWall, GlassExteriorWall,
  // PropGravitasLabWall/Window, PixelPack, ...). These sit flush in the wall
  // itself, so they must always render behind Building-layer items even when
  // they share the same sceneLayer tier (e.g. PixelPack and the Portrait
  // Canvas both sit at InteriorWall) - a wall mural is always behind whatever
  // is mounted on the wall, regardless of build order.
  static readonly objectLayerBackwall = 2;

  public isOverlayPrimary(overlay: Overlay): boolean {
    // The Background buildings overlay is the Backwall object layer and nothing else:
    // Drywall, Tempshift Plates, wall props, Pixel Packs. Everything in front of them dims.
    if (overlay == Overlay.Backwall) return this.objectLayer == OniItem.objectLayerBackwall;
    // U59 moved the Heavi-Watt joint plates to the WireBridges/WireBridgesFront
    // scene layers, but they occupy the Building object layer: solid in the Base
    // overlay, and solid in their viewMode overlay via isOverlaySecondary.
    if (this.objectLayer == OniItem.objectLayerBuilding) return overlay == Overlay.Base;
    return overlay == ConnectionHelper.getOverlayFromLayer(this.zIndex);
  }

  public isOverlaySecondary(overlay: Overlay): boolean {
    return overlay == this.overlay;
  }

  // Whether this building is part of the overlay's network: a pipe, wire or rail
  // of it, or a building with one of its ports. Being solid in the overlay is not
  // enough: a few buildings have its viewMode without a port to connect.
  public isInOverlayNetwork(overlay: Overlay): boolean {
    return (
      this.isOverlayPrimary(overlay) ||
      this.utilityConnections.some(
        connection => ConnectionHelper.getConnectionOverlay(connection.type) == overlay
      )
    );
  }

  public getCategoryFromItem(): BuildMenuCategory {
    if (BuildMenuItem.buildMenuItems != null)
      for (let buildMenuItem of BuildMenuItem.buildMenuItems)
        if (buildMenuItem.buildingId == this.id)
          return BuildMenuCategory.getCategory(buildMenuItem.category);

    throw new Error('OniItem.getCategoryFromItem : Building not found');
  }

  public static getOniItem(id: string): OniItem {
    let returnValue = OniItem.oniItemsMap.get(id);
    /*
    if (returnValue == null)
    {
      returnValue = new OniItem(id);
      returnValue.cleanUp();
    }
*/
    if (returnValue != undefined) return returnValue;
    else throw new Error('OniItem.getOniItem : OniItem id not found : ' + id);
  }
}
