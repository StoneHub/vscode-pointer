// `point review PR [--repo owner/name] [--path DIR] [--slack FILE|-] [--no-open]`
// Builds ~/.pointer/reviews/<owner>-<name>-<pr>.json and returns the board that opens it,
// or null with --no-open.
const fs = require('fs');
const os = require('os');
const path = require('path');
const gh = require('./review-fetch');
const { parseSlack, candidates, buildComments } = require('./slack-match');
const jev = require('./jev');

function parseArgs(argv) {
  const opts = { open: true, jev: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') opts.repo = argv[++i];
    else if (a === '--path') opts.path = argv[++i];
    else if (a === '--slack') opts.slack = argv[++i];
    else if (a === '--no-open') opts.open = false;
    else if (a === '--no-jev') opts.jev = false;
    else if (/^\d+$/.test(a) && !opts.pr) opts.pr = Number(a);
    else throw new Error(`point review: unexpected argument ${a}`);
  }
  if (!opts.pr) throw new Error('usage: point review PR [--repo owner/name] [--path DIR] [--slack FILE|-] [--no-jev] [--no-open]');
  return opts;
}

// A re-run must not lose what was done in the view: links made by hand stay on their
// comments, and without --slack the earlier Slack remarks are kept as they were.
function carryOver(prev, next, keepSlack) {
  if (!prev) return next;
  const hand = new Map(prev.comments.filter((c) => c.linked_by === 'hand').map((c) => [c.id, c]));
  const merged = next.map((c) => {
    const h = hand.get(c.id);
    return h ? { ...c, file: h.file, start_line: h.start_line, end_line: h.end_line, commit: h.commit || c.commit, linked_by: 'hand' } : c;
  });
  if (!keepSlack) return merged;
  return merged.concat(prev.comments.filter((c) => c.source === 'slack'));
}

// The Jev key can live in ~/.pointer/env (KEY=value lines, a symlink to an existing
// env file is fine), so it doesn't have to be exported in every shell.
function jevKey(envFile = path.join(os.homedir(), '.pointer', 'env')) {
  if (process.env.TYPESAFE_API_KEY) return process.env.TYPESAFE_API_KEY;
  let text = '';
  try { text = fs.readFileSync(envFile, 'utf8'); } catch { return undefined; }
  const m = text.match(/^\s*(?:export\s+)?TYPESAFE_API_KEY\s*=\s*["']?([^"'\s#]+)/m);
  return m ? m[1] : undefined;
}

async function review(argv) {
  const opts = parseArgs(argv);
  const repo = opts.repo || gh.currentRepo();
  const localPath = path.resolve(opts.path || gh.gitToplevel(process.cwd()));
  const github = gh.mapGithubComments(gh.fetchComments(repo, opts.pr));
  const reviewed = gh.pickReviewedCommit(github) || gh.fetchHeadSha(repo, opts.pr);

  let slack = { comments: [], table: [] };
  if (opts.slack) {
    const text = fs.readFileSync(opts.slack === '-' ? 0 : opts.slack, 'utf8');
    const changed = gh.fetchFiles(repo, opts.pr).filter((f) => f.status !== 'removed').map((f) => f.filename);
    const remarks = candidates(parseSlack(text), gh.readAt(localPath, reviewed, changed));
    let verdicts = null;
    if (!opts.jev) console.log('Jev: skipped (--no-jev); Slack links are the rules\' guesses.');
    else if (!jevKey()) console.log('Jev: skipped (TYPESAFE_API_KEY not set and not in ~/.pointer/env); Slack links are the rules\' guesses.');
    else {
      try { verdicts = await jev.judge(remarks, { key: jevKey() }); } catch (err) {
        console.log(`Jev: failed (${err.message}); Slack links are the rules' guesses.`);
      }
    }
    slack = buildComments(remarks, reviewed, verdicts);
  }

  const dir = path.join(os.homedir(), '.pointer', 'reviews');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${repo.replace('/', '-')}-${opts.pr}.json`);
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  const comments = carryOver(prev, [...github, ...slack.comments], !opts.slack);
  const out = { repo, pr: opts.pr, reviewed_commit: reviewed, local_path: localPath, comments };
  const tmp = path.join(dir, `.review-${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
  fs.renameSync(tmp, file);

  const matched = slack.comments.filter((c) => c.file).length;
  console.log(file);
  console.log(`github ${github.length}, slack matched ${matched}, slack unmatched ${slack.comments.length - matched}`);
  if (slack.table.length) {
    console.log('\nSlack guesses:');
    for (const t of slack.table) console.log(`  ${t.id.padEnd(10)} ${(t.time || '').padEnd(9)} ${t.first.slice(0, 48).padEnd(48)}  ${t.match}`);
  }

  if (!opts.open) return null;
  const first = out.comments.find((c) => c.file);
  return { review: file, file: path.join(localPath, first ? first.file : '') };
}

module.exports = { review, parseArgs, carryOver, jevKey };
