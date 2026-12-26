import { CameraService, Vector2 } from "../../../../../lib/index";
import { drawGridLines } from "./draw-grid-lines";

describe("drawGridLines", () => {
  // Vertical lines only, as [x, alpha], over a 10-cell wide picture.
  const verticals = (zoom: number) => {
    let alpha = 0;
    let start = { x: 0, y: 0 };
    const lines: [number, number][] = [];
    const graphics: any = {
      lineStyle: (_width: number, _color: number, a: number) => (alpha = a),
      moveTo: (x: number, y: number) => (start = { x, y }),
      lineTo: (x: number) => {
        if (x === start.x && x >= 0 && x < zoom * 10)
          lines.push([x / zoom, alpha]);
      },
    };
    const camera = new CameraService(null);
    camera.setHardZoom(zoom);
    camera.cameraOffset = new Vector2(2, 0);
    drawGridLines(graphics, camera, zoom * 10, zoom * 10);
    return lines;
  };

  it("draws a line per cell and a stronger one every five", () => {
    const lines = verticals(64);
    expect(lines.map(([x]) => x)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(lines.filter(([, alpha]) => alpha === 0.7).map(([x]) => x)).toEqual([
      3, 8,
    ]);
  });

  it("keeps only the strong lines when the cells are small", () => {
    expect(verticals(16)).toEqual([
      [3, 0.7],
      [8, 0.7],
    ]);
  });
});
