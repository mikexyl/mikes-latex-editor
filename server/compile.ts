// Runs latexmk and turns the .log into a list of problems the UI can jump to.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { texEnv } from './tex.ts';

export const BUILD_DIR = '.latex-editor-build';
const TIMEOUT_MS = 180_000;

export type Problem = {
  level: 'error' | 'warning'; file: string | null; line: number | null; message: string;
  /** A LaTeX file (package or class) that wasn't found, e.g. `capt-of.sty`. */
  missingFile?: string;
};
export type CompileResult = { ok: boolean; pdf: boolean; durationMs: number; problems: Problem[]; output: string };

// One compile at a time per project; a request that arrives mid-compile waits for it, then runs.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Build output for a root document: one folder per source folder, so `paper/main.tex` and
 * `slides/main.tex` don't overwrite each other. Relative to the project root.
 */
export const buildDirFor = (main: string) => path.join(BUILD_DIR, path.dirname(main));
export const pdfPathFor = (root: string, main: string) =>
  path.join(root, buildDirFor(main), path.basename(main).replace(/\.tex$/, '.pdf'));

export async function compile(root: string, main: string): Promise<CompileResult> {
  const result = await compileFile(root, main, buildDirFor(main));
  await publishPdf(root, main).catch(() => {});
  return result;
}

/**
 * Copy the PDF next to the main .tex file (paper.tex -> paper.pdf), as running latexmk there
 * would leave it, so the project folder always has the latest build. Skipped when that copy is
 * already as new; copied to a temporary name first, so a viewer never reads half a file.
 */
async function publishPdf(root: string, main: string) {
  const built = await fs.stat(pdfPathFor(root, main)).catch(() => null);
  if (!built) return;
  const target = path.join(root, main.replace(/\.tex$/, '.pdf'));
  const old = await fs.stat(target).catch(() => null);
  if (old && old.mtimeMs >= built.mtimeMs && old.size === built.size) return;
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.copyFile(pdfPathFor(root, main), tmp);
  await fs.rename(tmp, target);
}

/**
 * Compile a .tex file (relative to root) into outDir (relative to root), queued with the rest.
 * LaTeX runs in `cwdDir` (relative to root; default: the file's own folder), like running
 * latexmk next to the file, so \includegraphics, \input and .bib paths resolve as usual.
 */
export function compileFile(
  root: string, file: string, outDir: string, env: NodeJS.ProcessEnv = {}, cwdDir = path.dirname(file),
): Promise<CompileResult> {
  const run = queue.then(() => runLatexmk(root, file, outDir, env, cwdDir));
  queue = run.catch(() => {});
  return run;
}

// Review markup (`changes` package syntax), so documents with tracked changes compile without that
// package and without editing the preamble. Injected before the document is read.
//
// Tracked changes (\added, \deleted, \replaced) are always drawn the editor's way, overriding any
// definitions in the document (papers often carry a copy of older ones that hide deletions), unless
// the document loads `changes`, which then draws them. Both sides of each suggestion show: additions
// in blue, deletions in red and struck through with ulem's \sout (loaded at the end of the preamble
// unless the document already has it). \sout fails on references and citations, so inside deletions
// those are boxed first.
//
// The other marks only take effect if nothing else defined them by \begin{document}. Comments are
// hidden. Note macros (the project's, \revnote by default, and \note from earlier versions) print
// \revnote{XL}{text} as a red [XL: text]; \revnote[paper text]{XL}{text}, a note about a selection,
// prints the paper text as usual first. Outlines, \revoutline{XL}{text}, print as a blue
// [To write (XL): text]. Questions, \revask{XL}{question} or \revask[paper text]{XL}{question},
// print the paper text as usual, then a purple [Question (XL): question].
const noteFallback = (name: string) =>
  `  \\providecommand\\${name}[3][]{#1\\ifdefined\\textcolor\\textcolor{red}{[#2: #3]}\\else[#2: #3]\\fi}%\n`;
const REF_COMMANDS = ['ref', 'pageref', 'eqref', 'autoref', 'nameref', 'cref', 'Cref', 'cpageref', 'Cpageref', 'label', 'url'];
const CITE_COMMANDS = ['cite', 'citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'parencite', 'textcite', 'autocite', 'footcite'];
const reviewFallbacks = (note: string) => String.raw`\makeatletter
\def\LE@ifchanges{\@ifpackageloaded{changes}}
\def\LE@refbox#1{\ifdefined#1\expandafter\LE@refbox@\csname LE@o\string#1\endcsname#1\fi}
\def\LE@refbox@#1#2{\DeclareCommandCopy#1#2\RenewDocumentCommand#2{sm}{\mbox{\IfBooleanTF{##1}{#1*{##2}}{#1{##2}}}}}
\def\LE@citebox#1{\ifdefined#1\expandafter\LE@citebox@\csname LE@o\string#1\endcsname#1\fi}
\def\LE@citebox@#1#2{\DeclareCommandCopy#1#2\RenewDocumentCommand#2{soom}{\mbox{\IfBooleanTF{##1}{\LE@cite{#1*}}{\LE@cite{#1}}{##2}{##3}{##4}}}}
\def\LE@cite#1#2#3#4{\IfValueTF{#3}{#1[#2][#3]{#4}}{\IfValueTF{#2}{#1[#2]{#4}}{#1{#4}}}}
\def\LE@protect{\ifdefined\sout\ifdefined\RenewDocumentCommand\ifdefined\DeclareCommandCopy
  ${REF_COMMANDS.map((c) => `\\LE@refbox\\${c}`).join('')}%
  ${CITE_COMMANDS.map((c) => `\\LE@citebox\\${c}`).join('')}%
\fi\fi\fi}
\def\LE@sout#1{\ifdefined\sout\sout{#1}\else#1\fi}
\def\LE@add#1{\ifdefined\textcolor\textcolor{blue}{#1}\else#1\fi}
\def\LE@del#1{{\LE@protect\ifdefined\textcolor\textcolor{red}{\LE@sout{#1}}\else\LE@sout{#1}\fi}}
\def\LE@track{\LE@ifchanges{}{%
  \DeclareRobustCommand\added[2][]{\LE@add{##2}}%
  \DeclareRobustCommand\deleted[2][]{\LE@del{##2}}%
  \DeclareRobustCommand\replaced[3][]{\LE@add{##2}\LE@del{##3}}}}
\ifdefined\AddToHook
  \AddToHook{begindocument/before}{\LE@ifchanges{}{\@ifpackageloaded{ulem}{}{\IfFileExists{ulem.sty}{\RequirePackage[normalem]{ulem}}{}}}}%
  \AddToHook{begindocument/end}{\LE@track}%
\else\AtBeginDocument{\LE@track}\fi
\makeatother
\AtBeginDocument{%
  \providecommand\highlight[2][]{#2}%
  \providecommand\comment[2][]{}%
  \providecommand\revoutline[2]{\ifdefined\textcolor\textcolor{blue}{[To write (#1): #2]}\else[To write (#1): #2]\fi}%
  \providecommand\revask[3][]{#1\ifdefined\textcolor\textcolor{purple}{[Question (#2): #3]}\else[Question (#2): #3]\fi}%
` + [...new Set([note, 'note'])].map(noteFallback).join('') + `}
`;

/** Each project's note macro (without backslash), as the editor is configured for it. */
const noteMacros = new Map<string, string>();
export function setNoteMacro(root: string, name: unknown) {
  if (typeof name === 'string' && /^[A-Za-z]+$/.test(name)) noteMacros.set(root, name);
}
const FALLBACK_FILE = 'latex-editor-review.tex';

// Extra latexmk rules. glossaries: \makeglossaries writes .glo/.acn files that makeindex turns into
// the .gls/.acr the next LaTeX run prints (what the makeglossaries script does, without needing
// Perl modules or the script itself). Run inside the output folder: TeX's safety settings stop
// makeindex writing to absolute paths.
const RC_FILE = 'latexmkrc';
const LATEXMK_RC = `
add_cus_dep('glo', 'gls', 0, 'glossary_makeindex');
add_cus_dep('acn', 'acr', 0, 'acronym_makeindex');
sub glossary_makeindex { return run_makeindex($_[0], 'glo', 'gls', 'glg'); }
sub acronym_makeindex { return run_makeindex($_[0], 'acn', 'acr', 'alg'); }
sub run_makeindex {
  my ($base, $in, $out, $log) = @_;
  my ($name, $dir) = fileparse($base);
  my $cwd = getcwd();
  chdir $dir;
  my $ret = system('makeindex', '-q', '-s', "$name.ist", '-t', "$name.$log", '-o', "$name.$out", "$name.$in");
  chdir $cwd;
  return $ret;
}
$clean_ext .= ' acr acn alg glo gls glg ist';
`;

/**
 * A file in a subfolder (ral-round1/response.tex) also finds .sty/.cls/.bib/.bst files kept at the
 * top of the project, as on Overleaf. Its own folder still comes first, and the trailing separator
 * keeps TeX's usual places after these.
 */
function searchPaths(root: string, cwd: string): NodeJS.ProcessEnv {
  if (path.resolve(cwd) === path.resolve(root)) return {};
  const base = texEnv();
  const add = (name: string) => `.${path.delimiter}${root}${path.delimiter}${base[name] ?? ''}`;
  return { TEXINPUTS: add('TEXINPUTS'), BIBINPUTS: add('BIBINPUTS'), BSTINPUTS: add('BSTINPUTS') };
}

async function runLatexmk(root: string, main: string, outDir: string, env: NodeJS.ProcessEnv, cwdDir: string): Promise<CompileResult> {
  const start = Date.now();
  const cwd = path.join(root, cwdDir);
  const outAbs = path.join(root, outDir);
  await fs.mkdir(outAbs, { recursive: true });
  await fs.writeFile(path.join(root, BUILD_DIR, FALLBACK_FILE), reviewFallbacks(noteMacros.get(root) ?? 'revnote'));
  await fs.writeFile(path.join(root, BUILD_DIR, RC_FILE), LATEXMK_RC);
  const jobname = path.basename(main).replace(/\.tex$/, '');
  // Paths given to TeX are relative to cwd (TeX doesn't cope with spaces in paths).
  const rel = (p: string) => path.relative(cwd, p).split(path.sep).join('/') || '.';
  const args = [
    '-r', rel(path.join(root, BUILD_DIR, RC_FILE)), '-pdf', '-synctex=1', '-interaction=nonstopmode', '-file-line-error', `-outdir=${rel(outAbs)}`,
    `-jobname=${jobname}`, '-usepretex', `-pretex=\\input{${rel(path.join(root, BUILD_DIR, FALLBACK_FILE))}}`,
    rel(path.join(root, main)),
  ];
  const runOnce = (extra: string[]) => new Promise<{ code: number | null; text: string }>((resolve) => {
    const child = spawn('latexmk', [...extra, ...args], { cwd, env: { ...texEnv(), ...searchPaths(root, cwd), ...env } });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    const timer = setTimeout(() => { text += '\n[latex-editor] compile timed out, killed\n'; child.kill('SIGKILL'); }, TIMEOUT_MS);
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, text: text + `\n${err.message}\n` }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, text }); });
  });
  let output = await runOnce([]);
  // latexmk doesn't rerun after a failed compile if no source file changed, and just repeats the old
  // error. But the cause may have been fixed outside the sources (a package installed, a figure
  // added), so force one fresh run in that case.
  if (output.code !== 0 && /gave an error in previous invocation|All targets .* are up-to-date/.test(output.text)) {
    output = await runOnce(['-g']);
  }

  const stem = path.basename(main).replace(/\.tex$/, '');
  const logPath = path.join(outAbs, `${stem}.log`);
  const log = existsSync(logPath) ? await fs.readFile(logPath, 'latin1') : '';
  const problems = parseLog(log, root, cwd);
  if (output.code === -1) problems.unshift({ level: 'error', file: null, line: null, message: 'Could not run latexmk. Is TeX installed and on PATH?' });

  return {
    ok: output.code === 0 && !problems.some((p) => p.level === 'error'),
    pdf: existsSync(path.join(outAbs, `${stem}.pdf`)),
    durationMs: Date.now() - start,
    problems,
    output: output.text.slice(-20_000),
  };
}

/** A path from the log (relative to the folder LaTeX ran in) as a project-relative path. */
function normalize(file: string, root: string, cwd: string): string {
  const abs = path.resolve(cwd, file);
  return path.relative(root, abs).split(path.sep).join('/');
}

const MISSING = /File `([^']+)\.(sty|cls)' not found/;

export function parseLog(log: string, root: string, cwd: string = root): Problem[] {
  const problems: Problem[] = [];
  const seen = new Set<string>();
  const add = (p: Problem) => {
    const key = `${p.level}|${p.file}|${p.line}|${p.message}`;
    if (!seen.has(key)) { seen.add(key); problems.push(p); }
  };
  const lines = log.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // -file-line-error format: ./sections/intro.tex:12: Undefined control sequence.
    const err = /^(\.?\/?[^:\s][^:]*\.(?:tex|sty|cls|bbl|aux)):(\d+): (.*)$/.exec(l);
    if (err) {
      const missing = MISSING.exec(err[3]);
      add({
        level: 'error', file: normalize(err[1], root, cwd), line: Number(err[2]), message: err[3].trim(),
        ...(missing ? { missingFile: `${missing[1]}.${missing[2]}` } : {}),
      });
      continue;
    }
    if (l.startsWith('! ')) {
      const message = l.slice(2).trim();
      // Smaller TeX installs lack many packages. The UI offers to install the missing one (or
      // says how). The TeX Live package is usually named like the file, but not always.
      const missing = MISSING.exec(message);
      if (missing) {
        add({ level: 'error', file: null, line: null, message: `Missing LaTeX package "${missing[1]}" (${missing[1]}.${missing[2]} not found).`, missingFile: `${missing[1]}.${missing[2]}` });
        continue;
      }
      add({ level: 'error', file: null, line: null, message });
      continue;
    }
    const warn = /^(?:LaTeX|Package (\S+)) Warning: (.*)$/.exec(l);
    if (warn) {
      // Warnings wrap at 79 columns; join continuation lines until a blank line.
      let msg = warn[2];
      while (i + 1 < lines.length && lines[i + 1].trim() !== '' && !/Warning:|^\(|^!/.test(lines[i + 1])) {
        msg += ' ' + lines[++i].trim();
      }
      msg = msg.replace(/^\(\S+\)\s*/, '');
      const m = /on input line (\d+)\.?/.exec(msg);
      add({
        level: 'warning',
        file: null, // the log does not reliably say which file the line belongs to, so don't guess
        line: m ? Number(m[1]) : null,
        message: (warn[1] ? `[${warn[1]}] ` : '') + msg.replace(/\s*on input line \d+\.?/, '').trim(),
      });
    }
  }
  return problems;
}
