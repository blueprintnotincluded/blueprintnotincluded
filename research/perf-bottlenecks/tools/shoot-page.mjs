// Full-window screenshots of a page at device pixel ratio 1 and 2, for
// before/after comparison of anything outside the canvas.
//   node shoot-page.mjs <url> <out prefix>
// Run from a directory that has playwright-core installed.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(process.cwd() + '/');
const { chromium } = require('playwright-core');
const [url, prefix] = process.argv.slice(2);
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({
  executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--no-sandbox', '--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9'],
});
fs.mkdirSync(path.dirname(prefix), { recursive: true });
for (const dpr of [1, 2]) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: dpr,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${prefix}-dpr${dpr}.png` });
  await ctx.close();
}
await browser.close();
