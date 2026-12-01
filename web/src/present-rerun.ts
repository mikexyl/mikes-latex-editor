// Rerun recordings (https://rerun.io) in presented slides: the Rerun viewer runs live inside the
// slide, where the deck links to a recording, e.g.
//   \href{run:demo.rrd}{\includegraphics{demo-poster}}        a recording in the project folder
//   \href{run:demo.rrd?panels=time,blueprint&play}{...}       with options (below)
//   \href{rerun+http://127.0.0.1:9876/proxy}{...}             a live stream (the SDK's serve_grpc)
// The link's box is where the viewer goes; until the recording has loaded, the slide (its poster
// image) shows. Options, after a `?`:
//   panels=time,blueprint,selection,top   the viewer's panels to show (default: the time panel's
//                                          playback bar only); panels=all shows the viewer as is
//   play / pause                           play, or stay paused, when the slide is shown (else
//                                          as the viewer does: files start playing)
//
// The window opened for the audience (the projector) runs the viewer: it's the one people look at,
// and it can be used there with a mouse. The presenter view shows a live copy of it (the viewer's
// canvas streamed over WebRTC between the two windows), and passes the mouse, wheel and keys used
// on that copy on to the real one (the desktop app injects them as real input), so the presenter
// can rotate a 3D view or scrub the timeline from their own screen.
import type { PDFPageProxy } from 'pdfjs-dist';
import type { Panel, WebViewer } from '@rerun-io/web-viewer';

/** `panels`: the ones to show expanded, 'all' for the viewer as it is, null for the playback bar only. */
export type RerunOptions = { panels: Panel[] | 'all' | null; play: 'play' | 'pause' | null };

export type RerunItem = {
  /** "page:rN". */
  key: string;
  /** Where it goes, in PDF points (x0, y0, x1, y1, origin bottom left). */
  rect: number[];
  /** What the viewer opens (absolute URL), or null when it can't be reached (outside the project). */
  url: string | null;
  /** As written in the deck, for messages. */
  name: string;
  opts: RerunOptions;
};

const PANELS: Panel[] = ['top', 'blueprint', 'selection', 'time'];

/** A link to a recording, with our options split off; null if it isn't one. */
export function rerunLink(link: string): { target: string; live: boolean; opts: RerunOptions } | null {
  const s = link.trim().replace(/^(?:run:|file:(?:\/\/(?=\/))?)/, '');
  const live = /^rerun\+https?:\/\//i.test(s);
  const q = s.indexOf('?');
  const path = q < 0 ? s : s.slice(0, q);
  if (!live && !/\.rrd$/i.test(path)) return null;
  const params = new URLSearchParams(q < 0 ? '' : s.slice(q + 1));
  const opts: RerunOptions = { panels: null, play: params.has('pause') ? 'pause' : params.has('play') ? 'play' : null };
  const panels = params.get('panels');
  if (panels !== null) {
    opts.panels = panels.trim() === 'all' ? 'all'
      : panels.split(/[,;\s]+/).map((p) => p.trim().toLowerCase()).filter((p): p is Panel => (PANELS as string[]).includes(p));
  }
  params.delete('panels');
  params.delete('play');
  params.delete('pause');
  const rest = params.toString();
  return { target: rest ? `${path}?${rest}` : path, live, opts };
}

/** The recordings linked on a page. `src` maps a file in the project to a URL (null: can't). */
export async function rerunOn(page: PDFPageProxy, src: (file: string) => string | null): Promise<RerunItem[]> {
  const items: RerunItem[] = [];
  for (const a of await page.getAnnotations()) {
    if (a.subtype !== 'Link' || typeof a.unsafeUrl !== 'string') continue;
    const link = rerunLink(a.unsafeUrl);
    if (!link) continue;
    const remote = link.live || /^https?:\/\//i.test(link.target);
    const url = remote ? link.target : src(link.target);
    items.push({
      key: `${page.pageNumber}:r${items.length}`, rect: a.rect, name: link.target, opts: link.opts,
      url: url && new URL(url, location.href).href,
    });
  }
  return items;
}

/** What the window running the viewer reports, for the presenter view's copy. */
type Status = { key: string; state: 'loading' | 'ready' | 'failed'; text?: string };

/** Input on the presenter's copy, in fractions of the box (0..1). */
export type RerunInput =
  | { kind: 'mouse'; type: 'mouseDown' | 'mouseUp' | 'mouseMove'; x: number; y: number; button: 'left' | 'middle' | 'right'; buttons: number; clickCount: number; mods: string[] }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number; mods: string[] }
  | { kind: 'key'; type: 'keyDown' | 'keyUp'; key: string; mods: string[] };

type Msg =
  | { type: 'status'; status: Status | null }
  | { type: 'hello' }
  | { type: 'want'; from: string }
  | { type: 'offer'; to: string; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; from: string; sdp: RTCSessionDescriptionInit }
  | { type: 'ice'; to?: string; from?: string; candidate: RTCIceCandidateInit }
  | { type: 'input'; ev: RerunInput };

/** An input event as Electron's webContents.sendInputEvent takes it. */
export type NativeInput = Record<string, unknown> & { type: string };

/** Whether a recording in the project is there (asking first keeps the viewer's error popups off the projector). */
async function reachable(url: string): Promise<boolean> {
  if (!url.startsWith(location.origin)) return true;
  return fetch(url, { method: 'HEAD' }).then((r) => r.ok, () => false);
}

/** Between two windows of one machine: send the copy sharp from the start, not ramping up from a blur. */
function sharp(sdp: string | undefined): string | undefined {
  const params = 'x-google-start-bitrate=20000;x-google-min-bitrate=5000;x-google-max-bitrate=40000';
  return sdp?.replace(/a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1)\/90000\r\n(a=fmtp:\1 [^\r\n]*)?/g, (m, pt: string, fmtp?: string) => (
    fmtp ? m.replace(fmtp, `${fmtp};${params}`) : `${m}a=fmtp:${pt} ${params}\r\n`
  ));
}

/** Keys the slides keep even while the viewer has the keyboard: the clicker's. */
const SLIDE_KEYS = new Set(['PageUp', 'PageDown', 'F5']);

const mods = (e: MouseEvent | KeyboardEvent) => [
  ...(e.shiftKey ? ['shift'] : []), ...(e.ctrlKey ? ['control'] : []), ...(e.altKey ? ['alt'] : []), ...(e.metaKey ? ['meta'] : []),
];
const BUTTONS = ['left', 'middle', 'right'] as const;
const BUTTON_DOWN = [['leftButtonDown', 1], ['rightButtonDown', 2], ['middleButtonDown', 4]] as const;

/** Electron's name for a key (an Accelerator key code). */
function keyCode(key: string): string | null {
  const named: Record<string, string> = {
    ' ': 'Space', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Enter: 'Enter',
    Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', '+': 'Plus', Shift: 'Shift', Control: 'Control', Alt: 'Alt', Meta: 'Meta',
  };
  if (named[key]) return named[key];
  if (/^F\d{1,2}$/.test(key) || key.length === 1) return key.length === 1 ? key.toUpperCase() : key;
  return null;
}

/** The input to inject into the viewer's window, for an event at `x`, `y` (CSS px in that window). */
export function nativeInput(ev: RerunInput, x: number, y: number): NativeInput[] {
  if (ev.kind === 'mouse') {
    const modifiers = [...ev.mods, ...BUTTON_DOWN.filter(([, bit]) => ev.buttons & bit).map(([name]) => name)];
    return [{ type: ev.type, x: Math.round(x), y: Math.round(y), button: ev.button, clickCount: ev.clickCount, modifiers }];
  }
  if (ev.kind === 'wheel') {
    // Chromium's wheel deltas point the other way from the DOM's.
    return [{ type: 'mouseWheel', x: Math.round(x), y: Math.round(y), deltaX: -ev.dx, deltaY: -ev.dy, canScroll: true, hasPreciseScrollingDeltas: true, modifiers: ev.mods }];
  }
  const code = keyCode(ev.key);
  if (!code) return [];
  const out: NativeInput[] = [{ type: ev.type, keyCode: code, modifiers: ev.mods }];
  // Typed text needs its character too.
  if (ev.type === 'keyDown' && ev.key.length === 1 && !ev.mods.some((m) => m === 'control' || m === 'meta')) out.push({ type: 'char', keyCode: ev.key, modifiers: ev.mods });
  return out;
}

/**
 * The Rerun viewer over the current slide (`host`: this window runs it), or the live copy of it
 * that the presenter view shows and works through.
 */
export class RerunLayer {
  private layer: HTMLElement;
  private box: HTMLElement;
  private msg: HTMLElement;
  private video: HTMLVideoElement | null = null;
  private channel = new BroadcastChannel('mikes-present-rerun');
  private item: RerunItem | null = null;
  private status: Status | null = null;
  // host
  private viewer: Promise<WebViewer> | null = null;
  private v: WebViewer | null = null;
  private shownUrl = '';
  private loads = new Map<string, Promise<void>>();
  private peers = new Map<string, RTCPeerConnection>();
  private stream: MediaStream | null = null;
  // copy
  private id = Math.random().toString(36).slice(2);
  private pc: RTCPeerConnection | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private wanted = 0;
  /** The presenter is working the viewer through the copy: keys go to it. */
  active = false;

  constructor(slot: HTMLElement, readonly host: boolean, private inject: ((ev: NativeInput) => Promise<void>) | null) {
    this.layer = document.createElement('div');
    this.layer.className = 'media-layer';
    this.box = document.createElement('div');
    this.box.className = `rerun ${host ? 'host' : 'copy'}`;
    this.box.hidden = true;
    this.msg = document.createElement('div');
    this.msg.className = 'media-msg rerun-msg';
    this.msg.hidden = true;
    this.box.append(this.msg);
    this.layer.append(this.box);
    slot.append(this.layer);
    // Clicks in the viewer are for the viewer, not "next slide".
    for (const ev of ['click', 'contextmenu', 'dblclick'] as const) this.box.addEventListener(ev, (e) => e.stopPropagation());
    this.channel.onmessage = (e: MessageEvent<Msg>) => void this.onMessage(e.data);
    if (!host) { this.listenForInput(); this.post({ type: 'hello' }); setInterval(() => this.paint(), 2000); }
  }

  /** Show `items` (page `page`'s, only the first one is used) over the canvas, at `scale` CSS px per point. */
  show(items: RerunItem[], canvas: HTMLCanvasElement, pageHeight: number, scale: number) {
    const item = items[0] ?? null;
    if (!item) { this.hide(); return; }
    this.layer.style.left = `${canvas.offsetLeft}px`;
    this.layer.style.top = `${canvas.offsetTop}px`;
    this.layer.style.width = canvas.style.width;
    this.layer.style.height = canvas.style.height;
    const [x0, y0, x1, y1] = item.rect;
    const s = this.box.style;
    s.left = `${Math.min(x0, x1) * scale}px`;
    s.top = `${(pageHeight - Math.max(y0, y1)) * scale}px`;
    s.width = `${Math.abs(x1 - x0) * scale}px`;
    s.height = `${Math.abs(y1 - y0) * scale}px`;
    this.box.hidden = false;
    const same = this.item?.key === item.key && this.item.url === item.url;
    this.item = item;
    if (same) return;
    this.setActive(false);
    if (this.host) void this.load(item);
    else this.paint();
  }

  hide() {
    if (!this.item && this.box.hidden) return;
    this.item = null;
    this.box.hidden = true;
    this.box.classList.remove('ready');
    this.setActive(false);
    if (this.host) this.setStatus(null);
    else this.paint();
  }

  /** Get the viewer ready early (it takes a few seconds to start), and load `item` without showing it. */
  preload(item: RerunItem | undefined) {
    if (!this.host || !item?.url) return;
    const url = item.url;
    void reachable(url).then(async (ok) => {
      if (!ok) return;
      await this.loadUrl(await this.ensure(), url, false);
      this.reshow();
    }).catch(() => {});
  }

  /** The viewer makes a recording that finished loading the one shown: show this slide's again. */
  private reshow() {
    const url = this.item?.url;
    if (url && url === this.shownUrl) void this.v?.open(url, { navigate: true }).catch(() => {});
  }

  /** Whether this keydown is for the viewer (not the slides); forwards it from the copy. */
  takesKey(e: KeyboardEvent): boolean {
    if (this.box.hidden) return false;
    if (this.host) {
      const inside = !!document.activeElement && this.box.contains(document.activeElement);
      if (!inside || SLIDE_KEYS.has(e.key)) return false;
      if (e.key === 'Escape' && e.type === 'keydown') { (document.activeElement as HTMLElement).blur(); e.preventDefault(); }
      return true;
    }
    if (!this.active || SLIDE_KEYS.has(e.key)) return false;
    e.preventDefault();
    if (e.key === 'Escape') { if (e.type === 'keydown') this.setActive(false); return true; }
    this.post({ type: 'input', ev: { kind: 'key', type: e.type === 'keyup' ? 'keyUp' : 'keyDown', key: e.key, mods: mods(e) } });
    return true;
  }

  /** Stop sending keys to the viewer (a click elsewhere on the slide). */
  setActive(on: boolean) {
    this.active = on && !this.host;
    this.box.classList.toggle('active', this.active);
  }

  // ---------- the window running the viewer ----------

  private ensure(): Promise<WebViewer> {
    this.viewer ??= (async () => {
      const { WebViewer } = await import('@rerun-io/web-viewer');
      const v = new WebViewer();
      await v.start(null, this.box, {
        width: '100%', height: '100%', hideWelcomeScreen: true, analytics: 'off', checkForUpdatesOnStartup: false,
        theme: 'dark', allowFullscreen: false, enableHistory: false,
      });
      this.v = v;
      v.on('recording_open', () => this.reshow());
      return v;
    })();
    this.viewer.catch(() => { this.viewer = null; });
    return this.viewer;
  }

  private loadUrl(v: WebViewer, url: string, navigate: boolean): Promise<void> {
    let p = this.loads.get(url);
    if (!p) {
      p = v.open(url, { navigate }).then(() => {});
      p.catch(() => this.loads.delete(url));
      this.loads.set(url, p);
    }
    return navigate ? p.then(() => v.open(url, { navigate: true })).then(() => {}) : p;
  }

  private async load(item: RerunItem) {
    const still = () => this.item === item;
    this.box.classList.remove('ready');
    if (!item.url) return this.fail(item, `Can't open ${item.name}: it isn't in the project folder.`);
    this.setStatus({ key: item.key, state: 'loading' });
    if (!(await reachable(item.url))) return this.fail(item, `Can't open ${item.name}: file not found.`);
    if (!still()) return;
    let v: WebViewer;
    try { v = await this.ensure(); } catch (e) { return this.fail(item, `The Rerun viewer didn't start: ${(e as Error).message}`); }
    if (!still()) return;
    try {
      const since = (await v.getLogs().catch(() => [])).at(-1)?.sequence;
      await this.loadUrl(v, item.url, false);
      // open() answers after ten seconds at most: a big file may still be arriving. It has a
      // recording once something arrived; an error in the viewer's log means it won't.
      for (let i = 0; ; i++) {
        if (!still()) return;
        const { storeIds } = await v.open(item.url, { navigate: true });
        if (storeIds.length) break;
        const error = (await v.getLogs(since).catch(() => [])).find((l) => l.level === 'ERROR');
        if (error || i > 300) throw new Error(error ? error.message.split('\n')[0] : 'nothing arrived from it.');
        await new Promise((r) => setTimeout(r, 300));
      }
    } catch (e) {
      this.loads.delete(item.url);
      // The viewer's own words about a bad file name its importers; ours say what to do.
      const why = item.url.startsWith(location.origin)
        ? 'the Rerun viewer can\'t read it (a damaged file, or recorded with a Rerun newer than 0.44).'
        : (e as Error).message || 'the viewer refused it.';
      return this.fail(item, `Can't open ${item.name}: ${why}`);
    }
    if (!still()) return;
    this.shownUrl = item.url;
    const panels = item.opts.panels;
    for (const p of PANELS) {
      v.overridePanelState(p, panels === 'all' ? null
        : panels === null ? (p === 'time' ? 'collapsed' : 'hidden')
        : panels.includes(p) ? 'expanded' : 'hidden');
    }
    if (item.opts.play) await v.setTime({ playState: item.opts.play === 'play' ? 'playing' : 'paused' }).catch(() => {});
    this.forget(item.url);
    this.msg.hidden = true;
    this.box.classList.add('ready');
    this.setStatus({ key: item.key, state: 'ready' });
  }

  /** Close recordings that aren't on this slide, so memory doesn't fill up over a talk. */
  private forget(keep: string) {
    for (const url of [...this.loads.keys()]) {
      if (url === keep || this.loads.size <= 2) continue;
      this.loads.delete(url);
      void this.v?.close(url).catch(() => {});
    }
  }

  private fail(item: RerunItem, text: string) {
    if (this.item !== item) return;
    this.msg.hidden = false;
    this.msg.textContent = text;
    this.box.classList.add('failed');
    this.setStatus({ key: item.key, state: 'failed', text });
  }

  private setStatus(s: Status | null) {
    this.status = s;
    if (!s || s.state !== 'failed') this.box.classList.remove('failed');
    this.post({ type: 'status', status: s });
  }

  private post(m: Msg) { this.channel.postMessage(m); }

  private async onMessage(m: Msg) {
    if (this.host) {
      if (m.type === 'hello') {
        this.post({ type: 'status', status: this.status });
      } else if (m.type === 'want') {
        await this.offer(m.from);
      } else if (m.type === 'answer') {
        await this.peers.get(m.from)?.setRemoteDescription(m.sdp).catch(() => {});
      } else if (m.type === 'ice' && m.from) {
        await this.peers.get(m.from)?.addIceCandidate(m.candidate).catch(() => {});
      } else if (m.type === 'input') {
        this.input(m.ev);
      }
      return;
    }
    if (m.type === 'status') {
      this.status = m.status;
      this.paint();
    } else if (m.type === 'offer' && m.to === this.id) {
      await this.answer(m.sdp);
    } else if (m.type === 'ice' && m.to === this.id) {
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(m.candidate).catch(() => {});
      else this.pendingIce.push(m.candidate);
    }
  }

  /** Stream the viewer's canvas to the copy `to`. */
  private async offer(to: string) {
    const canvas = this.v?.canvas ?? this.box.querySelector('canvas');
    if (!canvas) return;
    this.peers.get(to)?.close();
    const pc = new RTCPeerConnection();
    this.peers.set(to, pc);
    this.stream ??= canvas.captureStream(30);
    for (const t of this.stream.getVideoTracks()) {
      // Sharp, not smooth: keep the full resolution (thin lines, labels), and allow the bitrate for it.
      t.contentHint = 'detail';
      const sender = pc.addTrack(t, this.stream);
      const params = sender.getParameters();
      params.degradationPreference = 'maintain-resolution';
      for (const enc of params.encodings ?? []) enc.maxBitrate = 40_000_000;
      void sender.setParameters(params).catch(() => {});
    }
    pc.onicecandidate = (e) => { if (e.candidate) this.post({ type: 'ice', to, candidate: e.candidate.toJSON() }); };
    const offer = await pc.createOffer();
    offer.sdp = sharp(offer.sdp);
    await pc.setLocalDescription(offer);
    this.post({ type: 'offer', to, sdp: offer });
  }

  /** Inject the presenter's input into this window, where the viewer is. */
  private input(ev: RerunInput) {
    if (this.box.hidden || !this.box.classList.contains('ready')) return;
    const r = this.box.getBoundingClientRect();
    const x = r.left + (ev.kind === 'key' ? 0.5 : ev.x) * r.width;
    const y = r.top + (ev.kind === 'key' ? 0.5 : ev.y) * r.height;
    if (this.inject) for (const n of nativeInput(ev, x, y)) void this.inject(n);
    else this.synthetic(ev, x, y);
  }

  /** Without the desktop app: DOM events (the viewer may ignore some of them). */
  private synthetic(ev: RerunInput, x: number, y: number) {
    const target = this.v?.canvas;
    if (!target) return;
    const m = { shiftKey: ev.mods.includes('shift'), ctrlKey: ev.mods.includes('control'), altKey: ev.mods.includes('alt'), metaKey: ev.mods.includes('meta') };
    if (ev.kind === 'mouse') {
      const type = ev.type === 'mouseDown' ? 'pointerdown' : ev.type === 'mouseUp' ? 'pointerup' : 'pointermove';
      const init = { ...m, bubbles: true, clientX: x, clientY: y, button: BUTTONS.indexOf(ev.button), buttons: ev.buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true };
      target.dispatchEvent(new PointerEvent(type, init));
      target.dispatchEvent(new MouseEvent(type.replace('pointer', 'mouse'), init));
      if (ev.type === 'mouseDown') target.focus();
    } else if (ev.kind === 'wheel') {
      target.dispatchEvent(new WheelEvent('wheel', { ...m, bubbles: true, clientX: x, clientY: y, deltaX: ev.dx, deltaY: ev.dy }));
    } else {
      target.dispatchEvent(new KeyboardEvent(ev.type === 'keyDown' ? 'keydown' : 'keyup', { ...m, bubbles: true, key: ev.key }));
    }
  }

  // ---------- the presenter view's copy ----------

  /** Show the copy if the viewer has the slide's recording up, else the slide (and why not). */
  private paint() {
    if (this.host) return;
    const s = this.item && this.status?.key === this.item.key ? this.status : null;
    const live = s?.state === 'ready';
    this.box.classList.toggle('ready', live && !!this.video?.videoWidth);
    this.msg.hidden = !s || s.state === 'ready';
    this.msg.textContent = !s ? '' : s.state === 'loading' ? 'Loading the recording…' : s.text ?? '';
    this.box.classList.toggle('failed', s?.state === 'failed');
    this.box.classList.toggle('loading', s?.state === 'loading');
    const connected = this.pc && !['failed', 'closed', 'disconnected'].includes(this.pc.connectionState);
    if (live && !connected && Date.now() - this.wanted > 3000) {
      this.wanted = Date.now();
      this.post({ type: 'want', from: this.id });
    }
  }

  private async answer(sdp: RTCSessionDescriptionInit) {
    this.pc?.close();
    const pc = new RTCPeerConnection();
    this.pc = pc;
    pc.ontrack = (e) => {
      if (!this.video) {
        this.video = document.createElement('video');
        this.video.muted = true;
        this.video.autoplay = true;
        this.video.playsInline = true;
        this.video.disablePictureInPicture = true;
        this.video.addEventListener('loadeddata', () => this.paint());
        this.video.addEventListener('resize', () => this.paint());
        this.box.prepend(this.video);
      }
      this.video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void this.video.play().catch(() => {});
    };
    pc.onicecandidate = (e) => { if (e.candidate) this.post({ type: 'ice', from: this.id, candidate: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') { pc.close(); if (this.pc === pc) this.pc = null; this.paint(); } };
    await pc.setRemoteDescription(sdp);
    for (const c of this.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    const answer = await pc.createAnswer();
    answer.sdp = sharp(answer.sdp);
    await pc.setLocalDescription(answer);
    this.post({ type: 'answer', from: this.id, sdp: answer });
  }

  /** The mouse on the copy works the real viewer. */
  private listenForInput() {
    const box = this.box;
    const at = (e: MouseEvent) => {
      const r = box.getBoundingClientRect();
      return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
    };
    const usable = () => box.classList.contains('ready');
    const send = (type: 'mouseDown' | 'mouseUp' | 'mouseMove', e: PointerEvent) => {
      this.post({ type: 'input', ev: { kind: 'mouse', type, ...at(e), button: BUTTONS[e.button] ?? 'left', buttons: e.buttons, clickCount: type === 'mouseMove' ? 0 : Math.max(1, e.detail || 1), mods: mods(e) } });
    };
    box.addEventListener('pointerdown', (e) => {
      if (!usable()) return;
      e.preventDefault();
      box.setPointerCapture(e.pointerId);
      this.setActive(true);
      send('mouseDown', e);
    });
    box.addEventListener('pointerup', (e) => { if (usable()) send('mouseUp', e); });
    let frame = 0;
    let last: PointerEvent | null = null;
    box.addEventListener('pointermove', (e) => {
      if (!usable()) return;
      last = e;
      frame ||= requestAnimationFrame(() => { frame = 0; if (last) send('mouseMove', last); });
    });
    box.addEventListener('wheel', (e) => {
      if (!usable()) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      this.post({ type: 'input', ev: { kind: 'wheel', ...at(e), dx: e.deltaX * unit, dy: e.deltaY * unit, mods: mods(e) } });
    }, { passive: false });
    box.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}
