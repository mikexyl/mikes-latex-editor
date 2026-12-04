# Mike's

A LaTeX editor for reading, reviewing and lightly revising papers. It works directly on a folder
of plain `.tex` files, on macOS and Linux.

**[Download](https://github.com/mikexyl/mikes-latex-editor/releases)**: a `.dmg` for macOS (Apple
Silicon or Intel) or an AppImage for Linux.

## Design principles

**1. Visual mode first, for light editing and reviewing.**
The paper reads like the PDF: headings, math, figures, lists, citations and `\input` files shown
inline as one document. Whatever the cursor touches turns back into LaTeX, so you can still fix
anything. Writing a whole paper from scratch or heavy restructuring is what Source mode is for.

**2. Everything lives in the LaTeX source.**
There is no sidecar database or cloud account: tracked changes, comments and notes are ordinary
LaTeX macros in the `.tex` files. They travel with the source code through git, email or
Overleaf, and diff cleanly.

```latex
\added{new text}   \deleted{old text}   \replaced{new}{old}
\revnote[the sentence in question]{XL}{Do we need this?}
\highlight[comment={Which metric?}]{accuracy}   \comment{A standalone note}
\revoutline{XL}{Motivate the problem with a failure case}
\revask[a robust kernel]{XL}{Which kernel, and why?}
```

The review macros use the syntax of the [`changes`](https://ctan.org/pkg/changes) package. When
compiling, the editor supplies definitions for anything the paper doesn't define, so no preamble
changes are needed. To compile elsewhere (Overleaf, a co-author's TeX), add
`\usepackage{changes}`, `\newcommand{\revnote}[3][]{#1\textcolor{red}{[#2: #3]}}` and
`\newcommand{\revoutline}[2]{\textcolor{blue}{[To write (#1): #2]}}` and
`\newcommand{\revask}[3][]{#1\textcolor{purple}{[Question (#2): #3]}}`, or accept and resolve
everything first.

**3. TeX is bundled and easy to configure.**
The app ships its own TeX Live (TeX Live 2026, with the classes and packages papers usually need:
IEEE, ACM, Elsevier, LNCS, REVTeX, biblatex, TikZ, algorithms, …). Nothing else has to be
installed, and compiles don't depend on what's on the machine. When a compile stops on a missing
package, **Install & recompile** fixes it. ⚙ → **Manage TeX packages…** adds, updates or removes
packages, or switches to the system's TeX.
Build files go to `.latex-editor-build/`; after each compile the PDF is also copied next to the
main file (`paper.tex` → `paper.pdf`).

## What you can do

- **Visual or Source mode**, switchable any time. In visual mode, single line breaks flow like in
  the PDF; Enter starts a new paragraph.
- **TikZ pictures** show as pictures in visual mode: each `tikzpicture` is compiled on its own with
  your main file's preamble (packages, `\usetikzlibrary`, macros), so it looks like it does in the
  PDF. Click a picture to edit its code; it's drawn again when you leave it. A picture that doesn't
  compile shows TeX's error (with an Install button when a package is missing).
- **Track changes** (toolbar switch): typing, deleting and overwriting are recorded as
  `\added` / `\deleted` / `\replaced`, signed with your initials (`\deleted[id=XL]{…}`). Edits
  that would break the LaTeX are refused.
- **Comment** (⌘⌥M / Ctrl+Alt+M, or select text and use the toolbar that appears): adds
  `\revnote{XL}{…}` with your initials, or `\revnote[selection]{XL}{…}` on a selection, which
  highlights the text the note is about. Notes print in red in the PDF. Notes written as
  `\note{…}{…}` by earlier versions still work.
- **Ask** (⌘⌥Q / Ctrl+Alt+Q): ask a co-author, or an agent working on the paper, to clarify
  something with `\revask{XL}{…}`, or `\revask[selected text]{XL}{…}` about a selection (the text
  stays in the paper). Shown as a purple "Question" box and printed in purple in the PDF. Mark it
  answered once clarified: the question goes, the text stays.
- **Table editor** (⌘⌥T / Ctrl+Alt+T, or **Edit table** on a table in visual mode): edit a
  `tabular`'s cells in a grid, add or delete rows and columns, and set column alignment. Tab and
  Enter move between cells (Tab in the last cell adds a row); ⌘↵ / Ctrl+↵ saves. Rules
  (`\toprule`, `\hline`, …), comments and `\multicolumn` cells are kept, and rows you didn't touch
  keep their exact source. With the cursor outside a table, **Table** inserts a new one.
- **Outline** (⌘⌥O / Ctrl+Alt+O): sketch what still has to be written with
  `\revoutline{XL}{…}`, shown as a "To write" box and printed in blue in the PDF. Mark it done
  once written.
- **Delete** (⌘⌥D / Ctrl+Alt+D): strike out the selection as `\deleted{…}`. The text stays in the
  source until the deletion is accepted.
- **Copy source**: *Copy file* (toolbar) copies the LaTeX of the file the cursor is in; in visual
  mode each heading has a **Copy** button (on hover) for its (sub)section, up to the next heading
  of the same level, and each inline `\input` file's header has one for the whole file.
- **Join lines** (toolbar): joins source lines that break in the middle of a sentence (hard
  wrapping) into one line, in the selection or the whole file. A line that ends a sentence keeps
  its break; comments, `\\`, headings, environments, display math, tables and code are left
  alone. The PDF doesn't change.
- **Review panel**: every change, comment and outline in the file and the files it includes, with
  Accept, Reject, Resolve and Done, one at a time or all at once.
- **Source ↔ PDF**: *Find in PDF* (⌘⌥J / Ctrl+Alt+J) jumps to the cursor's spot in the PDF, and
  double-clicking the PDF jumps to the source, across `\input` files.
- **PDF zoom**: Ctrl + mouse wheel (⌘ + wheel on a Mac), or pinching on a touchpad, zooms around
  the pointer; − / Fit / + in the PDF header do the same in steps.
- **PDF pages**: the PDF header shows the page in view ("3 / 16"); type a page number and press
  Enter to go there, or use ↑ / ↓ in the box to step through pages.
- **Links in the PDF**: click a citation like [2] to jump to its entry in the reference list
  (hover it to read the reference), or a link to a section, figure, table or equation; web links
  open in your browser. **← Back** (or Alt+←) returns to where you were. With `hyperref` the
  PDF's own links are used; without it, numbered citations are found in the text.
- **Present slides** (▶ Present in the PDF header, F5 from the start, Shift+F5 from the page in
  view): the slides go full screen on the second display (a projector), and a presenter view on
  the editor's display shows the current and next slide, your notes, a timer and the clock. Notes
  are each frame's `\note{…}`s, read from the source, so no beamer options are needed (decks
  built with `show notes on second screen=right` show beamer's notes page instead). **⇄ Swap
  displays** (S) swaps the two screens and is remembered; with a single display the slides fill
  it and S switches to the presenter view. Keys: → / Space / Page Down next, ← / Page Up back, a
  number + Enter to go there, G all slides, B black screen, + / − notes size, Esc end; a clicker
  works in either window. Recompiling updates the open presentation.
- **Videos in slides** play in place during a presentation, like PowerPoint: beamer's `\movie`
  (`multimedia` package; its `autostart`, `loop` and `poster` options are followed) or a link to
  a video file, such as `\href{run:clip.mp4}{\includegraphics{poster}}`. Next (→, Space, a
  clicker) starts a slide's video before moving on, clicking a video plays or pauses it, K
  plays or pauses the current one, and the presenter view shows its progress bar for seeking. The
  presenter view mirrors the audience's screen, muted, so only the projector side plays sound. Use
  MP4 (H.264) or WebM files inside the project folder; paths are relative to the main file.
- **[Rerun](https://rerun.io) recordings in slides** run live in a presentation: link a recording
  from the slide, `\href{run:demo.rrd}{\includegraphics{demo-poster}}`, and the Rerun viewer
  opens in the link's box (the poster shows until it has loaded). It works like Rerun itself:
  rotate and zoom 3D views, scrub the timeline, Space plays or pauses. The presenter view shows a
  live copy that works the real viewer, so you can drive it from your own screen. Click the copy
  to use it; keys then go to Rerun until Esc or a click beside it, while Page Up / Page Down
  (a clicker) still change slides. Options go after a `?`: `panels=time,blueprint,selection,top`
  shows those panels (default: the playback bar only), `panels=all` the whole viewer, and
  `play` / `pause` set playback, e.g. `run:demo.rrd?panels=time&pause`. A live stream works too:
  `\href{rerun+http://127.0.0.1:9876/proxy}{…}`. The viewer is Rerun 0.44 and reads recordings
  from Rerun 0.23 on. The deck's first recording loads at the start, and each next slide's one
  slide ahead. Very large recordings may not fit: a web viewer has 4 GB of memory at most.
- **Search all files** (sidebar *Search*, Ctrl+Shift+F / ⌘⇧F): every `.tex`, `.bib` and `.md`
  file, including unsaved edits, with match case, whole word, regular expressions and *Replace all*.
- **Contents** (sidebar): the document's sections across `\input` files, numbered as in the PDF;
  click one to go there.
- **Pages while you write**: after a compile, thin "Page 5" rules mark where the PDF's pages
  begin, and a badge shows which page you're looking at ("Page 4 of 16").
- **Compare with a git commit**: see what changed since then, plus a marked-up
  [latexdiff](https://ctan.org/pkg/latexdiff) PDF (the desktop app brings its own latexdiff; in
  the browser version, install it). **Save diff PDF** writes it next to
  the main file as `paper-diff-<commit>.pdf`, e.g. to submit with a paper revision.
- **View figures and notes**: images, PDFs and Markdown files (rendered, with math) open right in
  the editor; **Edit** switches a Markdown file to its source, **Preview** back.
- **Reload from disk** (↻) after git or another tool changed files; edits autosave.
- **Several windows**, each with its own project: the dock's *New Window*, Ctrl+Shift+N (⌘⇧N on
  the Mac), or *Open in new window* in the project picker.
- ⚙ **Settings**: light or dark theme, font size, text width, and **Vim keys** (normal, insert and
  visual modes in both Visual and Source mode; `:w` saves).

## Running from source

Needs Node.js 20+ and, outside the desktop app, a TeX distribution with `latexmk`.

```bash
npm install
npm run dev -- /path/to/paper     # the editor in your browser, http://127.0.0.1:5480
npm run electron:dev               # the desktop app from the sources
```

Building the desktop app (the bundled TeX comes from CTAN, or from an existing TeX Live with
`--from`):

```bash
npm run tex:build                 # → build/texlive
npm run dist:mac                  # → release/Mikes-<version>-{arm64,x64}.dmg
npm run dist:linux                # → release/Mikes-<version>-x86_64.AppImage
```

Pushing a `v*` tag builds both on GitHub Actions and publishes a release. `npm test` runs the
tests.

**First launch:** the Mac app isn't notarized by Apple, so right-click it and choose **Open**, or
run `xattr -cr "/Applications/Mike's.app"`. On Linux, `chmod +x` the AppImage; Ubuntu 22.04 and
later also need `sudo apt install libfuse2`.

## License

AGPL-3.0 (see [LICENSE](LICENSE)). The LaTeX grammar in `web/src/lezer-latex/` comes from
[Overleaf](https://github.com/overleaf/overleaf) under AGPL-3.0, so the editor as a whole uses the
same license.
