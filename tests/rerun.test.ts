import assert from 'node:assert/strict';
import { nativeInput, rerunLink } from '../web/src/present-rerun.ts';

// Links to recordings, with the options split off.
assert.deepEqual(rerunLink('run:demo.rrd'), { target: 'demo.rrd', live: false, opts: { panels: null, play: null } });
assert.deepEqual(rerunLink('run:runs/a b.rrd?panels=time,blueprint&play'),
  { target: 'runs/a b.rrd', live: false, opts: { panels: ['time', 'blueprint'], play: 'play' } });
assert.deepEqual(rerunLink('demo.RRD?panels=all&pause')!.opts, { panels: 'all', play: 'pause' });
assert.deepEqual(rerunLink('demo.rrd?panels=none')!.opts.panels, []);
assert.deepEqual(rerunLink('rerun+http://127.0.0.1:9876/proxy'),
  { target: 'rerun+http://127.0.0.1:9876/proxy', live: true, opts: { panels: null, play: null } });
// Options of ours go, the URL's own query stays.
assert.equal(rerunLink('https://example.org/x.rrd?play')!.target, 'https://example.org/x.rrd');
assert.equal(rerunLink('rerun+https://host/proxy?token=1&play')!.target, 'rerun+https://host/proxy?token=1');
// Not recordings.
assert.equal(rerunLink('run:clip.mp4'), null);
assert.equal(rerunLink('https://rerun.io'), null);

// Input from the presenter's copy, as the desktop app injects it.
assert.deepEqual(nativeInput({ kind: 'mouse', type: 'mouseMove', x: 0.5, y: 0.5, button: 'left', buttons: 1, clickCount: 0, mods: ['shift'] }, 10.4, 20.6),
  [{ type: 'mouseMove', x: 10, y: 21, button: 'left', clickCount: 0, modifiers: ['shift', 'leftButtonDown'] }]);
assert.equal(nativeInput({ kind: 'wheel', x: 0, y: 0, dx: 0, dy: 120, mods: [] }, 0, 0)[0].deltaY, -120);
assert.deepEqual(nativeInput({ kind: 'key', type: 'keyDown', key: ' ', mods: [] }, 0, 0),
  [{ type: 'keyDown', keyCode: 'Space', modifiers: [] }, { type: 'char', keyCode: ' ', modifiers: [] }]);
assert.deepEqual(nativeInput({ kind: 'key', type: 'keyUp', key: 'ArrowLeft', mods: [] }, 0, 0), [{ type: 'keyUp', keyCode: 'Left', modifiers: [] }]);
assert.deepEqual(nativeInput({ kind: 'key', type: 'keyDown', key: 'Dead', mods: [] }, 0, 0), []);

console.log('rerun: ok');
