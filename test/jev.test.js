// node --test test/   (no network: the HTTP call is stubbed)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseSlack, candidates, buildComments } = require('../lib/slack-match');
const { judge, request } = require('../lib/jev');

const RB = `class Shop::Orders
  def save_order(order)
    order.save!
  end

  def client
    @client ||= Client.new
  end

  def paid?
    status.to_s.downcase.presence_in(%w[paid settled])
  end
end
`;
const FILES = { 'app/models/orders.rb': RB };
const SHA = 'd'.repeat(40);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pointer-jev-'));
const remarksOf = (text) => candidates(parseSlack(text), FILES);
// Answers every question with the probability `probs[method]`, recording each request body.
const stub = (probs, calls = []) => async (body) => {
  calls.push(body);
  return { answers: Object.fromEntries(Object.entries(body.questions).map(([q]) => [q, { type: 'noul', noul: probs[body.state.candidates[q].method] }])) };
};

test('sends only the remark and each candidate\'s code, one noul question per candidate', () => {
  const [r] = remarksOf('Pat Example  9:05 AM\nwhy does save_order exist?');
  const body = request(r);
  assert.strictEqual(body.model, 'jev-latest');
  assert.deepStrictEqual(Object.keys(body.state), ['remark', 'candidates']);
  assert.strictEqual(body.state.remark, 'why does save_order exist?');
  assert.deepStrictEqual(body.state.candidates.c0, { method: 'save_order', file: 'app/models/orders.rb', code: '  def save_order(order)\n    order.save!\n  end' });
  assert.strictEqual(body.questions.c0.type, 'noul');
});

test('a guess at or above 0.7 stays linked with its confidence', async () => {
  const rs = remarksOf('Pat Example  9:05 AM\nwhy does save_order exist?');
  const v = await judge(rs, { post: stub({ save_order: 0.7 }), cacheDir: tmp() });
  const [c] = buildComments(rs, SHA, v).comments;
  assert.deepStrictEqual([c.file, c.start_line, c.end_line, c.confidence], ['app/models/orders.rb', 2, 4, 0.7]);
  assert.strictEqual(c.suggestion, undefined);
});

test('a rejected guess leaves the remark unlinked with the best guess as a suggestion', async () => {
  const rs = remarksOf('Pat Example  9:05 AM\nwhy does save_order exist?');
  const v = await judge(rs, { post: stub({ save_order: 0.42 }), cacheDir: tmp() });
  const [c] = buildComments(rs, SHA, v).comments;
  assert.strictEqual(c.file, null);
  assert.deepStrictEqual(c.suggestion, { file: 'app/models/orders.rb', start_line: 2, end_line: 4, confidence: 0.42 });
});

test('a remark the rules left unmatched still gets a suggestion from a plain-word mention', async () => {
  const rs = remarksOf('Pat Example  9:05 AM\nthe client should come from the base class');
  assert.strictEqual(rs[0].targets.length, 0);
  const v = await judge(rs, { post: stub({ client: 0.55 }), cacheDir: tmp() });
  const [c] = buildComments(rs, SHA, v).comments;
  assert.strictEqual(c.file, null);
  assert.deepStrictEqual(c.suggestion, { file: 'app/models/orders.rb', start_line: 6, end_line: 8, confidence: 0.55 });
});

test('the judge can promote a loose candidate the rules would not link', async () => {
  const rs = remarksOf('Pat Example  9:05 AM\nthe client should come from the base class');
  const v = await judge(rs, { post: stub({ client: 0.9 }), cacheDir: tmp() });
  const [c] = buildComments(rs, SHA, v).comments;
  assert.deepStrictEqual([c.start_line, c.confidence], [6, 0.9]);
});

test('a quoted line is judged together with the method around it', async () => {
  const rs = remarksOf('Pat Example  9:05 AM\nstatus.to_s.downcase.presence_in(%w[paid settled])\nwhy nil?');
  assert.deepStrictEqual([...rs[0].targets, ...rs[0].extra].map((t) => [t.label, t.start, t.end]), [['quoted line', 11, 11], ['paid?', 10, 12]]);
});

test('remarks with no candidates are not sent', async () => {
  const calls = [];
  const rs = remarksOf('Pat Example  9:05 AM\nlooks good overall');
  const v = await judge(rs, { post: stub({}, calls), cacheDir: tmp() });
  assert.strictEqual(calls.length, 0);
  const [c] = buildComments(rs, SHA, v).comments;
  assert.strictEqual(c.suggestion, undefined);
});

test('answers are cached by input: the same remark is asked once', async () => {
  const dir = tmp();
  const calls = [];
  const rs = remarksOf('Pat Example  9:05 AM\nwhy does save_order exist?');
  await judge(rs, { post: stub({ save_order: 0.8 }, calls), cacheDir: dir });
  const again = await judge(rs, { post: stub({ save_order: 0.1 }, calls), cacheDir: dir });
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(again, { 'slack-1': [0.8] });
});

test('when a quoted line holds up, its enclosing method is not marked as well', async () => {
  const rs = remarksOf('Pat Example  9:05 AM\nstatus.to_s.downcase.presence_in(%w[paid settled])\nwhy nil?');
  const v = await judge(rs, { post: async (body) => ({ answers: { c0: { noul: 0.9 }, c1: { noul: 0.8 } } }), cacheDir: tmp() });
  const cs = buildComments(rs, SHA, v).comments;
  assert.deepStrictEqual(cs.map((c) => [c.start_line, c.end_line, c.confidence]), [[11, 11, 0.9]]);
});
