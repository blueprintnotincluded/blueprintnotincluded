import { expect } from 'chai';
import * as path from 'path';
import {
  ONE_DAY_SECONDS,
  ONE_YEAR_SECONDS,
  staticCacheControl,
  staticCacheHeaders,
} from '../../app/static-controller';
import { ASSET_VERSIONS } from '../../lib/src/generated/asset-versions';

// The policy express.static applies to app/public (routes.ts). Everything not
// matched here keeps express's default `max-age=0` + ETag revalidation.
describe('staticCacheControl', () => {
  // The policy reads the path within the static root (staticCacheHeaders works it out).
  const pub = (rel: string) => path.join(...rel.split('/'));

  const IMMUTABLE = `public, max-age=${ONE_YEAR_SECONDS}, immutable`;
  const ART = [
    'assets/ui_image/Tile.png',
    'assets/ui_thumb/Tile.webp',
    'assets/skin_image/Bed_canopy.webp',
    'assets/skin_thumb/Bed_canopy.webp',
    'assets/connection_sprites/Wire/15.png',
    'assets/icon_parts/FirePole/top.png',
    'assets/images/ui/manual/logo.png',
    'assets/images/ui/icon_category_farm.png',
  ];
  const versionOf = (file: string) => ASSET_VERSIONS[file.split('/')[1]];

  it("marks art immutable when the url carries its directory's current version", () => {
    for (const file of ART) {
      expect(versionOf(file), file).to.be.a('string');
      expect(staticCacheControl(pub(file), versionOf(file)), file).to.equal(IMMUTABLE);
    }
  });

  // The Farming tab kept Food's icon for a day after the deploy that redrew it:
  // art under a fixed url must be revalidated, not kept.
  it('revalidates art asked for without a version', () => {
    for (const file of ART) expect(staticCacheControl(pub(file)), file).to.equal(null);
  });

  // A bundle from before a deploy asks with the old hash and gets today's file;
  // that must not be stored for a year under the old url.
  it('revalidates art asked for with another version', () => {
    for (const file of ART) {
      expect(staticCacheControl(pub(file), 'stale12345'), file).to.equal(null);
      expect(staticCacheControl(pub(file), [versionOf(file), versionOf(file)]), file).to.equal(
        null
      );
    }
  });

  it('gives the fonts a day: the stylesheet reaches them through hashed copies', () => {
    expect(staticCacheControl(pub('assets/fonts/ibm-plex-sans-latin.woff2'))).to.equal(
      `public, max-age=${ONE_DAY_SECONDS}`
    );
  });

  it('marks hashed bundles immutable', () => {
    for (const file of [
      'main-K3ZPHQ7B.js',
      'chunk-ABCD1234.js',
      'styles-5F2C6V7Q.css',
      'main.9c480f4be061ac23.js',
      // PIXI, which the editor routes load on their own (build-pixi-script.js).
      'pixi-legacy.bfdf14dfb165e299.js',
      // What the stylesheets pull in, under the names the build gives them.
      'ibm-plex-sans-latin.4b1e3f0a9c2d7e65.woff2',
      'primeicons.0f2a9d61c8b3e4f5.ttf',
      'fa-brands-400.a76d53bf993d73a2.svg',
      'fa-brands-400.b2970adce8797051.eot',
    ])
      expect(staticCacheControl(pub(file)), file).to.equal(
        `public, max-age=${ONE_YEAR_SECONDS}, immutable`
      );
  });

  it('marks the hashed database zip immutable', () => {
    expect(staticCacheControl(pub('assets/database/database-2024-3c455b595fdbd617.zip'))).to.equal(
      `public, max-age=${ONE_YEAR_SECONDS}, immutable`
    );
  });

  it('leaves the loose database, the strings, the HTML and unhashed files on the default', () => {
    for (const file of [
      'assets/database/database-2024.zip',
      'assets/database/database-2024.json',
      'assets/strings/strings.json',
      'index.html',
      'main.js',
      'scripts.js',
      'favicon.ico',
      'site.webmanifest',
      'assets/safari-pinned-tab.svg',
    ])
      expect(staticCacheControl(pub(file)), file).to.equal(null);
  });

  describe('staticCacheHeaders', () => {
    const served = (root: string, file: string, v?: string) => {
      const headers: Record<string, string> = {};
      const res = {
        req: { query: v == null ? {} : { v } },
        setHeader: (name: string, value: string) => (headers[name] = value),
      };
      staticCacheHeaders(root)(res as any, path.join(root, ...file.split('/')));
      return headers['Cache-Control'];
    };

    // A checkout that sits under some `assets` directory must not read as art:
    // the policy sees only the path within the static root.
    it('reads the path within the static root, not the absolute one', () => {
      const root = path.join('/home/me/assets/bni/build/app/public');
      expect(served(root, 'main-K3ZPHQ7B.js')).to.equal(IMMUTABLE);
      expect(
        served(root, 'assets/images/ui/manual/logo.png', versionOf('assets/images/x'))
      ).to.equal(IMMUTABLE);
      expect(served(root, 'assets/images/ui/manual/logo.png')).to.equal(undefined);
    });

    // The admin build pulls in the same stylesheet and serves hashed fonts at /admin/.
    it('applies to the admin root as well', () => {
      const root = path.join('/bpni/build/app/public/admin');
      expect(served(root, 'ibm-plex-sans-latin.4b1e3f0a9c2d7e65.woff2')).to.equal(IMMUTABLE);
      expect(served(root, 'index.html')).to.equal(undefined);
    });
  });
});
