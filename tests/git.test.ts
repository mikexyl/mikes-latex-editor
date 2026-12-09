import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseStatus, gitStatus, gitCommit, gitPull, gitPush, gitAbortMerge, gitInit } from '../server/git.ts';

// ---- parsing git status ----
const s = parseStatus('## main...origin/main [ahead 2, behind 1]\0 M intro.tex\0?? fig/new.png\0A  refs.bib\0R  b.tex\0a.tex\0UU method.tex\0 D old.tex\0');
assert.equal(s.branch, 'main');
assert.equal(s.upstream, 'origin/main');
assert.equal(s.ahead, 2);
assert.equal(s.behind, 1);
assert.deepEqual(s.files, [
  { path: 'intro.tex', kind: 'modified' },
  { path: 'fig/new.png', kind: 'untracked' },
  { path: 'refs.bib', kind: 'added' },
  { path: 'b.tex', kind: 'renamed' },
  { path: 'method.tex', kind: 'conflict' },
  { path: 'old.tex', kind: 'deleted' },
]);
assert.deepEqual(parseStatus('## No commits yet on main\0'), { branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] });
assert.equal(parseStatus('## main...origin/main [gone]\0').upstream, null);
assert.equal(parseStatus('## feature\0').upstream, null);

// ---- two co-authors sharing a paper through a remote ----
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mikes-git-'));
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
try {
  const remote = path.join(tmp, 'remote.git');
  sh(tmp, 'init', '--bare', '-b', 'main', remote);
  const a = path.join(tmp, 'a');
  fs.mkdirSync(a);
  assert.equal((await gitStatus(a)).repo, false);
  assert.ok((await gitInit(a)).ok);
  sh(a, 'checkout', '-b', 'main');
  sh(a, 'remote', 'add', 'origin', remote);
  fs.writeFileSync(path.join(a, 'paper.tex'), 'one\ntwo\nthree\n');
  fs.mkdirSync(path.join(a, '.latex-editor-build'));
  fs.writeFileSync(path.join(a, '.latex-editor-build', 'paper.log'), 'build');

  fs.writeFileSync(path.join(a, 'paper.pdf'), '%PDF');
  fs.writeFileSync(path.join(a, 'figure.pdf'), '%PDF');
  let st = await gitStatus(a);
  assert.deepEqual(st.files, [{ path: 'figure.pdf', kind: 'untracked' }, { path: 'paper.tex', kind: 'untracked' }],
    'the build folder and the compiled paper.pdf are left out, a figure is not');
  assert.equal(st.remote, true);
  assert.equal((await gitCommit(a, '  ')).ok, false);
  assert.ok((await gitCommit(a, 'First draft')).ok);
  assert.match(sh(a, 'status', '--porcelain'), /^\?\? paper\.pdf$/m, 'the compiled PDF isn\'t committed');
  assert.equal((await gitCommit(a, 'Again')).message, 'Nothing to commit: no files changed.');
  assert.equal((await gitStatus(a)).upstream, null);
  assert.ok((await gitPush(a)).ok, 'the first push links the branch');
  assert.equal((await gitStatus(a)).upstream, 'origin/main');

  // A co-author clones, edits and pushes; the first author pulls.
  const b = path.join(tmp, 'b');
  sh(tmp, 'clone', '-q', remote, b);
  fs.writeFileSync(path.join(b, 'paper.tex'), 'one\nTWO\nthree\n');
  assert.ok((await gitCommit(b, 'Fix two')).ok);
  assert.ok((await gitPush(b)).ok);
  st = await gitStatus(a);
  assert.equal(st.behind, 0, 'not known before a fetch');
  sh(a, 'fetch', '-q');
  assert.equal((await gitStatus(a)).behind, 1);
  assert.ok((await gitPull(a)).ok);
  assert.equal(fs.readFileSync(path.join(a, 'paper.tex'), 'utf8'), 'one\nTWO\nthree\n');

  // Both change different lines: pull merges them.
  fs.writeFileSync(path.join(b, 'paper.tex'), 'ONE\nTWO\nthree\n');
  await gitCommit(b, 'b edits line 1');
  await gitPush(b);
  fs.writeFileSync(path.join(a, 'paper.tex'), 'one\nTWO\nTHREE\n');
  await gitCommit(a, 'a edits line 3');
  assert.match((await gitPush(a)).message, /pushed first/);
  assert.ok((await gitPull(a)).ok);
  assert.equal(fs.readFileSync(path.join(a, 'paper.tex'), 'utf8'), 'ONE\nTWO\nTHREE\n');
  assert.ok((await gitPush(a)).ok);

  // Both change the same line: the pull stops, and can be undone or finished.
  await gitPull(b);
  fs.writeFileSync(path.join(b, 'paper.tex'), 'ONE\nb\nTHREE\n');
  await gitCommit(b, 'b');
  await gitPush(b);
  fs.writeFileSync(path.join(a, 'paper.tex'), 'ONE\na\nTHREE\n');
  await gitCommit(a, 'a');
  let pull = await gitPull(a);
  assert.equal(pull.ok, false);
  assert.deepEqual(pull.conflicts, ['paper.tex']);
  st = await gitStatus(a);
  assert.equal(st.merging, true);
  assert.equal(st.files[0].kind, 'conflict');
  assert.ok((await gitAbortMerge(a)).ok);
  assert.equal(fs.readFileSync(path.join(a, 'paper.tex'), 'utf8'), 'ONE\na\nTHREE\n');
  assert.equal((await gitStatus(a)).merging, false);
  pull = await gitPull(a);
  assert.equal(pull.ok, false);
  assert.match((await gitCommit(a, 'Merge')).message, /still has both versions/, 'markers left in: no commit');
  fs.writeFileSync(path.join(a, 'paper.tex'), 'ONE\na and b\nTHREE\n');
  assert.ok((await gitCommit(a, 'Merge')).ok, 'committing finishes the merge');
  assert.equal((await gitStatus(a)).merging, false);
  assert.ok((await gitPush(a)).ok);

  // Uncommitted edits in the way of a pull.
  await gitPull(b);
  fs.writeFileSync(path.join(b, 'paper.tex'), 'b again\n');
  await gitCommit(b, 'b again');
  await gitPush(b);
  fs.writeFileSync(path.join(a, 'paper.tex'), 'uncommitted\n');
  assert.match((await gitPull(a)).message, /Commit your changes first/);

  // A paper in a subfolder of a bigger repository: only its own files.
  const mono = path.join(tmp, 'mono');
  fs.mkdirSync(path.join(mono, 'papers', 'p1'), { recursive: true });
  sh(mono, 'init', '-q');
  fs.writeFileSync(path.join(mono, 'code.py'), 'x');
  fs.writeFileSync(path.join(mono, 'papers', 'p1', 'main.tex'), 'x');
  const p1 = path.join(mono, 'papers', 'p1');
  assert.deepEqual((await gitStatus(p1)).files, [{ path: 'main.tex', kind: 'untracked' }]);
  assert.ok((await gitCommit(p1, 'paper')).ok);
  assert.match(sh(mono, 'status', '--porcelain'), /\?\? code\.py/, 'files outside the paper stay uncommitted');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('git: ok');
