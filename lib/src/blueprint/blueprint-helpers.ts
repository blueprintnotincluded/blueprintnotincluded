import { BlueprintItem } from './blueprint-item';
import { BlueprintItemWire } from './blueprint-item-wire';
import { BlueprintItemTile } from './blueprint-item-tile';
import { BlueprintItemElement } from './blueprint-item-element';
import { OniItem } from '../oni-item';
import { currentPrefabId } from './replaced-prefab-ids';

export class BlueprintHelpers {
  static createInstance(id: string): BlueprintItem | null {
    let newTemplateItem;
    let oniItem: OniItem;

    // A building whose mod was replaced loads as its replacement, under the new id, so
    // the blueprint saves and exports with that id (REPLACED_PREFAB_IDS).
    id = currentPrefabId(id);

    // OniItem.getOniItem throws rather than returning undefined, so a
    // building id absent from the current database (legacy save, stripped
    // mod, renamed prefab id) must be caught here — this is what lets
    // Blueprint.importFromMdb/importFromBni skip it and flag
    // hadUnknownBuildings instead of the import blowing up.
    try {
      oniItem = OniItem.getOniItem(id);
    } catch {
      return null;
    }

    if (oniItem.isWire) newTemplateItem = new BlueprintItemWire(id);
    else if (oniItem.isTile) newTemplateItem = new BlueprintItemTile(id);
    else if (oniItem.id == OniItem.elementId) newTemplateItem = new BlueprintItemElement(id);
    else newTemplateItem = new BlueprintItem(id);

    return newTemplateItem;
  }

  static cloneBlueprintItem(
    original: BlueprintItem,
    withConnections: boolean = false,
    withOrientation: boolean = false
  ) {
    // original is an already-instantiated BlueprintItem, so its id is known good.
    let returnValue = BlueprintHelpers.createInstance(original.id)!;

    let mdbClone = original.toMdbBuilding();
    if (!withConnections) mdbClone.connections = undefined;
    if (!withOrientation) mdbClone.orientation = undefined;

    returnValue.importMdbBuilding(mdbClone);

    return returnValue;
  }
}
