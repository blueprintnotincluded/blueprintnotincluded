import {
  BniPlanShape,
  CameraService,
  drawPlanningShape,
} from "../../../../../lib/index";
import { DrawPixi } from "./draw-pixi";

/** Cell-sized decorative markers written by the Planning Tool mod. */
export class DrawPlanningOverlay {
  // For the containers that sort by zIndex (export, thumbnail): between the
  // notes (DrawNotesOverlay) and the terrain, the editor's stage order.
  static readonly OVER_NOTES_Z = 1e6 + 1;

  private graphics: PIXI.Graphics;

  // `parent` defaults to the live app stage; the off-screen export snapshots
  // pass their own container, the one captured to a texture.
  constructor(drawPixi: DrawPixi, parent: any = drawPixi.pixiApp.stage) {
    this.graphics = drawPixi.getNewGraphics();
    this.graphics.zIndex = DrawPlanningOverlay.OVER_NOTES_Z;
    parent.addChild(this.graphics);
  }

  draw(plans: BniPlanShape[] | null | undefined, camera: CameraService) {
    this.graphics.clear();
    this.graphics.visible = plans != null && plans.length > 0;
    if (!this.graphics.visible) return;
    const zoom = camera.currentZoom;
    const originX = camera.cameraOffset.x * zoom;
    const originY = camera.cameraOffset.y * zoom;
    for (const plan of plans!)
      drawPlanningShape(this.graphics, plan, zoom, originX, originY);
  }
}
