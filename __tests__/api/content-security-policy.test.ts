import { expect } from 'chai';

import { TestSetup } from '../setup/testSetup';

describe('Content-Security-Policy', () => {
  async function sources(directive: string): Promise<string[]> {
    const res = await TestSetup.request().get('/api/version');
    const found = String(res.headers['content-security-policy'])
      .split(';')
      .map(part => part.trim().split(/\s+/))
      .find(([name]) => name === directive);
    return found ? found.slice(1) : [];
  }

  // The host gtag.js sends page views to depends on the visitor's region, so a
  // missing one loses those visits without an error anyone here would see.
  it('allows every host Google Analytics sends page views to', async () => {
    expect(await sources('connect-src')).to.include.members([
      'https://*.google-analytics.com',
      'https://analytics.google.com',
      'https://*.analytics.google.com',
      'https://www.google.com',
    ]);
  });

  it('does not permit stats.g.doubleclick.net, by name or by a broad source', async () => {
    const permitting = (await sources('connect-src')).filter(
      source =>
        /^(\*|https?:|wss?:)$/.test(source) ||
        /^(https?:\/\/)?(\*\.|stats\.g\.)(g\.)?(doubleclick\.)?net\b/.test(source)
    );
    expect(permitting).to.deep.equal([]);
  });
});
