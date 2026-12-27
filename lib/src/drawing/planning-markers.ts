import { BniPlanShape } from '../io/bni/bni-blueprint';

// How Planning Tool shapes become marks on the canvas. Pure and
// renderer-agnostic, like the note, terrain and dig markers, because three
// renderers need the same answer: the editor overlay, the client-side
// export/thumbnail snapshots, and the server-side preview worker.

// Indexed by the mod's colour number.
export const PLANNING_COLORS = [
  0x808080, 0x4169e1, 0x32cd32, 0xe5533d, 0x55d6cf, 0xcf45cf, 0x914bc7, 0xd99a42, 0xc8c83f,
  0xd8d8d8, 0x22221c,
] as const;

const OUTLINE = 0x4a4134;

// Paint one shape onto a PIXI Graphics (the editor's, or the worker's node
// PIXI, hence `any`), drawn at `zoom` pixels per cell with the top-left corner
// of cell (0, 0) at (originX, originY), the convention of digOverlayGeometry.
export function drawPlanningShape(
  graphics: any,
  plan: BniPlanShape,
  zoom: number,
  originX = 0,
  originY = 0,
  alpha = 0.9
): void {
  const centerX = originX + (plan.x + 0.5) * zoom;
  const centerY = originY + (0.5 - plan.y) * zoom;
  const radius = zoom * 0.39;

  graphics.lineStyle(Math.max(1, zoom * 0.035), OUTLINE, alpha);
  graphics.beginFill(PLANNING_COLORS[plan.color] ?? PLANNING_COLORS[0], alpha);
  if (plan.shape === 1) {
    graphics.drawCircle(centerX, centerY, radius);
  } else if (plan.shape === 2) {
    graphics.drawPolygon([
      centerX,
      centerY - radius,
      centerX + radius,
      centerY,
      centerX,
      centerY + radius,
      centerX - radius,
      centerY,
    ]);
  } else {
    graphics.drawRoundedRect(
      centerX - radius,
      centerY - radius,
      radius * 2,
      radius * 2,
      zoom * 0.035
    );
  }
  graphics.endFill();
}
