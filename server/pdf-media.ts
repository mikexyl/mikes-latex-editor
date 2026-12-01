// Movies in a compiled PDF, for playing them in the presentation (web/src/present-media.ts).
// beamer's multimedia package (\movie) writes a /Movie annotation: pdf.js shows where it is, but
// not what it plays. Its dictionary (file, options) usually sits in a compressed object stream, so
// read the PDF's objects here: plain `N 0 obj` ones and those packed in /ObjStm streams.
import fs from 'node:fs/promises';
import zlib from 'node:zlib';

export type Movie = {
  /** As written in the PDF, relative to the main file's folder (or absolute, or a URL). */
  file: string;
  /** Show the first frame before it plays (multimedia's `poster`), instead of the slide's own poster. */
  poster: boolean;
  /** Play again from the start when it ends (`loop`, or `palindrome`). */
  loop: boolean;
  /** Start as soon as the slide is shown (`autostart`). */
  autostart: boolean;
  /** Show playback controls (`showcontrols`). */
  controls: boolean;
};

/** The PDF's objects by number: the text of each (a dictionary, array, ...), streams left out. */
export function pdfObjects(buf: Buffer): Map<number, string> {
  const s = buf.toString('latin1');
  const objs = new Map<number, string>();
  const re = /(\d+)\s+\d+\s+obj\b/g;
  for (let m: RegExpExecArray | null; (m = re.exec(s));) {
    const num = Number(m[1]);
    const bodyStart = m.index + m[0].length;
    const streamAt = s.indexOf('stream', bodyStart);
    const endAt = s.indexOf('endobj', bodyStart);
    if (endAt < 0) break;
    if (streamAt < 0 || streamAt > endAt) {
      objs.set(num, s.slice(bodyStart, endAt).trim());
      re.lastIndex = endAt;
      continue;
    }
    const dict = s.slice(bodyStart, streamAt);
    re.lastIndex = endAt;
    if (!/\/Type\s*\/ObjStm\b/.test(dict)) continue;
    // An object stream: "num offset" pairs, then the objects themselves from /First on.
    let start = streamAt + 'stream'.length;
    if (s[start] === '\r') start++;
    if (s[start] === '\n') start++;
    const len = Number(/\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict)?.[1]);
    const n = Number(/\/N\s+(\d+)/.exec(dict)?.[1]);
    const first = Number(/\/First\s+(\d+)/.exec(dict)?.[1]);
    if (!n || !Number.isFinite(first)) continue;
    let data: string;
    try {
      const raw = Number.isFinite(len) ? buf.subarray(start, start + len) : buf.subarray(start, s.indexOf('endstream', start));
      data = /\/FlateDecode/.test(dict) ? zlib.inflateSync(raw).toString('latin1') : raw.toString('latin1');
    } catch { continue; }
    const head = data.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const from = first + head[2 * i + 1];
      const to = i + 1 < n ? first + head[2 * i + 3] : data.length;
      if (!objs.has(head[2 * i])) objs.set(head[2 * i], data.slice(from, to).trim());
    }
  }
  return objs;
}

/** A PDF string literal's text: (..) with its escapes, or <hex>. */
function pdfString(tok: string): string {
  if (tok.startsWith('<')) {
    const hex = tok.slice(1, -1).replace(/\s/g, '');
    const bytes = Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex');
    return bytes[0] === 0xfe && bytes[1] === 0xff ? bytes.subarray(2).swap16().toString('utf16le') : bytes.toString('latin1');
  }
  return tok.slice(1, -1).replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_m, e: string) => (
    /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8))
      : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' } as Record<string, string>)[e] ?? e
  ));
}

/** The end of the PDF value starting at `i` (a string, hex string, dict, array, name, number, ...). */
function valueEnd(t: string, i: number): number {
  const c = t[i];
  if (c === '(') {
    let depth = 0;
    for (let j = i; j < t.length; j++) {
      if (t[j] === '\\') { j++; continue; }
      if (t[j] === '(') depth++;
      else if (t[j] === ')' && --depth === 0) return j + 1;
    }
    return t.length;
  }
  if (c === '<' && t[i + 1] === '<') {
    let j = i + 2;
    for (;;) {
      while (/\s/.test(t[j] ?? '')) j++;
      if (j >= t.length) return t.length;
      if (t[j] === '>' && t[j + 1] === '>') return j + 2;
      j = valueEnd(t, j);
    }
  }
  if (c === '<') return t.indexOf('>', i) + 1 || t.length;
  if (c === '[') {
    let j = i + 1;
    for (;;) {
      while (/\s/.test(t[j] ?? '')) j++;
      if (j >= t.length) return t.length;
      if (t[j] === ']') return j + 1;
      j = valueEnd(t, j);
    }
  }
  if (c === '/') { const m = /^\/[^\s/<>()[\]{}%]*/.exec(t.slice(i)); return i + m![0].length; }
  // A reference ("12 0 R"), a number, or a keyword (true, false, null).
  const m = /^(?:\d+\s+\d+\s+R\b|[^\s/<>()[\]{}%]+)/.exec(t.slice(i));
  return i + (m ? m[0].length : 1);
}

/** A dictionary's entries (its own, not nested ones'): key -> the value's text. */
function entries(dict: string): Map<string, string> {
  const out = new Map<string, string>();
  const t = dict.trim();
  if (!t.startsWith('<<')) return out;
  let i = 2;
  for (;;) {
    while (/\s/.test(t[i] ?? '')) i++;
    if (i >= t.length || (t[i] === '>' && t[i + 1] === '>')) return out;
    if (t[i] !== '/') { i = valueEnd(t, i); continue; }
    const keyEnd = valueEnd(t, i);
    const key = t.slice(i + 1, keyEnd);
    let v = keyEnd;
    while (/\s/.test(t[v] ?? '')) v++;
    const end = valueEnd(t, v);
    out.set(key, t.slice(v, end));
    i = end;
  }
}

const value = (dict: string, key: string) => entries(dict).get(key);

/** The movie annotations of a PDF, by pdf.js's annotation id ("15R"). */
export function moviesIn(buf: Buffer): Record<string, Movie> {
  const objs = pdfObjects(buf);
  const deref = (v: string | undefined) => {
    const r = v && /^(\d+)\s+\d+\s+R$/.exec(v);
    return r ? objs.get(Number(r[1])) : v;
  };
  // multimedia's autostart: a hidden button, named wid@<the movie's label>, that plays it on page open.
  const autostart = new Set<string>();
  for (const o of objs.values()) {
    if (!/\/Subtype\s*\/Widget/.test(o)) continue;
    const t = value(o, 'T');
    if (t?.startsWith('(') && pdfString(t).startsWith('wid@')) autostart.add(pdfString(t).slice(4));
  }
  const movies: Record<string, Movie> = {};
  for (const [num, o] of objs) {
    if (!/\/Subtype\s*\/Movie\b/.test(o)) continue;
    const movie = deref(value(o, 'Movie'));
    if (!movie) continue;
    // /F is a file name, or a file specification dictionary (/UF the Unicode name, /F the plain one).
    let f = deref(value(movie, 'F'));
    if (f?.startsWith('<<')) f = deref(value(f, 'UF')) ?? deref(value(f, 'F'));
    if (!f || !(f.startsWith('(') || f.startsWith('<'))) continue;
    const act = deref(value(o, 'A')) ?? '';
    const mode = value(act, 'Mode');
    const label = value(o, 'T');
    movies[`${num}R`] = {
      file: pdfString(f),
      poster: deref(value(movie, 'Poster')) === 'true',
      loop: mode === '/Repeat' || mode === '/Palindrome',
      autostart: !!label && autostart.has(pdfString(label)),
      controls: value(act, 'ShowControls') === 'true',
    };
  }
  return movies;
}

const cache = new Map<string, { mtime: number; movies: Record<string, Movie> }>();

/** The movies in the PDF at `pdf`, read once per compile. */
export async function pdfMovies(pdf: string): Promise<Record<string, Movie>> {
  const { mtimeMs } = await fs.stat(pdf);
  const hit = cache.get(pdf);
  if (hit && hit.mtime === mtimeMs) return hit.movies;
  const movies = moviesIn(await fs.readFile(pdf));
  cache.set(pdf, { mtime: mtimeMs, movies });
  return movies;
}
