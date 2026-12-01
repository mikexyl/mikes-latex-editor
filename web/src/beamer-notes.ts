// Speaker notes for the presenter view, read from the source: each frame's \note{...}s, and which
// PDF pages each frame became (from SyncTeX). This works without beamer's "show notes" options,
// which most decks don't set.

export type Frame = { file: string; begin: number; end: number; notes: string[] };

/** The text with % comments blanked out, keeping every line (and so line numbers) in place. */
function stripComments(text: string): string {
  return text.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, (_m, a: string, b: string) => a + b);
}

/** From `open` (a "{"), the index just after its matching "}", or -1. */
function group(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** The frames in a file (1-based line ranges) and the notes that belong to each. */
export function framesWithNotes(file: string, text: string): Frame[] {
  const src = stripComments(text);
  const lineAt = (() => {
    const starts = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
    return (pos: number) => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
      return lo + 1;
    };
  })();
  const frames: Frame[] = [];
  const re = /\\begin\s*\{frame\}|\\end\s*\{frame\}|\\note\b/g;
  let open: Frame | null = null;
  for (let m: RegExpExecArray | null; (m = re.exec(src));) {
    if (m[0].startsWith('\\begin')) {
      open = { file, begin: lineAt(m.index), end: lineAt(m.index), notes: [] };
      frames.push(open);
    } else if (m[0].startsWith('\\end')) {
      if (open) { open.end = lineAt(m.index); open = null; }
    } else {
      // \note<overlay>[options]{text}
      let i = m.index + m[0].length;
      const skip = () => { while (/\s/.test(src[i] ?? '')) i++; };
      skip();
      if (src[i] === '<') { const j = src.indexOf('>', i); if (j < 0) continue; i = j + 1; skip(); }
      let item = false;
      if (src[i] === '[') { const j = src.indexOf(']', i); if (j < 0) continue; item = /\bitem\b/.test(src.slice(i, j)); i = j + 1; skip(); }
      if (src[i] !== '{') continue;
      const close = group(src, i);
      if (close < 0) continue;
      const note = src.slice(i + 1, close - 1).trim();
      re.lastIndex = close;
      // Inside a frame it's that frame's; after one (beamer's usual place too) it's the last frame's.
      const owner = open ?? frames[frames.length - 1];
      if (owner && note) owner.notes.push(item ? `\\item ${note}` : note);
    }
  }
  return frames;
}

/**
 * The frame each page (1-based index; [0] unused) came from. SyncTeX places a frame's output at
 * lines inside it (beamer reads the body as an argument, so mostly its \end{frame} line), and only
 * on its first page when a line shows on several (overlays): pages without lines of their own
 * continue the frame before.
 */
export function pageFrames(
  pageMap: { pages: number; files: Record<string, [number, number][]> },
  frames: Frame[],
): (Frame | null)[] {
  const votes: Map<Frame, number>[] = Array.from({ length: pageMap.pages + 1 }, () => new Map());
  for (const [file, pairs] of Object.entries(pageMap.files)) {
    const mine = frames.filter((f) => f.file === file);
    if (!mine.length) continue;
    for (const [line, page] of pairs) {
      const f = mine.find((fr) => fr.begin <= line && line <= fr.end);
      if (f && votes[page]) votes[page].set(f, (votes[page].get(f) ?? 0) + 1);
    }
  }
  const out: (Frame | null)[] = [null];
  let last: Frame | null = null;
  for (let p = 1; p <= pageMap.pages; p++) {
    const best = [...votes[p]].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (best) last = best;
    out.push(last);
  }
  return out;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** A note's LaTeX as easy-to-read HTML: lists, bold and italics kept, other markup dropped. */
export function noteHtml(tex: string): string {
  let s = tex;
  // Formatting with an argument: keep the text, shown as such where it matters.
  const wrap = (cmds: string, tag: string) => {
    const re = new RegExp(`\\\\(?:${cmds})\\s*\\{`, 'g');
    for (let m: RegExpExecArray | null; (m = re.exec(s));) {
      const end = group(s, m.index + m[0].length - 1);
      if (end < 0) break;
      const inner = s.slice(m.index + m[0].length, end - 1);
      s = `${s.slice(0, m.index)}\u0001${tag}\u0002${inner}\u0001/${tag}\u0002${s.slice(end)}`;
      re.lastIndex = m.index;
    }
  };
  wrap('textbf|bfseries|alert|structure', 'b');
  wrap('emph|textit|itshape', 'i');
  s = s
    .replace(/\\begin\s*\{(?:itemize|enumerate|description)\}/g, '')
    .replace(/\\end\s*\{(?:itemize|enumerate|description)\}/g, '')
    .replace(/\\item\s*(?:\[[^\]]*\])?/g, '\n\u0003')
    .replace(/\\\\(?:\[[^\]]*\])?/g, '\n')
    .replace(/\\(?:par|newline)\b/g, '\n')
    .replace(/~/g, ' ')
    .replace(/---/g, '—').replace(/--/g, '–')
    .replace(/``|''/g, '"')
    .replace(/\\([%&$#_{}])/g, '$1')
    // Other commands: \cmd{text} keeps the text, a bare \cmd goes.
    .replace(/\\[a-zA-Z]+\*?\s*(?:\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '');
  const html = escapeHtml(s)
    .replace(/\u0001(\/?[bi])\u0002/g, '<$1>');
  const lines = html.split(/\n\s*\n|\n/).map((l) => l.trim()).filter(Boolean);
  return lines.map((l) => (l.startsWith('\u0003')
    ? `<li>${l.slice(1).trim()}</li>`
    : `<p>${l}</p>`)).join('').replace(/(<li>.*?<\/li>)+/g, (m) => `<ul>${m}</ul>`);
}
