# Mike's Quill

**Read, review and present your LaTeX, the way it looks in print.**

A desktop LaTeX editor for macOS and Linux. Open the folder your paper is in: no account, no
cloud, no new file format.

**[Download](https://github.com/mikexyl/mikes-latex-editor/releases)**

---

## Visual mode: the paper, not the markup

![Visual mode next to the PDF](docs/screenshot.png)

Headings, math, figures, TikZ, tables and citations show the way they print, across all your
`\input` files. Click anything to edit its LaTeX. Source mode is one click away.

## Review where the paper lives

Track changes, comments and questions for co-authors, like a word processor, but saved as
plain LaTeX in your `.tex` files. They travel through git, email and Overleaf. A review panel
accepts or resolves them one by one or all at once, and **Save diff PDF** makes the latexdiff
file a revision needs. The **Git** tab commits your changes and pulls and pushes co-authors' work,
with no terminal needed.

## Present Beamer slides, with live demos

![A Rerun recording playing live on a slide, then rotated by dragging](docs/presenting.gif)

Slides on the projector, with a presenter view on your screen: notes, next slide and timer.

- **Videos play right on the slide**: `\href{run:clip.mp4}{\includegraphics{poster}}`
- **[Rerun](https://rerun.io) recordings run live**: `\href{run:demo.rrd}{\includegraphics{poster}}`.
  Rotate the 3D view and scrub the timeline in front of the audience, or drive it from your own
  screen.

## TeX included

A full TeX Live ships with the app. A missing package? One click installs it and recompiles.

---

## Get started

1. Download the `.dmg` (macOS) or AppImage (Linux) from
   [Releases](https://github.com/mikexyl/mikes-latex-editor/releases).
2. **macOS:** right-click the app → **Open** the first time (it isn't notarized).
   **Linux:** `chmod +x` the AppImage; Ubuntu 22.04+ also needs `sudo apt install libfuse2`.
3. Open your paper's folder and click **Compile**.

## Build from source

```bash
npm install
npm run electron:dev    # the desktop app
npm run dist:linux      # or dist:mac, after npm run tex:build
```

AGPL-3.0, see [LICENSE](LICENSE). The LaTeX grammar in `web/src/lezer-latex/` comes from
[Overleaf](https://github.com/overleaf/overleaf).
