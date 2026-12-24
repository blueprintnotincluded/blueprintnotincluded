import { describe, it } from 'mocha';
import { expect } from 'chai';
import { BlueprintHelpers, BlueprintItem, DrawHelpers, OniItem } from '../../lib/index';
import { loadGameDatabase } from '../helpers/roomFixtures';

// A wire, pipe or tile has one draw part per neighbour combination (16) and
// shows one. Each part used to get a sprite when the item was first drawn:
// 100,000 sprites for a large blueprint's 7,000 buildings, and in the browser
// every one of them fetched its image. A part now gets its sprite the first
// time it is shown.
describe('Connection sprites are created when first shown', function () {
  const fakes = () => {
    const sprites: any[] = [];
    const container = { children: [] as any[], addChild: (s: any) => container.children.push(s) };
    const pixiUtil: any = {
      getNewBaseTexture: (url: string) => ({ url }),
      getNewTextureWhole: (baseTexture: any) => ({ baseTexture }),
      getSpriteFrom: (texture: any) => {
        const sprite = {
          texture,
          anchor: { set() {} },
          visible: true,
          alpha: 1,
          tint: 0,
          zIndex: 0,
        };
        sprites.push(sprite);
        return sprite;
      },
    };
    return { sprites, container, pixiUtil };
  };

  const wire = () => {
    loadGameDatabase();
    const item = BlueprintHelpers.createInstance('Wire')!;
    item.cleanUp();
    return item;
  };

  const show = (item: BlueprintItem, bitmask: number) => {
    for (const part of item.drawParts)
      part.makeEverythingButThisTagInvisible(DrawHelpers.connectionTag[bitmask]);
  };

  it('a wire has 16 parts, one a neighbour combination', function () {
    const item = wire();
    expect(item.drawParts.length).to.equal(OniItem.connectionSpriteCount);
    expect(item.drawParts.every(part => part.connectionTag != null)).to.equal(true);
  });

  it('gives a sprite to the shown part only', function () {
    const item = wire();
    const { sprites, container, pixiUtil } = fakes();
    show(item, 5);
    for (const part of item.drawParts) part.prepareSprite(container, item.oniItem, pixiUtil);

    expect(sprites.length).to.equal(1);
    expect(container.children.length).to.equal(1);
    const shown = item.drawParts.filter(part => part.sprite != null);
    expect(shown.map(part => part.connectionTag)).to.deep.equal([DrawHelpers.connectionTag[5]]);
    expect(sprites[0].texture.baseTexture.url).to.equal('assets/connection_sprites/Wire/5.png');
    expect(sprites[0].visible).to.equal(true);
  });

  it('says when another part is shown, and keeps the old sprite hidden', function () {
    const item = wire();
    const { sprites, container, pixiUtil } = fakes();
    show(item, 5);
    for (const part of item.drawParts) part.prepareSprite(container, item.oniItem, pixiUtil);

    let shown = 0;
    for (const part of item.drawParts) part.onShown = () => shown++;
    show(item, 7);
    expect(shown, 'one part went from hidden to shown').to.equal(1);
    show(item, 7);
    expect(shown, 'showing the same part again is not news').to.equal(1);
    for (const part of item.drawParts) part.prepareSprite(container, item.oniItem, pixiUtil);

    expect(sprites.length).to.equal(2);
    expect(sprites[0].visible, 'the part no longer shown').to.equal(false);
    expect(sprites[1].visible).to.equal(true);

    // Back to a part that already has its sprite: nothing to make.
    show(item, 5);
    for (const part of item.drawParts) part.prepareSprite(container, item.oniItem, pixiUtil);
    expect(sprites.length).to.equal(2);
    expect(sprites[0].visible).to.equal(true);
    expect(sprites[1].visible).to.equal(false);
  });

  // In the editor the image for a part never shown before is fetched when the
  // part is first shown. The wire must not vanish for the length of that request.
  describe("while the new part's image is on its way", function () {
    const loadingTexture = () => {
      const listeners: Record<string, (() => void)[]> = {};
      return {
        valid: false,
        once(event: string, fn: () => void) {
          (listeners[event] ??= []).push(fn);
        },
        emit(event: string) {
          for (const fn of listeners[event] ?? []) fn();
          listeners[event] = [];
        },
      };
    };

    const shownThenSwitched = () => {
      const item = wire();
      const { sprites, container, pixiUtil } = fakes();
      show(item, 5);
      for (const part of item.drawParts) part.prepareSprite(container, item.oniItem, pixiUtil);
      const old = item.drawParts.find(part => part.sprite != null)!;
      show(item, 7);
      return { item, old, oldSprite: sprites[0] };
    };

    it('the part shown before stays on screen until it has loaded', function () {
      const { item, old, oldSprite } = shownThenSwitched();
      const texture = loadingTexture();
      expect(oldSprite.visible).to.equal(false);

      old.standInUntilLoaded(texture);
      expect(oldSprite.visible, 'standing in').to.equal(true);
      // Whatever hides parts every frame (a selected item re-applies its
      // connections each frame) must not undo it.
      show(item, 7);
      expect(oldSprite.visible, 'still standing in').to.equal(true);

      texture.emit('loaded');
      expect(oldSprite.visible, 'the new part has its image').to.equal(false);
    });

    it('gives way if the image fails, and comes back if it is shown again meanwhile', function () {
      const { item, old, oldSprite } = shownThenSwitched();
      const failing = loadingTexture();
      old.standInUntilLoaded(failing);
      failing.emit('error');
      expect(oldSprite.visible).to.equal(false);

      const slow = loadingTexture();
      old.standInUntilLoaded(slow);
      show(item, 5);
      slow.emit('loaded');
      expect(oldSprite.visible, 'it is the shown part again').to.equal(true);
    });

    it('does nothing for a texture that is already loaded, as on the server', function () {
      const { old, oldSprite } = shownThenSwitched();
      old.standInUntilLoaded({
        valid: true,
        once() {
          throw new Error('not expected');
        },
      });
      old.standInUntilLoaded({ url: "a plain object, as the server's textures are" });
      old.standInUntilLoaded(undefined);
      expect(oldSprite.visible).to.equal(false);
    });
  });

  it('carries tint, alpha and depth set before the sprite existed', function () {
    const item = wire();
    const { sprites, container, pixiUtil } = fakes();
    for (const part of item.drawParts) {
      part.tint = 0x4cff00;
      part.alpha = 0.7;
    }
    show(item, 3);
    for (const part of item.drawParts) part.prepareSprite(container, item.oniItem, pixiUtil);
    expect(sprites[0].tint).to.equal(0x4cff00);
    expect(sprites[0].alpha).to.equal(0.7);
    expect(sprites[0].zIndex).to.equal(1);
  });

  it('still gives a plain building its sprite whether shown or not', function () {
    loadGameDatabase();
    const item = BlueprintHelpers.createInstance('Generator')!;
    item.cleanUp();
    const { sprites, container, pixiUtil } = fakes();
    for (const part of item.drawParts) {
      part.visible = false;
      part.prepareSprite(container, item.oniItem, pixiUtil);
    }
    expect(item.drawParts.length).to.be.greaterThan(0);
    expect(sprites.length).to.equal(item.drawParts.length);
  });

  it('an item draws the newly shown part on its next frame', function () {
    const item = wire();
    const { sprites, pixiUtil } = fakes();
    const containers: any[] = [];
    pixiUtil.getNewContainer = () => {
      const c: any = { children: [], scale: {}, addChild: (s: any) => c.children.push(s) };
      containers.push(c);
      return c;
    };
    pixiUtil.getUtilityGraphicsBack = pixiUtil.getUtilityGraphicsFront = () => ({});
    const camera: any = {
      overlay: 0,
      display: 0,
      sinWave: 0,
      cameraOffset: { x: 0, y: 0 },
      currentZoom: 32,
      addToContainer() {},
      isCellRectVisible: () => true,
    };
    // Port markers are not what is under test.
    (item as any).drawPixiUtility = () => {};

    item.drawPixi(camera, pixiUtil);
    expect(sprites.length, 'first frame').to.equal(1);

    (item as any).connections = 7;
    item.cameraChanged(camera);
    item.drawPixi(camera, pixiUtil);
    expect(sprites.length, 'after its connections changed').to.equal(2);
    expect(sprites.filter(s => s.visible).length).to.equal(1);

    item.drawPixi(camera, pixiUtil);
    item.drawPixi(camera, pixiUtil);
    expect(sprites.length, 'later frames make nothing').to.equal(2);
    expect(containers.length).to.equal(1);

    // And through the item: a part whose image is still loading leaves the
    // one shown before it on screen.
    const loading: any = {
      valid: false,
      listeners: [] as (() => void)[],
      once(_e: string, fn: () => void) {
        this.listeners.push(fn);
      },
    };
    pixiUtil.getNewTextureWhole = () => ({ baseTexture: loading });
    (item as any).connections = 9;
    item.cameraChanged(camera);
    item.drawPixi(camera, pixiUtil);
    expect(sprites.length).to.equal(3);
    expect(sprites[1].visible, 'the part for 7 stands in').to.equal(true);
    expect(sprites[0].visible).to.equal(false);
    for (const fn of loading.listeners) fn();
    expect(sprites[1].visible).to.equal(false);
    expect(sprites[2].visible).to.equal(true);
  });
  // Connections can change again before an image arrives. One part at most
  // stands in, for the part shown now, and nothing is left listening.
  describe('when the shown part changes again before its image arrives', function () {
    const texture = (valid: boolean) => {
      const listeners: Record<string, Set<() => void>> = { loaded: new Set(), error: new Set() };
      return {
        valid,
        once: (event: string, fn: () => void) => listeners[event].add(fn),
        off: (event: string, fn: () => void) => listeners[event].delete(fn),
        emit(event: string) {
          for (const fn of [...listeners[event]]) fn();
        },
        listening: () => listeners.loaded.size + listeners.error.size,
      };
    };

    // An item on its own textures: `next` is what the next new part gets.
    const drawn = (id: string) => {
      loadGameDatabase();
      const item = BlueprintHelpers.createInstance(id)!;
      item.cleanUp();
      const { sprites, pixiUtil } = fakes();
      const state = { next: texture(true) };
      pixiUtil.getNewTextureWhole = () => ({ baseTexture: state.next });
      pixiUtil.getNewContainer = () => {
        const c: any = { children: [], scale: {}, addChild: (x: any) => c.children.push(x) };
        return c;
      };
      const camera: any = {
        overlay: 0,
        display: 0,
        sinWave: 0,
        cameraOffset: { x: 0, y: 0 },
        currentZoom: 32,
        addToContainer() {},
        isCellRectVisible: () => true,
      };
      (item as any).drawPixiUtility = () => {};
      const connect = (mask: number, next: ReturnType<typeof texture>) => {
        state.next = next;
        (item as any).connections = mask;
        item.cameraChanged(camera);
        item.drawPixi(camera, pixiUtil);
      };
      return { sprites, connect, item };
    };
    const visible = (sprites: any[]) => sprites.map(s => s.visible);

    it('retires the stand-in when the next part is already loaded', function () {
      const { sprites, connect } = drawn('LiquidConduit');
      connect(1, texture(true));
      const pending = texture(false);
      connect(2, pending);
      expect(visible(sprites), 'the first part stands in for the second').to.deep.equal([
        true,
        true,
      ]);

      connect(4, texture(true));
      expect(visible(sprites), 'only the third part').to.deep.equal([false, false, true]);
      expect(pending.listening(), 'nothing waits for the superseded image').to.equal(0);
    });

    it('keeps standing in when a superseded image arrives first', function () {
      const { sprites, connect } = drawn('GasConduit');
      connect(1, texture(true));
      const second = texture(false);
      connect(2, second);
      connect(1, texture(true));
      expect(visible(sprites), 'back to the first part, as itself').to.deep.equal([true, false]);
      expect(second.listening()).to.equal(0);

      const third = texture(false);
      connect(4, third);
      expect(visible(sprites)).to.deep.equal([true, false, true]);
      second.emit('loaded');
      expect(sprites[0].visible, 'still standing in for the third').to.equal(true);

      third.emit('loaded');
      expect(visible(sprites)).to.deep.equal([false, false, true]);
      expect(third.listening(), 'both listeners gone after one fired').to.equal(0);
    });

    it('moves the stand-in to the newest image, and lets go when destroyed', function () {
      const { sprites, connect, item } = drawn('LogicWire');
      connect(1, texture(true));
      const second = texture(false);
      connect(2, second);
      const third = texture(false);
      connect(4, third);
      expect(second.listening()).to.equal(0);
      expect(third.listening()).to.equal(2);
      expect(sprites[0].visible).to.equal(true);

      (item as any).container.destroy = () => {};
      item.destroy();
      expect(third.listening()).to.equal(0);
    });
  });
});
