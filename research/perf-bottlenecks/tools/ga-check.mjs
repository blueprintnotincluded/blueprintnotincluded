// When does the page ask for gtag.js, and what is waiting in dataLayer when it
// arrives? The request is answered here with a stub: nothing reaches Google.
// Needs a build made with NG_APP_GA_TRACKING_CODE set (any value).
//   node ga-check.mjs <base> <blueprint id>      (cwd: a directory with playwright-core)
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/')('playwright-core');
import fs from 'node:fs';
import path from 'node:path';
const [base, id] = process.argv.slice(2);
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({
  executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--no-sandbox'],
});
const names = l => l.map(e => (e[0] === 'event' ? `event:${e[1]}` : e[0] === 'config' && e[2] ? 'config(page view)' : e[0])).join(', ');
for (const start of ['/discover', `/blueprint/${id}`, `/b/${id}`]) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();
  let outside = 0;
  await context.route(u => !u.href.startsWith(base), route => {
    const url = route.request().url();
    if (/googletagmanager\.com\/gtag\/js/.test(url))
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'window.__gtag={at:performance.now(),queued:Array.from(window.dataLayer||[]).map(a=>Array.from(a).map(String))};',
      });
    outside++;
    return route.abort();
  });
  await page.goto(base + start, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__gtag, null, { timeout: 30000 });
  const r = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const res = performance.getEntriesByType('resource').find(e => /gtag\/js/.test(e.name));
    return { load: Math.round(nav.loadEventEnd), dcl: Math.round(nav.domContentLoadedEventEnd), requested: Math.round(res.startTime), queued: window.__gtag.queued };
  });
  console.log(`${start}: gtag.js requested at ${r.requested} ms; DOMContentLoaded ${r.dcl}, load ${r.load} (${r.requested - r.load >= 0 ? '+' : ''}${r.requested - r.load} ms from load). Queued for it: ${names(r.queued)}`);
  if (start === '/discover') {
    // An in-app route change after the script is in still records a page view.
    const before = await page.evaluate(() => window.dataLayer.length);
    await page.waitForSelector('a[href^="/blueprint/"]');
    await page.evaluate(() => document.querySelector('a[href^="/blueprint/"]')?.click());
    await page.waitForFunction(n => window.dataLayer.length > n, before, { timeout: 15000 });
    const added = await page.evaluate(n => window.dataLayer.slice(n).map(a => Array.from(a).map(String)), before);
    console.log(`  after an in-app route change to ${new URL(page.url()).pathname.replace(/[0-9a-f]{24}/, '<id>')}: ${names(added)}`);
  }
  console.log(`  other requests outside the site (aborted): ${outside}`);
  await context.close();
}
await browser.close();
