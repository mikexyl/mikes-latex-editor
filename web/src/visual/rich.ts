// Macros that format text, shown the way the PDF prints them: \TODO defined as
// \textcolor{red}{\textbf{[TODO]}}\xspace reads as a bold red "[TODO]", pbyp's \QuestionRevB{M1}
// as a colored bold "R2.M1". No CSS here (unit-testable); widgets.ts turns runs into DOM.
import type { Macros } from './macros.ts';

export type Run = { text: string; bold?: boolean; italic?: boolean; tt?: boolean; sc?: boolean; underline?: boolean; color?: string };
type Style = Omit<Run, 'text'>;

/** Number of arguments a macro body takes (highest #n), as \newcommand's [n] would say. */
export const argCount = (body: string) => Math.max(0, ...[...body.matchAll(/#(\d)/g)].map((m) => Number(m[1])));

/** The balanced {...} group starting at tex[i] (after spaces), or null. */
function group(tex: string, i: number): { body: string; end: number } | null {
  while (/\s/.test(tex[i] ?? '')) i++;
  if (tex[i] !== '{') return null;
  let depth = 0;
  for (let k = i; k < tex.length; k++) {
    if (tex[k] === '\\') { k++; continue; }
    if (tex[k] === '{') depth++;
    else if (tex[k] === '}' && --depth === 0) return { body: tex.slice(i + 1, k), end: k + 1 };
  }
  return null;
}

/** xstring's \IfEqCase{value}{{a}{..}{b}{..}}[otherwise], with a value known by now. */
function ifEqCase(tex: string): string {
  for (let i = tex.indexOf('\\IfEqCase'); i >= 0; i = tex.indexOf('\\IfEqCase', i + 1)) {
    const value = group(tex, i + 9);
    const cases = value && group(tex, value.end);
    if (!value || !cases) continue;
    let end = cases.end;
    let otherwise = '';
    const opt = /^\s*\[/.exec(tex.slice(end));
    if (opt) {
      let depth = 0;
      let k = end + opt[0].length - 1;
      for (; k < tex.length; k++) {
        if (tex[k] === '{') depth++;
        else if (tex[k] === '}') depth--;
        else if (tex[k] === ']' && depth === 0) break;
      }
      otherwise = tex.slice(end + opt[0].length, k);
      end = k + 1;
    }
    let result: string | null = null;
    for (let at = 0; result === null;) {
      const key = group(cases.body, at);
      const val = key && group(cases.body, key.end);
      if (!key || !val) break;
      if (key.body.trim() === value.body.trim()) result = val.body;
      at = val.end;
    }
    tex = tex.slice(0, i) + (result ?? otherwise) + tex.slice(end);
  }
  return tex;
}

/**
 * The text a call to the macro `name` with `args` stands for, with the project's macros expanded
 * (also ones with arguments, and kvoptions' option values such as \pbyp@revAcol).
 */
export function expandCall(name: string, args: string[], macros: Macros): string | null {
  const body = macros[`\\${name}`];
  if (body === undefined) return null;
  return expandTex(body.replace(/#(\d)/g, (_, n: string) => args[Number(n) - 1] ?? ''), macros);
}

/** TeX with the project's macros expanded (bounded), or null if it grows out of hand. */
export function expandTex(tex: string, macros: Macros): string | null {
  for (let pass = 0; pass < 8; pass++) {
    let next = ifEqCase(tex.replace(/\\xspace\b\s*/g, ''));
    let out = '';
    let i = 0;
    for (const m of next.matchAll(/\\([A-Za-z@]+)/g)) {
      if (m.index! < i) continue;
      const def = macros[`\\${m[1]}`];
      if (def === undefined) continue;
      const n = argCount(def);
      const got: string[] = [];
      let end = m.index! + m[0].length;
      for (let k = 0; k < n; k++) {
        const g = group(next, end);
        if (!g) break;
        got.push(g.body);
        end = g.end;
      }
      if (got.length < n) continue;
      out += next.slice(i, m.index) + def.replace(/#(\d)/g, (_, d: string) => got[Number(d) - 1] ?? '');
      i = end;
    }
    next = out + next.slice(i);
    if (next === tex) break;
    tex = next;
    if (tex.length > 2000) return null;
  }
  return tex;
}

const SWITCHES: Record<string, Style> = {
  bfseries: { bold: true }, bf: { bold: true }, itshape: { italic: true }, it: { italic: true },
  em: { italic: true }, slshape: { italic: true }, ttfamily: { tt: true }, tt: { tt: true }, scshape: { sc: true },
  upshape: { italic: false }, mdseries: { bold: false }, normalfont: { bold: false, italic: false, tt: false, sc: false },
};
const WRAPPERS: Record<string, Style> = {
  textbf: { bold: true }, textit: { italic: true }, emph: { italic: true }, textsl: { italic: true },
  texttt: { tt: true }, textsc: { sc: true }, underline: { underline: true }, textup: { italic: false },
  textmd: { bold: false }, textrm: {}, textsf: {}, textnormal: { bold: false, italic: false }, mbox: {}, text: {},
};
/** Commands that print nothing worth showing (sizes are left to the surrounding text). */
const IGNORED = new Set([
  'relax', 'protect', 'unskip', 'leavevmode', 'ignorespaces', 'normalsize', 'small', 'footnotesize',
  'scriptsize', 'tiny', 'large', 'Large', 'LARGE', 'huge', 'Huge', 'sffamily', 'rmfamily', 'selectfont',
]);
const CHARS: Record<string, string> = {
  '%': '%', '&': '&', '_': '_', '$': '$', '#': '#', '{': '{', '}': '}', ' ': ' ', ',': ' ', ';': ' ',
  '!': '', '@': '', '/': '', '-': '',
};
const WORDS: Record<string, string> = {
  ldots: '…', dots: '…', textellipsis: '…', textendash: '–', textemdash: '—', S: '§', P: '¶',
  copyright: '©', textdegree: '°', checkmark: '✓', LaTeX: 'LaTeX', TeX: 'TeX', quad: ' ', qquad: '  ',
  textbackslash: '\\', textbar: '|', textless: '<', textgreater: '>',
};

/**
 * Styled runs for formatted text (\textbf, \textcolor, {\bfseries ..}, \color, symbols), or null
 * if it has anything else (math, unknown commands, leftover #), which then stays as source.
 */
export function richRuns(tex: string): Run[] | null {
  const runs: Run[] = [];
  const push = (text: string, s: Style) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && JSON.stringify({ ...last, text: '' }) === JSON.stringify({ ...s, text: '' })) last.text += text;
    else runs.push({ ...s, text });
  };
  const parse = (src: string, outer: Style): boolean => {
    const style: Style = { ...outer };
    for (let i = 0; i < src.length;) {
      const c = src[i];
      if (c === '$' || c === '#' || c === '^' || c === '_' || c === '&') return false;
      if (c === '%') { i = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i) + 1; continue; }
      if (c === '{') {
        const g = group(src, i);
        if (!g || !parse(g.body, style)) return false;
        i = g.end;
        continue;
      }
      if (c === '}') return false;
      if (c === '~') { push(' ', style); i++; continue; }
      if (c !== '\\') {
        const m = /^[^\\{}$#^_&%~]+/.exec(src.slice(i))!;
        push(m[0].replace(/\s+/g, ' ').replace(/``|''/g, (q) => (q === '``' ? '“' : '”')).replace(/---|--/g, (d) => (d === '---' ? '—' : '–')), style);
        i += m[0].length;
        continue;
      }
      const sym = src[i + 1] ?? '';
      if (sym in CHARS) { push(CHARS[sym], style); i += 2; continue; }
      const name = /^[A-Za-z@]+/.exec(src.slice(i + 1))?.[0];
      if (!name) return false;
      i += 1 + name.length;
      const skipSpace = () => { while (/[ \t]/.test(src[i] ?? '')) i++; };
      if (name in SWITCHES) { Object.assign(style, SWITCHES[name]); skipSpace(); continue; }
      if (IGNORED.has(name)) { skipSpace(); continue; }
      if (name in WORDS) { push(WORDS[name], style); skipSpace(); continue; }
      if (name in WRAPPERS) {
        const g = group(src, i);
        if (!g || !parse(g.body, { ...style, ...WRAPPERS[name] })) return false;
        i = g.end;
        continue;
      }
      if (name === 'textcolor' || name === 'color') {
        const spec = group(src, i);
        if (!spec) return false;
        const color = xcolor(spec.body) ?? style.color;
        i = spec.end;
        if (name === 'color') { style.color = color; continue; }
        const g = group(src, i);
        if (!g || !parse(g.body, { ...style, color })) return false;
        i = g.end;
        continue;
      }
      return false;
    }
    return true;
  };
  if (!parse(tex, {})) return null;
  // Trim the ends (macro bodies often end in a space or \xspace).
  if (runs.length) {
    runs[0].text = runs[0].text.replace(/^\s+/, '');
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, '');
  }
  const out = runs.filter((r) => r.text);
  return out.length ? out : null;
}

export const runsText = (runs: Run[]) => runs.map((r) => r.text).join('');
/** True if any run looks different from plain text. */
export const styled = (runs: Run[]) => runs.some((r) => r.bold || r.italic || r.tt || r.sc || r.underline || r.color);

// xcolor's base colors and the dvipsnames option (most papers that name colors load it).
const BASE: Record<string, string> = {
  red: '#ff0000', green: '#00ff00', blue: '#0000ff', cyan: '#00ffff', magenta: '#ff00ff', yellow: '#ffff00',
  black: '#000000', white: '#ffffff', gray: '#808080', darkgray: '#404040', lightgray: '#bfbfbf',
  brown: '#bf8040', lime: '#bfff00', olive: '#808000', orange: '#ff8000', pink: '#ffbfbf', purple: '#bf0040',
  teal: '#008080', violet: '#800080',
  Apricot: '#fbb982', Aquamarine: '#00b5be', Bittersweet: '#c04f17', Black: '#221e1f', Blue: '#2d2f92',
  BlueGreen: '#00b3b8', BlueViolet: '#473992', BrickRed: '#b6321c', Brown: '#792500', BurntOrange: '#f7921d',
  CadetBlue: '#74729a', CarnationPink: '#f282b4', Cerulean: '#00a2e3', CornflowerBlue: '#41b0e4', Cyan: '#00aeef',
  Dandelion: '#fdbc42', DarkOrchid: '#a4538a', Emerald: '#00a99d', ForestGreen: '#009b55', Fuchsia: '#8c368c',
  Goldenrod: '#ffdf42', Gray: '#949698', Green: '#00a64f', GreenYellow: '#dfe674', JungleGreen: '#00a99a',
  Lavender: '#f49ec4', LimeGreen: '#8dc73e', Magenta: '#ec008c', Mahogany: '#a9341f', Maroon: '#af3235',
  Melon: '#f89e7b', MidnightBlue: '#006795', Mulberry: '#a93c93', NavyBlue: '#006eb8', OliveGreen: '#3c8031',
  Orange: '#f58137', OrangeRed: '#ed135a', Orchid: '#af72b0', Peach: '#f7965a', Periwinkle: '#7977b8',
  PineGreen: '#008b72', Plum: '#92268f', ProcessBlue: '#00b0f0', Purple: '#99479b', RawSienna: '#974006',
  Red: '#ed1b23', RedOrange: '#f26035', RedViolet: '#a1246b', Rhodamine: '#ef559f', RoyalBlue: '#0071bc',
  RoyalPurple: '#613f99', RubineRed: '#ed017d', Salmon: '#f69289', SeaGreen: '#3fbc9d', Sepia: '#671800',
  SkyBlue: '#46c5dd', SpringGreen: '#c6dc67', Tan: '#da9d76', TealBlue: '#00aeb3', Thistle: '#d883b7',
  Turquoise: '#00b4ce', Violet: '#58429b', VioletRed: '#ef58a0', White: '#ffffff', WildStrawberry: '#ee2967',
  Yellow: '#fff200', YellowGreen: '#98cc70', YellowOrange: '#faa21a',
};

const hex = (c: string) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** CSS color for an xcolor expression like `NavyBlue`, `red!60` or `blue!30!black`, or null. */
export function xcolor(spec: string): string | null {
  const parts = spec.trim().split('!').map((p) => p.trim());
  let color = BASE[parts[0]];
  if (!color) return null;
  for (let k = 1; k < parts.length; k += 2) {
    const pct = Number(parts[k]);
    const other = BASE[parts[k + 1] || 'white'];
    if (!Number.isFinite(pct) || !other) return null;
    const a = hex(color), b = hex(other);
    color = toHex(a.map((v, j) => (v * pct + b[j] * (100 - pct)) / 100));
  }
  return color;
}
