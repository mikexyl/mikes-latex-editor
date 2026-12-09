// Git for the sidebar's Git tab: the project's status, committing, and syncing with the remote
// (pull and push), so co-authors can share a paper through GitHub, GitLab or any git server.
// Runs the system's git with the user's own credentials (SSH agent, credential helper); it never
// prompts, so a remote that needs a password it doesn't have fails with git's message instead of hanging.
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { run } from './tools.ts';
import { BUILD_DIR } from './compile.ts';

export type FileState = {
  path: string;
  /** What changed, from the project's point of view: one per file, committed or not yet. */
  kind: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict';
};

export type GitStatus = {
  repo: boolean;
  /** Whether git is installed at all. */
  git: boolean;
  branch: string | null;
  /** The remote branch it syncs with, e.g. "origin/main"; null when it has none yet. */
  upstream: string | null;
  /** Whether there's a remote to push to at all. */
  remote: boolean;
  ahead: number;
  behind: number;
  files: FileState[];
  /** A merge that stopped on conflicts is in progress. */
  merging: boolean;
  /** Paths in `files` are relative to the project folder (which may be inside the repository). */
};

const env = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no', LC_ALL: 'C' });
const git = (root: string, args: string[], timeoutMs = 30_000) => run('git', args, { cwd: root, env: env(), timeoutMs });

/** Parse `git status --porcelain=v1 -b -z`: the branch line, then one entry per file. */
export function parseStatus(out: string): Pick<GitStatus, 'branch' | 'upstream' | 'ahead' | 'behind' | 'files'> {
  const parts = out.split('\0');
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: FileState[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith('## ')) {
      const head = p.slice(3);
      const m = /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(head);
      if (m) {
        branch = m[1] === 'HEAD (no branch)' ? null : m[1];
        upstream = m[2] ?? null;
        const a = /ahead (\d+)/.exec(m[3] ?? '');
        const b = /behind (\d+)/.exec(m[3] ?? '');
        ahead = a ? Number(a[1]) : 0;
        behind = b ? Number(b[1]) : 0;
        if (/\bgone\b/.test(m[3] ?? '')) upstream = null;
      }
      continue;
    }
    const x = p[0];
    const y = p[1];
    const file = p.slice(3);
    // A rename or copy is followed by its old path, which isn't a file of its own.
    if (x === 'R' || x === 'C') i++;
    let kind: FileState['kind'];
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) kind = 'conflict';
    else if (x === '?') kind = 'untracked';
    else if (x === 'R' || x === 'C') kind = 'renamed';
    else if (x === 'A') kind = 'added';
    else if (x === 'D' || y === 'D') kind = 'deleted';
    else kind = 'modified';
    files.push({ path: file, kind });
  }
  return { branch, upstream, ahead, behind, files };
}

/** Where the project folder sits in its repository ("" at the top), or null if it's not in one. */
async function prefixOf(root: string): Promise<string | null> {
  const r = await git(root, ['rev-parse', '--show-prefix']);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** Keep the editor's build folder out of git, without touching the project's own .gitignore. */
async function excludeBuildDir(root: string) {
  const r = await git(root, ['rev-parse', '--git-path', 'info/exclude']);
  if (r.code !== 0) return;
  const file = path.resolve(root, r.stdout.trim());
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  const line = `${BUILD_DIR}/`;
  if (text.split('\n').some((l) => l.trim() === line || l.trim() === BUILD_DIR)) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}# Mike's Quill build files\n${line}\n`);
}

/** Compiled PDFs (paper.pdf next to paper.tex) not in git yet: the editor writes them on every
 *  compile, so committing them would make every co-author's pull conflict. Left out unless the
 *  project already tracks them. */
function builtPdfs(root: string, files: FileState[]): string[] {
  return files.filter((f) => f.kind === 'untracked' && /\.pdf$/i.test(f.path)
    && existsSync(path.join(root, f.path.replace(/\.pdf$/i, '.tex')))).map((f) => f.path);
}

export async function gitStatus(root: string): Promise<GitStatus> {
  const none: GitStatus = { repo: false, git: true, branch: null, upstream: null, remote: false, ahead: 0, behind: 0, files: [], merging: false };
  const v = await git(root, ['--version']);
  if (v.code !== 0) return { ...none, git: false };
  const prefix = await prefixOf(root);
  if (prefix === null) return none;
  await excludeBuildDir(root);
  // Only this project's files: the folder may be one paper inside a bigger repository.
  const r = await git(root, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all', '--', '.']);
  if (r.code !== 0) throw new Error(firstLine(r.stderr) || 'git status failed');
  const s = parseStatus(r.stdout);
  for (const f of s.files) if (prefix && f.path.startsWith(prefix)) f.path = f.path.slice(prefix.length);
  const built = new Set(builtPdfs(root, s.files));
  s.files = s.files.filter((f) => !built.has(f.path));
  const remotes = await git(root, ['remote']);
  const merging = (await git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0;
  return { ...none, repo: true, ...s, remote: remotes.stdout.trim() !== '', merging };
}

const firstLine = (s: string) => s.split('\n').map((l) => l.replace(/^(fatal|error|hint): /, '').trim()).find(Boolean) ?? '';

/** git's own explanation of a failure, cut to what a person needs to read. */
function explain(r: { stdout: string; stderr: string }, fallback: string): string {
  const text = `${r.stderr}\n${r.stdout}`;
  if (/Please tell me who you are|user\.email|unable to auto-detect email/.test(text))
    return 'git doesn\'t know your name yet. In a terminal, run: git config --global user.name "Your Name" and git config --global user.email you@example.com';
  if (/could not read Username|Authentication failed|Permission denied \(publickey\)|terminal prompts disabled/.test(text))
    return 'The remote refused to let you in. Set up access to it outside the app first (an SSH key, or git\'s credential helper), then try again.';
  if (/Could not resolve host|unable to access|Connection timed out|Network is unreachable/.test(text))
    return 'Can\'t reach the remote: check your internet connection.';
  return firstLine(r.stderr) || firstLine(r.stdout) || fallback;
}

export type GitResult = { ok: boolean; message: string; conflicts?: string[] };

/** Fetch from the remote, so the status can say what co-authors pushed. Quietly does nothing offline. */
export async function gitFetch(root: string): Promise<void> {
  await git(root, ['fetch', '--quiet'], 20_000);
}

/** Commit every change in the project folder with `message`. */
export async function gitCommit(root: string, message: string): Promise<GitResult> {
  if (!message.trim()) return { ok: false, message: 'Write what you changed first.' };
  await excludeBuildDir(root);
  // Finishing a pull: refuse while a file still has both versions in it.
  const conflicted = (await git(root, ['diff', '--name-only', '--diff-filter=U', '--relative'])).stdout.split('\n').filter(Boolean);
  const unresolved: string[] = [];
  for (const f of conflicted) {
    const text = await fs.readFile(path.join(root, f), 'utf8').catch(() => '');
    if (/^<<<<<<< |^>>>>>>> /m.test(text)) unresolved.push(f);
  }
  if (unresolved.length) return { ok: false, message: `${unresolved.join(', ')} still ${unresolved.length === 1 ? 'has' : 'have'} both versions in it (between <<<<<<< and >>>>>>>). Keep what's right and delete those lines first.` };
  const st = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']);
  const prefix0 = (await prefixOf(root)) ?? '';
  const untracked = parseStatus(st.stdout).files.map((f) => ({ ...f, path: f.path.slice(prefix0.length) }));
  const skip = builtPdfs(root, untracked).map((p) => `:(exclude,literal)${p}`);
  const add = await git(root, ['add', '-A', '--', '.', ...skip]);
  if (add.code !== 0) return { ok: false, message: explain(add, 'Couldn\'t add the files.') };
  // Only this folder's files when it's part of a bigger repository; a merge must be committed whole.
  const prefix = await prefixOf(root);
  const merging = (await git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0;
  const r = await git(root, ['commit', '-m', message, ...(prefix && !merging ? ['--', '.'] : [])]);
  if (r.code !== 0) {
    if (/nothing to commit|nothing added to commit|no changes added/.test(r.stdout + r.stderr)) return { ok: false, message: 'Nothing to commit: no files changed.' };
    return { ok: false, message: explain(r, 'Commit failed.') };
  }
  const short = (await git(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
  return { ok: true, message: `Committed ${short}.` };
}

/** Bring in what co-authors pushed, merging it with local commits. */
export async function gitPull(root: string): Promise<GitResult> {
  const r = await git(root, ['pull', '--no-rebase', '--no-edit'], 120_000);
  if (r.code === 0) {
    const nothing = /Already up to date/.test(r.stdout);
    return { ok: true, message: nothing ? 'Already up to date.' : 'Pulled the latest changes.' };
  }
  const st = await gitStatus(root).catch(() => null);
  const conflicts = st?.files.filter((f) => f.kind === 'conflict').map((f) => f.path) ?? [];
  if (conflicts.length) {
    return {
      ok: false, conflicts,
      message: `You and a co-author changed the same lines in ${conflicts.join(', ')}. Both versions are in the file between <<<<<<< and >>>>>>> lines: keep what's right, delete the markers, then commit. Or undo the pull.`,
    };
  }
  if (/would be overwritten by merge|commit your changes or stash them/i.test(r.stderr))
    return { ok: false, message: 'Commit your changes first, then pull: the pull would change files you have edited.' };
  if (/no tracking information|There is no tracking information/i.test(r.stderr))
    return { ok: false, message: 'This branch isn\'t linked to a remote branch yet. Push it first.' };
  return { ok: false, message: explain(r, 'Pull failed.') };
}

/** Undo a pull that stopped on conflicts: back to how things were before it. */
export async function gitAbortMerge(root: string): Promise<GitResult> {
  const r = await git(root, ['merge', '--abort']);
  return r.code === 0 ? { ok: true, message: 'Undid the pull.' } : { ok: false, message: explain(r, 'Couldn\'t undo the pull.') };
}

/** Send local commits to the remote, linking the branch to it the first time. */
export async function gitPush(root: string): Promise<GitResult> {
  const st = await gitStatus(root);
  if (!st.remote) return { ok: false, message: 'This repository has no remote to push to.' };
  const args = st.upstream ? ['push'] : ['push', '-u', 'origin', 'HEAD'];
  const r = await git(root, args, 120_000);
  if (r.code === 0) return { ok: true, message: /Everything up-to-date/.test(r.stderr) ? 'Nothing new to push.' : 'Pushed.' };
  if (/\[rejected\]|fetch first|non-fast-forward/.test(r.stderr))
    return { ok: false, message: 'A co-author pushed first. Pull their changes, then push again.' };
  return { ok: false, message: explain(r, 'Push failed.') };
}

/** Start tracking the project folder with git. */
export async function gitInit(root: string): Promise<GitResult> {
  const r = await git(root, ['init']);
  if (r.code !== 0) return { ok: false, message: explain(r, 'git init failed.') };
  await excludeBuildDir(root);
  return { ok: true, message: 'This folder is now a git repository.' };
}
