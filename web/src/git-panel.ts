// The sidebar's Git tab: what changed, commit it, and sync with co-authors (pull and push).
import { api, type GitStatus, type GitResult, type FileState } from './api.ts';

export type GitHooks = {
  /** Save every open file; false if some couldn't be saved. */
  saveAll(): Promise<boolean>;
  /** Files may have changed on disk (pull, undo): pick that up in the editor and the file tree. */
  changedOnDisk(): Promise<void>;
  /** The commit history changed (for Compare). */
  historyChanged(): void;
  open(path: string): void;
};

const KIND: Record<FileState['kind'], [string, string]> = {
  modified: ['M', 'Changed'],
  added: ['A', 'New'],
  untracked: ['N', 'New, not in git yet'],
  deleted: ['D', 'Deleted'],
  renamed: ['R', 'Renamed'],
  conflict: ['!', 'Conflict: both versions are in the file'],
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export class GitPanel {
  private status: GitStatus | null = null;
  private busy = false;
  private note: { text: string; error: boolean } | null = null;
  private message = '';
  private fetchedAt = 0;
  private timer: number | undefined;

  constructor(private pane: HTMLElement, private tab: HTMLElement, private hooks: GitHooks) {}

  /** The tab was opened, or the window came back: show the status, asking the remote now and then. */
  async refresh(fetch = Date.now() - this.fetchedAt > 60_000) {
    if (fetch) this.fetchedAt = Date.now();
    try {
      this.status = await api.gitStatus(fetch);
    } catch (e) {
      this.note = { text: (e as Error).message, error: true };
    }
    this.render();
    clearInterval(this.timer);
    if (!this.pane.hidden) this.timer = window.setInterval(() => { if (!this.pane.hidden && !this.busy) void this.refresh(); }, 60_000);
  }

  /** A file was saved: the list of changes may be different now. */
  saved() {
    if (this.note && !this.note.error) this.note = null; // "Pushed." etc. is old news once you edit again
    if (!this.pane.hidden && !this.busy) void this.refresh(false);
    else void api.gitStatus(false).then((s) => { this.status = s; this.badge(); }, () => {});
  }

  private badge() {
    const n = this.status?.repo ? this.status.files.length : 0;
    let b = this.tab.querySelector('.badge');
    if (!n) { b?.remove(); return; }
    if (!b) { b = el('span', 'badge'); this.tab.append(' ', b); }
    b.textContent = String(n);
  }

  private async act(label: string, work: () => Promise<GitResult>, opts: { save?: boolean; disk?: boolean; history?: boolean } = {}) {
    if (this.busy) return;
    this.busy = true;
    this.note = { text: `${label}…`, error: false };
    this.render();
    try {
      if (opts.save && !(await this.hooks.saveAll())) {
        this.note = { text: 'Some files couldn\'t be saved, so nothing was done. See the message at the top.', error: true };
        return;
      }
      const r = await work();
      // A pull that stopped on conflicts is explained by the banner above the files.
      this.note = r.conflicts?.length ? null : { text: r.message, error: !r.ok };
      if (opts.disk) await this.hooks.changedOnDisk();
      if (opts.history) this.hooks.historyChanged();
      if (r.ok && label === 'Committing') this.message = '';
    } catch (e) {
      this.note = { text: (e as Error).message, error: true };
    } finally {
      this.busy = false;
      await this.refresh(false);
    }
  }

  private render() {
    this.badge();
    const s = this.status;
    const parts: HTMLElement[] = [];
    if (!s) {
      parts.push(el('p', 'git-empty', 'Loading…'));
    } else if (!s.git) {
      parts.push(el('p', 'git-empty', 'git isn\'t installed on this computer. Install it to keep the paper\'s history and share it with co-authors.'));
    } else if (!s.repo) {
      const p = el('p', 'git-empty', 'This folder isn\'t tracked by git. With git, every version you commit is kept, and co-authors can share the paper through GitHub or GitLab.');
      const b = el('button', 'git-primary', 'Start tracking with git');
      b.onclick = () => void this.act('Setting up git', () => api.gitInit(), { history: true });
      parts.push(p, b);
    } else {
      parts.push(this.header(s));
      if (s.merging) parts.push(this.mergeBanner(s));
      parts.push(this.changes(s), this.commitBox(s));
    }
    if (this.note) parts.push(el('p', `git-note${this.note.error ? ' error' : ''}`, this.note.text));
    const focused = document.activeElement?.id === 'git-message';
    this.pane.replaceChildren(...parts);
    if (focused) document.getElementById('git-message')?.focus();
  }

  private header(s: GitStatus) {
    const box = el('div', 'git-head');
    const where = el('div', 'git-branch');
    where.append(el('span', 'git-branch-name', s.branch ?? '(no branch)'));
    if (s.upstream) where.title = `Syncs with ${s.upstream}`;
    let sync = '';
    if (!s.remote) sync = 'Not shared: no remote';
    else if (!s.upstream) sync = 'Not pushed yet';
    else if (!s.ahead && !s.behind) sync = 'Up to date';
    else sync = [s.behind ? `${s.behind} new from co-authors` : '', s.ahead ? `${s.ahead} to push` : ''].filter(Boolean).join(' · ');
    where.append(el('span', 'git-sync', sync));
    const row = el('div', 'git-buttons');
    const pull = el('button', '', s.behind ? `Pull ↓${s.behind}` : 'Pull');
    pull.title = 'Bring in what co-authors pushed (your open files are saved first)';
    pull.disabled = this.busy || !s.upstream || s.merging;
    pull.onclick = () => void this.act('Pulling', () => api.gitPull(), { save: true, disk: true, history: true });
    const push = el('button', '', s.ahead ? `Push ↑${s.ahead}` : 'Push');
    push.title = 'Send your commits to the remote, for co-authors to pull';
    push.disabled = this.busy || !s.remote || s.merging;
    push.onclick = () => void this.act('Pushing', () => api.gitPush());
    if (s.behind && !s.ahead) pull.classList.add('git-primary');
    if (s.ahead && !s.behind) push.classList.add('git-primary');
    row.append(pull, push);
    box.append(where, row);
    return box;
  }

  private mergeBanner(s: GitStatus) {
    const box = el('div', 'git-merge');
    const n = s.files.filter((f) => f.kind === 'conflict').length;
    box.append(el('p', '', n
      ? `The pull stopped: ${n} file${n === 1 ? ' has' : 's have'} lines both you and a co-author changed (marked ! below). Both versions are in the file: in Source mode, keep what's right and delete the <<<<<<<, ======= and >>>>>>> lines, then commit.`
      : 'Conflicts fixed: commit to finish the pull.'));
    const undo = el('button', '', 'Undo the pull');
    undo.title = 'Go back to how your files were before the pull';
    undo.disabled = this.busy;
    undo.onclick = () => { if (confirm('Undo the pull and go back to your files as they were before it?')) void this.act('Undoing the pull', () => api.gitAbortMerge(), { disk: true, history: true }); };
    box.append(undo);
    return box;
  }

  private changes(s: GitStatus) {
    const box = el('div', 'git-changes');
    box.append(el('div', 'git-label', s.files.length ? `Changes (${s.files.length})` : 'No changes since the last commit'));
    const list = el('ul', 'git-files');
    for (const f of s.files) {
      const [letter, what] = KIND[f.kind];
      const li = el('li', `git-file ${f.kind}`);
      li.title = `${what}: ${f.path}`;
      li.append(el('span', 'git-kind', letter), el('span', 'git-path', f.path));
      if (f.kind !== 'deleted') li.onclick = () => this.hooks.open(f.path);
      list.append(li);
    }
    box.append(list);
    return box;
  }

  private commitBox(s: GitStatus) {
    const box = el('div', 'git-commit');
    const ta = el('textarea');
    ta.id = 'git-message';
    ta.rows = 3;
    ta.placeholder = s.merging ? 'Merge co-authors\' changes' : 'What did you change? e.g. "Rewrite the intro"';
    ta.value = this.message || (s.merging ? 'Merge co-authors\' changes' : '');
    ta.spellcheck = true;
    const btn = el('button', 'git-primary', 'Commit all');
    btn.title = 'Save a version of every changed file in this folder (Ctrl+Enter / ⌘↵ in the message)';
    const update = () => { btn.disabled = this.busy || !s.files.length && !s.merging || !ta.value.trim(); };
    ta.oninput = () => { this.message = ta.value; update(); };
    const commit = () => {
      if (btn.disabled) return;
      const msg = ta.value;
      void this.act('Committing', () => api.gitCommit(msg), { save: true, history: true });
    };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); } };
    btn.onclick = commit;
    update();
    box.append(ta, btn);
    return box;
  }
}
