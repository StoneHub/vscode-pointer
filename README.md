# Pointer

![A side-by-side diff with a box, a circle, an arrow, a cross-out and notes drawn over the code](images/diff-board.png)

A whiteboard layer over your code in VS Code. Highlight lines, circle a call, box a block, draw an arrow between two lines, cross something out, dim everything else, or pin a note next to the code. Nothing is written to the file: every mark is an editor decoration, and one command clears them all.

Pointer is scriptable. A small CLI drops a JSON "board" into `~/.pointer/board.json`, and the extension draws it in the window whose workspace holds that file. That makes it a good way for an AI coding assistant (or a teammate's script) to point at code during a review instead of listing line numbers. It does not take focus or touch the mouse or keyboard.

## Mark your own selection

Select some code, then right-click and choose **Pointer**, or run these from the Command Palette:

| Command | What it does |
|---|---|
| Pointer: Highlight selection | Tints whole lines |
| Pointer: Circle selection | Hand-drawn ellipse around the selected text |
| Pointer: Box selection | Outline around the selected lines |
| Pointer: Cross out selection | Strikes the text through |
| Pointer: Underline selection | Wavy underline |
| Pointer: Dim everything except selection | Fades the rest of the file |
| Pointer: Add note at selection | Sticky label at the end of the line |
| Pointer: Arrow between two cursors | Place two cursors, get an arrow from the first to the second |
| Pointer: Undo last mark | Removes the most recent mark in this file |
| Pointer: Clear marks in this file / Clear all marks | Wipes the board |

## Script it

```bash
point src/server.js 84,120-125 "first save|second save"   # quick highlight with notes
point board review.json                                    # full board
cat review.json | point board -                            # same, from stdin
point diff src/server.js origin/main 120 "the fix"         # side-by-side diff against a git ref, marks on top
point --clear
```

A board is one file plus a list of marks. Line numbers are 1-based, the same as the editor shows.

```json
{
  "file": "src/server.js",
  "fold": "10,40",
  "reveal": "84-120",
  "ops": [
    { "op": "highlight", "lines": "84,120-125", "note": "first|second" },
    { "op": "circle", "line": 84, "text": "save!" },
    { "op": "box", "lines": "92-98", "label": "enrichment path" },
    { "op": "arrow", "from": 84, "to": 120, "label": "two saves" },
    { "op": "strike", "line": 99 },
    { "op": "underline", "line": 102, "text": "identifiers" },
    { "op": "note", "line": 50, "text": "belongs with the others", "color": "green" },
    { "op": "note", "line": 60, "text": "pseudo code:\n1. upsert\n2. associate\n3. persist" },
    { "op": "dim", "except": "82-122" },
    { "op": "svg", "line": 10, "cols": 30, "rows": 4, "svg": "<rect width='{w}' height='{h}' fill='none' stroke='red'/>" }
  ]
}
```

Add `"diff": "origin/main"` (any git ref) to a board and the file opens as a diff: that ref on the left, the working file on the right. `ops` draw on the right side and `beforeOps` on the left. VS Code shows the diff inline instead when the editor is narrow.

Board fields: `file`, `ops`, `diff`, `beforeOps`, `add` (keep the marks already on the file), `fold` / `unfold` (lines whose regions to collapse or expand), `unfoldAll`, `reveal` (scroll there), `clear: "all"`.

Mark fields: `lines` or `line` picks the lines. `text` narrows a mark to the first match on the line, `cols` to a column range. `color` is `red`, `amber`, `green`, `blue`, `purple`, `white` or any hex colour. A multi-line `note` becomes a floating sticky. `svg` draws raw SVG at a line for diagrams; `{w}`, `{h}`, `{lh}` (line height) and `{cw}` (character width) are filled in for you. Arrows run down the indent gutter by default; `"side": "right"` routes them past the end of the lines.

## Review a PR

```bash
point review 42                                  # repo and working copy from the current directory
point review 42 --repo acme/shop --path ~/src/shop --slack thread.txt
pbpaste | point review 42 --slack -              # a Slack thread copied from the desktop app
point review 42 --no-open                        # write the file, don't open it
point review 42 --slack thread.txt --no-jev      # rules only, no Jev check
```

`point review` collects a pull request's review comments with `gh` into `~/.pointer/reviews/<owner>-<name>-<pr>.json` and opens them in the window whose workspace holds `--path`. Comment lines refer to the file at `reviewed_commit`, the commit most comments were written against, so outdated comments still land where the reviewer put them.

`--slack` adds a pasted Slack conversation. Each remark is matched to code by guesswork and marked `"guessed": true`: a quoted `def foo` marks that whole method, a snake_case or backticked method name marks the method it names, and a code line quoted word for word marks that line. A pasted dump of eight or more method names marks only the names picked out of it. Remarks that match nothing are kept as general remarks. The command prints a table of what each remark matched.

When `TYPESAFE_API_KEY` is set (in the shell, or as a `TYPESAFE_API_KEY=...` line in `~/.pointer/env`), each guess is checked by [Jev](https://docs.typesafe.ai) (skip with `--no-jev`). Only the remark and its candidate methods' code are sent, and answers are cached in `~/.pointer/cache/`. A guess Jev rates at 0.7 or higher stays linked with its `confidence`. A remark with no such guess stays unlinked, and its best guess is kept as `suggestion: { file, start_line, end_line, confidence }`. Jev also looks at looser candidates the rules alone would not link, such as a method named by a plain English word.

```json
{ "repo": "acme/shop", "pr": 42, "reviewed_commit": "<sha>", "local_path": "/abs/path/to/shop",
  "comments": [ { "id": "101", "source": "github", "author": "sam", "body": "...", "file": "app/models/order.rb",
    "start_line": 10, "end_line": 14, "thread_id": "101", "url": "https://...", "guessed": false,
    "created_at": "2030-01-01T10:00:00Z", "commit": "<sha>" } ] }
```

## Install

Not on the Marketplace yet. From a clone:

```bash
./install.sh
```

That packages the extension, installs it into VS Code, and links `point` into `~/.local/bin`. Run **Developer: Restart Extension Host** afterwards.

## Limits

- Marks are tied to line numbers and are not saved; they do not follow edits, and they are gone when the window reloads.
- Overlays are sized from `editor.fontSize` and `editor.lineHeight` and assume a monospace font at roughly Menlo's proportions.
- A multi-line sticky or `svg` mark disappears while its first line is scrolled out of view or folded.

## License

MIT
