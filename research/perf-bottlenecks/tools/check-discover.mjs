// Campaign tool: behaviour checks for Discover's previews in a real browser.
// Needs playwright-core resolvable from the working directory.
//   node check-discover.mjs <base>
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(process.cwd() + '/');
const { chromium } = require('playwright-core');
const base = process.argv[2];
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({
  executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9'],
});
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const results = {};
async function scenario(name, viewport, steps) {
  const ctx = await browser.newContext({ viewport, userAgent: UA });
  const page = await ctx.newPage();
  let previews = 0;
  page.on('request', r => { if (/\/preview\/card\.webp/.test(r.url())) previews++; });
  await page.goto(base + '/discover', { waitUntil: 'networkidle' });
  const state = async () => page.evaluate(() => {
    const imgs = [...document.querySelectorAll('img[alt]')].filter(i => i.closest('.blueprint-card'));
    const inView = imgs.filter(i => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
    return {
      cards: imgs.length,
      filled: imgs.filter(i => i.complete && i.naturalWidth > 1).length,
      inView: inView.length,
      inViewFilled: inView.filter(i => i.complete && i.naturalWidth > 1).length,
      scrollable: document.documentElement.scrollHeight > innerHeight,
    };
  });
  const out = { initial: { previews, ...(await state()) } };
  await steps(page, out, state, () => previews);
  results[name] = out;
  await ctx.close();
}
const settle = page => page.waitForLoadState('networkidle').then(() => page.waitForTimeout(400));
await scenario('desktop 1440x900', { width: 1440, height: 900 }, async (page, out, state, n) => {
  // Slow scroll through the first page of results.
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 450); await page.waitForTimeout(150); }
  await settle(page);
  out.afterSlowScroll = { previews: n(), ...(await state()) };
  // Jump to the bottom: the cards there fill without the skipped ones being asked for first.
  const before = n();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await settle(page);
  out.afterJump = { previews: n(), requestedByJump: n() - before, ...(await state()) };
});
await scenario('tall 1440x4000', { width: 1440, height: 4000 }, async () => {});
await scenario('phone 390x844', { width: 390, height: 844 }, async () => {});
console.log(JSON.stringify(results, null, 1));
await browser.close();
