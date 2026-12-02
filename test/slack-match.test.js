// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { parseSlack, methodRanges, matchSlack } = require('../lib/slack-match');

const RB = `class Shop::Orders
  def save_order(order)
    order.save!
    receipt_for(order)
  end

  def total = items.sum(&:price)

  private

  def receipt_for(order)
    Mailer.receipt(order).deliver_later
  end

  def paid?
    status.to_s.downcase.presence_in(%w[paid settled])
  end

  def client
    @client ||= Client.new
  end
end
`;
const FILES = { 'app/models/orders.rb': RB };
const SHA = 'c'.repeat(40);

test('parses "Name  h:mm AM" headers and bare-time continuations', () => {
  const msgs = parseSlack('Pat Example  9:05 AM\nfirst thought\nmore of it\n9:07\nsecond thought\nSam Reviewer  9:10 AM\nreply');
  assert.deepStrictEqual(msgs, [
    { author: 'Pat Example', time: '9:05 AM', body: 'first thought\nmore of it' },
    { author: 'Pat Example', time: '9:07', body: 'second thought' },
    { author: 'Sam Reviewer', time: '9:10 AM', body: 'reply' },
  ]);
});

test('accepts bracketed stamps', () => {
  const msgs = parseSlack('Pat Example [9:05 AM]\nhello');
  assert.deepStrictEqual(msgs, [{ author: 'Pat Example', time: '9:05 AM', body: 'hello' }]);
});

test('without headers, blank-line blocks are messages by "slack"', () => {
  const msgs = parseSlack('one\nstill one\n\n\ntwo');
  assert.deepStrictEqual(msgs.map((m) => [m.author, m.body]), [['slack', 'one\nstill one'], ['slack', 'two']]);
});

test('Ruby method ranges run from def to the end at the same indentation', () => {
  const r = methodRanges(FILES);
  assert.deepStrictEqual(r.get('save_order'), [{ file: 'app/models/orders.rb', start: 2, end: 5 }]);
  assert.deepStrictEqual(r.get('total'), [{ file: 'app/models/orders.rb', start: 7, end: 7 }]);
  assert.deepStrictEqual(r.get('paid?'), [{ file: 'app/models/orders.rb', start: 15, end: 17 }]);
});

test('other languages fall back to indentation, keeping the closing brace', () => {
  const r = methodRanges({ 'web/cart.js': 'function addItem(x) {\n  items.push(x);\n  return x;\n}\nconst y = 1;\n' });
  assert.deepStrictEqual(r.get('addItem'), [{ file: 'web/cart.js', start: 1, end: 4 }]);
});

const match = (text) => matchSlack(parseSlack(text), FILES, SHA).comments;

test('a quoted def line marks that whole method', () => {
  const [c] = match('Pat Example  9:05 AM\n`def receipt_for`\nis this called anywhere else?');
  assert.deepStrictEqual([c.file, c.start_line, c.end_line, c.guessed, c.commit], ['app/models/orders.rb', 11, 13, true, SHA]);
});

test('two methods named in one remark get one comment each, ids suffixed', () => {
  const cs = match('Pat Example  9:05 AM\nwhy do save_order and receipt_for both exist?');
  assert.deepStrictEqual(cs.map((c) => [c.id, c.start_line]), [['slack-1-1', 2], ['slack-1-2', 11]]);
  assert.ok(cs.every((c) => c.thread_id === 'slack-1-1'));
});

test('several def remarks in one message split apart; a line ending in ":" joins the next', () => {
  const cs = match('Pat Example  9:05 AM\nTwo things:\ndef client\nbelongs on the base class\nAnd also:\ndef paid?\nwhy a helper?');
  assert.deepStrictEqual(cs.map((c) => [c.id, c.start_line, c.body.split('\n')[0]]), [
    ['slack-1', 19, 'Two things:'],
    ['slack-2', 15, 'And also:'],
  ]);
});

test('plain English words are not method mentions', () => {
  const [c] = match('Pat Example  9:05 AM\nthe client said the total looked wrong');
  assert.strictEqual(c.file, null);
});

test('a verbatim code line marks that line when no method is named', () => {
  const [c] = match('Pat Example  9:05 AM\nthis one:\nstatus.to_s.downcase.presence_in(%w[paid settled])\nwhy nil?');
  assert.deepStrictEqual([c.start_line, c.end_line], [16, 16]);
});

const DUMP = 'Orders.instance_methods\n=>\n[:save_order,\n :total,\n :receipt_for,\n :paid?,\n :client,\n :to_s,\n :status,\n :items,\n :inspect]';

test('a dump of 8+ names alone matches nothing', () => {
  const [c] = matchSlack(parseSlack(`Pat Example  9:05 AM\n${DUMP}\nlooks standard`), {
    'a.rb': ['save_order', 'total', 'receipt_for', 'paid?', 'client', 'to_s', 'status', 'items', 'inspect'].map((n) => `def ${n}\nend`).join('\n'),
  }, SHA).comments;
  assert.strictEqual(c.file, null);
});

test('in a long dump, only the names picked out on their own lines are marked', () => {
  const files = { 'a.rb': ['save_order', 'total', 'receipt_for', 'paid?', 'client', 'to_s', 'status', 'items', 'inspect'].map((n) => `def ${n}\nend`).join('\n') };
  const cs = matchSlack(parseSlack(`Pat Example  9:05 AM\n${DUMP}\nI get save_order, total and client. But these:\nreceipt_for\npaid?`), files, SHA).comments;
  assert.deepStrictEqual(cs.map((c) => c.start_line), [5, 7]);
});

test('remarks with no code in them stay as general remarks', () => {
  const cs = match('Pat Example  9:05 AM\nfirst impressions: this does too much\nSam Reviewer  9:06 AM\nagreed');
  assert.deepStrictEqual(cs.map((c) => [c.id, c.author, c.file, c.thread_id]), [
    ['slack-1', 'Pat Example', null, 'slack-1'],
    ['slack-2', 'Sam Reviewer', null, 'slack-1'],
  ]);
});
