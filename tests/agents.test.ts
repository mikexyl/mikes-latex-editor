import assert from 'node:assert/strict';
import { applyEdits, withFileLock } from '../server/agents.ts';

// Edits: exact text, once, in order; all or nothing.
assert.equal(applyEdits('a b c', [{ old_string: 'b', new_string: 'B' }]).content, 'a B c');
assert.equal(applyEdits('x x x', [{ old_string: 'x', new_string: 'y', replace_all: true }]).content, 'y y y');
assert.equal(applyEdits('one two', [{ old_string: 'one', new_string: '1' }, { old_string: 'two', new_string: '2' }]).content, '1 2');
assert.throws(() => applyEdits('x x', [{ old_string: 'x', new_string: 'y' }]), /occurs 2 times/);
assert.throws(() => applyEdits('abc', [{ old_string: 'zzz', new_string: 'y' }]), /not found/);
assert.throws(() => applyEdits('abc', [{ old_string: 'a', new_string: 'A' }, { old_string: 'q', new_string: 'Q' }]), /edit 2/);
// $ patterns in the replacement are taken literally (LaTeX is full of $).
assert.equal(applyEdits('m', [{ old_string: 'm', new_string: '$$&$1' }]).content, '$$&$1');

// Writers of one file take turns.
const order: string[] = [];
const slow = (tag: string, ms: number) => withFileLock('/f', async () => { order.push(`${tag}<`); await new Promise((r) => setTimeout(r, ms)); order.push(`>${tag}`); });
await Promise.all([slow('a', 30), slow('b', 1), slow('c', 1)]);
assert.deepEqual(order, ['a<', '>a', 'b<', '>b', 'c<', '>c']);
console.log('agents: ok');
