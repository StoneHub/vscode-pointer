// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { mapGithubComments, pickReviewedCommit } = require('../lib/review-fetch');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const raw = (over) => ({
  id: 101, in_reply_to_id: undefined, user: { login: 'sam-reviewer' }, body: 'why two saves?',
  path: 'app/models/order.rb', line: 12, original_line: 12, start_line: null, original_start_line: null,
  original_commit_id: A, commit_id: A, created_at: '2030-01-01T10:00:00Z',
  html_url: 'https://github.example/acme/shop/pull/7#discussion_r101', ...over,
});

test('maps a single-line comment onto the contract', () => {
  const [c] = mapGithubComments([raw()]);
  assert.deepStrictEqual(c, {
    id: '101', source: 'github', author: 'sam-reviewer', body: 'why two saves?', file: 'app/models/order.rb',
    start_line: 12, end_line: 12, thread_id: '101', url: 'https://github.example/acme/shop/pull/7#discussion_r101',
    guessed: false, created_at: '2030-01-01T10:00:00Z', commit: A,
  });
});

test('a reply carries its root comment as thread_id', () => {
  const [, reply] = mapGithubComments([raw(), raw({ id: 102, in_reply_to_id: 101, body: 'fair' })]);
  assert.strictEqual(reply.id, '102');
  assert.strictEqual(reply.thread_id, '101');
});

test('multi-line comments start at original_start_line', () => {
  const [c] = mapGithubComments([raw({ original_start_line: 8, original_line: 14, start_line: 8, line: 14 })]);
  assert.strictEqual(c.start_line, 8);
  assert.strictEqual(c.end_line, 14);
});

test('outdated comments keep their original lines and commit, not line/commit_id', () => {
  const [c] = mapGithubComments([raw({ line: null, start_line: null, original_line: 30, commit_id: B })]);
  assert.strictEqual(c.start_line, 30);
  assert.strictEqual(c.end_line, 30);
  assert.strictEqual(c.commit, A);
});

test('a file-level comment has a file but no lines', () => {
  const [c] = mapGithubComments([raw({ line: null, original_line: null })]);
  assert.strictEqual(c.file, 'app/models/order.rb');
  assert.strictEqual(c.start_line, null);
  assert.strictEqual(c.end_line, null);
});

test('reviewed commit is the one most comments share', () => {
  const cs = mapGithubComments([raw({ id: 1 }), raw({ id: 2 }), raw({ id: 3, original_commit_id: B, created_at: '2031-01-01T00:00:00Z' })]);
  assert.strictEqual(pickReviewedCommit(cs), A);
});

test('a tie goes to the commit with the newest comment', () => {
  const cs = mapGithubComments([raw({ id: 1 }), raw({ id: 2, original_commit_id: B, created_at: '2030-02-01T00:00:00Z' })]);
  assert.strictEqual(pickReviewedCommit(cs), B);
  assert.strictEqual(pickReviewedCommit([]), null);
});
