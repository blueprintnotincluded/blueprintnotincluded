import { expect } from 'chai';
import { Blueprint, MdbBlueprint, OniItem, SpriteTag } from '../../lib';
import { loadGameDatabase } from '../helpers/roomFixtures';

// A fire pole is drawn from three pieces of its icon (OniItem.iconParts): the
// bare pole always, the top cap unless a pole sits above, the foot unless one
// sits below. Drawn from the whole icon, a column was a stack of complete poles.
describe('Icon parts: buildings that join to their own kind', function () {
  before(function () {
    loadGameDatabase();
  });

  function column(id: string, height: number, x = 0): MdbBlueprint['blueprintItems'] {
    return Array.from({ length: height }, (_, y) => ({ id, position: { x, y } }) as any);
  }

  // The names of the pieces each item of the blueprint still shows, bottom to top.
  function visibleParts(blueprint: Blueprint, id: string): string[][] {
    return blueprint.blueprintItems
      .filter(item => item.id === id)
      .sort((a, b) => a.position.y - b.position.y)
      .map(item => {
        item.updateTileables(blueprint);
        const names: string[] = [];
        item.drawParts.forEach((part, index) => {
          part.visible = true;
          item.applyTileablesToDrawPart(part);
          if (part.visible) names.push(item.oniItem.iconParts[index].name);
        });
        return names;
      });
  }

  it('gives the fire pole one draw part per piece, back to front', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: column('FirePole', 1) });
    const [pole] = blueprint.blueprintItems;

    expect(pole.oniItem.iconParts.map(p => p.name)).to.deep.equal([
      'body',
      'cap_top',
      'cap_bottom',
    ]);
    expect(pole.drawParts.map(p => p.flatIconId)).to.deep.equal(
      ['body', 'cap_top', 'cap_bottom'].map(name => OniItem.iconPartId('FirePole', name))
    );
    expect(pole.drawParts.map(p => p.tileableTag)).to.deep.equal([
      null,
      SpriteTag.tileable_up,
      SpriteTag.tileable_down,
    ]);
    // The body sits under both caps.
    expect(pole.drawParts[0].zIndex).to.be.lessThan(pole.drawParts[1].zIndex);
    // Each piece has its own rectangle; none falls back to the whole icon's.
    for (const part of pole.drawParts) expect(part.rect).to.not.equal(null);
  });

  it('draws a lone pole whole', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: column('FirePole', 1) });
    expect(visibleParts(blueprint, 'FirePole')).to.deep.equal([['body', 'cap_top', 'cap_bottom']]);
  });

  it('caps a column once at each end', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: column('FirePole', 4) });
    expect(visibleParts(blueprint, 'FirePole')).to.deep.equal([
      ['body', 'cap_bottom'],
      ['body'],
      ['body'],
      ['body', 'cap_top'],
    ]);
  });

  it('joins only to another fire pole, and only vertically', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({
      blueprintItems: [
        ...column('FirePole', 1, 0),
        ...column('FirePole', 1, 1),
        { id: 'Ladder', position: { x: 0, y: 1 } } as any,
      ],
    });
    expect(visibleParts(blueprint, 'FirePole')).to.deep.equal([
      ['body', 'cap_top', 'cap_bottom'],
      ['body', 'cap_top', 'cap_bottom'],
    ]);
  });

  // The tileable pass only hides; a cap comes back because the item asks for
  // its visibility to be rebuilt on the next draw.
  it('asks for a redraw when a neighbour appears or goes, and not otherwise', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: column('FirePole', 2) });
    const [lower, upper] = [...blueprint.blueprintItems].sort(
      (a, b) => a.position.y - b.position.y
    );

    lower.updateTileables(blueprint);
    lower.reloadCamera = false;
    lower.updateTileables(blueprint);
    expect(lower.reloadCamera, 'unchanged neighbours').to.equal(false);

    blueprint.destroyBlueprintItem(upper);
    lower.updateTileables(blueprint);
    expect(lower.reloadCamera, 'neighbour removed').to.equal(true);
    expect(visibleParts(blueprint, 'FirePole')).to.deep.equal([['body', 'cap_top', 'cap_bottom']]);
  });

  it('leaves a building with no pieces on its single icon', () => {
    const blueprint = new Blueprint();
    blueprint.importFromMdb({ blueprintItems: column('Ladder', 2) });
    for (const item of blueprint.blueprintItems) {
      expect(item.drawParts).to.have.length(1);
      expect(item.drawParts[0].flatIconId).to.equal('Ladder');
      expect(item.drawParts[0].rect).to.equal(null);
    }
  });
});
