// Attributes every byte of a production build's JavaScript to the source it came
// from, using the build's source maps, and prints the breakdown by group.
//
//   npm run perf:bundle                          # builds into dist/perf, then reports
//   node scripts/bundle-breakdown.js <dist-dir> [--json out.json]
//
// The production configuration ships no source maps, so `perf:bundle` builds a
// second time with `--source-map` into dist/perf (gitignored). The minified code
// is the same; only the trailing sourceMappingURL comment and a few kB of
// minifier naming differ, so the per-group bytes stand for what visitors get.
// Sizes are minified bytes and their gzip estimate (each group's share of the
// file's gzip size, since compression does not split cleanly by source).
//
// Groups: a package under node_modules, or a directory under the app / lib. The
// `route` column says which page needs the group, judged by its path alone (see
// ROUTE_RULES): it is a reading aid for the bundle-splitting work, not a module
// graph, so check a surprising row before acting on it.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { SourceMapConsumer } = require("source-map");

// First match wins, tested against the group name. "editor" = only the editor
// (/editor, /b/:id) needs it; "social" = only Discover, profile, details or mods;
// "shared" = every page (framework, shell, auth, header); "mixed" = a directory
// holding code for both, which a split would have to divide file by file.
// `dialogs` is mixed: Discover mounts the about, feedback and theme dialogs.
// `lib/blueprint` is mixed: the social pages import its labels and categories.
const EDITOR_COMPONENTS =
  "side-bar|build-menu|component-blueprint-parent|component-canvas|note-edit-panel|" +
  "component-menu|hover-card|terrain-edit-panel|open-blueprint-box|dig-selection-panel|" +
  "save-button|toolbar-button";
const SOCIAL_COMPONENTS =
  "browse-page|blueprint-details-page|profile-page|comment-section|blueprint-card|" +
  "rating-widget|star-rating|supported-mods-page|fork-button|notification-bell|site-nav";
const ROUTE_RULES = [
  [
    /node_modules\/(pixi|@pixi\/|jszip|csharp-binary-stream|big-integer|js-yaml)/,
    "editor",
  ],
  [/^lib\/(drawing|io|b-export)$/, "editor"],
  [/^app\/module-blueprint\/(drawing|keybindings)$/, "editor"],
  [new RegExp(`^app/components/(${EDITOR_COMPONENTS})$`), "editor"],
  [new RegExp(`^app/components/(${SOCIAL_COMPONENTS})$`), "social"],
  [
    /^app\/module-blueprint\/(services|common|directives|utils|pipes)$|^app\/components\/dialogs$|^lib\/(\(root\)|blueprint)$/,
    "mixed",
  ],
  [/^node_modules\//, "shared"],
  [/^(app|lib|webpack)\//, "shared"],
  [/^\(unmapped\)$/, "shared"],
];

function groupOf(source) {
  const s = source.replace(/^(\.\.?\/)+/, "").replace(/^webpack:\/\/\/?/, "");
  let m = s.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (m) return `node_modules/${m[1]}`;
  m = s.match(/src\/app\/module-blueprint\/components\/([^/]+)/);
  if (m) return `app/components/${m[1]}`;
  m = s.match(/src\/app\/((?:[^/]+\/)?[^/]+)\//);
  if (m) return `app/${m[1]}`;
  m = s.match(/^lib\/src\/([^/]+)\//);
  if (m) return `lib/${m[1]}`;
  if (s.startsWith("lib/")) return "lib/(root)";
  if (s.startsWith("src/")) return `app/${path.basename(s)}`;
  return s || "(unknown)";
}

function routeOf(group) {
  for (const [re, route] of ROUTE_RULES) if (re.test(group)) return route;
  return "?";
}

async function attribute(jsPath) {
  const code = fs.readFileSync(jsPath, "utf8");
  const mapPath = jsPath + ".map";
  const bytes = new Map();
  const add = (k, n) => bytes.set(k, (bytes.get(k) || 0) + n);
  if (!fs.existsSync(mapPath)) {
    add(`(no source map) ${path.basename(jsPath)}`, Buffer.byteLength(code));
    return bytes;
  }
  const lines = code.split("\n");
  const lineBytes = (line, from, to) =>
    Buffer.byteLength(lines[line].slice(from, to));
  const raw = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  await SourceMapConsumer.with(raw, null, (consumer) => {
    let prev = null;
    consumer.eachMapping(
      (m) => {
        const line = m.generatedLine - 1;
        if (prev && prev.line === line) {
          add(prev.group, lineBytes(line, prev.col, m.generatedColumn));
        } else if (prev) {
          add(
            prev.group,
            lineBytes(prev.line, prev.col, lines[prev.line].length),
          );
        }
        prev = {
          line,
          col: m.generatedColumn,
          group: m.source ? groupOf(m.source) : "(unmapped)",
        };
      },
      null,
      SourceMapConsumer.GENERATED_ORDER,
    );
    if (prev)
      add(prev.group, lineBytes(prev.line, prev.col, lines[prev.line].length));
  });
  const total = Buffer.byteLength(code);
  const attributed = [...bytes.values()].reduce((a, b) => a + b, 0);
  if (total > attributed) add("(unmapped)", total - attributed);
  return bytes;
}

async function main() {
  const args = process.argv.slice(2);
  const jsonIdx = args.indexOf("--json");
  const jsonOut = jsonIdx >= 0 ? args.splice(jsonIdx, 2)[1] : null;
  const dist = args[0];
  if (!dist || (jsonIdx >= 0 && !jsonOut)) {
    console.error("usage: bundle-breakdown.js <dist-dir> [--json out.json]");
    process.exit(2);
  }
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  const initial = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(
    (m) => m[1],
  );
  const files = fs.readdirSync(dist).filter((f) => /\.(js|css)$/.test(f));
  const report = { builtAt: new Date().toISOString(), files: [], groups: [] };
  const groups = new Map();

  for (const f of files.sort()) {
    const full = path.join(dist, f);
    const buf = fs.readFileSync(full);
    const gzip = zlib.gzipSync(buf, { level: 9 }).length;
    const brotli = zlib.brotliCompressSync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length;
    report.files.push({
      file: f,
      initial: initial.includes(f),
      bytes: buf.length,
      gzip,
      brotli,
    });
    if (!f.endsWith(".js")) continue;
    const perGroup = await attribute(full);
    for (const [g, n] of perGroup) {
      const e = groups.get(g) || {
        group: g,
        route: routeOf(g),
        bytes: 0,
        gzip: 0,
        files: new Set(),
      };
      e.bytes += n;
      e.gzip += Math.round((n / buf.length) * gzip);
      e.files.add(f.replace(/[.-][0-9a-f]{16,}\.js$/, ".js"));
      groups.set(g, e);
    }
  }
  report.groups = [...groups.values()]
    .map((g) => ({ ...g, files: [...g.files] }))
    .sort((a, b) => b.bytes - a.bytes);

  const kb = (n) => (n / 1024).toFixed(1).padStart(8);
  console.log("\nFiles (initial = referenced by index.html)\n");
  console.log(
    "file".padEnd(40),
    "initial",
    "     raw KB",
    " gzip KB",
    "   br KB",
  );
  for (const f of report.files)
    console.log(
      f.file.padEnd(40),
      String(f.initial).padEnd(7),
      kb(f.bytes),
      "  ",
      kb(f.gzip),
      kb(f.brotli),
    );
  const initialFiles = report.files.filter((f) => f.initial);
  const sum = (xs, k) => xs.reduce((a, x) => a + x[k], 0);
  console.log(
    "initial total".padEnd(48),
    kb(sum(initialFiles, "bytes")),
    "  ",
    kb(sum(initialFiles, "gzip")),
    kb(sum(initialFiles, "brotli")),
  );

  const byRoute = {};
  for (const g of report.groups) {
    byRoute[g.route] = byRoute[g.route] || { bytes: 0, gzip: 0 };
    byRoute[g.route].bytes += g.bytes;
    byRoute[g.route].gzip += g.gzip;
  }
  report.byRoute = byRoute;
  console.log(
    "\nJavaScript by the route that needs it (path rules, ROUTE_RULES; ? = no rule matched)\n",
  );
  for (const [r, v] of Object.entries(byRoute).sort(
    (a, b) => b[1].bytes - a[1].bytes,
  ))
    console.log(r.padEnd(10), kb(v.bytes), "KB raw", kb(v.gzip), "KB gzip");

  console.log("\nLargest groups\n");
  console.log("group".padEnd(56), "route ", "  raw KB", " gzip KB", " file");
  for (const g of report.groups.slice(0, 45))
    console.log(
      g.group.slice(0, 55).padEnd(56),
      g.route.padEnd(6),
      kb(g.bytes),
      kb(g.gzip),
      "",
      g.files.join(","),
    );

  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
    console.log(`\nwrote ${jsonOut}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
