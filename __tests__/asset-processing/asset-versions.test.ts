import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ASSET_VERSIONS } from '../../lib/src/generated/asset-versions';
import { assetVersionFor, canvasArtUrl, versionedAssetUrl } from '../../lib/src/asset-url';

// frontend/scripts/build-asset-versions.js hashes each art directory and commits
// the table in lib/src/generated/asset-versions.ts; the editor puts the hash in
// its art urls and the server serves a url whose hash matches immutable for a
// year. The table must move with the art, or a changed icon keeps its old url
// and the old file stays in every cache. `npm run import:2024`, `icons:thumbs`,
// `icons:canvas` and `icons:parts` regenerate it; so does `npm run build:asset-versions` from
// frontend/ after any hand edit under frontend/src/assets.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const generator = require('../../frontend/scripts/build-asset-versions.js');

describe('Asset versions', () => {
  it('match the art committed under frontend/src/assets', function () {
    this.timeout(30000);
    const committed = fs.readFileSync(generator.GENERATED_PATH, 'utf8');
    expect(committed).to.equal(generator.generatedSource(generator.computeAssetVersions()));
  });

  it('cover every versioned directory', () => {
    expect(Object.keys(ASSET_VERSIONS).sort()).to.deep.equal(
      [...generator.VERSIONED_ASSET_DIRS].sort()
    );
  });

  describe('directory hash', () => {
    let dir: string;
    const version = () => generator.computeAssetVersions(dir).images;
    const write = (rel: string, content: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    };

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-versions-'));
      write('images/a.png', 'a');
      write('images/ui/b.png', 'b');
    });

    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('is stable for the same files', () => {
      expect(version()).to.equal(version());
      expect(version()).to.match(/^[0-9a-f]{10}$/);
    });

    it('moves when a file changes, is added, removed or renamed', () => {
      const seen = new Set([version()]);
      write('images/a.png', 'a2');
      seen.add(version());
      write('images/c.png', 'c');
      seen.add(version());
      fs.unlinkSync(path.join(dir, 'images/c.png'));
      fs.renameSync(path.join(dir, 'images/a.png'), path.join(dir, 'images/d.png'));
      seen.add(version());
      expect(seen.size).to.equal(4);
    });

    it('leaves out a directory that is not there', () => {
      expect(generator.computeAssetVersions(dir)).to.have.keys('images');
    });
  });

  describe('versionedAssetUrl', () => {
    it('appends the directory version to art urls, with or without a leading slash', () => {
      expect(versionedAssetUrl('assets/ui_thumb/Tile.webp')).to.equal(
        `assets/ui_thumb/Tile.webp?v=${ASSET_VERSIONS.ui_thumb}`
      );
      expect(versionedAssetUrl('/assets/images/ui/icon_category_farm.png')).to.equal(
        `/assets/images/ui/icon_category_farm.png?v=${ASSET_VERSIONS.images}`
      );
      expect(assetVersionFor('assets/connection_sprites/Wire/15.png')).to.equal(
        ASSET_VERSIONS.connection_sprites
      );
    });

    it('versions the editor renditions of the flat icons', () => {
      expect(versionedAssetUrl(canvasArtUrl('assets/ui_image/Tile.png'))).to.equal(
        `assets/ui_canvas/Tile.webp?v=${ASSET_VERSIONS.ui_canvas}`
      );
    });

    it('leaves every other url alone', () => {
      for (const url of [
        'assets/strings/strings.json',
        'assets/fonts/ibm-plex-sans-latin.woff2',
        'assets/ui_image/Tile.png?v=already',
        '/api/blueprints/abc/preview/card.webp?v=1.6',
        'data:image/png;base64,AAAA',
        'https://example.com/assets/images/x.png',
        'assets/constructor/x.png',
        '',
      ])
        expect(versionedAssetUrl(url), url).to.equal(url);
      expect(versionedAssetUrl(null)).to.equal(null);
      expect(versionedAssetUrl(undefined)).to.equal(undefined);
    });
  });

  describe('canvasArtUrl', () => {
    it('swaps a flat icon for its editor rendition', () => {
      expect(canvasArtUrl('assets/ui_image/Tile.png')).to.equal('assets/ui_canvas/Tile.webp');
      expect(canvasArtUrl('/assets/ui_image/Algae Terrarium.png')).to.equal(
        '/assets/ui_canvas/Algae Terrarium.webp'
      );
      expect(canvasArtUrl('assets/connection_sprites/Wire/15.png')).to.equal(
        'assets/connection_canvas/Wire/15.webp'
      );
      expect(versionedAssetUrl(canvasArtUrl('assets/connection_sprites/Wire/15.png'))).to.equal(
        `assets/connection_canvas/Wire/15.webp?v=${ASSET_VERSIONS.connection_canvas}`
      );
    });

    it('leaves every other url alone', () => {
      for (const url of [
        'assets/ui_thumb/Tile.webp',
        'assets/connection_sprites/15.png',
        'assets/connection_sprites/Wire/sub/15.png',
        'assets/icon_parts/FirePole/top.png',
        'assets/images/ui/icon_category_farm.png',
        'assets/ui_image/Tile.png?v=already',
        'assets/ui_image/sub/Tile.png',
        'https://example.com/assets/ui_image/Tile.png',
        'data:image/png;base64,AAAA',
        '',
      ])
        expect(canvasArtUrl(url), url).to.equal(url);
    });
  });
});
