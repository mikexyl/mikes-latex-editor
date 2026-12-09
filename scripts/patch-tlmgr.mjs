#!/usr/bin/env node
// tlmgr runs a few programs as `'$path'`, which breaks when the path has an apostrophe, as the
// installed app's does (/Applications/Mike's Quill.app/…): "could not run …/config.guess". Escape
// the apostrophes in those paths. Run on a bundled TeX Live (default build/texlive); idempotent.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = '# patched for apostrophes';
// Perl: a copy of $name with each ' written as '\'' so it can sit inside '…' in a shell command.
const escaped = (name) => String.raw`(my $${name}_q = $${name}) =~ s/'/'\\''/g; ${MARK}` + '\n      ';

const EDITS = [
  ["my $paren_cmdout = `'$config_shell' -c", escaped('config_shell') + "my $paren_cmdout = `'$config_shell_q' -c"],
  ["chomp (my $guessed_platform = `'$config_shell' '$config_guess'`);",
    escaped('config_guess') + "chomp (my $guessed_platform = `'$config_shell_q' '$config_guess_q'`);"],
  [`my $ret = system("'$def' $arg >/dev/null 2>&1" );`, escaped('def') + `my $ret = system("'$def_q' $arg >/dev/null 2>&1" );`],
];

/** Patch the TeX Live at `tl`; returns how many commands were changed (0 if already patched). */
export function patchTlmgr(tl) {
  const file = path.join(tl, 'tlpkg', 'TeXLive', 'TLUtils.pm');
  let s = fs.readFileSync(file, 'utf8');
  if (s.includes(MARK)) return 0;
  for (const [from, to] of EDITS) {
    if (!s.includes(from)) throw new Error(`patch-tlmgr: TLUtils.pm has changed, not found: ${from}`);
    s = s.replace(from, to);
  }
  fs.writeFileSync(file, s);
  return EDITS.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tl = path.resolve(process.argv[2] ?? path.join(root, 'build', 'texlive'));
  console.log(`[tex] patched ${patchTlmgr(tl)} tlmgr command(s) in ${tl}`);
}
