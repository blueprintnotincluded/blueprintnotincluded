// Full-page screenshots of the site's pages at a desktop and a phone width,
// plus the user menu open, for a before/after comparison of a styling change.
//   node shoot-site.mjs <base> <out dir> <blueprint id> [username]   (cwd: a directory with playwright-core)
// Animations are off and the caret hidden so two runs of the same build match.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(process.cwd() + '/')('playwright-core');
const [base, out, id, username = 'dev_you'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({
  executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--no-sandbox', '--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9, MAP *.googletagmanager.com 127.0.0.1:9'],
});
const pages = {
  discover: '/discover', details: `/blueprint/${id}`, editor: `/b/${id}`, 'editor-empty': '/editor',
  mods: '/mods', profile: `/profile/${username}`, login: '/login', register: '/register',
  forgot: '/login/forgot', magic: '/login/magic', about: '/about',
};
for (const [size, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } })) {
  const context = await browser.newContext({
    viewport, reducedMotion: 'reduce',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  for (const [name, url] of Object.entries(pages)) {
    const page = await context.newPage();
    await page.goto(base + url, { waitUntil: 'networkidle' });
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(/editor|about/.test(name) ? 4000 : 1500);
    await page.screenshot({ path: path.join(out, `${size}-${name}.png`), fullPage: true });
    if (name === 'discover' || name === 'editor-empty') {
      // The user menu: the only place the Font Awesome brand icons show without signing in.
      const kebab = page.locator('button:has(.pi-ellipsis-v), .pi-ellipsis-v').first();
      if (await kebab.count()) {
        await kebab.click();
        await page.waitForTimeout(1200);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(out, `${size}-${name}-menu.png`) });
      } else console.log(`${size} ${name}: no user menu button found`);
    }
    await page.close();
  }
  await context.close();
}
await browser.close();
console.log(fs.readdirSync(out).length, 'screenshots in', out);
