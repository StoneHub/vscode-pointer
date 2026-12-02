// Review data: comments grouped into threads, and the Pointer ops that mark them.
// Pure functions, no vscode dependency. The review file format is in review-view.js.

// Comments -> threads. A thread is its root comment plus replies in time order.
// A reply whose root is missing becomes the root of its own thread.
function threadsOf(review) {
  const comments = review.comments || [];
  const byId = new Map(comments.map((c) => [String(c.id), c]));
  const threads = new Map();
  const when = (c) => (c.created_at ? Date.parse(c.created_at) || 0 : 0);
  for (const c of comments) {
    const rootId = c.thread_id && byId.has(String(c.thread_id)) ? String(c.thread_id) : String(c.id);
    if (!threads.has(rootId)) threads.set(rootId, { id: rootId, root: byId.get(rootId), replies: [] });
    if (String(c.id) !== rootId) threads.get(rootId).replies.push(c);
  }
  return [...threads.values()].map((t) => {
    t.replies.sort((a, b) => when(a) - when(b));
    const r = t.root;
    const start = r.file && r.start_line ? r.start_line : null;
    return {
      ...t,
      file: r.file || null,
      start,
      end: start ? Math.max(start, r.end_line || start) : null,
      ref: r.commit || review.reviewed_commit,
      hand: r.linked_by === 'hand',
      guessed: !!r.guessed && r.linked_by !== 'hand',
      confidence: typeof r.confidence === 'number' ? r.confidence : null,
      // Best rejected guess for an unlinked comment, offered with an Accept button.
      suggestion: !r.file && r.suggestion && r.suggestion.file && r.suggestion.start_line ? r.suggestion : null,
    };
  });
}

// Threads with a file, by file in order of first appearance and then by line;
// threads without one ("general remarks") last.
function grouped(threads) {
  const files = new Map();
  const general = [];
  for (const t of threads) {
    if (!t.file) { general.push(t); continue; }
    if (!files.has(t.file)) files.set(t.file, []);
    files.get(t.file).push(t);
  }
  for (const list of files.values()) list.sort((a, b) => (a.start || 0) - (b.start || 0));
  return { files: [...files.entries()].map(([file, list]) => ({ file, threads: list })), general };
}

// "Author: first forty characters…" with code fences and runs of whitespace flattened.
function snippet(t, max = 40) {
  const body = String(t.root.body || '').replace(/```[\w+-]*\r?\n/g, ' ').replace(/```/g, ' ').replace(/`/g, '').replace(/\s+/g, ' ').trim();
  const cut = body.length > max ? `${body.slice(0, max).trimEnd()}…` : body;
  const more = t.replies.length ? ` (+${t.replies.length})` : '';
  const guess = t.guessed ? ` [guessed${t.confidence !== null && t.confidence !== undefined ? ` ${pct(t.confidence)}` : ''}]` : '';
  return `${t.root.author || 'someone'}: ${cut}${more}${guess}`;
}

const pct = (n) => `${Math.round(n * 100)}%`;

// Hand links: the person reading the review ties an unlinked thread to lines.
// Every comment in the thread gets the place, marked linked_by "hand" so it
// survives a reopen and can be told apart from a match the fetcher made.
// loc: { file, start_line, end_line, commit } (commit only when not the reviewed one).
function linkThread(review, threadId, loc) {
  const t = threadsOf(review).find((x) => x.id === threadId);
  if (!t) throw new Error(`no thread ${threadId}`);
  if (t.file && !t.hand) throw new Error('that comment is already linked');
  for (const c of [t.root, ...t.replies]) {
    c.file = loc.file;
    c.start_line = loc.start_line;
    c.end_line = loc.end_line;
    c.linked_by = 'hand';
    if (loc.commit && loc.commit !== review.reviewed_commit) c.commit = loc.commit;
    else delete c.commit;
  }
}

// Undo a hand link: the thread goes back to the general remarks.
function unlinkThread(review, threadId) {
  const t = threadsOf(review).find((x) => x.id === threadId);
  if (!t || !t.hand) throw new Error('only a hand link can be removed');
  for (const c of [t.root, ...t.replies]) {
    c.file = null;
    c.start_line = null;
    c.end_line = null;
    delete c.linked_by;
    delete c.commit;
  }
}

const COLOR = { normal: 'blue', guessed: 'purple', hand: 'green', selected: 'amber', removed: 'red' };
const colorOf = (t, sel) => (sel ? COLOR.selected : t.guessed ? COLOR.guessed : t.hand ? COLOR.hand : COLOR.normal);

// One note per anchor line, so threads that start on the same line share a label.
function withNotes(ops, notes) {
  const byLine = new Map();
  for (const n of notes) {
    if (!byLine.has(n.line)) byLine.set(n.line, []);
    byLine.get(n.line).push(n);
  }
  for (const [line, list] of byLine) {
    const pick = list.find((n) => n.color === COLOR.selected) || list[0];
    ops.push({ op: 'note', line, text: list.map((n) => n.text).join('  |  '), color: pick.color });
  }
  return ops;
}

const visible = (threads, opts) => (opts.marks === 'selected' ? threads.filter((t) => t.id === opts.selected) : threads);

// Marks for the file as the reviewer saw it. opts: { selected, marks: 'all' | 'selected' }.
function opsForOld(threads, opts = {}) {
  const ops = [];
  const notes = [];
  for (const t of visible(threads, opts)) {
    if (!t.start) continue;
    const sel = t.id === opts.selected;
    const color = colorOf(t, sel);
    const lines = `${t.start}-${t.end}`;
    if (sel) ops.push({ op: 'highlight', lines, color });
    ops.push({ op: 'box', lines, color });
    notes.push({ line: t.start, text: snippet(t), color });
  }
  return withNotes(ops, notes);
}

// The same marks on the working file, moved through a line map (see linemap.js).
// A thread whose lines are gone gets a red note at the nearest surviving line.
function opsForNew(threads, map, opts = {}) {
  const ops = [];
  const notes = [];
  for (const t of visible(threads, opts)) {
    if (!t.start) continue;
    const sel = t.id === opts.selected;
    const m = map(t.start, t.end);
    if (!m) {
      notes.push({ line: map.nearest(t.start), text: `removed in working copy: ${snippet(t)}`, color: sel ? COLOR.selected : COLOR.removed });
      continue;
    }
    const color = colorOf(t, sel);
    const lines = `${m.start}-${m.end}`;
    if (sel) ops.push({ op: 'highlight', lines, color });
    ops.push({ op: 'box', lines, color });
    notes.push({ line: m.start, text: `${snippet(t)}${m.changed ? ' (changed)' : ''}`, color });
  }
  return withNotes(ops, notes);
}

// Where a thread sits in the working file, for the comment list and for scrolling.
function placeOf(t, map) {
  if (!t.start || !map) return null;
  const m = map(t.start, t.end);
  if (!m) return { line: map.nearest(t.start), removed: true, label: 'removed in working copy' };
  const lines = m.start === m.end ? `${m.start}` : `${m.start}-${m.end}`;
  return { start: m.start, end: m.end, line: m.start, label: `now L${lines}${m.changed ? ', changed' : ''}` };
}

module.exports = { threadsOf, grouped, snippet, pct, linkThread, unlinkThread, opsForOld, opsForNew, placeOf };
