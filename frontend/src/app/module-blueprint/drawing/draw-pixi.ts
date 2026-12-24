import { ElementRef, Injectable } from "@angular/core";
import { ComponentCanvasComponent } from "../components/component-canvas/component-canvas.component";
import {
  BlueprintItem,
  CameraService,
  Vector2,
  PixiUtil,
  ZIndex,
  stableSortChildren,
  canvasArtUrl,
  versionedAssetUrl,
} from "../../../../../lib/index";
import { ComponentMenuComponent } from "../components/component-menu/component-menu.component";

import {} from "pixi.js-legacy";
declare let PIXI: any;

@Injectable()
export class DrawPixi implements PixiUtil {
  getUtilityGraphicsBack() {
    return this.utilityGraphicsBack;
  }
  getUtilityGraphicsFront() {
    return this.utilityGraphicsFront;
  }
  getNewContainer() {
    return new PIXI.Container();
  }
  getNewGraphics() {
    return new PIXI.Graphics();
  }
  // The canvas's way in for art urls: a flat icon is swapped for its editor
  // rendition (canvasArtUrl: the art at the most the canvas can draw), and
  // each url gets its directory's content version (lib/src/asset-url.ts), so
  // a redrawn sprite is never drawn stale.
  getSpriteFrom(ressource: any) {
    return PIXI.Sprite.from(
      typeof ressource === "string"
        ? versionedAssetUrl(canvasArtUrl(ressource))
        : ressource,
    );
  }
  getNewText(text: string, style?: any) {
    return new PIXI.Text(text, style);
  }
  getNewBaseTexture(url: string) {
    return PIXI.Texture.from(versionedAssetUrl(canvasArtUrl(url)));
  }
  getNewTexture(baseTex: any, rectangle: any) {
    return new PIXI.Texture(baseTex, rectangle);
  }
  getNewTextureWhole(baseTex: any) {
    return new PIXI.Texture(baseTex);
  }
  getNewRectangle(x1: number, y1: number, x2: number, y2: number) {
    return new PIXI.Rectangle(x1, y1, x2, y2);
  }
  getNewBaseRenderTexture(options: any) {
    return new PIXI.BaseRenderTexture(options);
  }
  getNewRenderTexture(brt: any) {
    return new PIXI.RenderTexture(brt);
  }
  getNewPixiApp(_options: any) {
    return this.pixiApp;
  }

  static instance: DrawPixi;

  pixiApp!: PIXI.Application;
  backGraphics!: PIXI.Graphics;
  frontGraphics!: PIXI.Graphics;
  utilityGraphicsBack!: PIXI.Graphics;
  utilityGraphicsFront!: PIXI.Graphics;
  blueprintContainer!: PIXI.Container;
  parent!: ComponentCanvasComponent;

  Init(canvas: ElementRef, parent: ComponentCanvasComponent) {
    DrawPixi.instance = this;

    this.parent = parent;

    const htmlCanvas: HTMLCanvasElement = canvas.nativeElement;
    const options: any = {};
    options.view = htmlCanvas;
    options.width = canvas.nativeElement.width;
    options.height = canvas.nativeElement.height;
    options.autoResize = true;
    //options.forceCanvas = true;

    PIXI.utils.skipHello();
    // The flat icons are drawn at 16-128 px per cell from art at 128 px per
    // cell (the editor renditions, canvasArtUrl). Without mipmaps that minification samples a handful of texels and
    // shimmers as the camera moves; PIXI only mipmaps power-of-two textures
    // by default, which none of the icons are. ON generates them for every
    // texture on WebGL2 (and leaves WebGL1, which cannot, alone).
    PIXI.settings.MIPMAP_TEXTURES = PIXI.MIPMAP_MODES.ON;
    this.pixiApp = new PIXI.Application(options);
    this.backGraphics = new PIXI.Graphics();
    this.backGraphics.zIndex = -100;
    this.frontGraphics = new PIXI.Graphics();
    this.frontGraphics.zIndex = 100;
    this.utilityGraphicsBack = new PIXI.Graphics();
    this.utilityGraphicsBack.zIndex = ZIndex.GasConduits + 100 - 1;
    this.utilityGraphicsFront = new PIXI.Graphics();
    this.utilityGraphicsFront.zIndex = ZIndex.LiquidConduits + 100 + 1;
    this.blueprintContainer = new PIXI.Container();
    this.blueprintContainer.interactiveChildren = false;
    this.blueprintContainer.addChild(this.utilityGraphicsBack);
    this.blueprintContainer.addChild(this.utilityGraphicsFront);
    this.pixiApp.stage.addChild(this.backGraphics);
    this.pixiApp.stage.addChild(this.blueprintContainer);
    this.pixiApp.stage.addChild(this.frontGraphics);

    //this.pixiApp.stage.sortableChildren = true;
    this.pixiApp.ticker.add(() => {
      this.drawAll();
    });
  }

  InitAnimation() {
    this.pixiApp.ticker.add(() => {
      this.animateAll();
    });
  }

  drawAll() {
    ComponentMenuComponent.debugFps = this.pixiApp.ticker.FPS;

    //console.log('drawAll');
    if (this.pixiApp != null) {
      const canvas: HTMLCanvasElement = this.parent.canvasRef.nativeElement;
      const renderer = this.pixiApp.renderer;
      // resize() reassigns the view's width and height, which resets its
      // drawing buffer, so only do it when the canvas really changed size.
      // Compare with `screen`, the size the renderer last projected for:
      // renderer.width reads the view itself, which the canvas component has
      // already set, so that comparison would never resize at all.
      if (
        renderer.screen.width != canvas.width ||
        renderer.screen.height != canvas.height
      )
        renderer.resize(canvas.width, canvas.height);
    }

    this.parent.drawAll();
  }

  public sortChildren() {
    //console.log('sortChildren')
    stableSortChildren(this.blueprintContainer);
  }

  animateAll() {
    this.parent.animateAll();
  }

  clearGraphics() {
    this.backGraphics.clear();
    this.frontGraphics.clear();
    this.utilityGraphicsBack.clear();
    this.utilityGraphicsFront.clear();
  }

  FillRect(color: number, x: number, y: number, w: number, h: number) {
    this.backGraphics.beginFill(color);
    this.backGraphics.drawRect(x, y, w, h);
    this.backGraphics.endFill();
  }

  // TODO abstract drawline
  drawBlueprintLine(
    _color: string,
    alpha: number,
    start: Vector2,
    end: Vector2,
    _lineWidth: number,
  ) {
    this.backGraphics.lineStyle(1, 0xffffff, alpha);
    this.backGraphics.moveTo(start.x, start.y);
    this.backGraphics.lineTo(end.x, end.y);
  }

  drawBlueprintDashedLine(
    camera: CameraService,
    start: Vector2,
    end: Vector2,
    color: number,
    alpha = 0.9,
  ) {
    const startScreen = new Vector2(
      (start.x + camera.cameraOffset.x) * camera.currentZoom,
      (-start.y + camera.cameraOffset.y) * camera.currentZoom,
    );
    const endScreen = new Vector2(
      (end.x + camera.cameraOffset.x) * camera.currentZoom,
      (-end.y + camera.cameraOffset.y) * camera.currentZoom,
    );
    const dx = endScreen.x - startScreen.x;
    const dy = endScreen.y - startScreen.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length === 0) return;

    const dashLength = Math.max(5, Math.min(12, camera.currentZoom * 0.24));
    const gapLength = Math.max(3, Math.min(8, camera.currentZoom * 0.14));
    const stride = dashLength + gapLength;
    this.backGraphics.lineStyle(
      Math.max(1.5, Math.min(4, camera.currentZoom * 0.045)),
      color,
      alpha,
    );
    for (let distance = 0; distance < length; distance += stride) {
      const dashEnd = Math.min(distance + dashLength, length);
      this.backGraphics.moveTo(
        startScreen.x + (dx * distance) / length,
        startScreen.y + (dy * distance) / length,
      );
      this.backGraphics.lineTo(
        startScreen.x + (dx * dashEnd) / length,
        startScreen.y + (dy * dashEnd) / length,
      );
    }
  }
  drawTemplateItem(templateItem: BlueprintItem, camera: CameraService) {
    templateItem.drawPixi(camera, this);
  }

  public drawTileRectangle(
    camera: CameraService,
    topLeft: Vector2,
    bottomRight: Vector2,
    frontGraphics: boolean,
    borderWidth: number,
    fillColor: number,
    borderColor: number,
    fillAlpha: number,
    borderAlpha: number,
  ) {
    const rectanglePosition = new Vector2(
      (topLeft.x + camera.cameraOffset.x) * camera.currentZoom,
      (-topLeft.y + camera.cameraOffset.y) * camera.currentZoom,
    );
    const rectangleSize = new Vector2(
      (bottomRight.x - topLeft.x) * camera.currentZoom,
      (topLeft.y - bottomRight.y) * camera.currentZoom,
    );

    const graphics = frontGraphics ? this.frontGraphics : this.backGraphics;

    // PIXI retains the previous line style. A borderless rectangle drawn after
    // another primitive must explicitly disable that stroke or it gets an outline.
    if (borderWidth <= 0) graphics.lineStyle(0, borderColor, 0);
    graphics.beginFill(fillColor, fillAlpha);
    graphics.drawRect(
      rectanglePosition.x,
      rectanglePosition.y,
      rectangleSize.x,
      rectangleSize.y,
    );
    graphics.endFill();

    if (borderWidth > 0) {
      graphics.lineStyle(borderWidth, borderColor, borderAlpha);
      graphics.moveTo(rectanglePosition.x, rectanglePosition.y);
      graphics.lineTo(
        rectanglePosition.x + rectangleSize.x,
        rectanglePosition.y,
      );
      graphics.lineTo(
        rectanglePosition.x + rectangleSize.x,
        rectanglePosition.y + rectangleSize.y,
      );
      graphics.lineTo(
        rectanglePosition.x,
        rectanglePosition.y + rectangleSize.y,
      );
      graphics.lineTo(rectanglePosition.x, rectanglePosition.y);
    }
  }
}
