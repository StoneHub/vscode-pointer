const test = require('node:test');
const assert = require('node:assert');
const { carryOver } = require('../lib/review');

const gh = (id) => ({ id, source: 'github', file: 'a.rb', start_line: 3, end_line: 3 });
const slack = (id, extra = {}) => ({ id, source: 'slack', file: null, start_line: null, end_line: null, guessed: true, ...extra });

test('first run keeps the new comments as they are', () => {
  assert.deepStrictEqual(carryOver(null, [gh('1')], false), [gh('1')]);
});

test('a hand link survives a re-run with the same paste', () => {
  const prev = { comments: [slack('slack-2', { file: 'a.rb', start_line: 7, end_line: 9, linked_by: 'hand' })] };
  const [c] = carryOver(prev, [slack('slack-2')], false);
  assert.deepStrictEqual([c.file, c.start_line, c.end_line, c.linked_by], ['a.rb', 7, 9, 'hand']);
});

test('without --slack the earlier Slack remarks are kept', () => {
  const prev = { comments: [gh('1'), slack('slack-1')] };
  assert.deepStrictEqual(carryOver(prev, [gh('1')], true).map((c) => c.id), ['1', 'slack-1']);
});
