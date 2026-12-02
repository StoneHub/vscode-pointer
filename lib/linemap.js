// Line map: where do lines of an old version of a file sit in a newer version?
// Built from the @@ hunk headers of a zero-context diff (git diff -U0), so it
// follows git's own idea of what changed. No vscode dependency.
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// "@@ -12,3 +12,0 @@" -> { oldStart, oldCount, newStart, newCount }. A missing count means 1.
function parseHunks(diffText) {
  const hunks = [];
  const re = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  let m;
  while ((m = re.exec(diffText))) {
    hunks.push({
      oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2],
      newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4],
    });
  }
  return hunks.sort((a, b) => a.oldStart - b.oldStart);
}

// Returns map(start, end) -> { start, end, changed } in the new file, or null when
// every line of the range was removed. changed is true when any line of the range
// sat in a hunk, so the new lines are a rewrite rather than the same text.
// map.nearest(line) gives the new line closest to where an old line used to be,
// for pinning a "removed" note.
// Lines are 1-based on both sides.
function lineMap(hunks) {
  // An old line is either inside a hunk (changed or removed) or between hunks
  // (unchanged, shifted by the size change of every hunk before it).
  const locate = (line) => {
    let shift = 0;
    for (const h of hunks) {
      if (h.oldCount === 0) {
        // Pure insertion after old line oldStart.
        if (line > h.oldStart) { shift += h.newCount; continue; }
        break;
      }
      const last = h.oldStart + h.oldCount - 1;
      if (line < h.oldStart) break;
      if (line <= last) return { hunk: h };
      shift += h.newCount - h.oldCount;
    }
    return { line: line + shift };
  };

  const map = (start, end = start) => {
    let lo = Infinity;
    let hi = -Infinity;
    let changed = false;
    for (let line = start; line <= end; line++) {
      const at = locate(line);
      if (at.line !== undefined) { lo = Math.min(lo, at.line); hi = Math.max(hi, at.line); continue; }
      changed = true;
      if (at.hunk.newCount > 0) {
        // Changed lines: cover what replaced them.
        lo = Math.min(lo, at.hunk.newStart);
        hi = Math.max(hi, at.hunk.newStart + at.hunk.newCount - 1);
      }
    }
    return lo === Infinity ? null : { start: lo, end: hi, changed };
  };

  // For a removed line, git puts newStart on the new line just before the gap (0 at the top).
  map.nearest = (line) => {
    const at = locate(line);
    if (at.line !== undefined) return at.line;
    return at.hunk.newCount > 0 ? at.hunk.newStart : Math.max(1, at.hunk.newStart);
  };
  return map;
}

const GIT_ARGS = ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '-U0', '--'];

// Diff two texts with git and return the hunks. git diff --no-index exits 1 when
// the files differ, so only other exit codes are errors.
function diffHunks(oldText, newText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pointer-linemap-'));
  const a = path.join(dir, 'old');
  const b = path.join(dir, 'new');
  fs.writeFileSync(a, oldText);
  fs.writeFileSync(b, newText);
  return new Promise((resolve, reject) => {
    cp.execFile('git', [...GIT_ARGS, a, b], { maxBuffer: 64 * 1024 * 1024 }, (err, out) => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (err && err.code !== 1) reject(err);
      else resolve(parseHunks(out));
    });
  });
}

// The same hunks read the other way: new lines back to old ones. git's
// conventions are symmetric, so swapping the two sides is enough.
const invert = (hunks) => hunks.map((h) => ({ oldStart: h.newStart, oldCount: h.newCount, newStart: h.oldStart, newCount: h.oldCount }))
  .sort((a, b) => a.oldStart - b.oldStart);

// map(old range) -> new range, plus map.back(new range) -> old range.
async function mapTexts(oldText, newText) {
  const hunks = await diffHunks(oldText, newText);
  const map = lineMap(hunks);
  map.back = lineMap(invert(hunks));
  return map;
}

module.exports = { parseHunks, lineMap, invert, diffHunks, mapTexts };
