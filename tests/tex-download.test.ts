import assert from 'node:assert/strict';
import { downloadFailed, notRelocatable, preambleFiles } from '../server/tex.ts';

// tlmgr can exit with success even though a package never arrived; these must count as failures.
assert.ok(downloadFailed('TLPDB::_install_data: downloading did not succeed (download_file failed) for https://mirror.example/tlnet/archive/tcolorbox.tar.xz'));
assert.ok(downloadFailed('tlmgr: prefetching failed (tcolorbox.tar.xz not downloaded), downloading normally'));
assert.ok(downloadFailed('curl: (28) Failed to connect to mirror.example port 443: Connection timed out'));
// A normal install is not a failure.
assert.ok(!downloadFailed(`tlmgr: package repository https://mirror.example/tlnet (verified)
[1/1, ??:??/??:??] install: tcolorbox [232k]
running mktexlsr ...
done running mktexlsr.`));
// Packages with a program (glossaries) are refused in user mode, also with exit code 0.
assert.deepEqual(notRelocatable('tlmgr: package glossaries is not relocatable, cannot install it in user mode!'), ['glossaries']);
assert.deepEqual(notRelocatable('[1/1, ??:??/??:??] install: tcolorbox [232k]'), []);
// The preamble reader: class, packages (several per line, options), \input files; not comments
// or anything after \begin{document}.
const pre = preambleFiles(String.raw`\documentclass[conference]{IEEEtran}
\usepackage[most]{tcolorbox}
\usepackage{amsmath, amssymb,
  siunitx}
% \usepackage{commented}
\RequirePackage{glossaries}\usepackage{a}% trailing comment
\input{preamble/macros}
\usepackage{\mypkg}
\begin{document}
\usepackage{late}
\end{document}`);
assert.deepEqual(pre.files, ['IEEEtran.cls', 'tcolorbox.sty', 'amsmath.sty', 'amssymb.sty', 'siunitx.sty', 'glossaries.sty', 'a.sty']);
assert.deepEqual(pre.inputs, ['preamble/macros']);
console.log('tex-download: ok');
