// From a blueprint's page into the editor without a page load: PIXI must arrive on the way.
import { chromium } from 'playwright-core';
const [base, id, out] = process.argv.slice(2);
import fs from 'node:fs'; import path from 'node:path';
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({ executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'), args: ['--no-sandbox', '--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
const errors = []; page.on('pageerror', e => errors.push(String(e)));
const scripts = []; page.on('request', r => { if (/pixi-legacy/.test(r.url())) scripts.push(r.url()); });
await page.goto(`${base}/blueprint/${id}`, { waitUntil: 'networkidle' });
console.log('on details: PIXI', await page.evaluate(() => typeof window.PIXI), 'pixi requests', scripts.length);
const href = await page.evaluate(() => { const a = [...document.querySelectorAll('a[href]')].find(a => /^\/b\//.test(a.getAttribute('href'))); if (a) a.click(); return a && a.getAttribute('href'); });
console.log('clicked', href);
await page.waitForFunction(() => window.PIXI && document.querySelector('canvas'), null, { timeout: 20000 });
await page.waitForLoadState('networkidle'); await page.waitForTimeout(3000);
console.log('in editor:', page.url(), 'PIXI', await page.evaluate(() => typeof window.PIXI), 'pixi requests', scripts.length, 'navigations', await page.evaluate(() => performance.getEntriesByType('navigation').length), 'errors', errors.length, errors.slice(0, 3));
await page.screenshot({ path: out });
await browser.close();
