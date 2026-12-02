// The comment list webview: HTML for a review, with a little markdown.
// Everything from the review file is escaped before any markup is added back,
// and the page runs under a CSP that only allows its own nonce'd style and script.
const { grouped, pct } = require('./review-data');

const esc = (s) => String(s === undefined || s === null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Code fences, inline code, **bold**, line breaks. Nothing else is interpreted.
function markdown(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  const fence = /```(?:[\w+-]*\n)?([\s\S]*?)```/g;
  let html = '';
  let last = 0;
  let m;
  const inline = (s) => esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
  while ((m = fence.exec(src))) {
    html += inline(src.slice(last, m.index).replace(/\n$/, ''));
    html += `<pre><code>${esc(m[1].replace(/\n$/, ''))}</code></pre>`;
    last = fence.lastIndex;
  }
  return html + inline(src.slice(last).replace(/^\n/, ''));
}

const linesOf = (t) => (t.start ? (t.start === t.end ? `${t.start}` : `${t.start}-${t.end}`) : '');
const short = (sha) => String(sha || '').slice(0, 9);

function comment(c) {
  const when = c.created_at ? `<span class="when">${esc(String(c.created_at).slice(0, 16).replace('T', ' '))}</span>` : '';
  const link = /^https?:\/\//.test(c.url || '') ? `<a href="#" class="link" data-url="${esc(c.url)}">open</a>` : '';
  return `<div class="comment">
  <div class="meta"><span class="badge ${c.source === 'slack' ? 'slack' : 'github'}">${esc(c.source || 'github')}</span>
  <span class="author">${esc(c.author || 'someone')}</span>${when}${link}</div>
  <div class="body">${markdown(c.body)}</div>
</div>`;
}

function thread(t, reviewed) {
  const where = t.file ? `<span class="where">${esc(t.file)}:${linesOf(t)}</span>` : '';
  const ref = t.file && t.ref !== reviewed ? `<span class="ref">@${esc(short(t.ref))}</span>` : '';
  const conf = t.confidence !== null && t.confidence !== undefined ? ` ${pct(t.confidence)}` : '';
  const guess = t.guessed ? `<span class="guess">guessed match${esc(conf)}</span>` : '';
  const hand = t.hand ? `<span class="hand">linked by hand</span><button class="act" data-act="unlink" data-id="${esc(t.id)}">Unlink</button>` : '';
  const s = t.suggestion;
  const maybe = s ? `<span class="maybe">maybe: ${esc(s.file)}:${esc(s.start_line)}${s.end_line && s.end_line !== s.start_line ? `-${esc(s.end_line)}` : ''}` +
    `${typeof s.confidence === 'number' ? ` (${esc(pct(s.confidence))})` : ''}</span><button class="act" data-act="accept" data-id="${esc(t.id)}">Accept</button>` : '';
  const link = t.file ? '' : `<button class="act" data-act="link" data-id="${esc(t.id)}" title="Select lines on either side of the diff first">Link to selection</button>`;
  const cls = `thread${t.guessed ? ' guessed' : ''}${t.hand ? ' handlinked' : ''}${t.file ? '' : ' general'}`;
  return `<section class="${cls}" data-id="${esc(t.id)}">
  <div class="head">${where}${ref}${guess}${hand}<span class="now" data-now="${esc(t.id)}"></span></div>
  ${link || maybe ? `<div class="actions">${maybe}${link}</div>` : ''}
  ${comment(t.root)}
  ${t.replies.length ? `<div class="replies">${t.replies.map(comment).join('\n')}</div>` : ''}
</section>`;
}

function renderHtml(review, threads, { nonce, cspSource }) {
  const g = grouped(threads);
  const files = g.files.map((f) => `<h2>${esc(f.file)}</h2>\n${f.threads.map((t) => thread(t, review.reviewed_commit)).join('\n')}`).join('\n');
  const general = g.general.length ? `<h2>General remarks</h2>\n${g.general.map((t) => thread(t, review.reviewed_commit)).join('\n')}` : '';
  const title = `${review.repo || 'review'}${review.pr ? ` #${review.pr}` : ''}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource || "'none'"}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 0 12px 24px; }
  h1 { font-size: 1.1em; margin: 12px 0 2px; }
  .sub { color: var(--vscode-descriptionForeground); margin-bottom: 8px; }
  h2 { font-size: 0.95em; margin: 18px 0 6px; color: var(--vscode-descriptionForeground); font-family: var(--vscode-editor-font-family); word-break: break-all; }
  .thread { border: 1px solid var(--vscode-panel-border, #8884); border-left: 3px solid #4aa8ff; border-radius: 4px; padding: 6px 8px; margin: 8px 0; cursor: pointer; }
  .thread:hover { background: var(--vscode-list-hoverBackground); }
  .thread.guessed { border-style: dashed; border-left: 3px dashed #b57bff; }
  .thread.general { border-left-color: var(--vscode-descriptionForeground); cursor: default; }
  .thread.selected { border-color: #ffb000; border-left-color: #ffb000; background: var(--vscode-list-inactiveSelectionBackground); }
  .head { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; font-family: var(--vscode-editor-font-family); font-size: 0.9em; margin-bottom: 4px; }
  .where { font-weight: 600; }
  .ref, .now, .when { color: var(--vscode-descriptionForeground); }
  .now.removed { color: #ff5a52; }
  .thread.handlinked { border-left-color: #3fcf6e; }
  .hand { background: #3fcf6e; color: #1b1b1b; border-radius: 3px; padding: 0 4px; font-size: 0.85em; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; margin: 2px 0 6px; font-size: 0.9em; }
  .maybe { color: var(--vscode-descriptionForeground); font-family: var(--vscode-editor-font-family); }
  .act { font: inherit; font-size: 0.85em; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: none; border-radius: 3px; padding: 1px 8px; cursor: pointer; }
  .act:hover { background: var(--vscode-button-hoverBackground); }
  .guess { background: #b57bff; color: #1b1b1b; border-radius: 3px; padding: 0 4px; font-size: 0.85em; }
  .comment + .comment, .replies { margin-top: 6px; }
  .replies { border-left: 2px solid var(--vscode-panel-border, #8884); padding-left: 8px; }
  .meta { display: flex; gap: 6px; align-items: baseline; font-size: 0.9em; }
  .author { font-weight: 600; }
  .badge { border-radius: 3px; padding: 0 4px; font-size: 0.8em; color: #1b1b1b; }
  .badge.github { background: #f5f5f5; }
  .badge.slack { background: #3fcf6e; }
  .link { margin-left: auto; color: var(--vscode-textLink-foreground); }
  .body { margin-top: 3px; line-height: 1.4; overflow-wrap: anywhere; }
  code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 0 3px; border-radius: 3px; }
  pre { background: var(--vscode-textCodeBlock-background); padding: 6px; border-radius: 4px; overflow-x: auto; }
  pre code { padding: 0; background: none; }
</style>
</head>
<body>
<h1>${esc(title)}</h1>
<div class="sub">reviewed at ${esc(short(review.reviewed_commit))} · click a comment to show its lines · to link a general remark, select lines in the diff, then press its Link to selection</div>
${files}
${general}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const select = (id) => {
    document.querySelectorAll('.thread.selected').forEach((el) => el.classList.remove('selected'));
    const el = document.querySelector('.thread[data-id="' + CSS.escape(id) + '"]');
    if (el) el.classList.add('selected');
  };
  // The page is rebuilt after a link changes; keep the scroll position.
  const saved = vscode.getState();
  if (saved && saved.y) window.scrollTo(0, saved.y);
  window.addEventListener('scroll', () => vscode.setState({ y: window.scrollY }));
  document.addEventListener('click', (e) => {
    const act = e.target.closest('.act');
    if (act) { e.stopPropagation(); vscode.postMessage({ type: act.dataset.act, id: act.dataset.id }); return; }
    const link = e.target.closest('.link');
    if (link) { e.preventDefault(); e.stopPropagation(); vscode.postMessage({ type: 'open', url: link.dataset.url }); return; }
    const t = e.target.closest('.thread');
    if (!t || t.classList.contains('general')) return;
    select(t.dataset.id);
    vscode.postMessage({ type: 'select', id: t.dataset.id });
  });
  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (msg.type === 'selected') select(msg.id);
    if (msg.type === 'places') {
      for (const [id, p] of Object.entries(msg.places)) {
        const el = document.querySelector('.now[data-now="' + CSS.escape(id) + '"]');
        if (!el) continue;
        el.textContent = p ? '→ ' + p.label : '';
        el.classList.toggle('removed', !!(p && p.removed));
      }
    }
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}

module.exports = { esc, markdown, renderHtml };
