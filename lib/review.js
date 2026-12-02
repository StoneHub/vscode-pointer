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
    else if (!process.env.TYPESAFE_API_KEY) console.log('Jev: skipped (TYPESAFE_API_KEY not set); Slack links are the rules\' guesses.');
    else {
      try { verdicts = await jev.judge(remarks, { key: process.env.TYPESAFE_API_KEY }); } catch (err) {
        console.log(`Jev: failed (${err.message}); Slack links are the rules' guesses.`);
      }
    }
    slack = buildComments(remarks, reviewed, verdicts);
  }

  const out = { repo, pr: opts.pr, reviewed_commit: reviewed, local_path: localPath, comments: [...github, ...slack.comments] };
  const dir = path.join(os.homedir(), '.pointer', 'reviews');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${repo.replace('/', '-')}-${opts.pr}.json`);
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

module.exports = { review, parseArgs };
