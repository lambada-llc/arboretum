#!/usr/bin/env node
// Compares the reduction steps of two builds and prints a markdown report: the
// total, then the symbols that moved most each way, then the ones that
// appeared or went.
//
//   node build-stats.mjs <base steps> <base bundle> <head steps> <head bundle> [base label]
//
// A steps file is what reduce_canonicalize --stats-per-symbol writes, one
// `symbol,steps` row per symbol, or the same rows with blanks for the comma; a
// bundle is the build's, its modules in link order (src/.dag-bundle-linked
// here). A base that is missing gives the head's figures alone.
//
// TOTAL is the work the reducer did, and the only figure that adds up. A
// symbol's own figure is the work of building its tree, each application at
// what it cost the first time that pair was reduced: structure several symbols
// contain is charged to each of them, and the memo is global, so a symbol
// reduced earlier in the bundle can make a later one cheaper. A symbol can
// therefore move without its source changing at all. The linked bundle says
// which source each symbol came from — every module's lines end with its
// `:source.<module>.<hash>` — so the report sets apart what moved in a file
// that did not change.
import { readFileSync, existsSync } from 'node:fs';

const TOP = 10;

function steps(path) {
  if (!path || !existsSync(path)) return null;
  const rows = new Map();
  let total = null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const row = /^(\S+?)(?:,|\s+)(\d+)$/.exec(line.trim());   // the header has no figure
    if (!row) continue;
    const name = row[1], n = Number(row[2]);
    if (name === 'TOTAL') total = n;
    else if (!name.startsWith(':')) rows.set(name, n);   // ':' names are the prelude's labels
  }
  return total === null ? null : { rows, total };
}

// symbol -> the module defining it, and module -> its source hash.
function modules(path) {
  const of = new Map(), hash = new Map();
  if (!path || !existsSync(path)) return { of, hash };
  let pending = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const w = line.split(' ');
    const m = /^:source\.(.+)\.([0-9a-f]{64})$/.exec(w[0]);
    if (m) {
      hash.set(m[1], m[2]);
      for (const s of pending) of.set(s, m[1]);
      pending = [];
    } else if (w.length >= 2 && !/^[0-9]/.test(w[0]) && !w[0].startsWith(':')) {
      pending.push(w[0]);
    }
  }
  return { of, hash };
}

const fmt = (x) => x.toLocaleString('en-US');
const signed = (x) => (x > 0 ? '+' : x < 0 ? '−' : '±') + fmt(Math.abs(x));
const code = (s) => '`' + s.replace(/`/g, "'") + '`';

const [baseSteps, baseBundle, headSteps, headBundle, label] = process.argv.slice(2);
const base = steps(baseSteps), head = steps(headSteps);
const out = ['<!-- build-stats -->', '### Reduction steps', ''];

if (!head) {
  out.push("No figures: measuring this commit failed. The run's log says why.");
} else if (!base) {
  out.push(`**Total:** ${fmt(head.total)} steps over ${fmt(head.rows.size)} symbols.`, '',
           'Nothing to compare against: the base could not be measured.');
} else {
  const d = head.total - base.total;
  const r = base.total ? Math.abs((100 * d) / base.total) : 0;
  const p = d && base.total ? ` (${d > 0 ? '+' : '−'}${r >= 0.01 ? r.toFixed(2) : r.toPrecision(2)}%)` : '';
  out.push(`**Total:** ${fmt(base.total)} → ${fmt(head.total)}, **${signed(d)}**${p}` +
           (label ? `, against ${code(label)}.` : '.'), '');

  const bm = modules(baseBundle), hm = modules(headBundle);
  const changedModules = [...hm.hash].filter(([m, h]) => bm.hash.has(m) && bm.hash.get(m) !== h).map(([m]) => m);
  const touched = (name) => {
    const m = hm.of.get(name);
    return m === undefined || !bm.hash.has(m) || bm.hash.get(m) !== hm.hash.get(m);
  };

  const moved = [], added = [], removed = [];
  for (const [name, after] of head.rows) {
    const before = base.rows.get(name);
    if (before === undefined) added.push([name, after]);
    else if (before !== after) moved.push([name, before, after, after - before]);
  }
  for (const [name, before] of base.rows) if (!head.rows.has(name)) removed.push([name, before]);

  const newModules = [...hm.hash.keys()].filter((m) => !bm.hash.has(m));
  const goneModules = [...bm.hash.keys()].filter((m) => !hm.hash.has(m));
  const sources = [['Changed', changedModules], ['New', newModules], ['Gone', goneModules]]
    .filter(([, ms]) => ms.length).map(([what, ms]) => `${what}: ${ms.map(code).join(', ')}.`);
  if (sources.length) out.push(`Sources — ${sources.join(' ')}`, '');

  const own = moved.filter((r) => touched(r[0])), incidental = moved.filter((r) => !touched(r[0]));
  const table = (title, rs) => {
    if (!rs.length) return;
    out.push(`**${title}**`, '', '| symbol | before | after | change |', '|---|--:|--:|--:|');
    for (const [name, b, a, delta] of rs) out.push(`| ${code(name)} | ${fmt(b)} | ${fmt(a)} | ${signed(delta)} |`);
    out.push('');
  };
  table('Costlier', own.filter((r) => r[3] > 0).sort((a, b) => b[3] - a[3]).slice(0, TOP));
  table('Cheaper', own.filter((r) => r[3] < 0).sort((a, b) => a[3] - b[3]).slice(0, TOP));

  const details = (summary, header, rs, row) => {
    out.push(`<details><summary>${summary}</summary>`, '', header[0], header[1]);
    for (const r of rs.slice(0, 50)) out.push(row(r));
    if (rs.length > 50) out.push(`| … and ${fmt(rs.length - 50)} more |${' |'.repeat(header[1].split('|').length - 3)}`);
    out.push('', '</details>', '');
  };
  if (incidental.length) {
    incidental.sort((a, b) => Math.abs(b[3]) - Math.abs(a[3]));
    const net = incidental.reduce((s, r) => s + r[3], 0);
    details(`${fmt(incidental.length)} symbols moved, by ${signed(net)} in all, though their sources did not change: ` +
            'work other symbols now do before them, or no longer do',
            ['| symbol | before | after | change |', '|---|--:|--:|--:|'], incidental,
            ([name, b, a, delta]) => `| ${code(name)} | ${fmt(b)} | ${fmt(a)} | ${signed(delta)} |`);
  }
  // Listed apart, so that a rename reads as one of each rather than a huge
  // winner and a huge loser.
  for (const [title, rs] of [['New', added], ['Gone', removed]]) {
    if (!rs.length) continue;
    rs.sort((a, b) => b[1] - a[1]);
    details(`<b>${title}:</b> ${fmt(rs.length)} symbols, ${fmt(rs.reduce((s, r) => s + r[1], 0))} steps`,
            ['| symbol | steps |', '|---|--:|'], rs, ([name, s]) => `| ${code(name)} | ${fmt(s)} |`);
  }
  if (!moved.length && !added.length && !removed.length) out.push("No symbol's figure changed.");
}

console.log(out.join('\n').trimEnd());
