// Review view: the comments next to one diff editor.
//   Column One (a third): the comments (webview), replies under their thread, general remarks last.
//   Column Two (two thirds): a diff, left = the file as the reviewer saw it (read-only, at
//   reviewed_commit or the comment's commit), right = the working file (editable). Marks for
//   the reviewed lines go on the left; the same marks, moved through a line map, on the right.
// The review file (written by `point review`):
//   { repo, pr, reviewed_commit, local_path,
//     comments: [{ id, source, author, body, file|null, start_line|null, end_line|null,
//                  thread_id, url|null, guessed, created_at|null, commit?,
//                  confidence?, suggestion?: { file, start_line, end_line, confidence },
//                  linked_by?: "hand" }] }
// Hand links made here are written back to that file.
// Setting: pointer.review.marks ("all" | "selected").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { mapTexts } = require('./linemap');
const { threadsOf, linkThread, unlinkThread, opsForOld, opsForNew, placeOf } = require('./review-data');
const { renderHtml } = require('./review-html');

const LAYOUT = { orientation: 0, groups: [{ size: 1 / 3 }, { size: 2 / 3 }] };

function createReviewView({ vscode, setOps, repaintAll, gitUri, keyOf }) {
  let panel;
  let state; // { path, review, threads, file, ref, selected, maps: Map, keys: Set, lastSel }
  let remapTimer;

  const cfg = () => vscode.workspace.getConfiguration('pointer.review');
  const workingUri = (file) => vscode.Uri.file(path.join(state.review.local_path, file));
  const reviewedUri = (file, ref) => gitUri(path.join(state.review.local_path, file), ref);
  const mapKey = (file, ref) => `${ref}:${file}`;
  const fail = (e) => vscode.window.showErrorMessage(`Pointer review: ${e.message}`);

  function clearMarks() {
    if (!state) return;
    for (const key of state.keys) setOps(key, []);
    state.keys.clear();
    repaintAll();
  }

  // One line map per (file, ref): the reviewed text against the working text,
  // which is the editor buffer when the file is open, so unsaved edits count.
  async function remap(file) {
    const working = await vscode.workspace.openTextDocument(workingUri(file));
    const refs = new Set(state.threads.filter((t) => t.file === file).map((t) => t.ref));
    refs.add(state.ref);
    for (const ref of refs) {
      const reviewed = await vscode.workspace.openTextDocument(reviewedUri(file, ref));
      state.maps.set(mapKey(file, ref), await mapTexts(reviewed.getText(), working.getText()));
    }
  }

  function postPlaces() {
    if (!panel) return;
    const places = {};
    for (const t of state.threads) if (t.file) places[t.id] = placeOf(t, state.maps.get(mapKey(t.file, t.ref)));
    panel.webview.postMessage({ type: 'places', places });
    if (state.selected) panel.webview.postMessage({ type: 'selected', id: state.selected });
  }

  function draw() {
    const { file, ref } = state;
    const opts = { selected: state.selected, marks: cfg().get('marks') || 'all' };
    const here = state.threads.filter((t) => t.file === file);
    const left = keyOf(reviewedUri(file, ref));
    const right = keyOf(workingUri(file));
    for (const key of state.keys) if (key !== left && key !== right) setOps(key, []);
    state.keys = new Set([left, right]);
    setOps(left, opsForOld(here.filter((t) => t.ref === ref), opts));
    const rightOps = [];
    for (const r of new Set(here.map((t) => t.ref))) {
      const map = state.maps.get(mapKey(file, r));
      if (map) rightOps.push(...opsForNew(here.filter((t) => t.ref === r), map, opts));
    }
    setOps(right, rightOps);
    repaintAll();
    postPlaces();
  }

  async function showFile(file, ref) {
    state.file = file;
    state.ref = ref;
    state.lastSel = undefined;
    const title = `${path.basename(file)} (reviewed ${String(ref).slice(0, 7)} ↔ now)`;
    // A review diff left in another group (say, restored after a restart) sits beside the
    // comments and duplicates the one in column Two, so close it.
    const stray = vscode.window.tabGroups.all
      .filter((g) => g.viewColumn !== vscode.ViewColumn.Two)
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputTextDiff && t.input.original.scheme === reviewedUri(file, ref).scheme);
    if (stray.length) await vscode.window.tabGroups.close(stray, true);
    await vscode.commands.executeCommand('vscode.diff', reviewedUri(file, ref), workingUri(file), title,
      { preview: false, preserveFocus: true, viewColumn: vscode.ViewColumn.Two });
    await remap(file);
    draw();
  }

  // Scroll both sides of the diff to a thread's lines and select them there.
  function reveal(t) {
    if (!t || !t.start) return;
    const left = keyOf(reviewedUri(t.file, t.ref));
    const right = keyOf(workingUri(t.file));
    const place = placeOf(t, state.maps.get(mapKey(t.file, t.ref)));
    const mark = (ed, a, b) => {
      const last = Math.min(b, ed.document.lineCount) - 1;
      const sel = new vscode.Selection(a - 1, 0, last, ed.document.lineAt(last).text.length);
      ed.selection = sel;
      ed.revealRange(sel, vscode.TextEditorRevealType.InCenter);
    };
    for (const ed of vscode.window.visibleTextEditors) {
      const key = keyOf(ed.document.uri);
      if (key === left) mark(ed, t.start, t.end);
      else if (key === right && place) mark(ed, place.line, place.end || place.line);
    }
  }

  async function select(id) {
    const t = state.threads.find((x) => x.id === id);
    if (!t) return;
    state.selected = id;
    if (!t.file) { draw(); return; }
    if (t.file !== state.file || t.ref !== state.ref) await showFile(t.file, t.ref);
    else draw();
    reveal(t);
  }

  // The last lines the person selected by hand in either side of the diff.
  // Selections made by this view (kind undefined) do not count.
  function onSelectionChange(e) {
    if (!state || !state.file || !e.kind) return;
    const key = keyOf(e.textEditor.document.uri);
    const side = key === keyOf(reviewedUri(state.file, state.ref)) ? 'left' : key === keyOf(workingUri(state.file)) ? 'right' : null;
    if (!side) return;
    const s = e.selections[0];
    const end = s.end.character === 0 && s.end.line > s.start.line ? s.end.line : s.end.line + 1;
    state.lastSel = { side, file: state.file, ref: state.ref, start: s.start.line + 1, end };
  }

  // Write the review file back, atomically, so hand links survive a reopen.
  function save() {
    const tmp = path.join(path.dirname(state.path), `.${path.basename(state.path)}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(state.review, null, 2) + '\n');
    fs.renameSync(tmp, state.path);
  }

  async function relink(id, change) {
    change();
    save();
    state.threads = threadsOf(state.review);
    render();
    const t = state.threads.find((x) => x.id === id);
    if (t && t.file) {
      if (t.file === state.file) await remap(t.file);
      await select(id);
    } else {
      if (state.selected === id) state.selected = undefined;
      if (state.file) draw();
    }
  }

  async function link(id) {
    const sel = state.lastSel;
    if (!sel) {
      vscode.window.showWarningMessage('Pointer review: select the lines in the diff first (either side), then press Link to selection.');
      return;
    }
    let range = { start: sel.start, end: sel.end };
    if (sel.side === 'right') {
      const map = state.maps.get(mapKey(sel.file, sel.ref));
      range = map && map.back(sel.start, sel.end);
      if (!range) {
        vscode.window.showWarningMessage('Pointer review: those lines are new since the review. Select lines that existed then, on either side.');
        return;
      }
    }
    await relink(id, () => linkThread(state.review, id, { file: sel.file, start_line: range.start, end_line: range.end, commit: sel.ref }));
  }

  async function accept(id) {
    const t = state.threads.find((x) => x.id === id);
    if (!t || !t.suggestion) return;
    const s = t.suggestion;
    await relink(id, () => linkThread(state.review, id, { file: s.file, start_line: s.start_line, end_line: s.end_line || s.start_line }));
  }

  const unlink = (id) => relink(id, () => unlinkThread(state.review, id));

  function render() {
    panel.webview.html = renderHtml(state.review, state.threads, { nonce: crypto.randomBytes(16).toString('hex'), cspSource: panel.webview.cspSource });
  }

  function ensurePanel(title) {
    if (panel) {
      panel.title = title;
      panel.reveal(vscode.ViewColumn.One, true);
      return;
    }
    panel = vscode.window.createWebviewPanel('pointer.review', title, { viewColumn: vscode.ViewColumn.One, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    panel.onDidDispose(() => { clearMarks(); panel = undefined; state = undefined; });
    panel.webview.onDidReceiveMessage((msg) => {
      if (!state || !msg) return;
      const id = String(msg.id);
      if (msg.type === 'ready') postPlaces();
      if (msg.type === 'select') select(id).catch(fail);
      if (msg.type === 'link') link(id).catch(fail);
      if (msg.type === 'accept') accept(id).catch(fail);
      if (msg.type === 'unlink') unlink(id).catch(fail);
      if (msg.type === 'open' && /^https?:\/\//.test(String(msg.url))) vscode.env.openExternal(vscode.Uri.parse(msg.url));
    });
  }

  async function open(file) {
    const review = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(review.comments)) throw new Error(`${file} has no comments list`);
    if (!review.local_path || !review.reviewed_commit) throw new Error(`${file} needs local_path and reviewed_commit`);
    clearMarks();
    state = { path: file, review, threads: threadsOf(review), maps: new Map(), keys: new Set(), selected: undefined };
    // A narrow diff falls back to one stacked column, so clear the side bars first.
    if (cfg().get('makeRoom', true)) {
      for (const c of ['workbench.action.closeSidebar', 'workbench.action.closeAuxiliaryBar', 'workbench.action.closePanel']) {
        await vscode.commands.executeCommand(c);
      }
    }
    await vscode.commands.executeCommand('vscode.setEditorLayout', LAYOUT);
    ensurePanel(`Review ${review.repo || ''}${review.pr ? ` #${review.pr}` : ''}`.trim());
    render();
    const first = state.threads.find((t) => t.file);
    if (!first) return;
    await showFile(first.file, first.ref);
    reveal(first);
  }

  // Edits in the working file move the marks: re-diff after a short pause.
  function onDocumentChange(e) {
    if (!state || !state.file || keyOf(e.document.uri) !== keyOf(workingUri(state.file))) return;
    clearTimeout(remapTimer);
    const file = state.file;
    remapTimer = setTimeout(() => {
      if (state && state.file === file) remap(file).then(draw, fail);
    }, 300);
  }

  function onConfigChange(e) {
    if (state && state.file && e.affectsConfiguration('pointer.review')) draw();
  }

  return {
    open: (file) => open(file).catch(fail),
    onDocumentChange,
    onSelectionChange,
    onConfigChange,
    dispose: () => panel && panel.dispose(),
  };
}

module.exports = { createReviewView };
