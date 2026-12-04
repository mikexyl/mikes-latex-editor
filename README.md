# Mike's

**A LaTeX editor for reading, reviewing and revising papers, on your own machine.**

Open a folder of `.tex` files and the paper reads like the PDF: headings, math, figures,
citations and `\input` files all shown in place, as one document. Click anything to edit its
LaTeX. Comments, suggested edits and to-dos are saved in the `.tex` files themselves, so your
co-authors see them wherever they work: in git, by email or on Overleaf.

TeX comes with the app, so there's nothing else to install.

**[Download for macOS or Linux](https://github.com/mikexyl/mikes-latex-editor/releases)**

## Why Mike's

- **Reads like the paper.** Visual mode shows the document the way it will print, so you can
  review a draft without reading through markup. Switch to Source mode whenever you want the raw
  LaTeX.
- **Your files stay plain LaTeX.** No cloud account, no project format, no sidecar database.
  Mike's works directly on the folder you already have, and everything it adds is ordinary
  LaTeX that compiles anywhere and diffs cleanly in git.
- **Reviewing is built in.** Track changes, comments, questions and outlines work like they do
  in a word processor, but they live in the source.
- **Compiling just works.** A full TeX Live is bundled. If a paper needs a package that isn't
  there, one click installs it and recompiles.

## Features

### Reading

- **Visual and Source modes**, switchable at any time.
- **TikZ pictures** are drawn as pictures, using your paper's own packages and macros.
- **Side-by-side PDF** that stays in step with the source: jump from the text to its spot in the
  PDF, or double-click the PDF to jump back to the source.
- **Clickable PDF**: citations jump to the reference (hover to read it), cross-references jump to
  their section, figure or equation, and **← Back** returns you.
- **Contents** of the whole paper across all its files, numbered as in the PDF.
- **Page markers** in the text show where each PDF page begins.
- **Search across all files**, with match case, whole word, regular expressions and replace all.
- Images, PDFs and Markdown notes open right in the editor.

### Reviewing and revising

- **Track changes**: what you type, delete or replace is recorded and signed with your initials.
- **Comments** on a passage or standalone, **questions** for a co-author, and **outlines** of
  sections still to write. Each shows up in the editor and is printed in color in the PDF.
- **Review panel**: every change, comment and to-do in the paper, to accept, reject or resolve
  one at a time or all at once.
- **Compare with any git commit** to see what changed since, and **Save diff PDF** to get a
  marked-up [latexdiff](https://ctan.org/pkg/latexdiff) PDF, e.g. to submit with a revision.
- **Table editor**: edit a table in a grid, add and remove rows and columns, set alignment.
- **Join lines** turns hard-wrapped source back into one line per paragraph, without changing
  the PDF.
- **Copy source** of a file or a single section, ready to paste elsewhere.

### Presenting

Mike's also presents Beamer slides:

- **Slides on the projector, presenter view on your screen**, with the current and next slide,
  your notes (each frame's `\note{…}`), a timer and the clock.
- **Videos play in place**: beamer's `\movie`, or a link to a video file such as
  `\href{run:clip.mp4}{\includegraphics{poster}}`.
- **Live [Rerun](https://rerun.io) recordings**: link a `.rrd` file (or a live stream) from a
  slide and the Rerun viewer runs right on the slide. Rotate, zoom and scrub the timeline in
  front of the audience, or drive it from the copy in your presenter view.
- Swap displays, black out the screen, jump to any slide, and a clicker works out of the box.

### Everything else

- Edits save automatically. **↻ Reload from disk** picks up changes made by git or other tools.
- Several windows, each with its own project.
- Light or dark theme, adjustable font size and text width, and optional **Vim keys**.

## Getting started

1. **Download** the `.dmg` (macOS, Apple Silicon or Intel) or the AppImage (Linux) from
   [Releases](https://github.com/mikexyl/mikes-latex-editor/releases).
2. **First launch:**
   - **macOS:** the app isn't notarized by Apple, so right-click it and choose **Open** the first
     time, or run `xattr -cr "/Applications/Mike's.app"`.
   - **Linux:** make the AppImage executable (`chmod +x Mikes-*.AppImage`). Ubuntu 22.04 and
     later also need `sudo apt install libfuse2`.
3. **Open the folder** that holds your paper and pick its main `.tex` file. Click **Compile**.

The compiled PDF is copied next to your main file (`paper.tex` → `paper.pdf`). Build files go
to a `.latex-editor-build/` folder, out of your way.

## Keyboard shortcuts

On macOS, use ⌘⌥ wherever the table says Ctrl+Alt, and ⌘⇧ for Ctrl+Shift.

| Action | Shortcut |
| --- | --- |
| Comment | Ctrl+Alt+M |
| Ask a question | Ctrl+Alt+Q |
| Outline something to write | Ctrl+Alt+O |
| Mark the selection deleted | Ctrl+Alt+D |
| Edit or insert a table | Ctrl+Alt+T |
| Find the cursor's spot in the PDF | Ctrl+Alt+J |
| Search all files | Ctrl+Shift+F |
| New window | Ctrl+Shift+N |
| Present from the start / from this page | F5 / Shift+F5 |
| Zoom the PDF | Ctrl + mouse wheel, or pinch |

In a presentation: → / Space / Page Down next, ← / Page Up back, a number + Enter to go to
that slide, G all slides, B black screen, S swap displays, Esc end.

## Working with co-authors

Comments and changes are written with the syntax of the
[`changes`](https://ctan.org/pkg/changes) package:

```latex
\added{new text}   \deleted{old text}   \replaced{new}{old}
\revnote[the sentence in question]{XL}{Do we need this?}
\revask[a robust kernel]{XL}{Which kernel, and why?}
\revoutline{XL}{Motivate the problem with a failure case}
```

Mike's supplies the definitions when it compiles, so you don't need to change your preamble.
If a co-author compiles elsewhere (Overleaf, their own TeX) before everything is accepted and
resolved, add these to the preamble:

```latex
\usepackage{changes}
\newcommand{\revnote}[3][]{#1\textcolor{red}{[#2: #3]}}
\newcommand{\revoutline}[2]{\textcolor{blue}{[To write (#1): #2]}}
\newcommand{\revask}[3][]{#1\textcolor{purple}{[Question (#2): #3]}}
```

## TeX packages

The app ships TeX Live 2026 with the classes and packages papers usually need: IEEE, ACM,
Elsevier, LNCS, REVTeX, biblatex, TikZ, algorithms and more. Compiles don't depend on what's
installed on your machine. When a compile stops on a missing package, **Install & recompile**
fixes it. ⚙ → **Manage TeX packages…** adds, updates or removes packages, or switches to your
system's TeX.

## Slides with videos and Rerun recordings

Videos should be MP4 (H.264) or WebM files inside the project folder; paths are relative to the
main file. Beamer's `\movie` options `autostart`, `loop` and `poster` are followed. During the
presentation, → starts a slide's video before moving on, clicking a video plays or pauses it,
and K plays or pauses the current one. Only the projector plays sound.

For Rerun, link a recording from the slide; its poster image shows until the viewer is ready:

```latex
\href{run:demo.rrd}{\includegraphics[width=\linewidth]{demo-poster}}
\href{run:demo.rrd?panels=time&pause}{...}              % options after "?"
\href{rerun+http://127.0.0.1:9876/proxy}{...}           % a live stream
```

`panels=` takes `time`, `blueprint`, `selection` and `top`, or `all` for the whole viewer (the
default shows the playback bar only); `play` or `pause` sets playback. The viewer fills the
poster's box, so make the poster as large as you want the viewer. Recordings from Rerun 0.23
or later work, up to about 4 GB.

## Building from source

Needs Node.js 20+ and, outside the desktop app, a TeX distribution with `latexmk`.

```bash
npm install
npm run dev -- /path/to/paper     # in your browser at http://127.0.0.1:5480
npm run electron:dev              # the desktop app
npm test                          # the tests
```

To package the desktop app (the bundled TeX comes from CTAN, or from an existing TeX Live with
`--from`):

```bash
npm run tex:build                 # → build/texlive
npm run dist:mac                  # → release/Mikes-<version>-{arm64,x64}.dmg
npm run dist:linux                # → release/Mikes-<version>-x86_64.AppImage
```

Pushing a `v*` tag builds both on GitHub Actions and publishes a release.

## License

AGPL-3.0 (see [LICENSE](LICENSE)). The LaTeX grammar in `web/src/lezer-latex/` comes from
[Overleaf](https://github.com/overleaf/overleaf) under AGPL-3.0, so the editor as a whole uses
the same license.
