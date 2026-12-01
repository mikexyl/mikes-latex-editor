// Presenting a PDF (a beamer deck) as slides: one window for the audience (full screen on the
// projector) and one presenter view (current and next slide, notes, timer). Both are this page,
// /present.html?role=audience|presenter, kept in step over a BroadcastChannel. Either window takes
// the keys, so a clicker works whichever one has focus.
//
// Notes: each frame's \note{...}s, read from the source and matched to pages with SyncTeX (see
// beamer-notes.ts), shown as text the presenter can read off. Decks built with
// \setbeameroption{show notes on second screen=right} have pages twice as wide, slide on the left
// and beamer's notes page on the right: the audience then sees the left half and the presenter view
// shows the right half instead.
//
// Videos in the slides (\movie, or a link to a video file) play in place: see present-media.ts.
// Rerun recordings linked from a slide (\href{run:demo.rrd}{...}) open in a live Rerun viewer
// there: see present-rerun.ts.
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { desktop } from './desktop.ts';
import { framesWithNotes, noteHtml, pageFrames, type Frame } from './beamer-notes.ts';
import { MediaLayer, mediaOn, type MediaItem, type Movie, type Play } from './present-media.ts';
import { RerunLayer, rerunOn, type RerunItem } from './present-rerun.ts';

pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';

type Role = 'audience' | 'presenter';
type Screen = 'normal' | 'black' | 'white';
/** What both windows share. The timer is `elapsed` ms plus the time since `runningSince`, if running. */
type State = {
  page: number; screen: Screen; elapsed: number; runningSince: number | null;
  /** Playback of the current slide's videos, by MediaItem key; absent ones haven't started. */
  media: Record<string, Play>;
};
type Message =
  | { type: 'state'; state: State; seq: number }
  | { type: 'hello' }
  | { type: 'end' }
  | { type: 'reload'; root: string; main: string };

const params = new URLSearchParams(location.search);
const main = params.get('main') ?? '';
const root = params.get('root') ?? '';
let role: Role = params.get('role') === 'presenter' ? 'presenter' : 'audience';
/** The window opened for the audience makes the sound (even when switched to the presenter view). */
const sound = params.get('role') !== 'presenter';
const t0 = Number(params.get('t0')) || Date.now();

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = $('app');

let state: State = { page: Math.max(1, Number(params.get('page')) || 1), screen: 'normal', elapsed: 0, runningSince: t0, media: {} };
/** Orders state messages, so a late one never undoes a newer change. Higher wins; ties go by time. */
let seq = 0;

/** The presentation's channel: the windows of one presentation, and the editor (for recompiles). */
const channel = new BroadcastChannel('mikes-present');

let doc: PDFDocumentProxy | null = null;
let task: PDFDocumentLoadingTask | null = null;
let count = 0;

function pdfUrl() {
  const q = new URLSearchParams({ main, t: String(Date.now()) });
  if (root) q.set('root', root);
  return `/api/pdf?${q}`;
}

async function loadDoc() {
  const loading = pdfjs.getDocument({ url: pdfUrl() });
  const next = await loading.promise;
  const old = task;
  task = loading;
  doc = next;
  count = next.numPages;
  pages.clear();
  thumbs = null;
  movies = await fetch(`/api/pdf/media?${query({ main })}`).then((r) => (r.ok ? r.json() : { movies: {} }))
    .then((j: { movies: Record<string, Movie> }) => j.movies).catch(() => ({}));
  mediaCache.clear();
  media.clear();
  rerunCache.clear();
  rerun.hide();
  drawnKey = '';
  state.page = Math.min(state.page, count);
  document.title = `${main.replace(/^.*\//, '').replace(/\.tex$/, '')} · Presentation`;
  void old?.destroy();
  render();
  void warmUp();
}

// ---------- drawing pages ----------

const pages = new Map<number, Promise<PDFPageProxy>>();
const page = (n: number) => {
  let p = pages.get(n);
  if (!p) { p = doc!.getPage(n); pages.set(n, p); }
  return p;
};

/** A page twice as wide as a slide: beamer's "notes on second screen" (slide left, notes right). */
const hasNotes = (p: PDFPageProxy) => {
  const [x0, y0, x1, y1] = p.view;
  return (x1 - x0) / (y1 - y0) > 2.2;
};

type Part = 'slide' | 'notes';
const running = new WeakMap<HTMLElement, { task: RenderTask | null; token: number }>();

/**
 * Draw page `n` (its slide or notes half) to fit `slot`. The new canvas replaces the old one only
 * once drawn, so moving between slides never flashes an empty frame.
 */
async function draw(slot: HTMLElement, n: number, part: Part): Promise<boolean> {
  const run = running.get(slot) ?? { task: null, token: 0 };
  running.set(slot, run);
  const token = ++run.token;
  run.task?.cancel();
  run.task = null;
  if (!doc || n < 1 || n > count) { clearSlot(slot); return false; }
  const p = await page(n);
  if (token !== run.token) return false;
  const split = hasNotes(p);
  if (part === 'notes' && !split) { clearSlot(slot); return false; }
  const base = p.getViewport({ scale: 1 });
  const w = split ? base.width / 2 : base.width;
  const box = slot.getBoundingClientRect();
  if (box.width < 4 || box.height < 4) return false;
  const scale = Math.min(box.width / w, box.height / base.height);
  const dpr = window.devicePixelRatio || 1;
  const vp = p.getViewport({ scale: scale * dpr, offsetX: part === 'notes' ? -(w * scale * dpr) : 0 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale * dpr);
  canvas.height = Math.round(base.height * scale * dpr);
  canvas.style.width = `${canvas.width / dpr}px`;
  canvas.style.height = `${canvas.height / dpr}px`;
  const task = p.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport: vp });
  run.task = task;
  try { await task.promise; } catch { return false; }
  if (token !== run.token) return false;
  run.task = null;
  slot.querySelector(':scope > canvas')?.remove();
  slot.prepend(canvas);
  if (slot === $('stage') && part === 'slide') void placeMedia(n, canvas, base.height, scale);
  return true;
}

function clearSlot(slot: HTMLElement) { slot.querySelector(':scope > canvas')?.remove(); }

// ---------- what each window shows ----------

function render() {
  app.className = role;
  const cover = $('cover');
  // The presenter still sees the slide when the audience's screen is blanked, dimmed.
  cover.hidden = state.screen === 'normal';
  cover.className = `cover ${state.screen}`;
  media.sync(state.media);
  if (!doc) return;
  // Redraw only when the slide, the window's size or the view changed (not on every timer tick).
  const box = $('stage').getBoundingClientRect();
  const key = `${state.page}|${box.width}x${box.height}|${role}`;
  const redraw = key !== drawnKey;
  drawnKey = key;
  if (redraw) void draw($('stage'), state.page, 'slide');
  if (role !== 'presenter') return;
  const last = state.page >= count;
  $('next-end').hidden = !last;
  if (redraw) void draw($('next'), last ? 0 : state.page + 1, 'slide');
  if (redraw) void showNotes(state.page);
  // Not beamer's page labels (the frame numbers): they lag a page behind at each new frame.
  $('where').textContent = `Page ${state.page} of ${count}`;
  $('black-btn').classList.toggle('on', state.screen !== 'normal');
  $('black-btn').textContent = state.screen === 'white' ? 'White' : 'Black';
  if (!$('grid').hidden) markGrid();
  tick();
}

// ---------- notes ----------

/** The frame each page came from (index = page), with its notes; from the last compile. */
let frameOf: (Frame | null)[] = [];
let notesToken = 0;
let notesShown = '';

function query(o: Record<string, string>) {
  const q = new URLSearchParams(o);
  if (root) q.set('root', root);
  return q.toString();
}

async function loadNotes() {
  try {
    const map = await fetch(`/api/synctex/pages?${query({ main })}`).then((r) => r.json()) as
      { pages: number; files: Record<string, [number, number][]> };
    const frames = (await Promise.all(Object.keys(map.files).map(async (file) => {
      const r = await fetch(`/api/file?${query({ path: file })}`);
      if (!r.ok) return [];
      const { content } = await r.json() as { content: string };
      return framesWithNotes(file, content);
    }))).flat();
    frameOf = pageFrames(map, frames);
  } catch {
    frameOf = [];
  }
  notesShown = '';
  if (role === 'presenter') void showNotes(state.page);
}

/** Beamer's own notes page (the right half) if the PDF has one, else the frame's \note text. */
async function showNotes(n: number) {
  const token = ++notesToken;
  const p = doc && n >= 1 && n <= count ? await page(n) : null;
  if (token !== notesToken) return;
  const split = !!p && hasNotes(p);
  $('notes').hidden = !split;
  if (split) void draw($('notes'), n, 'notes');
  const notes = split ? [] : frameOf[n]?.notes ?? [];
  const box = $('notes-text');
  box.hidden = !notes.length;
  const html = notes.length ? noteHtml(notes.join('\n')) : '';
  if (html !== notesShown) {
    notesShown = html;
    box.innerHTML = html;
    box.scrollTop = 0;
  }
  $('no-notes').hidden = split || notes.length > 0;
}

/** Notes text size, kept between presentations. */
let notesSize = Number(localStorage.getItem('present-notes-size')) || 26;
function setNotesSize(px: number) {
  notesSize = Math.min(72, Math.max(12, Math.round(px)));
  app.style.setProperty('--notes-size', `${notesSize}px`);
  try { localStorage.setItem('present-notes-size', String(notesSize)); } catch { /* fine */ }
}
setNotesSize(notesSize);

// ---------- videos ----------

let movies: Record<string, Movie> = {};
const mediaCache = new Map<number, Promise<MediaItem[]>>();
let drawnKey = '';

/** A media file named in the PDF as a URL: relative to the main file's folder, inside the project. */
function mediaSrc(file: string): string | null {
  if (/^https?:\/\//i.test(file)) return file;
  let path = file;
  let base = main.includes('/') ? main.slice(0, main.lastIndexOf('/')) : '';
  if (path.startsWith('/')) {
    if (!root || !path.startsWith(`${root.replace(/\/$/, '')}/`)) return null;
    path = path.slice(root.replace(/\/$/, '').length + 1);
    base = '';
  }
  return `/api/asset?${query({ path, base })}`;
}

function mediaFor(n: number): Promise<MediaItem[]> {
  let m = mediaCache.get(n);
  if (!m) {
    m = doc && n >= 1 && n <= count ? page(n).then((p) => mediaOn(p, movies, mediaSrc)).catch(() => []) : Promise.resolve([]);
    mediaCache.set(n, m);
  }
  return m;
}

async function placeMedia(n: number, canvas: HTMLCanvasElement, pageHeight: number, scale: number) {
  const [items, recordings] = await Promise.all([mediaFor(n), rerunFor(n)]);
  if (n !== state.page || !canvas.isConnected) return;
  media.show(n, items, canvas, pageHeight, scale);
  media.sync(state.media);
  rerun.show(recordings, canvas, pageHeight, scale);
  if (n < count) void rerunFor(n + 1).then((next) => rerun.preload(next[0]));
}

// ---------- Rerun recordings ----------

const rerunCache = new Map<number, Promise<RerunItem[]>>();
function rerunFor(n: number): Promise<RerunItem[]> {
  let r = rerunCache.get(n);
  if (!r) {
    r = doc && n >= 1 && n <= count ? page(n).then((p) => rerunOn(p, rerunSrc)).catch(() => []) : Promise.resolve([]);
    rerunCache.set(n, r);
  }
  return r;
}

/** A recording's URL; the file name goes last, so the viewer sees a URL ending in ".rrd". */
function rerunSrc(file: string): string | null {
  const src = mediaSrc(file);
  if (!src?.startsWith('/api/asset?')) return src;
  const q = new URLSearchParams(src.slice('/api/asset?'.length));
  const path = q.get('path')!;
  q.delete('path');
  q.set('path', path);
  return `/api/asset?${q}`;
}

/** If the deck has recordings, start the viewer and load the first one now: it takes a while. */
async function warmUp() {
  if (!sound) return;
  const loaded = doc;
  for (let n = 1; n <= count && doc === loaded; n++) {
    const items = await rerunFor(n);
    if (items.length) { rerun.preload(items[0]); return; }
  }
}

const rerun = new RerunLayer($('stage'), sound, desktop?.presentInput ? (ev) => desktop!.presentInput!(ev) : null);

const media = new MediaLayer($('stage'), {
  toggle: (key) => toggleMedia(key),
  seek: (key, time) => {
    const cur = state.media[key];
    update({ media: { ...state.media, [key]: { playing: cur?.playing ?? false, time, at: Date.now() } } });
  },
}, () => sound);
setInterval(() => media.sync(state.media), 250);

function toggleMedia(key: string) {
  const here = media.timeOf(key);
  const cur = state.media[key];
  const now = Date.now();
  const playing = !!cur && here !== null && here.playing;
  update({
    media: {
      ...state.media,
      [key]: playing
        ? { playing: false, time: here.time, at: now }
        : { playing: true, time: here && !here.ended ? here.time : 0, at: now },
    },
  });
}

/** Start the videos of page `n` that play by themselves (autostart). */
async function autostart(n: number) {
  const items = (await mediaFor(n)).filter((i) => i.autostart && !state.media[i.key]);
  if (!items.length || state.page !== n) return;
  const now = Date.now();
  update({ media: { ...state.media, ...Object.fromEntries(items.map((i) => [i.key, { playing: true, time: 0, at: now }])) } });
}

/** "Next" on a slide with a video that hasn't been started plays it first (like PowerPoint). */
async function startPendingVideo(): Promise<boolean> {
  const items = await mediaFor(state.page);
  const pending = items.find((i) => i.src && !state.media[i.key] && !media.failed(i.key));
  if (!pending) return false;
  update({ media: { ...state.media, [pending.key]: { playing: true, time: 0, at: Date.now() } } });
  return true;
}

/** K: play or pause the video playing now, else the slide's first. */
async function toggleCurrentVideo() {
  const items = await mediaFor(state.page);
  const target = items.find((i) => state.media[i.key]?.playing) ?? items[0];
  if (target) toggleMedia(target.key);
}

// ---------- shared state ----------

function update(change: Partial<State>) {
  state = { ...state, ...change };
  seq += 1;
  channel.postMessage({ type: 'state', state, seq } satisfies Message);
  render();
}

channel.onmessage = (e: MessageEvent<Message>) => {
  const m = e.data;
  if (m.type === 'state') {
    if (m.seq < seq) return;
    seq = m.seq;
    state = m.state;
    render();
  } else if (m.type === 'hello') {
    channel.postMessage({ type: 'state', state, seq } satisfies Message);
  } else if (m.type === 'end') {
    close();
  } else if (m.type === 'reload' && m.root === root && m.main === main) {
    void loadDoc().then(loadNotes).catch(() => { /* keep showing the old PDF */ });
  }
};

const go = (n: number) => {
  if (!count) return;
  const page = Math.min(count, Math.max(1, n));
  if (page === state.page && state.screen === 'normal') return;
  const moved = page !== state.page;
  update(moved ? { page, screen: 'normal', media: {} } : { screen: 'normal' });
  if (moved) void autostart(page);
};
let nextBusy = false;
const next = () => {
  if (nextBusy) return;
  nextBusy = true;
  void startPendingVideo().then((started) => { if (!started) go(state.page + 1); }).finally(() => { nextBusy = false; });
};
const prev = () => go(state.page - 1);
const toggleScreen = (s: Screen) => update({ screen: state.screen === s ? 'normal' : s });

function elapsedNow() { return state.elapsed + (state.runningSince ? Date.now() - state.runningSince : 0); }
function toggleTimer() {
  update(state.runningSince
    ? { elapsed: elapsedNow(), runningSince: null }
    : { runningSince: Date.now() });
}
const resetTimer = () => update({ elapsed: 0, runningSince: state.runningSince ? Date.now() : null });

function end() {
  channel.postMessage({ type: 'end' } satisfies Message);
  close();
}
function close() {
  if (desktop?.presentEnd) void desktop.presentEnd();
  else window.close();
}

/** Swap the two displays; with a single window, switch it between slides and presenter view. */
async function swap() {
  const swapped = desktop?.presentSwap ? await desktop.presentSwap() : false;
  if (!swapped) setRole(role === 'presenter' ? 'audience' : 'presenter');
}
function setRole(r: Role) {
  role = r;
  clearSlot($('stage'));
  media.clear();
  rerun.hide();
  drawnKey = '';
  render();
}
// Electron moves a window to the other role when the displays change (see electron/main.ts).
(window as unknown as { presentSetRole: (r: Role) => void }).presentSetRole = setRole;

// ---------- timer and clock ----------

function fmt(ms: number) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}
function tick() {
  if (role !== 'presenter') return;
  $('timer').textContent = fmt(elapsedNow());
  $('timer').classList.toggle('paused', !state.runningSince);
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
setInterval(tick, 500);

// ---------- overview of all slides ----------

let thumbs: HTMLElement[] | null = null;

function showGrid(show: boolean) {
  const grid = $('grid');
  grid.hidden = !show;
  if (!show || !doc) return;
  if (!thumbs) {
    grid.replaceChildren();
    thumbs = [];
    for (let n = 1; n <= count; n++) {
      const cell = document.createElement('button');
      cell.className = 'thumb';
      cell.title = `Go to page ${n}`;
      const slot = document.createElement('div');
      slot.className = 'slot';
      const num = document.createElement('span');
      num.textContent = String(n);
      cell.append(slot, num);
      cell.onclick = () => { go(n); showGrid(false); };
      grid.append(cell);
      thumbs.push(cell);
    }
    // Draw thumbnails as they scroll into view.
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        seen.unobserve(e.target);
        const n = thumbs!.indexOf(e.target as HTMLElement) + 1;
        void draw((e.target as HTMLElement).querySelector('.slot')!, n, 'slide');
      }
    }, { root: grid, rootMargin: '200px' });
    for (const t of thumbs) seen.observe(t);
  }
  markGrid();
  thumbs[state.page - 1]?.scrollIntoView({ block: 'center' });
  thumbs[state.page - 1]?.focus();
}
function markGrid() {
  thumbs?.forEach((t, i) => t.classList.toggle('current', i === state.page - 1));
}

// ---------- keys, clicks, mouse ----------

let typed = '';
function showTyped() {
  $('goto').hidden = !typed;
  $('goto').textContent = `Go to page ${typed}`;
}

window.addEventListener('keyup', (e) => { rerun.takesKey(e); });
window.addEventListener('keydown', (e) => {
  if (rerun.takesKey(e)) return; // the Rerun viewer has the keyboard
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const gridOpen = !$('grid').hidden;
  if (/^[0-9]$/.test(e.key)) { typed = (typed + e.key).slice(-4); showTyped(); return; }
  if (e.key === 'Enter' && typed) { go(Number(typed)); typed = ''; showTyped(); e.preventDefault(); return; }
  if (e.key === 'Backspace' && typed) { typed = typed.slice(0, -1); showTyped(); return; }
  typed = '';
  showTyped();
  if (gridOpen && (e.key === 'Escape' || e.key === 'g' || e.key === 'G')) { showGrid(false); e.preventDefault(); return; }
  if (gridOpen && e.key === 'Enter') return; // the focused thumbnail's click
  switch (e.key) {
    case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ': case 'Enter': case 'n': case 'N':
      next(); break;
    case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace': case 'p': case 'P':
      prev(); break;
    case 'Home': go(1); break;
    case 'End': go(count); break;
    case 'b': case 'B': case '.': toggleScreen('black'); break;
    case 'w': case 'W': case ',': toggleScreen('white'); break;
    case 'g': case 'G': if (role === 'presenter') showGrid(true); break;
    case 's': case 'S': void swap(); break;
    case 'r': case 'R': resetTimer(); break;
    case 't': case 'T': toggleTimer(); break;
    case '+': case '=': setNotesSize(notesSize * 1.15); break;
    case '-': case '_': setNotesSize(notesSize / 1.15); break;
    case 'k': case 'K': void toggleCurrentVideo(); break;
    case 'f': case 'F':
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen().catch(() => {});
      break;
    case 'Escape': if (!document.fullscreenElement || desktop) end(); break;
    case 'F5': break; // the clicker's "start" button: we're already presenting
    default: return;
  }
  e.preventDefault();
});

$('stage').addEventListener('click', () => {
  // A click beside the Rerun viewer first gives the keys back to the slides.
  if (rerun.active) rerun.setActive(false);
  else next();
});
$('stage').addEventListener('contextmenu', (e) => { e.preventDefault(); prev(); });
$('next').addEventListener('click', () => next());
$('prev-btn').onclick = prev;
$('next-btn').onclick = next;
$('black-btn').onclick = () => toggleScreen(state.screen === 'white' ? 'white' : 'black');
$('grid-btn').onclick = () => showGrid($('grid').hidden !== false);
$('swap-btn').onclick = () => void swap();
$('end-btn').onclick = end;
$('font-up').onclick = () => setNotesSize(notesSize * 1.15);
$('font-down').onclick = () => setNotesSize(notesSize / 1.15);
$('timer').onclick = toggleTimer;
$('timer').ondblclick = resetTimer;
// Buttons mustn't keep focus: Space and Enter are "next slide", not "press the button again".
for (const b of document.querySelectorAll('button')) b.addEventListener('mouseup', () => b.blur());

// The audience sees no pointer unless it moves.
let idle: number | undefined;
window.addEventListener('mousemove', () => {
  document.body.classList.remove('no-cursor');
  clearTimeout(idle);
  idle = window.setTimeout(() => document.body.classList.add('no-cursor'), 2000);
});

let resizeFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    drawnKey = '';
    render();
    if (thumbs) { thumbs = null; if (!$('grid').hidden) showGrid(true); }
  });
});

// ---------- start ----------

function message(text: string) {
  $('message').hidden = !text;
  $('message').textContent = text;
}

render();
void loadNotes();
loadDoc()
  .then(() => {
    channel.postMessage({ type: 'hello' } satisfies Message); // join a presentation already running
    if (sound) void autostart(state.page); // the first slide's own videos (once, from one window)
  })
  .catch((e) => message(`Couldn't open the PDF: ${(e as Error).message}. Compile the document first.`));
