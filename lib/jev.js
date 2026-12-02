// Optional second opinion on the Slack guesses from Jev (TypeSafe's System One API).
// One request per remark: the remark text plus each candidate's code, one yes/no (noul)
// question per candidate. Nothing else is sent. Responses are cached on disk by input hash.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const URL = 'https://api.typesafe.ai/v1/systemone';
const MODEL = 'jev-latest';

function request(remark) {
  const cands = [...remark.targets, ...remark.extra];
  const state = {
    remark: remark.body,
    candidates: Object.fromEntries(cands.map((t, k) => [`c${k}`, { method: t.label, file: t.file, code: t.code }])),
  };
  const questions = Object.fromEntries(cands.map((t, k) => [`c${k}`, {
    type: 'noul',
    instructions: `Is the code review remark in \`remark\` about the code in \`candidates.c${k}\` (\`${t.label}\` in ${t.file})?`,
    criteria: {
      true: 'The remark comments on, questions, or proposes changing this specific code.',
      false: 'The remark is about other code or the change in general, or only names this code in passing or in a list.',
    },
  }]));
  return { model: MODEL, state, questions };
}

async function httpPost(body, key) {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`TypeSafe ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// remarks: from candidates(). Returns { remarkId: [probability per candidate] }.
// opts.post(body) replaces the HTTP call (tests); opts.cacheDir overrides ~/.pointer/cache.
async function judge(remarks, { key, post, cacheDir = path.join(os.homedir(), '.pointer', 'cache') } = {}) {
  const send = post || ((body) => httpPost(body, key));
  const out = {};
  await Promise.all(remarks.map(async (r) => {
    if (!r.targets.length && !r.extra.length) return;
    const body = request(r);
    const hash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 24);
    const file = path.join(cacheDir, `jev-${hash}.json`);
    let res;
    try { res = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
      res = await send(body);
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(res));
    }
    out[r.id] = Object.keys(body.questions).map((q) => res.answers[q].noul);
  }));
  return out;
}

module.exports = { judge, request };
