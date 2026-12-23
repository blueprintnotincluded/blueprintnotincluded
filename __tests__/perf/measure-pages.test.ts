// scripts/perf/measure-pages.mjs, without a browser: the arithmetic that turns
// Chrome's events into a saved run, and the command line around it. The loads
// themselves need Browserbase and production, so they are checked by running
// the script (docs/performance-measurement.md).
import { expect } from 'chai';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

const script = path.resolve(__dirname, '../../scripts/perf/measure-pages.mjs');
const BASE = 'https://bpni.example';

// The script is an ES module and this suite is CommonJS under ts-node, so its
// functions are called in a child node that prints the result as JSON.
function call(body: string) {
  const source = `import * as m from ${JSON.stringify(pathToFileURL(script).href)};
    const result = (() => { ${body} })();
    console.log(JSON.stringify(result));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    encoding: 'utf8',
  });
  expect(r.status, r.stderr).to.equal(0);
  return JSON.parse(r.stdout);
}

function cli(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...env },
  });
}

// One finished load, as runCase saves it.
function load(over: Record<string, unknown> = {}) {
  return {
    case: 'discover',
    run: 1,
    cache: 'cold',
    timedOut: false,
    requests: { total: 40, network: 40, fromCache: 0, revalidated304: 0, failed: 0, unfinished: 0 },
    transfer: 1024 * 900,
    decoded: 1024 * 3000,
    byType: {
      js: { requests: 3, transfer: 1024 * 700, decoded: 1024 * 2500 },
      'data:other': { requests: 2, transfer: 1024 * 200, decoded: 1024 * 500 },
    },
    encodings: {},
    cfCache: {},
    largest: [],
    timings: { ttfb: 100, fcp: 800, lcp: 1200, firstPreview: 900, aboveFoldPreviews: 1500 },
    pixi: null,
    longTasks: { count: 1, ms: 120, probeMs: 0 },
    ...over,
  };
}

function savedRun(loads: unknown[], over: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpni-perf-'));
  const file = path.join(dir, 'run.json');
  const run = { measuredAt: '2026-11-29T18:00:00.000Z', base: BASE, region: 'us-east-1', runs: 3 };
  fs.writeFileSync(file, JSON.stringify({ ...run, loads, ...over }));
  return file;
}

describe('measure-pages.mjs', () => {
  describe('coverageSummary', () => {
    it("counts a script's executed source positions and drops what is not first-party JS", () => {
      const out = call(`
        const scripts = new Map([['1', { length: 100 }], ['2', { length: 50 }], ['3', { length: 50 }]]);
        const fn = (startOffset, endOffset, count) => ({ ranges: [{ startOffset, endOffset, count }] });
        return m.coverageSummary([
          // The whole script ran, except one function nested inside it.
          { scriptId: '1', url: '${BASE}/main.0123456789abcdef.js', functions: [fn(0, 100, 1), fn(20, 60, 0)] },
          { scriptId: '2', url: 'https://cdn.example/main.js', functions: [fn(0, 50, 1)] },
          { scriptId: '3', url: '${BASE}/assets/data.json', functions: [fn(0, 50, 1)] },
        ], scripts, '${BASE}');`);
      expect(out).to.deep.equal({ 'main.js': { bytes: 100, usedBytes: 60 } });
    });
  });

  describe('summarizeLoad', () => {
    it('sorts requests by where they came from and keeps the bytes of a failed one', () => {
      const out = call(`
        const req = (url, o) => [url, { url: '${BASE}' + url, type: 'Other', done: true, ...o }];
        const reqs = new Map([
          req('/main.js', { type: 'Script', status: 200, transfer: 5000, decoded: 9000 }),
          req('/styles.css', { type: 'Stylesheet', status: 200, transfer: 0, memoryOrDiskCache: true }),
          // Chrome shows a revalidation as the cached 200; the wire said 304.
          req('/assets/ui_image/a.png', { type: 'Image', status: 200, rawStatus: 304, transfer: 120 }),
          req('/api/blueprints/1/preview/card', { type: 'Image', failed: 'net::ERR_ABORTED', transfer: 700 }),
          req('/api/getblueprints', { type: 'Fetch', done: false, transfer: 300 }),
        ]);
        return m.summarizeLoad({ reqs, page: null, caseDef: m.CASES.discover, base: '${BASE}', timedOut: false, jsCoverage: null });`);
      expect(out.requests).to.deep.equal({
        total: 5,
        network: 2, // main.js, and the open API call
        fromCache: 1,
        revalidated304: 1,
        failed: 1,
        unfinished: 1,
      });
      expect(out.transfer).to.equal(5000 + 120 + 700 + 300);
      expect(out.byType['image:preview']).to.deep.equal({ requests: 1, transfer: 700, decoded: 0 });
      expect(Object.keys(out.byType).sort()).to.deep.equal(
        ['css', 'data:api', 'image:art', 'image:preview', 'js'].sort()
      );
    });
  });

  describe('writeRun', () => {
    it('gives a second run in the same second its own file, and --out the file it names', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpni-perf-'));
      const out = path.join(dir, 'results', '2026-11-29T18-00-00Z-us-east-1.json');
      const write = (text: string, explicit: boolean) =>
        call(`return m.writeRun(${JSON.stringify(out)}, '${text}', ${explicit});`);
      const second = out.replace(/\.json$/, '-2.json');
      expect([write('first', false), write('second', false)]).to.deep.equal([out, second]);
      expect(fs.readFileSync(out, 'utf8')).to.equal('first');
      expect(fs.readFileSync(second, 'utf8')).to.equal('second');
      expect(write('named', true)).to.equal(out);
      expect(fs.readFileSync(out, 'utf8')).to.equal('named');
    });
  });

  describe('--summarize', () => {
    it('prints the tables of a saved run, with a column for bytes no other column names', () => {
      const r = cli(['--summarize', savedRun([load(), load({ cache: 'warm', transfer: 2048 })])]);
      expect(r.status, r.stderr).to.equal(0);
      expect(r.stdout).to.include('Browserbase region us-east-1');
      expect(r.stdout).to.match(/\| discover \| 40 \| 900 \(900–900\) \|/);
      // js, then eleven empty columns, then the two data:other requests
      expect(r.stdout).to.match(/\| discover \| 700 \(3\) \|( – \|){11} 200 \(2\) \|/);
      expect(r.stdout).not.to.include('Read first');
    });

    it('adds up the unnamed types within each load before taking the median', () => {
      const only = (type: string) => ({
        [type]: { requests: 1, transfer: 1024 * 300, decoded: 0 },
      });
      // Each type is in one load of three, so each one's own median is zero.
      const loads = [
        load({ byType: only('data:other') }),
        load({ run: 2, byType: only('other') }),
        load({ run: 3, byType: {} }),
      ];
      const r = cli(['--summarize', savedRun(loads)]);
      expect(r.status, r.stderr).to.equal(0);
      expect(r.stdout).to.match(/\| discover \|( – \|){12} 300 \(1\) \|/);
    });

    it('keeps the coverage of an error page out of the coverage table', () => {
      const coverage = {
        case: 'discover',
        run: 0,
        cache: 'coverage',
        jsCoverage: { 'main.js': { bytes: 2048, usedBytes: 1024 } },
        timedOut: false,
      };
      const failed = { ...coverage, documentStatus: 503, failedDocument: true };
      const ok = cli(['--summarize', savedRun([load(), coverage])]);
      expect(ok.stdout).to.include('| discover | 1 / 2 (50%) | 50% |');
      const r = cli(['--summarize', savedRun([load(), failed])]);
      expect(r.status, r.stderr).to.equal(0);
      expect(r.stdout).to.include(
        '`discover`: the coverage load got HTTP 503, so it has no coverage.'
      );
      expect(r.stdout).not.to.include('JavaScript executed on a cold load');
    });

    it('leaves a timed-out load out of the medians and says so above the tables', () => {
      const loads = [
        load(),
        load({ run: 2, timedOut: true, transfer: 10 }),
        load({
          run: 3,
          requests: { total: 40, network: 40, revalidated304: 0, failed: 2, unfinished: 1 },
        }),
        load({ case: 'details', timedOut: true }),
      ];
      const r = cli(['--summarize', savedRun(loads, { partial: { error: 'socket closed' } })]);
      expect(r.status, r.stderr).to.equal(0);
      expect(r.stdout).to.include('**Partial run:** it stopped early (socket closed).');
      expect(r.stdout).to.include(
        '`discover` cold: of 3 loads, 1 timed out; the medians are from the rest.'
      );
      expect(r.stdout).to.include('`discover` cold: up to 2 failed requests in a load.');
      expect(r.stdout).to.include('`discover` cold: up to 1 requests still open');
      expect(r.stdout).to.include('`details` cold: none of 1 loads completed');
      expect(r.stdout).to.match(/\| discover \| 40 \| 900 \(900–900\) \|/);
      expect(r.stdout.indexOf('Read first')).to.be.lessThan(r.stdout.indexOf('Requests and bytes'));
    });

    it('prints the difference against --compare, and flags a run from another region', () => {
      const before = savedRun([load()], { region: 'ap-southeast-1' });
      const after = savedRun([load({ transfer: 1024 * 600, timings: { ttfb: 100, lcp: 1000 } })]);
      const r = cli(['--summarize', after, '--compare', before]);
      expect(r.status, r.stderr).to.equal(0);
      expect(r.stdout).to.include(
        "**Not like for like:** this run's region is us-east-1, the comparison's is ap-southeast-1."
      );
      // requests, KB, then the timings: only LCP is in both runs and changed
      expect(r.stdout).to.match(/\| discover \| cold \| \+0 \| -300 \|.*\| -200 \| – \| – \|\n?$/);
    });
  });

  describe('before any browser is opened', () => {
    const key = { BROWSERBASE_API_KEY: 'not-a-key' };

    it('refuses an --out that is the --compare file, by another name too', () => {
      const baseline = savedRun([load()]);
      const link = path.join(path.dirname(baseline), 'link.json');
      fs.symlinkSync(baseline, link);
      const before = fs.readFileSync(baseline, 'utf8');
      for (const out of [baseline, link]) {
        const r = cli(['--compare', baseline, '--out', out], key);
        expect(r.status).to.equal(1);
        expect(r.stderr).to.include('would overwrite the baseline');
      }
      expect(fs.readFileSync(baseline, 'utf8')).to.equal(before);
    });

    it('rejects arguments it cannot run with', () => {
      const bad: [string[], string][] = [
        [['--cases', 'constructor'], 'unknown case constructor'],
        [['--runs', '1.5'], '--runs must be a positive integer'],
        [['--summarize'], '--summarize needs a value'],
        // An unset shell variable must not turn a re-print into a live run.
        [['--summarize', ''], '--summarize needs a value'],
        [['--sample-ms', '5000'], '--sample-ms must be a positive number, at most 1000'],
        [['--cdp'], '--cdp needs a value'],
        [['--base', 'bpni.example'], '--base must be an http(s) URL'],
        [['--base', 'https://bpni.example?variant=test'], '--base must be an http(s) URL'],
      ];
      for (const [args, message] of bad) {
        const r = cli(args, key);
        expect(r.status, args.join(' ')).to.equal(1);
        expect(r.stderr).to.include(message);
      }
    });

    it('stops without an API key', () => {
      const r = cli(['--cases', 'discover']);
      expect(r.status).to.equal(1);
      expect(r.stderr).to.include('BROWSERBASE_API_KEY is not set');
    });
  });
});
