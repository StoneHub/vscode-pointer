// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { parseHunks, lineMap, mapTexts } = require('../lib/linemap');

const lines = (n, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`);
const text = (arr) => arr.join('\n') + '\n';

test('parseHunks reads counts and defaults a missing count to 1', () => {
  const hunks = parseHunks('diff --git a/x b/x\n@@ -3 +3,2 @@ ctx\n-a\n+b\n+c\n@@ -10,2 +11,0 @@\n-d\n-e\n');
  assert.deepStrictEqual(hunks, [
    { oldStart: 3, oldCount: 1, newStart: 3, newCount: 2 },
    { oldStart: 10, oldCount: 2, newStart: 11, newCount: 0 },
  ]);
});

test('no hunks maps every line to itself', () => {
  const map = lineMap([]);
  assert.deepStrictEqual(map(5, 9), { start: 5, end: 9, changed: false });
});

test('lines after an insertion shift down, lines before stay put', async () => {
  const old = lines(10);
  const now = [...old.slice(0, 4), 'new a', 'new b', ...old.slice(4)];
  const map = await mapTexts(text(old), text(now));
  assert.deepStrictEqual(map(2, 4), { start: 2, end: 4, changed: false });
  assert.deepStrictEqual(map(5, 6), { start: 7, end: 8, changed: false });
  assert.deepStrictEqual(map(10), { start: 12, end: 12, changed: false });
});

test('lines after a deletion shift up; a fully deleted range is null', async () => {
  const old = lines(10);
  const now = [...old.slice(0, 3), ...old.slice(6)]; // drop lines 4-6
  const map = await mapTexts(text(old), text(now));
  assert.strictEqual(map(4, 6), null);
  assert.strictEqual(map(5), null);
  assert.deepStrictEqual(map(7, 8), { start: 4, end: 5, changed: false });
  assert.strictEqual(map.nearest(5), 3); // the surviving line just above the gap
});

test('a range that is partly deleted maps to the surviving part', async () => {
  const old = lines(10);
  const now = [...old.slice(0, 3), ...old.slice(6)];
  const map = await mapTexts(text(old), text(now));
  assert.deepStrictEqual(map(2, 7), { start: 2, end: 4, changed: true });
});

test('changed lines map to the lines that replaced them', async () => {
  const old = lines(10);
  const now = [...old.slice(0, 4), 'rewritten 5', 'rewritten 6', 'extra', ...old.slice(6)];
  const map = await mapTexts(text(old), text(now));
  assert.deepStrictEqual(map(5), { start: 5, end: 7, changed: true });
  assert.deepStrictEqual(map(4, 5), { start: 4, end: 7, changed: true });
  assert.deepStrictEqual(map(8), { start: 9, end: 9, changed: false });
});

test('deleting the first lines points nearest at line 1', async () => {
  const old = lines(5);
  const map = await mapTexts(text(old), text(old.slice(2)));
  assert.strictEqual(map(1, 2), null);
  assert.strictEqual(map.nearest(1), 1);
  assert.deepStrictEqual(map(3), { start: 1, end: 1, changed: false });
});

test('several hunks add up their offsets', async () => {
  const old = lines(20);
  const now = [...old.slice(0, 2), 'ins', ...old.slice(2, 9), ...old.slice(11)]; // +1 after 2, -2 at 10-11
  const map = await mapTexts(text(old), text(now));
  assert.deepStrictEqual(map(3), { start: 4, end: 4, changed: false });
  assert.deepStrictEqual(map(9), { start: 10, end: 10, changed: false });
  assert.strictEqual(map(10, 11), null);
  assert.deepStrictEqual(map(12), { start: 11, end: 11, changed: false });
});

test('identical texts give an identity map', async () => {
  const t = text(lines(4));
  const map = await mapTexts(t, t);
  assert.deepStrictEqual(map(1, 4), { start: 1, end: 4, changed: false });
});

test('map.back takes working-file lines back to reviewed lines; new lines have none', async () => {
  const old = lines(10);
  const now = [...old.slice(0, 2), 'ins a', 'ins b', ...old.slice(2, 5), ...old.slice(7)]; // two lines inserted after 2, old 6-7 removed
  const map = await mapTexts(text(old), text(now));
  assert.deepStrictEqual(map.back(1, 2), { start: 1, end: 2, changed: false });
  assert.strictEqual(map.back(3, 4), null);
  assert.deepStrictEqual(map.back(5, 7), { start: 3, end: 5, changed: false });
  assert.deepStrictEqual(map.back(8), { start: 8, end: 8, changed: false });
});
