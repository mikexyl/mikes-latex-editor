import assert from 'node:assert/strict';
import { framesWithNotes, noteHtml, pageFrames } from '../web/src/beamer-notes.ts';

const src = `\\documentclass{beamer}
\\begin{document}
\\begin{frame}\\titlepage\\note{Welcome.}\\end{frame}
\\begin{frame}{Overlays}
\\begin{itemize}\\item<1-> A\\item<2-> B\\end{itemize}
% \\note{commented out}
\\note[item]{First point}
\\note[item]{Second \\textbf{point}}
\\end{frame}
\\begin{frame}{Plain}x\\end{frame}
\\note{After the frame, 50\\% {nested} done}
\\begin{frame}{Last}y\\end{frame}
\\end{document}
`;

const frames = framesWithNotes('talk.tex', src);
assert.equal(frames.length, 4);
assert.deepEqual(frames.map((f) => [f.begin, f.end]), [[3, 3], [4, 9], [10, 10], [12, 12]]);
assert.deepEqual(frames[0].notes, ['Welcome.']);
assert.deepEqual(frames[1].notes, ['\\item First point', '\\item Second \\textbf{point}']);
assert.deepEqual(frames[2].notes, ['After the frame, 50\\% {nested} done']);
assert.deepEqual(frames[3].notes, []);

// Overlay pages 3 and 4 have no SyncTeX lines: they continue frame 2.
const pages = pageFrames({ pages: 6, files: { 'talk.tex': [[3, 1], [9, 2], [10, 5], [12, 6]] } }, frames);
assert.deepEqual(pages.slice(1).map((f) => frames.indexOf(f!)), [0, 1, 1, 1, 2, 3]);

assert.equal(noteHtml('Say \\emph{hi} -- then go'), '<p>Say <i>hi</i> – then go</p>');
assert.equal(noteHtml('\\item One\\item Two \\textbf{bold}'), '<ul><li>One</li><li>Two <b>bold</b></li></ul>');
assert.equal(noteHtml('a < b \\\\ next'), '<p>a &lt; b</p><p>next</p>');
assert.equal(noteHtml('50\\% \\cite{x} done'), '<p>50% x done</p>');

console.log('beamer-notes: ok');
