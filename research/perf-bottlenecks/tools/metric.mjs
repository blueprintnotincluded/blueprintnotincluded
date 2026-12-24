// Campaign tool: the campaign metric from a measure-pages run file, plus the
// per-experiment figures the report's results table asks for.
//   node metric.mjs <pages.json>
import fs from 'node:fs';
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const median = a => {
  const s = [...a].sort((x, y) => x - y);
  return s.length
    ? s.length % 2
      ? s[(s.length - 1) / 2]
      : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
    : null;
};
// An editor load whose blueprint never drew, or whose art never all arrived,
// downloaded less than a working one: it must not count as an improvement.
const drew = l =>
  l.case !== 'editor-large' ||
  (l.timings?.firstBlueprintFrame != null && l.timings?.artComplete != null);
const cold = c =>
  data.loads.filter(
    l => l.case === c && l.cache === 'cold' && !l.timedOut && !l.failedDocument && drew(l)
  );
const kb = c => median(cold(c).map(l => l.transfer / 1024));
const t = (c, k) =>
  median(
    cold(c)
      .map(l => l.timings?.[k])
      .filter(x => x != null)
  );
const pick = (c, f) =>
  median(
    cold(c)
      .map(f)
      .filter(x => x != null)
  );
const cases = ['discover', 'details', 'editor-large'];
const per = Object.fromEntries(cases.map(c => [c, kb(c)]));
if (cases.some(c => per[c] == null)) {
  console.error('a metric case has no completed cold load');
  process.exit(1);
}
const r = x => (x == null ? null : Math.round(x));
const out = {
  metric_kb: r(cases.reduce((s, c) => s + per[c], 0)),
  discover: {
    kb: r(per.discover),
    requests: pick('discover', l => l.requests.total),
    lcp: t('discover', 'lcp'),
    load: t('discover', 'load'),
  },
  details: { kb: r(per.details), lcp: t('details', 'lcp') },
  'editor-large': {
    kb: r(per['editor-large']),
    firstBlueprintFrame: t('editor-large', 'firstBlueprintFrame'),
    artComplete: t('editor-large', 'artComplete'),
    blueprintRequested: t('editor-large', 'blueprintRequested'),
  },
  'editor-empty': { kb: r(kb('editor-empty')) },
  runs: Object.fromEntries(
    [...cases, 'editor-empty'].map(c => [c, cold(c).map(l => Math.round(l.transfer / 1024))])
  ),
};
console.log(JSON.stringify(out, null, 1));
console.log(`METRIC first_visit_kb=${out.metric_kb}`);
