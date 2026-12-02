// GitHub side of `point review`: fetch a PR's review comments with `gh` and map them
// onto the review JSON the extension reads. Read-only: GET calls and git reads only.
const { execFileSync } = require('child_process');

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...opts });

// `gh api --paginate --slurp` prints one outer array holding each page's array.
const ghPages = (endpoint) => JSON.parse(run('gh', ['api', endpoint, '--paginate', '--slurp'])).flat();

const fetchComments = (repo, pr) => ghPages(`repos/${repo}/pulls/${pr}/comments?per_page=100`);
const fetchFiles = (repo, pr) => ghPages(`repos/${repo}/pulls/${pr}/files?per_page=100`);
const fetchHeadSha = (repo, pr) => JSON.parse(run('gh', ['api', `repos/${repo}/pulls/${pr}`])).head.sha;
const currentRepo = () => JSON.parse(run('gh', ['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner;
const gitToplevel = (cwd) => run('git', ['rev-parse', '--show-toplevel'], { cwd }).trim();

// Lines on a review comment refer to the file at original_commit_id. `line` is null once
// the comment is outdated, so only the original_* fields are used.
function mapGithubComments(raw) {
  return raw.map((c) => {
    const end = c.original_line ?? null;
    const start = c.original_start_line ?? end;
    return {
      id: String(c.id),
      source: 'github',
      author: c.user ? c.user.login : null,
      body: c.body,
      file: c.path ?? null,
      start_line: start,
      end_line: end,
      thread_id: String(c.in_reply_to_id || c.id),
      url: c.html_url ?? null,
      guessed: false,
      created_at: c.created_at ?? null,
      commit: c.original_commit_id ?? null,
    };
  });
}

// The commit most comments were written against; on a tie, the one with the newest comment.
function pickReviewedCommit(comments) {
  const seen = new Map();
  for (const c of comments) {
    if (!c.commit) continue;
    const s = seen.get(c.commit) || { n: 0, last: '' };
    s.n += 1;
    if ((c.created_at || '') > s.last) s.last = c.created_at || '';
    seen.set(c.commit, s);
  }
  let best = null;
  for (const [sha, s] of seen) {
    if (!best || s.n > best.n || (s.n === best.n && s.last > best.last)) best = { sha, ...s };
  }
  return best ? best.sha : null;
}

// File contents at a commit in the local working copy; fetches the commit if it is missing.
// Neither call touches the working tree or the index.
function readAt(localPath, sha, files) {
  try {
    run('git', ['-C', localPath, 'cat-file', '-e', `${sha}^{commit}`]);
  } catch {
    run('git', ['-C', localPath, 'fetch', 'origin', sha]);
  }
  const out = {};
  for (const f of files) {
    try { out[f] = run('git', ['-C', localPath, 'show', `${sha}:${f}`]); } catch { /* not in this commit */ }
  }
  return out;
}

module.exports = { mapGithubComments, pickReviewedCommit, fetchComments, fetchFiles, fetchHeadSha, currentRepo, gitToplevel, readAt };
