import assert from 'node:assert/strict';
import { collectMacros } from '../web/src/visual/macros.ts';
import { expandCall, richRuns, runsText, xcolor } from '../web/src/visual/rich.ts';

const sty = String.raw`
\RequirePackage{kvoptions}
\SetupKeyvalOptions{family=pbyp,prefix=pbyp@}
\DeclareStringOption[Mulberry]{revAEcol}
\DeclareStringOption[NavyBlue]{revAcol}
\DeclareStringOption[YellowOrange]{revBcol}
\newcommand{\revAE}{\textcolor{\pbyp@revAEcol}{\textbf{AE}}\xspace}
\newcommand{\revA}{\textcolor{\pbyp@revAcol}{\textbf{R1}}\xspace}
\newcommand{\revB}{\textcolor{\pbyp@revBcol}{\textbf{R2}}\xspace}
\newcommand{\rev}[1]{%
    \IfEqCase{#1}{%
        {1}{\revA}%
        {2}{\revB}%
    }[\PackageError{ref}{Undefined option to rev: #1}{}]%
}%
\newcommand{\QuestionRevB}[1]{\textbf{\textcolor{\pbyp@revBcol}{R2.#1}}}
`;
const doc = String.raw`
\newcommand{\TODO}{\textcolor{red}{\textbf{[TODO]}}\xspace}
\pdfstringdefDisableCommands{%
  \def\QuestionRevB#1{R2.#1}%
}
\newcommand{\R}{\mathbb{R}}
`;
const macros = { ...collectMacros(sty), ...collectMacros(doc) };
assert.equal(macros['\\pbyp@revAEcol'], 'Mulberry');
assert.notEqual(macros['\\QuestionRevB'], 'R2.#1', 'bookmark-only \\def is ignored');

const runs = (name: string, args: string[] = []) => richRuns(expandCall(name, args, macros)!);
assert.deepEqual(runs('revAE'), [{ text: 'AE', bold: true, color: '#a93c93' }]);
assert.deepEqual(runs('rev', ['2']), [{ text: 'R2', bold: true, color: '#faa21a' }]);
assert.deepEqual(runs('rev', ['1']), [{ text: 'R1', bold: true, color: '#006eb8' }]);
assert.deepEqual(runs('QuestionRevB', ['M1']), [{ text: 'R2.M1', bold: true, color: '#faa21a' }]);
assert.deepEqual(runs('TODO'), [{ text: '[TODO]', bold: true, color: '#ff0000' }]);
assert.equal(runs('R'), null, 'math stays as it was');
assert.equal(runsText(richRuns(String.raw`{\Large\bfseries A}~--- B\%`)!), 'A — B%');
assert.equal(xcolor('NavyBlue!50'), '#80b7dc');
assert.equal(xcolor('red!50!black'), '#800000');
assert.equal(xcolor('nocolor'), null);
console.log('rich: ok');
