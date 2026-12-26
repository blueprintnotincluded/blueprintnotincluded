import { CameraService } from "../../../../../lib/index";

const MINOR_ALPHA = 0.4;
const MAJOR_ALPHA = 0.7;
// Between these zooms (pixels per cell) the minor lines fade out.
const FADE_MAX = 35;
const FADE_MIN = 25;

/**
 * The blueprint grid: a line per cell, a stronger one every five. Shared by
 * the editor canvas and the image export, so an export with grid lines has
 * the editor's grid.
 */
export function drawGridLines(
  graphics: PIXI.Graphics,
  camera: CameraService,
  width: number,
  height: number,
) {
  const spacing = camera.currentZoom;
  const fade = (spacing - FADE_MIN) / (FADE_MAX - FADE_MIN);
  const minorAlpha = MINOR_ALPHA * Math.min(1, Math.max(0, fade));

  const forEachLine = (
    cameraOffset: number,
    length: number,
    draw: (position: number) => void,
  ) => {
    let position = ((cameraOffset * spacing) % (spacing * 5)) - spacing * 4;
    for (let i = 0; position < length + spacing * 4; i++) {
      const alpha = i % 5 == 0 ? MAJOR_ALPHA : minorAlpha;
      if (alpha > 0) {
        graphics.lineStyle(1, 0xffffff, alpha);
        draw(position);
      }
      position += spacing;
    }
  };

  forEachLine(camera.cameraOffset.x, width, (x) => {
    graphics.moveTo(x, 0);
    graphics.lineTo(x, height);
  });
  forEachLine(camera.cameraOffset.y, height, (y) => {
    graphics.moveTo(0, y);
    graphics.lineTo(width, y);
  });
}
