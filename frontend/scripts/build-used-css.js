#!/usr/bin/env node
// PrimeFlex and Font Awesome are utility stylesheets: thousands of classes, of
// which the app names a few hundred. The production build ships only the rules
// whose classes the app could use (angular.json, configuration "production");
// `ng serve` keeps the whole files, so a class typed into a template works at
// once.
//
// "Could use" is decided by name, with no knowledge of Angular: a class counts
// as used when its name appears as a word anywhere in the app's sources or in
// PrimeNG's compiled templates, comments and unrelated strings included. That
// errs towards keeping. What it cannot see is a class name assembled at run
// time ("col-" + n); the app has none, and `ng serve` would not show the
// difference, so do not add one without listing it in ALWAYS_KEEP.
//
// A rule is kept when every class in its selector is used; a selector with no
// class at all (`:root`, `html`, an attribute selector) is always kept, as are
// @font-face and @keyframes. Kept rules keep their order, so the cascade
// between them is what it was.
//
// Output: src/generated-css/ (gitignored). Run by prebuild; `--report` prints
// what was kept, `--self-test` checks the rules on a small stylesheet (pretest).
// postcss is the copy Angular's build tooling installs; it is not a dependency
// of its own.
"use strict";

const fs = require("fs");
const path = require("path");
const postcss = require("postcss");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "src", "generated-css");

const SHEETS = [
  { input: "node_modules/primeflex/primeflex.css", output: "primeflex.css" },
  {
    input: "node_modules/@fortawesome/fontawesome-free/css/all.min.css",
    output: "fontawesome.css",
  },
];

// Where class names are looked for.
const SOURCE_DIRS = [
  { dir: "src", extensions: [".html", ".ts", ".css"] },
  { dir: "node_modules/primeng/fesm2022", extensions: [".mjs"] },
];

// Class names built at run time, which the sources do not spell out. None today.
const ALWAYS_KEEP = [];

function walk(dir, extensions, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full !== outDir) walk(full, extensions, out);
    } else if (extensions.some((ext) => entry.name.endsWith(ext)))
      out.push(full);
  }
  return out;
}

/** Every run of class-name characters in `text`. */
function wordsIn(text, into = new Set()) {
  for (const word of text.match(/[A-Za-z0-9_:\-]+/g) ?? []) {
    into.add(word);
    // `[class.md:w-6]="x"` and `class.active` read as one run up to the dot
    // only; a trailing colon or dash is punctuation, not part of a class.
    const trimmed = word.replace(/^[:\-]+|[:\-]+$/g, "");
    if (trimmed !== word) into.add(trimmed);
  }
  return into;
}

function usedWords() {
  const words = new Set(ALWAYS_KEEP);
  for (const { dir, extensions } of SOURCE_DIRS)
    for (const file of walk(path.join(root, dir), extensions))
      wordsIn(fs.readFileSync(file, "utf8"), words);
  return words;
}

/** The class names in a selector, unescaped (`.md\:col-6` is `md:col-6`). */
function classesIn(selector) {
  const classes = [];
  const pattern = /\.((?:\\.|[A-Za-z0-9_\-])+)/g;
  let match;
  while ((match = pattern.exec(selector)) != null)
    classes.push(match[1].replace(/\\(.)/g, "$1"));
  return classes;
}

/** `css` without the rules whose classes are not all in `used`. */
function keepUsedRules(css, used, from) {
  const tree = postcss.parse(css, { from });
  let kept = 0;
  let dropped = 0;
  tree.walkRules((rule) => {
    // The steps of an animation are not selectors.
    if (rule.parent.type === "atrule" && /keyframes$/.test(rule.parent.name))
      return;
    const selectors = rule.selectors.filter((selector) =>
      classesIn(selector).every((name) => used.has(name)),
    );
    dropped += rule.selectors.length - selectors.length;
    kept += selectors.length;
    if (selectors.length === 0) rule.remove();
    else if (selectors.length !== rule.selectors.length)
      rule.selectors = selectors;
  });
  // A media query left with nothing in it.
  tree.walkAtRules((atRule) => {
    if (atRule.nodes != null && atRule.nodes.length === 0) atRule.remove();
  });
  return { css: tree.toString(), kept, dropped };
}

/** url(...) in a stylesheet that moved from `fromFile` to `toFile`. */
function rebaseUrls(css, fromFile, toFile) {
  return css.replace(
    /url\((['"]?)(?!data:|https?:|\/)([^'")]+)\1\)/g,
    (_all, quote, target) => {
      const absolute = path.resolve(
        path.dirname(fromFile),
        target.replace(/[?#].*$/, ""),
      );
      const suffix = (/[?#].*$/.exec(target) ?? [""])[0];
      const relative = path
        .relative(path.dirname(toFile), absolute)
        .split(path.sep)
        .join("/");
      return `url(${quote}${relative}${suffix}${quote})`;
    },
  );
}

function main() {
  const report = process.argv.includes("--report");
  const used = usedWords();
  fs.mkdirSync(outDir, { recursive: true });
  for (const sheet of SHEETS) {
    const from = path.join(root, sheet.input);
    const to = path.join(outDir, sheet.output);
    const source = fs.readFileSync(from, "utf8");
    const result = keepUsedRules(source, used, from);
    const css =
      `/* Generated by frontend/scripts/build-used-css.js from ${sheet.input}: the rules whose classes the app names. */\n` +
      rebaseUrls(result.css, from, to);
    if (!fs.existsSync(to) || fs.readFileSync(to, "utf8") !== css)
      fs.writeFileSync(to, css);
    console.log(
      `[build-used-css] ${sheet.output}: kept ${result.kept} of ${result.kept + result.dropped} selectors, ` +
        `${Math.round(css.length / 1024)} of ${Math.round(source.length / 1024)} KB`,
    );
    if (report)
      for (const selector of new Set(
        postcss.parse(css).nodes.flatMap((n) => n.selectors ?? []),
      ))
        console.log(`  ${selector}`);
  }
}

// `--self-test`: the rules above, on a stylesheet small enough to read. Run by
// pretest, so the frontend test job fails when one of them stops holding.
function selfTest() {
  const assert = require("assert");
  const used = wordsIn(
    `<div class="grid md:col-6 w-full" [class.lg:flex]="wide" [ngClass]="{'-mt-2': up}"></div> icon: "fab fa-github",`,
  );
  for (const name of [
    "grid",
    "md:col-6",
    "w-full",
    "lg:flex",
    "-mt-2",
    "mt-2",
    "fab",
    "fa-github",
  ])
    assert(used.has(name), `"${name}" should count as used`);
  assert(
    !used.has("col-6") && !used.has("flex"),
    "part of a longer name is not a use",
  );

  assert.deepStrictEqual(classesIn(".md\\:col-6 > .grid:hover"), [
    "md:col-6",
    "grid",
  ]);
  assert.deepStrictEqual(classesIn(":root"), []);
  assert.deepStrictEqual(classesIn("[class*=col]"), []);

  const css = [
    ":root{--x:1}",
    ".grid{display:flex}",
    ".grid>.col,.grid>.col-fixed{padding:1rem}",
    ".unused{color:red}",
    "@media (min-width:768px){.md\\:col-6{width:50%}.md\\:col-7{width:58%}}",
    "@media (min-width:992px){.lg\\:col-1{width:8%}}",
    "@keyframes fadein{0%{opacity:0}100%{opacity:1}}",
    "@font-face{font-family:x;src:url(../webfonts/x.woff2)}",
    ".w-full{width:100%}",
  ].join("");
  const result = keepUsedRules(css, new Set([...used, "col"]), "/a/css/in.css");
  assert.strictEqual(
    result.css,
    [
      ":root{--x:1}",
      ".grid{display:flex}",
      ".grid>.col{padding:1rem}",
      "@media (min-width:768px){.md\\:col-6{width:50%}}",
      "@keyframes fadein{0%{opacity:0}100%{opacity:1}}",
      "@font-face{font-family:x;src:url(../webfonts/x.woff2)}",
      ".w-full{width:100%}",
    ].join(""),
  );
  assert.strictEqual(result.kept, 5);
  assert.strictEqual(result.dropped, 4);

  assert.strictEqual(
    rebaseUrls(
      'a{src:url(../webfonts/x.woff2?#iefix) format("woff2"),url("data:font/woff2;base64,AA"),url(/abs.png)}',
      "/pkg/css/all.css",
      "/app/src/generated-css/fa.css",
    ),
    'a{src:url(../../../pkg/webfonts/x.woff2?#iefix) format("woff2"),url("data:font/woff2;base64,AA"),url(/abs.png)}',
  );
  console.log("[build-used-css] self-test ok");
}

if (require.main === module) {
  if (process.argv.includes("--self-test")) selfTest();
  else main();
}

module.exports = { wordsIn, classesIn, keepUsedRules, rebaseUrls };
