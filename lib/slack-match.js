// Slack side of `point review`: split a pasted Slack conversation into messages, then guess
// which code each remark is about. Every match is a guess and is marked guessed: true.
// Pure functions only; the caller supplies the changed files' text.

// ---------- parsing the paste ----------

// "Ada Lovelace  11:05 AM" (Slack desktop copy), also "Ada Lovelace [11:05 AM]".
const HEADER = /^([A-Za-z][\w .'’-]{0,58}?)\s+\[?(\d{1,2}:\d{2}\s?[AP]M)\]?\s*$/i;
// A bare stamp on its own line starts another message by the same author.
const STAMP = /^\[?(\d{1,2}:\d{2}(?:\s?[AP]M)?)\]?\s*$/i;

function parseSlack(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const header = (l) => {
    const m = l.match(HEADER);
    return m && m[1].trim().split(/\s+/).length <= 5 ? { author: m[1].trim(), time: m[2] } : null;
  };
  if (!lines.some((l) => header(l) || STAMP.test(l.trim()))) {
    return text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((body) => ({ author: 'slack', time: null, body }));
  }
  const messages = [];
  let cur = { author: 'slack', time: null, lines: [] };
  const flush = () => {
    const body = cur.lines.join('\n').trim();
    if (body) messages.push({ author: cur.author, time: cur.time, body });
  };
  for (const l of lines) {
    const h = header(l);
    const s = !h && l.trim().match(STAMP);
    if (h) { flush(); cur = { author: h.author, time: h.time, lines: [] }; }
    else if (s) { flush(); cur = { author: cur.author, time: s[1], lines: [] }; }
    else cur.lines.push(l);
  }
  flush();
  return messages;
}

// ---------- the code side: method ranges ----------

const RUBY = /\.(rb|rake|gemspec|ru)$|(^|\/)(Gemfile|Rakefile)$/;
const DEF = /^(\s*)(?:async\s+)?(?:def|function|func|fn)\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/;
const indentOf = (l) => l.match(/^\s*/)[0].length;

// name -> [{ file, start, end }] for every method defined in the given files (1-based lines).
function methodRanges(files) {
  const out = new Map();
  for (const [file, text] of Object.entries(files)) {
    const lines = text.split('\n');
    lines.forEach((l, i) => {
      const m = l.match(DEF);
      if (!m) return;
      const ind = m[1].length;
      let end = i;
      const oneLine = /\)\s*=|^\s*def\s+[\w?!]+\s*=|;\s*end\s*$/.test(l);
      if (!oneLine && RUBY.test(file)) {
        // Ruby: the matching `end` is the next one at the def's own indentation.
        const j = lines.findIndex((x, k) => k > i && indentOf(x) === ind && /^\s*end\b/.test(x));
        end = j === -1 ? i : j;
      } else if (!oneLine) {
        // Other languages: run until the indentation comes back, keeping a closing `}` line.
        let k = i + 1;
        while (k < lines.length && (!lines[k].trim() || indentOf(lines[k]) > ind)) k++;
        end = k - 1;
        while (end > i && !lines[end].trim()) end--;
        if (k < lines.length && /^\s*[})\]]+[;,]?\s*$/.test(lines[k])) end = k;
      }
      const name = m[2].replace(/=$/, '');
      if (!out.has(name)) out.set(name, []);
      out.get(name).push({ file, start: i + 1, end: end + 1 });
    });
  }
  return out;
}

// ---------- finding what a remark points at ----------

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NOISE = 8;
const strip = (l) => l.replace(/`/g, '').trim();
// ":foo," / "[:foo," / ":foo]" lines, the shape of an instance_methods dump.
const DUMP_LINE = /^\[?\s*:[A-Za-z_]\w*[?!]?\s*,?\s*\]?$/;
// A line that is nothing but one name, e.g. a reviewer picking names out of a list.
const bareName = (l) => strip(l).replace(/^[•*\-\s]+/, '').replace(/[,:]$/, '').trim();

// Splits one Slack message into remarks. A reviewer often quotes "def foo" on its own line and
// then comments on it, several times in one message; each of those becomes its own remark.
// A line ending in ":" right before such a def line belongs to the def's remark.
function splitRemarks(body, names) {
  const lines = body.split('\n');
  const opens = (l) => {
    const m = strip(l).match(/^def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/);
    return m && indentOf(l.replace(/`/g, '')) === 0 && names.has(m[1]);
  };
  const parts = [[]];
  lines.forEach((l, i) => {
    if (i > 0 && opens(l)) {
      const prev = parts[parts.length - 1];
      const carry = prev.length && /:\s*$/.test(prev[prev.length - 1]) ? [prev.pop()] : [];
      parts.push(carry);
    }
    parts[parts.length - 1].push(l);
  });
  return parts.map((p) => p.join('\n').trim()).filter(Boolean);
}

// What one remark names. kind: 'def' (a quoted def line), 'pick' (`foo` in backticks or
// Class#foo), 'line' (a line that is only the name), 'word' (:foo, or a word that looks like
// code), 'dump' (an item of a ":foo," list dump), 'plain' (an English-looking word that
// happens to be a method name; never a match on its own, only a candidate for a judge).
function mentions(remark, names) {
  const found = [];
  const add = (name, kind) => { if (names.has(name)) found.push({ name, kind }); };
  for (const m of remark.matchAll(/\bdef\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/g)) add(m[1], 'def');
  for (const raw of remark.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (DUMP_LINE.test(l)) { add(l.match(/:([A-Za-z_]\w*[?!]?)/)[1], 'dump'); continue; }
    const only = bareName(l);
    if (names.has(only)) { add(only, 'line'); continue; }
    for (const m of l.matchAll(/`([A-Za-z_]\w*[?!]?)`/g)) add(m[1], 'pick');
    for (const m of l.matchAll(/\w#([A-Za-z_]\w*[?!]?)/g)) add(m[1], 'pick');
    for (const m of l.matchAll(/(?:^|[\s([,])(:[A-Za-z_]\w*[?!]?)/g)) add(m[1].slice(1), 'word');
    // A plain word counts only when it looks like code: snake_case, a ?/! suffix, or a call.
    // Otherwise English words that happen to be method names (call, client) would match.
    for (const name of names) {
      const codey = /_|[?!]$/.test(name);
      const re = new RegExp(`(?<![\\w:#.\`])${esc(name)}${/[?!]$/.test(name) ? '' : '(?![\\w?!])'}(\\()?`, 'g');
      for (const m of l.matchAll(re)) add(name, codey || m[1] ? 'word' : 'plain');
    }
  }
  return found;
}

// Picks the method names a remark is about, before cross-remark de-duplication.
function pick(remark, names) {
  const all = mentions(remark, names);
  const ms = all.filter((m) => m.kind !== 'plain');
  const defs = ms.filter((m) => m.kind === 'def');
  const loose = [...new Set(all.filter((m) => m.kind !== 'dump').map((m) => m.name))];
  if (defs.length) return { names: [...new Set(defs.map((m) => m.name))], via: 'def', listOnly: new Set(), loose };
  const noisy = new Set(ms.map((m) => m.name)).size >= NOISE;
  // 8+ names (an instance_methods dump) is noise: keep only names the reviewer picked out.
  const kept = noisy ? ms.filter((m) => m.kind === 'line' || m.kind === 'pick') : ms;
  const keptNames = [...new Set(kept.map((m) => m.name))];
  const listOnly = new Set(keptNames.filter((n) => kept.every((m) => m.name !== n || m.kind === 'line')));
  return { names: keptNames, via: noisy ? 'picked from a long list' : 'name', listOnly, loose };
}

// A code line quoted verbatim (trimmed, 15+ chars) from a changed file.
function quotedLines(remark, files) {
  const hits = [];
  const quoted = new Set(remark.split('\n').map(strip).filter((l) => l.length >= 15));
  for (const [file, text] of Object.entries(files)) {
    text.split('\n').forEach((l, i) => { if (quoted.has(l.trim())) hits.push({ file, start: i + 1, end: i + 1 }); });
  }
  return hits;
}

const MAX_CANDIDATES = 8;

// Splits the paste into remarks and lists, for each, the code it might be about.
// targets: what the rules above link. extra: looser candidates (plain-word mentions, names the
// rules set aside, the method around a quoted line) that only a judge may promote.
function candidates(messages, files) {
  const ranges = methodRanges(files);
  const names = new Set(ranges.keys());
  const remarks = [];
  for (const msg of messages) for (const body of splitRemarks(msg.body, names)) remarks.push({ author: msg.author, time: msg.time, body });
  const picks = remarks.map((r) => pick(r.body, names));
  // A method that some remark quotes with "def" gets its mark from that remark; a bare list
  // entry naming the same method elsewhere does not add a second mark.
  const quotedDefs = new Set(picks.filter((p) => p.via === 'def').flatMap((p) => p.names));
  const lines = Object.fromEntries(Object.entries(files).map(([f, t]) => [f, t.split('\n')]));
  const code = (t) => lines[t.file].slice(t.start - 1, t.end).join('\n');
  const enclosing = (t) => [...ranges].flatMap(([n, rs]) => rs.filter((r) => r.file === t.file && r.start <= t.start && r.end >= t.end && r.end > r.start).map((r) => ({ ...r, label: n })))[0];

  return remarks.map((r, i) => {
    const p = picks[i];
    const methods = p.names.filter((n) => !(p.listOnly.has(n) && quotedDefs.has(n)));
    let targets = methods.flatMap((n) => ranges.get(n).map((rg) => ({ ...rg, label: n, via: p.via })));
    if (!targets.length) targets = quotedLines(r.body, files).map((t) => ({ ...t, label: 'quoted line', via: 'quoted line' }));
    const key = (t) => `${t.file}:${t.start}-${t.end}`;
    const seen = new Set(targets.map(key));
    const extra = [];
    const push = (t) => { if (!seen.has(key(t))) { seen.add(key(t)); extra.push(t); } };
    for (const t of targets) if (t.via === 'quoted line') { const e = enclosing(t); if (e) push({ ...e, via: 'around quoted line' }); }
    if (p.via !== 'def') for (const n of p.loose) for (const rg of ranges.get(n)) push({ ...rg, label: n, via: 'loose mention' });
    const all = [...targets, ...extra].slice(0, Math.max(targets.length, MAX_CANDIDATES)).map((t) => ({ ...t, code: code(t) }));
    return { id: `slack-${i + 1}`, ...r, targets: all.slice(0, targets.length), extra: all.slice(targets.length) };
  });
}

// Turns remarks into contract comments. Without verdicts the rules' targets are linked as is.
// With verdicts ({ remarkId: [probability per candidate, targets then extra] }) a candidate is
// linked only at >= threshold; a remark with none left keeps its best guess as a suggestion.
function buildComments(remarks, commit, verdicts = null, threshold = 0.7) {
  const comments = [];
  const table = [];
  for (const r of remarks) {
    const base = { source: 'slack', author: r.author, body: r.body, thread_id: null, url: null, guessed: true, created_at: null, commit };
    const first = r.body.split('\n')[0];
    const where = (t) => `${t.label} ${t.file}:${t.start}-${t.end}`;
    const probs = verdicts && verdicts[r.id];
    const cands = [...r.targets, ...r.extra].map((t, k) => ({ ...t, p: probs ? probs[k] : null }));
    let linked = probs ? cands.filter((t) => t.p >= threshold) : r.targets;
    // A quoted line that holds up is the sharper mark; drop its enclosing method then.
    if (linked.some((t) => t.via === 'quoted line')) linked = linked.filter((t) => t.via !== 'around quoted line');
    if (!linked.length) {
      const c = { id: r.id, ...base, file: null, start_line: null, end_line: null };
      const best = probs ? cands.filter((t) => t.p != null).sort((a, b) => b.p - a.p)[0] : null;
      if (best) c.suggestion = { file: best.file, start_line: best.start, end_line: best.end, confidence: best.p };
      comments.push(c);
      const tried = probs ? cands.map((t) => `${t.label} ${t.p.toFixed(2)}`).join(', ') : '';
      table.push({ id: r.id, time: r.time, first, match: `unmatched${best ? ` (maybe ${where(best)})` : ''}${tried ? ` [${tried}]` : ''}` });
      continue;
    }
    linked.forEach((t, k) => {
      const id = linked.length > 1 ? `${r.id}-${k + 1}` : r.id;
      const c = { id, ...base, file: t.file, start_line: t.start, end_line: t.end };
      if (t.p != null) c.confidence = t.p;
      comments.push(c);
      table.push({ id, time: r.time, first, match: `${where(t)} (${t.via}${t.p != null ? ` ${t.p.toFixed(2)}` : ''})` });
    });
    if (probs) {
      const rejected = cands.filter((t) => t.p < threshold);
      if (rejected.length) table[table.length - 1].match += ` [rejected: ${rejected.map((t) => `${t.label} ${t.p.toFixed(2)}`).join(', ')}]`;
    }
  }
  // The paste is one conversation: every remark hangs off the first one.
  for (const c of comments) c.thread_id = comments[0].id;
  return { comments, table };
}

// messages: from parseSlack. files: { path: text at reviewed commit }.
const matchSlack = (messages, files, commit) => buildComments(candidates(messages, files), commit);

module.exports = { parseSlack, methodRanges, splitRemarks, mentions, candidates, buildComments, matchSlack };
