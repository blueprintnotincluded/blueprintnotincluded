import { Vector2 } from '../vector2';
import { fillDefaults, jsonEqual, omitDefaults } from './record-defaults';

export class BSpriteInfo {
  name: string = '';
  textureName: string = '';
  isIcon: boolean = false;
  isInputOutput: boolean = false;

  uvMin: Vector2 = new Vector2();
  uvSize: Vector2 = new Vector2();
  realSize: Vector2 = new Vector2();
  pivot: Vector2 = new Vector2();

  // Used when repacking textures
  static clone(source: BSpriteInfo): BSpriteInfo {
    let returnValue: BSpriteInfo = new BSpriteInfo();

    returnValue.name = source.name;
    returnValue.textureName = source.textureName;
    returnValue.isIcon = source.isIcon;
    returnValue.isInputOutput = source.isInputOutput;

    returnValue.uvMin = Vector2.cloneNullToZero(source.uvMin);
    returnValue.uvSize = Vector2.cloneNullToZero(source.uvSize);
    returnValue.realSize = Vector2.cloneNullToZero(source.realSize);
    returnValue.pivot = Vector2.cloneNullToZero(source.pivot);

    return returnValue;
  }
}

// What database-2024.json leaves out of a uiSprites record (see record-defaults.ts):
// a flat building icon, whole image, pivot in the middle.
export const SPRITE_INFO_DEFAULTS = {
  isIcon: true,
  isInputOutput: false,
  uvMin: { x: 0, y: 0 },
  pivot: { x: 0.5, y: 0.5 },
} as const;

// A uiSprites record as database-2024.json stores it: the defaults above left
// out, `textureName` left out when it is the sprite's name and `realSize` when it
// is `uvSize`.
export type BSpriteInfoStored = Partial<BSpriteInfo> & Pick<BSpriteInfo, 'name'>;

export function packSpriteInfo(sprite: BSpriteInfo): BSpriteInfoStored {
  const packed: any = omitDefaults(sprite, SPRITE_INFO_DEFAULTS);
  if (sprite.textureName === sprite.name) delete packed.textureName;
  if (sprite.uvSize != null && jsonEqual(sprite.realSize, sprite.uvSize)) delete packed.realSize;
  return packed;
}

// Idempotent: a full record comes back equal to itself.
export function unpackSpriteInfo(stored: BSpriteInfoStored): BSpriteInfo {
  const sprite = fillDefaults<BSpriteInfo>(stored, SPRITE_INFO_DEFAULTS);
  sprite.textureName ??= sprite.name;
  if (sprite.realSize == null && sprite.uvSize != null)
    sprite.realSize = { ...sprite.uvSize } as Vector2;
  return sprite;
}
