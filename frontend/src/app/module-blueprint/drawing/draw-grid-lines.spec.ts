import { CameraService, Vector2 } from "../../../../../lib/index";
import { drawGridLines } from "./draw-grid-lines";

describe("drawGridLines", () => {
  // Every line as [position, alpha], in pixels, over a 10-cell wide picture.
  const draw = (zoom: number, offset: Vector2) => {
    let alpha = 0;
    let start = { x: 0, y: 0 };
    const vertical: [number, number][] = [];
    const horizontal: [number, number][] = [];
    const inside = (position: number) => position > 0 && position < zoom * 10;
    const graphics: any = {
      lineStyle: (_width: number, _color: number, a: number) => (alpha = a),
      moveTo: (x: number, y: number) => (start = { x, y }),
      lineTo: (x: number, y: number) => {
        if (x === start.x && inside(x)) vertical.push([x, alpha]);
        if (y === start.y && inside(y)) horizontal.push([y, alpha]);
      },
    };
    const camera = new CameraService(null);
    camera.setHardZoom(zoom);
    camera.cameraOffset = offset;
    drawGridLines(graphics, camera, zoom * 10, zoom * 10);
    return { vertical, horizontal };
  };

  it("draws a line per cell and a stronger one every five", () => {
    const { vertical } = draw(64, new Vector2(2, 0));
    // The last pixel of each cell.
    expect(vertical.map(([x]) => (x + 0.5) / 64)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(
      vertical.filter(([, alpha]) => alpha === 0.7).map(([x]) => x),
    ).toEqual([64 * 3 - 0.5, 64 * 8 - 0.5]);
  });

  it("keeps only the strong lines when the cells are small", () => {
    expect(draw(16, new Vector2(2, 0)).vertical).toEqual([
      [16 * 3 - 0.5, 0.7],
      [16 * 8 - 0.5, 0.7],
    ]);
  });

  it("aims at the centre of a pixel wherever the camera is", () => {
    for (const offset of [new Vector2(2, 3), new Vector2(2.3, 3.7)]) {
      const { vertical, horizontal } = draw(37.5, offset);
      expect(vertical.length).toBeGreaterThan(8);
      expect(horizontal.length).toBeGreaterThan(8);
      for (const [position] of [...vertical, ...horizontal])
        expect(position % 1).toBe(0.5);
    }
  });
});
