import { expect } from 'chai';
import { drawPlanningShape, PLANNING_COLORS } from '../../lib';

// lib/src/drawing/planning-markers.ts — the Planning Tool shapes, shared by the
// editor, the client-side exports and the server preview worker.

// What one shape at cell (2, 3) draws, as [method, ...args]. 100 px per cell,
// cell (0, 0) at (1000, 2000): the centre of the cell is at (1250, 1750).
function draw(shape: number, color = 1) {
  const calls: any[][] = [];
  const graphics = new Proxy(
    {},
    {
      get:
        (_target, method) =>
        (...args: any[]) =>
          calls.push([method, ...args]),
    }
  );
  drawPlanningShape(graphics, { x: 2, y: 3, shape, color }, 100, 1000, 2000);
  return calls;
}

describe('planning markers', function () {
  it('draws each shape at the centre of its cell', () => {
    expect(draw(0)[2].slice(0, 5)).to.deep.equal(['drawRoundedRect', 1211, 1711, 78, 78]);
    expect(draw(1)[2]).to.deep.equal(['drawCircle', 1250, 1750, 39]);
    expect(draw(2)[2]).to.deep.equal([
      'drawPolygon',
      [1250, 1711, 1289, 1750, 1250, 1789, 1211, 1750],
    ]);
  });

  it('fills with the colour of the shape, or the first one when unknown', () => {
    expect(draw(0, 3)[1]).to.deep.equal(['beginFill', PLANNING_COLORS[3], 0.9]);
    expect(draw(0, 99)[1]).to.deep.equal(['beginFill', PLANNING_COLORS[0], 0.9]);
  });
});
