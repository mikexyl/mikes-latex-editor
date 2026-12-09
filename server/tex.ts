// Which TeX the editor runs, and managing its packages.
//
// The desktop app ships its own TeX Live (the "base", read-only inside the app) and keeps a
// writable "user layer" next to its data, where packages installed from the app go. Compiles see
// only those two layers: no system TeX tree and no ~/Library/texmf or ~/texmf, so a project
// builds the same on every machine the app runs on. Without a bundled base (the browser version)
// the system's TeX is used as-is.
import fs from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export type TexMode = 'bundled' | 'system';

type Config = {
  /** Root of the bundled TeX Live (holds bin/, texmf-dist/, tlpkg/), or null. */
  base: string | null;
  /** Writable folder for the user layer and its settings, or null. */
  userDir: string | null;
  mode: TexMode;
};

let cfg: Config = { base: null, userDir: null, mode: 'system' };

// Where GUI-launched apps often don't look: the usual TeX and Homebrew locations.
const EXTRA_PATH = ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/texbin', '/usr/bin', '/bin'];

const settingsFile = () => (cfg.userDir ? path.join(cfg.userDir, 'settings.json') : null);

export async function configureTex(opts: { base: string | null; userDir: string | null }) {
  const base = opts.base && existsSync(path.join(opts.base, 'texmf-dist')) ? path.resolve(opts.base) : null;
  cfg = { base, userDir: opts.userDir ? path.resolve(opts.userDir) : null, mode: base ? 'bundled' : 'system' };
  const file = settingsFile();
  if (base && file) {
    try {
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      if (saved.mode === 'system' || saved.mode === 'bundled') cfg.mode = saved.mode;
    } catch { /* first run */ }
  }
}

export async function setTexMode(mode: TexMode) {
  if (mode === 'bundled' && !cfg.base) throw new Error('this build has no bundled TeX');
  cfg.mode = mode;
  const file = settingsFile();
  if (file) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ mode }, null, 2));
  }
}

/** The bundled TeX's binaries folder for this machine (e.g. bin/universal-darwin). */
function baseBin(base: string): string | null {
  const want = process.platform === 'darwin' ? ['universal-darwin', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-darwin`]
    : process.platform === 'linux' ? [process.arch === 'arm64' ? 'aarch64-linux' : 'x86_64-linux'] : [];
  let have: string[] = [];
  try { have = readdirSync(path.join(base, 'bin')); } catch { return null; }
  const dir = want.find((w) => have.includes(w));
  return dir ? path.join(base, 'bin', dir) : null;
}

/** The bundled TeX's binaries folder, whether or not it's the TeX in use; null if there's none. */
export const bundledBin = () => (cfg.base ? baseBin(cfg.base) : null);

const usingBundled = () => cfg.mode === 'bundled' && cfg.base !== null && cfg.userDir !== null;
const userTree = () => path.join(cfg.userDir!, 'texmf');

const mergePath = (first: string[], rest: string | undefined) =>
  [...new Set([...first, ...(rest ?? '').split(path.delimiter), ...EXTRA_PATH])].filter(Boolean).join(path.delimiter);

/** Environment for running TeX programs (latexmk, synctex, latexdiff, tlmgr). */
export function texEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (!usingBundled()) {
    env.PATH = mergePath([], env.PATH);
    return env;
  }
  const base = cfg.base!;
  const bin = baseBin(base);
  // Perl, git and tar still come from the system; TeX comes only from the bundle.
  env.PATH = mergePath(bin ? [bin] : [], env.PATH);
  for (const v of ['TEXMFCNF', 'TEXMFDIST', 'TEXMFMAIN', 'TEXMFSYSVAR', 'TEXMFSYSCONFIG', 'TEXMFAUXTREES', 'TEXMFDOTDIR']) delete env[v];
  env.TEXMFHOME = userTree();
  env.TEXMFVAR = path.join(cfg.userDir!, 'texmf-var');
  env.TEXMFCONFIG = path.join(cfg.userDir!, 'texmf-config');
  // The default would be the folder next to the base (outside the app); keep it inside.
  env.TEXMFLOCAL = path.join(base, 'texmf-local');
  return env;
}

// ---------- status ----------

export type TexStatus = {
  mode: TexMode;
  bundled: boolean; // this build has a bundled TeX
  manageable: boolean; // packages can be installed from the app
  version: string | null; // e.g. "TeX Live 2026"
  latexmk: string | null; // the latexmk that compiles will run
  userLayer: string | null;
};

type Run = { code: number | null; stdout: string; stderr: string };

function run(cmd: string, args: string[], timeoutMs = 60_000): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: os.homedir(), env: texEnv() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/** Where a program is found on the TeX PATH. */
function which(name: string): string | null {
  for (const dir of (texEnv().PATH ?? '').split(path.delimiter)) {
    const p = path.join(dir, name);
    if (dir && existsSync(p)) return p;
  }
  return null;
}

function baseVersion(): string | null {
  try {
    const text = readFileSync(path.join(cfg.base!, 'release-texlive.txt'), 'utf8');
    const m = /version (\d{4})/.exec(text);
    return m ? `TeX Live ${m[1]}` : null;
  } catch { return null; }
}

export async function texStatus(): Promise<TexStatus> {
  const bundled = usingBundled();
  let version = bundled ? baseVersion() : null;
  if (!bundled) {
    const r = await run('tlmgr', ['--version'], 15_000);
    version = /TeX Live \(\S+\) version (\d{4})/.exec(r.stdout)?.[1] ? `TeX Live ${/version (\d{4})/.exec(r.stdout)![1]}` : null;
  }
  return {
    mode: cfg.mode,
    bundled: cfg.base !== null,
    manageable: bundled && which('tlmgr') !== null,
    version,
    latexmk: which('latexmk'),
    userLayer: bundled ? userTree() : null,
  };
}

// ---------- packages (bundled TeX only) ----------

export type TexPackage = { name: string; description: string; layer: 'base' | 'user' | null };

function requireManaged() {
  if (!usingBundled()) throw new Error('Packages can only be managed for the bundled TeX. Use your TeX distribution\'s own tools (tlmgr, apt) for the system TeX.');
}

async function ensureUserTree() {
  if (existsSync(path.join(userTree(), 'tlpkg', 'texlive.tlpdb'))) return;
  await fs.mkdir(cfg.userDir!, { recursive: true });
  const r = await run('tlmgr', ['init-usertree']);
  if (r.code !== 0) throw new Error(`Couldn't set up the package folder: ${(r.stderr || r.stdout).trim()}`);
}

/** Lines of `tlmgr info --data name,shortdesc`: name,"description" */
function parseInfo(text: string): { name: string; description: string }[] {
  const out: { name: string; description: string }[] = [];
  for (const line of text.split('\n')) {
    const m = /^([^,\s]+),(.*)$/.exec(line.trim());
    if (!m) continue;
    out.push({ name: m[1], description: m[2].replace(/^"|"$/g, '').replace(/""/g, '"') });
  }
  return out;
}

// ---------- which mirror to download from ----------
// TeX Live's default repository, mirror.ctan.org, sends each run to a random mirror, and tlmgr
// sticks with it for the whole run, even when that mirror is down. So pick a mirror that answers
// first, and try another when a download fails anyway.
const TLNET = 'systems/texlive/tlnet';
const MIRRORS = [
  'https://mirror.ctan.org', // the redirector: a nearby mirror (checked before use)
  'https://mirror.ctan.org',
  'https://mirrors.mit.edu/CTAN',
  'https://ftp.fau.de/ctan',
  'https://mirror.ox.ac.uk/sites/ctan.org',
  'https://mirrors.rit.edu/CTAN',
  'https://ftp.math.utah.edu/pub/ctan/tex-archive',
];
let goodRepo: { url: string; at: number } | null = null;
const badRepos = new Set<string>();

/** The tlnet folder at `base`, as the redirector resolves it, if it answers within a few seconds. */
async function checkRepo(base: string): Promise<string | null> {
  try {
    const r = await fetch(`${base}/${TLNET}/tlpkg/texlive.tlpdb.sha512`, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return r.url.replace(/\/tlpkg\/texlive\.tlpdb\.sha512$/, '');
  } catch { return null; }
}

async function pickRepo(): Promise<string> {
  if (goodRepo && Date.now() - goodRepo.at < 1_800_000 && !badRepos.has(goodRepo.url)) return goodRepo.url;
  for (const base of MIRRORS) {
    const url = await checkRepo(base);
    if (url && !badRepos.has(url)) { goodRepo = { url, at: Date.now() }; return url; }
  }
  badRepos.clear(); // all of them failed once: maybe it was the network; start over next time
  throw new Error('Couldn\'t reach any TeX Live package mirror. Check your internet connection.');
}

/** tlmgr's output says a download didn't come through (it can still exit with success). */
export function downloadFailed(output: string): boolean {
  return /download(?:ing)? did not succeed|download_file failed|not downloaded\)|cannot (?:contact|download|open) .*(?:http|ftp)|Connection (?:timed out|refused)|unable to (?:get|download)|could not (?:resolve|download)/i.test(output);
}

/** Run a tlmgr command against a mirror that works, switching mirrors (up to 3) when downloads fail. */
async function withRepository(go: (repo: string) => Promise<Run>): Promise<Run> {
  let last: Run | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const repo = await pickRepo();
    last = await go(repo);
    const output = last.stdout + last.stderr;
    if (!downloadFailed(output) && !(last.code !== 0 && /tlpdb|repository|mirror|http/i.test(output))) return last;
    badRepos.add(repo);
    goodRepo = null;
  }
  return last!;
}

// One package operation at a time (tlmgr locks its database).
let queue: Promise<unknown> = Promise.resolve();
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn);
  queue = p.catch(() => {});
  return p;
}

export async function installedPackages(): Promise<TexPackage[]> {
  requireManaged();
  await ensureUserTree();
  const [base, user] = await Promise.all([
    run('tlmgr', ['info', '--only-installed', '--data', 'name,shortdesc']),
    run('tlmgr', ['--usermode', 'info', '--only-installed', '--data', 'name,shortdesc']),
  ]);
  const map = new Map<string, TexPackage>();
  for (const p of parseInfo(base.stdout)) map.set(p.name, { ...p, layer: 'base' });
  for (const p of parseInfo(user.stdout)) map.set(p.name, { ...p, layer: 'user' });
  for (const [name, m] of Object.entries(readManual())) map.set(name, { name, description: m.description, layer: 'user' });
  return [...map.values()].filter((p) => !p.name.includes('.')).sort((a, b) => a.name.localeCompare(b.name));
}

// The full package list from the repository, cached for an hour (it's ~8000 lines).
let catalog: { at: number; list: { name: string; description: string }[] } | null = null;

export async function searchPackages(query: string): Promise<TexPackage[]> {
  requireManaged();
  if (!catalog || Date.now() - catalog.at > 3_600_000) {
    const r = await withRepository((repo) => run('tlmgr', ['--repository', repo, 'info', '--data', 'name,shortdesc'], 120_000));
    if (r.code !== 0) throw new Error(`Couldn't reach the TeX Live package repository: ${r.stderr.trim().split('\n').pop()}`);
    catalog = { at: Date.now(), list: parseInfo(r.stdout).filter((p) => !p.name.includes('.')) };
  }
  const installed = new Map((await installedPackages()).map((p) => [p.name, p.layer]));
  const q = query.trim().toLowerCase();
  const scored = catalog.list
    .map((p) => {
      const n = p.name.toLowerCase();
      const score = n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : p.description.toLowerCase().includes(q) ? 3 : -1;
      return { p, score };
    })
    .filter((x) => q && x.score >= 0)
    .sort((a, b) => a.score - b.score || a.p.name.localeCompare(b.p.name))
    .slice(0, 60);
  return scored.map(({ p }) => ({ ...p, layer: installed.get(p.name) ?? null }));
}

/** Packages that provide a file such as `capt-of.sty`, best match first. */
export async function packagesProviding(file: string): Promise<string[]> {
  return (await providersOf([file])).get(path.basename(file)) ?? [];
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** For each file name, the packages that provide it, best match first; one repository search. */
async function providersOf(files: string[]): Promise<Map<string, string[]>> {
  requireManaged();
  const names = [...new Set(files.map((f) => path.basename(f)))];
  if (!names.every((n) => /^[\w.+-]+$/.test(n))) throw new Error('bad file name');
  const result = new Map<string, string[]>();
  if (!names.length) return result;
  const pattern = names.length === 1 ? `/${names[0]}` : `/(${names.map(escapeRe).join('|')})$`;
  const r = await withRepository((repo) => run('tlmgr', ['--repository', repo, 'search', '--global', '--file', pattern], 120_000));
  if (r.code !== 0) throw new Error(`Couldn't search the TeX Live repository: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
  // file -> package -> best rank. A file under tex/ is what LaTeX loads; copies under doc/ or
  // source/ are examples.
  const ranks = new Map<string, Map<string, number>>();
  let pkg: string | null = null;
  for (const line of r.stdout.split('\n')) {
    const head = /^(\S+):$/.exec(line);
    if (head) { pkg = head[1]; continue; }
    const f = line.trim();
    const name = f.split('/').pop() ?? '';
    if (!pkg || pkg.includes('.') || !names.includes(name)) continue;
    const rank = f.includes('/tex/') ? 0 : f.includes('/doc/') ? 2 : 1;
    const m = ranks.get(name) ?? new Map<string, number>();
    m.set(pkg, Math.min(rank, m.get(pkg) ?? 9));
    ranks.set(name, m);
  }
  for (const [name, m] of ranks) result.set(name, [...m].sort((x, y) => x[1] - y[1]).map(([p]) => p));
  return result;
}

// ---------- what a paper needs, read from its preamble ----------

/** \documentclass, \usepackage and \RequirePackage files named in LaTeX source, up to \begin{document}. */
export function preambleFiles(source: string): { files: string[]; inputs: string[] } {
  const text = source.replace(/(^|[^\\])%.*$/gm, '$1');
  const end = text.search(/\\begin\s*\{document\}/);
  const pre = end >= 0 ? text.slice(0, end) : text;
  const files: string[] = [];
  const inputs: string[] = [];
  const ok = (n: string) => /^[\w.+-]+$/.test(n);
  for (const m of pre.matchAll(/\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    const n = m[1].trim(); if (ok(n)) files.push(`${n}.cls`);
  }
  for (const m of pre.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    for (const raw of m[1].split(',')) { const n = raw.trim(); if (ok(n)) files.push(`${n}.sty`); }
  }
  for (const m of pre.matchAll(/\\(?:input|include)\s*\{([^}]*)\}/g)) inputs.push(m[1].trim());
  return { files, inputs };
}

/** Of these file names, the ones TeX can't find (looking next to the paper too). */
async function notFound(files: string[], cwd: string, root: string): Promise<string[]> {
  if (!files.length) return [];
  const env = texEnv();
  // Also the project's top folder, as compiles search it (see searchPaths in compile.ts).
  env.TEXINPUTS = `.${path.delimiter}${root}${path.delimiter}${env.TEXINPUTS ?? ''}`;
  const r = await new Promise<Run>((resolve) => {
    const child = spawn('kpsewhich', files, { cwd, env });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('error', () => resolve({ code: -1, stdout, stderr: '' }));
    child.on('close', (code) => resolve({ code, stdout, stderr: '' }));
  });
  const found = new Set(r.stdout.split('\n').map((l) => path.basename(l.trim())).filter(Boolean));
  return files.filter((f) => !found.has(f));
}

/**
 * Packages named in a paper's preamble (its main file and files it \input's before
 * \begin{document}) that aren't installed, as TeX Live package names, plus files no package
 * provides. Packages those need in turn only show up when compiling.
 */
export async function missingFromPreamble(root: string, main: string): Promise<{ packages: string[]; unknown: string[] }> {
  requireManaged();
  const files = new Set<string>();
  const seen = new Set<string>();
  const read = async (rel: string, depth: number) => {
    const abs = path.resolve(root, rel);
    if (depth > 4 || seen.has(abs) || !abs.startsWith(path.resolve(root) + path.sep)) return;
    seen.add(abs);
    let source: string;
    try { source = await fs.readFile(abs, 'utf8'); } catch { return; }
    const found = preambleFiles(source);
    found.files.forEach((f) => files.add(f));
    for (const inp of found.inputs) {
      const name = /\.\w+$/.test(inp) ? inp : `${inp}.tex`;
      await read(path.join(path.dirname(main), name), depth + 1);
    }
  };
  await read(main, 0);
  const missing = await notFound([...files], path.join(root, path.dirname(main)), root);
  if (!missing.length) return { packages: [], unknown: [] };
  const providers = await providersOf(missing);
  const packages = new Set<string>();
  const unknown: string[] = [];
  for (const f of missing) {
    const p = providers.get(f)?.[0];
    if (p) packages.add(p); else unknown.push(f);
  }
  return { packages: [...packages], unknown };
}

const PKG_NAME = /^[\w.+-]+$/;

async function tlmgrUser(args: string[]): Promise<string> {
  const r = await withRepository((repo) => run('tlmgr', ['--usermode', '--repository', repo, ...args], 600_000));
  const output = (r.stdout + r.stderr).trim();
  if (r.code !== 0 || downloadFailed(output)) throw new Error(output.split('\n').slice(-6).join('\n') || 'tlmgr failed');
  return output;
}

// ---------- packages tlmgr won't install in user mode ----------
// tlmgr refuses packages that ship a program as well (glossaries has makeglossaries, …): "package
// X is not relocatable, cannot install it in user mode!", and still exits with success. For those,
// unpack the package's texmf-dist files (the LaTeX side) into the user layer ourselves, and keep a
// list of what went where so they show as installed and can be removed.
const manualFile = () => path.join(cfg.userDir!, 'manual-packages.json');
type Manual = Record<string, { description: string; files: string[] }>;

function readManual(): Manual {
  try { return JSON.parse(readFileSync(manualFile(), 'utf8')) as Manual; } catch { return {}; }
}
async function writeManual(m: Manual) {
  await fs.writeFile(manualFile(), JSON.stringify(m, null, 2));
}

/** Names tlmgr reported it couldn't install in user mode. */
export function notRelocatable(output: string): string[] {
  return [...output.matchAll(/package (\S+) is not relocatable/g)].map((m) => m[1]);
}

async function installManually(name: string): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tex-pkg-'));
  try {
    const repo = await pickRepo();
    const res = await fetch(`${repo}/archive/${name}.tar.xz`, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`Couldn't download ${name} (${res.status} from ${new URL(repo).host}).`);
    const archive = path.join(tmp, 'pkg.tar.xz');
    await fs.writeFile(archive, Buffer.from(await res.arrayBuffer()));
    const out = path.join(tmp, 'x');
    await fs.mkdir(out);
    const tar = await run('tar', ['-xJf', archive, '-C', out]);
    if (tar.code !== 0) throw new Error(`Couldn't unpack ${name}: ${tar.stderr.trim()}`);
    let description = '';
    try {
      const obj = readFileSync(path.join(out, 'tlpkg', 'tlpobj', `${name}.tlpobj`), 'utf8');
      description = /^shortdesc (.*)$/m.exec(obj)?.[1] ?? '';
    } catch { /* no description */ }
    const src = path.join(out, 'texmf-dist');
    if (!existsSync(src)) throw new Error(`${name} has no LaTeX files to install.`);
    const files = (await fs.readdir(src, { recursive: true, withFileTypes: true }))
      .filter((d) => d.isFile())
      .map((d) => path.relative(src, path.join(d.parentPath, d.name)));
    await fs.cp(src, userTree(), { recursive: true, force: true });
    const m = readManual();
    m[name] = { description, files };
    await writeManual(m);
    return `Installed ${name} (its LaTeX files; ${files.length} files).`;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

async function removeManually(name: string) {
  const m = readManual();
  for (const f of m[name]?.files ?? []) await fs.rm(path.join(userTree(), f), { force: true });
  delete m[name];
  await writeManual(m);
}

export function installPackages(names: string[]): Promise<string> {
  requireManaged();
  if (!names.length || !names.every((n) => PKG_NAME.test(n))) throw new Error('bad package name');
  return queued(async () => {
    await ensureUserTree();
    let output = await tlmgrUser(['install', ...names]);
    for (const name of notRelocatable(output)) output += `\n${await installManually(name)}`;
    if (notRelocatable(output).length) await run('mktexlsr', [userTree()]);
    return output;
  });
}

export function removePackages(names: string[]): Promise<string> {
  requireManaged();
  if (!names.length || !names.every((n) => PKG_NAME.test(n))) throw new Error('bad package name');
  return queued(async () => {
    await ensureUserTree();
    const manual = readManual();
    const viaTlmgr = names.filter((n) => !manual[n]);
    for (const n of names.filter((n) => manual[n])) await removeManually(n);
    return viaTlmgr.length ? tlmgrUser(['remove', ...viaTlmgr]) : `Removed ${names.join(', ')}.`;
  });
}

export function updateAll(): Promise<string> {
  requireManaged();
  return queued(async () => { await ensureUserTree(); return tlmgrUser(['update', '--all']); });
}

/** Back to the TeX as shipped: drop every package installed from the app, and caches. */
export function resetUserLayer(): Promise<void> {
  requireManaged();
  return queued(async () => {
    for (const d of ['texmf', 'texmf-var', 'texmf-config']) await fs.rm(path.join(cfg.userDir!, d), { recursive: true, force: true });
    await fs.rm(manualFile(), { force: true });
    catalog = null;
  });
}
