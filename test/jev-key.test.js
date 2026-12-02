const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { jevKey } = require('../lib/review');

test('reads the key from an env file when the shell has none', () => {
  const saved = process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_API_KEY;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pointer-')), 'env');
  fs.writeFileSync(file, 'OTHER=1\nexport TYPESAFE_API_KEY="ts_fake_123"\n');
  assert.strictEqual(jevKey(file), 'ts_fake_123');
  assert.strictEqual(jevKey(file + '-missing'), undefined);
  if (saved !== undefined) process.env.TYPESAFE_API_KEY = saved;
});
