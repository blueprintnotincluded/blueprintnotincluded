// Where an idle editor frame's time goes: wraps PIXI's ticker update and the
// renderer's render, lets the page settle, then samples for five seconds with
// no input. tick = the whole frame's script; render = PIXI drawing the stage;
// the rest is the app walking the blueprint (drawAll) and the animations.
//   node idle-frames.mjs <base> [blueprint id…]     (cwd: a directory with playwright-core)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(process.cwd() + '/')('playwright-core');
const [base, ...ids] = process.argv.slice(2);
const dir = path.join(process.env.HOME, '.cache/ms-playwright');
const shell = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
const browser = await chromium.launch({
  executablePath: path.join(dir, shell, 'chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--no-sandbox', '--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.sentry.io 127.0.0.1:9'],
});
for (const target of ['/editor', ...ids.map(id => `/b/${id}`)]) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  await page.goto(base + target, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.PIXI && document.querySelector('canvas'));
  await page.waitForTimeout(6000);
  const r = await page.evaluate(async ms => {
    const P = window.PIXI;
    const s = { ticks: 0, tick: 0, renders: 0, render: 0, long: 0, longMs: 0 };
    const R = P.Renderer.prototype, C = P.CanvasRenderer.prototype, T = P.Ticker.prototype;
    const orig = { r: R.render, c: C.render, t: T.update };
    const timed = f => function () { const a = performance.now(); const v = f.apply(this, arguments); s.render += performance.now() - a; s.renders++; return v; };
    R.render = timed(orig.r); C.render = timed(orig.c);
    T.update = function () { const a = performance.now(); const v = orig.t.apply(this, arguments); const d = performance.now() - a; if (d > 0.01) { s.tick += d; s.ticks++; } return v; };
    const po = new PerformanceObserver(l => l.getEntries().forEach(e => { s.long++; s.longMs += e.duration; }));
    po.observe({ type: 'longtask' });
    await new Promise(done => setTimeout(done, ms));
    po.disconnect(); R.render = orig.r; C.render = orig.c; T.update = orig.t;
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return { ...s, ms, gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown' };
  }, 5000);
  const per = (a, n) => (n ? (a / n).toFixed(1) : '–');
  console.log(`${target.replace(/[0-9a-f]{24}/, m => '…' + m.slice(-4))}: ${(r.ticks / (r.ms / 1000)).toFixed(1)} frames/s idle; per frame ${per(r.tick, r.ticks)} ms script, of which PIXI render ${per(r.render, r.renders)} ms, app ${per(r.tick - r.render, r.ticks)} ms; main thread busy ${Math.round((100 * r.tick) / r.ms)}%; long tasks ${r.long} (${Math.round(r.longMs)} ms) in ${r.ms / 1000} s. WebGL: ${r.gpu}`);
  await page.close();
}
await browser.close();
