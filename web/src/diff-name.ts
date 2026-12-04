// Where "Save diff PDF" puts the latexdiff PDF; shared by the server (which writes it) and the page.

/**
 * Next to the main file, named after it and the commit: `paper/main.tex` against `1a2b3c4d…` →
 * `paper/main-diff-1a2b3c4.pdf` (project-relative, `/`-separated like the main file's path).
 */
export function diffSaveName(main: string, rev: string): string {
  const slash = main.lastIndexOf('/');
  const dir = slash >= 0 ? main.slice(0, slash + 1) : '';
  const stem = main.slice(slash + 1).replace(/\.tex$/i, '');
  return `${dir}${stem}-diff-${rev.slice(0, 7).replace(/[^0-9a-z]/gi, '-')}.pdf`;
}
