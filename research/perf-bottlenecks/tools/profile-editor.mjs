// Start-up timeline of an editor load, from the page's own clocks: when the
// database zip and the blueprint arrive, when the first canvas art is asked
// for (the blueprint is on the canvas), and the long tasks in between.
//   node profile-editor.mjs <base> <blueprint id> [ms to record, default 3000]
// Run from a directory that has playwright-core installed.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(process.cwd() + '/');
const { chromium } = require('playwright-core');

const [base, id, msArg] = process.argv.slice(2);
const ms = Number(msArg || 3000);
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({
  executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--no-sandbox', '--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9'],
});
// The app serves a crawler its link-preview shell; headless Chrome's own agent string reads as one.
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
});
await page.addInitScript(() => {
  window.__long = [];
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) window.__long.push([Math.round(e.startTime), Math.round(e.duration)]);
  }).observe({ type: 'longtask', buffered: true });
  performance.setResourceTimingBufferSize(2000);
});
await page.goto(`${base}/b/${id}`, { waitUntil: 'commit' });
await page.waitForTimeout(ms);
const out = await page.evaluate(() => {
  const res = performance.getEntriesByType('resource').map(r => ({ name: r.name, start: r.startTime, end: r.responseEnd }));
  const span = re => {
    const m = res.filter(r => re.test(r.name));
    if (!m.length) return null;
    return { n: m.length, firstStart: Math.round(Math.min(...m.map(r => r.start))), firstEnd: Math.round(Math.min(...m.map(r => r.end))), lastEnd: Math.round(Math.max(...m.map(r => r.end))) };
  };
  return {
    js: span(/\.js(\?|$)/),
    database: span(/\/assets\/database\//),
    strings: span(/\/assets\/strings\//),
    blueprint: span(/\/api\/getblueprint\//),
    art: span(/\/assets\/(ui_canvas|ui_image|connection_sprites|icon_parts)\//),
    thumbs: span(/\/assets\/ui_thumb\//),
    long: window.__long,
  };
});
await browser.close();
for (const [k, v] of Object.entries(out)) if (k !== 'long') console.log(k.padEnd(10), v ? `${v.n} requests, first asked ${v.firstStart} ms, first in ${v.firstEnd} ms, last in ${v.lastEnd} ms` : '-');
console.log('long tasks (start+duration ms):', out.long.map(([s, d]) => `${s}+${d}`).join('  '));
