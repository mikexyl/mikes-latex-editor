// Compare › Save diff PDF: the file name it saves under, next to the main file.
import { diffSaveName } from '../web/src/diff-name.ts';

let fail = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  want ${JSON.stringify(want)}`}`);
};
const hash = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b';
check('main in the root', diffSaveName('paper.tex', hash), 'paper-diff-1a2b3c4.pdf');
check('main in a subfolder', diffSaveName('rss2027/main.tex', hash), 'rss2027/main-diff-1a2b3c4.pdf');
check('nested subfolders', diffSaveName('a/b/root.tex', hash), 'a/b/root-diff-1a2b3c4.pdf');
check('upper-case .TEX', diffSaveName('Paper.TEX', hash), 'Paper-diff-1a2b3c4.pdf');
check('dots in the name', diffSaveName('v1.2.paper.tex', hash), 'v1.2.paper-diff-1a2b3c4.pdf');
check('short hash', diffSaveName('paper.tex', 'abcd'), 'paper-diff-abcd.pdf');
check('HEAD~1 stays a safe name', diffSaveName('paper.tex', 'HEAD~1'), 'paper-diff-HEAD-1.pdf');
if (fail) { console.log(`${fail} failed`); process.exit(1); }
