// Campaign tool: screenshots of the editor canvas at fit, middle and maximum
// zoom, for before/after comparison of anything that touches canvas art.
// Needs playwright-core resolvable from the working directory.
//   node shoot-editor.mjs <base> <out prefix> [blueprint id ...]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(process.cwd() + '/');
const { chromium } = require('playwright-core');
const [base, prefix, ...ids] = process.argv.slice(2);
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({
  executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9'],
});
for (const id of ids.length ? ids : ['6884f92fad8aab4e9324e8d0', '6a6ca8217bb84f5c761c5950']) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();
  await page.goto(`${base}/b/${id}`, { waitUntil: 'networkidle' });
  const shot = async name => {
    // Art arrives after the network goes idle for the first time on a zoom
    // that brings new mip levels in; wait for it to stay idle.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(4000);
    await page.locator('canvas').first().screenshot({ path: `${prefix}-${id.slice(-4)}-${name}.png` });
  };
  await shot('fit');
  await page.mouse.move(720, 450);
  for (let i = 0; i < 7; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(250); }
  await shot('mid');
  for (let i = 0; i < 20; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(250); }
  await shot('max');
  await ctx.close();
}
await browser.close();
