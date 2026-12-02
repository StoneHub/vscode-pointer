// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { threadsOf, grouped, snippet, linkThread, unlinkThread, opsForOld, opsForNew, placeOf } = require('../lib/review-data');
const { markdown, renderHtml } = require('../lib/review-html');
const { lineMap } = require('../lib/linemap');
const { createReviewView } = require('../lib/review-view');

// Made-up review in the shape `point review` writes.
const review = {
  repo: 'acme/shop', pr: 7, reviewed_commit: 'a'.repeat(40), local_path: '/tmp/shop',
  comments: [
    { id: '1', source: 'github', author: 'ana', body: 'Why save twice?', file: 'src/order.js', start_line: 10, end_line: 12, thread_id: '1', url: 'https://example.com/c/1', guessed: false, created_at: '2026-01-01T10:00:00Z' },
    { id: '3', source: 'github', author: 'bo', body: 'Good point', file: 'src/order.js', start_line: 10, end_line: 12, thread_id: '1', url: null, guessed: false, created_at: '2026-01-01T12:00:00Z' },
    { id: '2', source: 'github', author: 'bo', body: 'first reply', file: 'src/order.js', start_line: 10, end_line: 12, thread_id: '1', url: null, guessed: false, created_at: '2026-01-01T11:00:00Z' },
    { id: 's1', source: 'slack', author: 'cy', body: '```helper()``` is only used once', file: 'src/order.js', start_line: 4, end_line: 4, thread_id: 's1', url: null, guessed: true, created_at: null },
    { id: 'g1', source: 'slack', author: 'cy', body: 'too much in one file', file: null, start_line: null, end_line: null, thread_id: 'g1', url: null, guessed: true, created_at: null },
    { id: 'o1', source: 'github', author: 'ana', body: 'orphan reply', file: 'src/cart.js', start_line: 3, end_line: null, thread_id: 'missing', url: null, guessed: false, created_at: null, commit: 'b'.repeat(40) },
  ],
};

test('threads group replies under their root in time order', () => {
  const threads = threadsOf(review);
  const t1 = threads.find((t) => t.id === '1');
  assert.deepStrictEqual(t1.replies.map((c) => c.id), ['2', '3']);
  assert.strictEqual(t1.ref, review.reviewed_commit);
  assert.deepStrictEqual([t1.start, t1.end], [10, 12]);
});

test('a reply whose root is missing stands alone and keeps its own commit', () => {
  const o = threadsOf(review).find((t) => t.id === 'o1');
  assert.strictEqual(o.ref, 'b'.repeat(40));
  assert.deepStrictEqual([o.start, o.end], [3, 3]);
});

test('grouped puts threads by file, sorted by line, and general remarks last', () => {
  const g = grouped(threadsOf(review));
  assert.deepStrictEqual(g.files.map((f) => f.file), ['src/order.js', 'src/cart.js']);
  assert.deepStrictEqual(g.files[0].threads.map((t) => t.id), ['s1', '1']);
  assert.deepStrictEqual(g.general.map((t) => t.id), ['g1']);
});

test('snippet is author, first 40 characters, reply count and guessed flag', () => {
  const threads = threadsOf(review);
  assert.strictEqual(snippet(threads.find((t) => t.id === '1')), 'ana: Why save twice? (+2)');
  assert.strictEqual(snippet(threads.find((t) => t.id === 's1')), 'cy: helper() is only used once [guessed]');
  const long = { root: { author: 'x', body: 'a'.repeat(60) }, replies: [], guessed: false };
  assert.strictEqual(snippet(long), `x: ${'a'.repeat(40)}…`);
  const fenced = { root: { author: 'x', body: 'do:\r\n```rb\r\n@a = b\r\n```' }, replies: [], guessed: false };
  assert.strictEqual(snippet(fenced), 'x: do: @a = b');
});

test('old-side ops: box and note per thread, guessed in purple, selected adds an amber highlight', () => {
  const here = threadsOf(review).filter((t) => t.file === 'src/order.js');
  const ops = opsForOld(here, { selected: '1', marks: 'all' });
  assert.deepStrictEqual(ops.filter((o) => o.op === 'box').map((o) => [o.lines, o.color]), [['10-12', 'amber'], ['4-4', 'purple']]);
  assert.deepStrictEqual(ops.filter((o) => o.op === 'highlight').map((o) => o.lines), ['10-12']);
  assert.deepStrictEqual(ops.filter((o) => o.op === 'note').map((o) => o.line), [10, 4]);
});

test('marks "selected" draws only the clicked thread', () => {
  const here = threadsOf(review).filter((t) => t.file === 'src/order.js');
  const ops = opsForOld(here, { selected: 's1', marks: 'selected' });
  assert.deepStrictEqual([...new Set(ops.map((o) => o.lines || o.line))], ['4-4', 4]);
  assert.deepStrictEqual(opsForOld(here, { marks: 'selected' }), []);
});

test('threads starting on the same line share one note', () => {
  const t = (id, line) => ({ id, root: { author: id, body: 'x' }, replies: [], file: 'f', start: line, end: line, guessed: false });
  const ops = opsForOld([t('a', 5), t('b', 5)], {});
  const notes = ops.filter((o) => o.op === 'note');
  assert.strictEqual(notes.length, 1);
  assert.strictEqual(notes[0].text, 'a: x  |  b: x');
});

test('new-side ops follow the line map; removed lines become a red note', () => {
  // Old lines 4-6 removed, everything after shifts up by 3.
  const map = lineMap([{ oldStart: 4, oldCount: 3, newStart: 3, newCount: 0 }]);
  const here = threadsOf(review).filter((t) => t.file === 'src/order.js');
  const ops = opsForNew(here, map, {});
  assert.deepStrictEqual(ops.filter((o) => o.op === 'box').map((o) => o.lines), ['7-9']);
  const removed = ops.find((o) => o.op === 'note' && o.text.startsWith('removed in working copy'));
  assert.deepStrictEqual([removed.line, removed.color], [3, 'red']);
  assert.deepStrictEqual(placeOf(here.find((t) => t.id === '1'), map), { start: 7, end: 9, line: 7, label: 'now L7-9' });
  assert.deepStrictEqual(placeOf(here.find((t) => t.id === 's1'), map), { line: 3, removed: true, label: 'removed in working copy' });
});

test('markdown escapes HTML and renders fences, inline code and line breaks', () => {
  assert.strictEqual(markdown('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.strictEqual(markdown('use `a<b` here\r\nnext'), 'use <code>a&lt;b</code> here<br>next');
  assert.strictEqual(markdown('try:\r\n```rb\r\n@x = <y>\r\n```\r\ndone'), 'try:<pre><code>@x = &lt;y&gt;</code></pre>done');
  assert.strictEqual(markdown('```one_liner```'), '<pre><code>one_liner</code></pre>');
});

test('page has a strict CSP, escapes every field and lists general remarks last', () => {
  const evil = { ...review, comments: [...review.comments, { id: 'x"><img>', source: 'github', author: '<b>eve</b>', body: 'hi', file: 'src/<x>.js', start_line: 1, end_line: 1, thread_id: 'x"><img>', url: 'javascript:alert(1)', guessed: false }] };
  const html = renderHtml(evil, threadsOf(evil), { nonce: 'n0nce', cspSource: 'vscode-resource:' });
  assert.match(html, /default-src 'none'; img-src vscode-resource:; style-src 'nonce-n0nce'; script-src 'nonce-n0nce';/);
  assert.ok(!html.includes('<b>eve</b>'));
  assert.ok(!html.includes('<img>'));
  assert.ok(!html.includes('src/<x>.js'));
  assert.ok(!html.includes('javascript:alert'), 'non-http links are dropped');
  assert.ok(html.includes('data-url="https://example.com/c/1"'));
  assert.ok(html.indexOf('General remarks') > html.indexOf('src/cart.js'));
  assert.ok(html.includes('guessed match'));
  assert.ok(html.includes('@bbbbbbbbb'), 'a comment on another commit shows that commit');
});

test('review view module loads without vscode and exposes open', () => {
  const view = createReviewView({ vscode: {}, setOps() {}, repaintAll() {}, gitUri() {}, keyOf() {} });
  assert.strictEqual(typeof view.open, 'function');
  assert.strictEqual(typeof view.onDocumentChange, 'function');
});

const copy = () => JSON.parse(JSON.stringify(review));

test('a hand link places every comment of a general thread and survives as linked_by hand', () => {
  const r = copy();
  r.comments.push({ id: 'g2', source: 'slack', author: 'dee', body: 'agreed', file: null, start_line: null, end_line: null, thread_id: 'g1', url: null, guessed: false, created_at: null });
  linkThread(r, 'g1', { file: 'src/order.js', start_line: 20, end_line: 22, commit: r.reviewed_commit });
  for (const c of r.comments.filter((x) => x.thread_id === 'g1')) {
    assert.deepStrictEqual([c.file, c.start_line, c.end_line, c.linked_by, c.commit], ['src/order.js', 20, 22, 'hand', undefined]);
  }
  const t = threadsOf(r).find((x) => x.id === 'g1');
  assert.deepStrictEqual([t.hand, t.guessed, t.file], [true, false, 'src/order.js']);
  assert.strictEqual(opsForOld([t], {}).find((o) => o.op === 'box').color, 'green');
  assert.ok(renderHtml(r, threadsOf(r), { nonce: 'n' }).includes('data-act="unlink" data-id="g1"'));
});

test('a hand link on another commit keeps that commit; unlink puts the thread back', () => {
  const r = copy();
  linkThread(r, 'g1', { file: 'src/order.js', start_line: 5, end_line: 5, commit: 'c'.repeat(40) });
  assert.strictEqual(threadsOf(r).find((x) => x.id === 'g1').ref, 'c'.repeat(40));
  unlinkThread(r, 'g1');
  const c = r.comments.find((x) => x.id === 'g1');
  assert.deepStrictEqual([c.file, c.start_line, c.linked_by, c.commit], [null, null, undefined, undefined]);
  assert.strictEqual(c.guessed, true, 'the fetcher\'s own fields are left alone');
});

test('only unlinked threads can be hand linked, and only hand links removed', () => {
  const r = copy();
  assert.throws(() => linkThread(r, '1', { file: 'x', start_line: 1, end_line: 1 }), /already linked/);
  assert.throws(() => unlinkThread(r, '1'), /only a hand link/);
});

test('confidence shows on guessed matches; a suggestion shows with an Accept button', () => {
  const r = copy();
  r.comments.find((c) => c.id === 's1').confidence = 0.72;
  r.comments.find((c) => c.id === 'g1').suggestion = { file: 'src/order.js', start_line: 30, end_line: 34, confidence: 0.42 };
  const threads = threadsOf(r);
  assert.strictEqual(snippet(threads.find((t) => t.id === 's1')), 'cy: helper() is only used once [guessed 72%]');
  const html = renderHtml(r, threads, { nonce: 'n' });
  assert.ok(html.includes('guessed match 72%'));
  assert.ok(html.includes('maybe: src/order.js:30-34 (42%)'));
  assert.ok(html.includes('data-act="accept" data-id="g1"'));
  assert.ok(html.includes('data-act="link" data-id="g1"'));
  assert.ok(!html.includes('data-act="link" data-id="1"'), 'linked threads get no link button');
});
