import { expect } from 'chai';
import { PREVIEW_RENDER_VERSION, previewImageUrl } from '../../lib';

// Every page loads its preview from this url and the server marks a `?v=` url
// immutable for a year, so the url is the only thing that can tell Cloudflare
// and a browser that the image changed.
describe('previewImageUrl', () => {
  it('carries the modification time and the render version', () => {
    expect(previewImageUrl('bp1', 'hero.webp', new Date(1700000000000))).to.equal(
      `/api/blueprints/bp1/preview/hero.webp?v=1700000000000.${PREVIEW_RENDER_VERSION}`
    );
  });

  it('accepts the date as the API sends it, and none at all', () => {
    expect(previewImageUrl('bp1', 'card.webp', '2026-07-01T00:00:00.000Z')).to.equal(
      `/api/blueprints/bp1/preview/card.webp?v=${Date.UTC(2026, 6, 1)}.${PREVIEW_RENDER_VERSION}`
    );
    expect(previewImageUrl('bp1', 'og.png', null)).to.equal(
      `/api/blueprints/bp1/preview/og.png?v=0.${PREVIEW_RENDER_VERSION}`
    );
  });
});
