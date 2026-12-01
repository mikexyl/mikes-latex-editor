// Videos (and sounds) in presented slides, played in place like PowerPoint does. Found on a page:
// - beamer's \movie (multimedia package): a /Movie annotation; its file and options (autostart,
//   loop, poster, showcontrols) come from the server, which reads them from the PDF (server/pdf-media.ts);
// - links to a media file, e.g. \href{run:clip.mp4}{\includegraphics{poster}}: the video plays in
//   the link's box.
// Each window draws a <video> over the slide; what plays where is shared state (present.ts), so the
// presenter view mirrors the audience's screen. Only the audience's window makes sound.
import type { PDFPageProxy } from 'pdfjs-dist';

export type Movie = { file: string; poster: boolean; loop: boolean; autostart: boolean; controls: boolean };

export type MediaItem = {
  /** "page:index", the key of its shared playback state. */
  key: string;
  /** Where it goes, in PDF points (x0, y0, x1, y1, origin bottom left). */
  rect: number[];
  src: string | null;
  /** The file, for messages. */
  name: string;
  /** Show the first frame before it plays (else the slide's own poster shows until then). */
  poster: boolean;
  loop: boolean;
  autostart: boolean;
};

/** Shared playback state of one item: at wall-clock time `at` it was at `time` s, playing or not. */
export type Play = { playing: boolean; time: number; at: number };

const MEDIA_FILE = /\.(mp4|m4v|webm|ogv|ogg|mov|mkv|mp3|m4a|wav|oga|opus|flac)(?:[?#].*)?$/i;

/** The media on a page, in document order. `src` maps a file name in the PDF to a URL (null: can't). */
export async function mediaOn(
  page: PDFPageProxy,
  movies: Record<string, Movie>,
  src: (file: string) => string | null,
): Promise<MediaItem[]> {
  const items: MediaItem[] = [];
  for (const a of await page.getAnnotations()) {
    const key = `${page.pageNumber}:${items.length}`;
    if (a.subtype === 'Movie' && movies[a.id]) {
      const m = movies[a.id];
      items.push({ key, rect: a.rect, src: src(m.file), name: m.file, poster: m.poster, loop: m.loop, autostart: m.autostart });
    } else if (a.subtype === 'Link' && typeof a.unsafeUrl === 'string' && MEDIA_FILE.test(a.unsafeUrl)) {
      const file = a.unsafeUrl.replace(/^(?:run:|file:(?:\/\/(?=\/))?)/, '');
      items.push({ key, rect: a.rect, src: src(file), name: file, poster: false, loop: false, autostart: false });
    }
  }
  return items;
}

/** Where `p` puts the item at wall-clock time `now`, in seconds; `ended` past the end (not looping). */
export function position(p: Play, duration: number, loop: boolean, now = Date.now()): { time: number; playing: boolean; ended: boolean } {
  let time = p.time + (p.playing ? (now - p.at) / 1000 : 0);
  if (!Number.isFinite(duration) || duration <= 0) return { time: Math.max(0, time), playing: p.playing, ended: false };
  if (loop) return { time: ((time % duration) + duration) % duration, playing: p.playing, ended: false };
  if (time >= duration - 0.05) return { time: duration, playing: false, ended: true };
  time = Math.max(0, time);
  return { time, playing: p.playing, ended: false };
}

const fmt = (s: number) => {
  if (!Number.isFinite(s)) return '–:––';
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

export type MediaHooks = {
  /** Play or pause `key` (shared with the other window). */
  toggle: (key: string) => void;
  /** Move `key` to `time` s. */
  seek: (key: string, time: number) => void;
};

/** The <video>s over one slide (the stage), following the shared playback state. */
export class MediaLayer {
  private layer: HTMLElement;
  private els = new Map<string, { item: MediaItem; box: HTMLElement; video: HTMLVideoElement; applied: string; bar: HTMLElement }>();
  private page = 0;

  constructor(slot: HTMLElement, private hooks: MediaHooks, private sound: () => boolean) {
    this.layer = document.createElement('div');
    this.layer.className = 'media-layer';
    slot.append(this.layer);
  }

  /** Show `items` (page `page`'s) over the canvas, drawn at `scale` CSS px per point. */
  show(page: number, items: MediaItem[], canvas: HTMLCanvasElement, pageHeight: number, scale: number) {
    if (page !== this.page) this.clear();
    this.page = page;
    this.layer.style.left = `${canvas.offsetLeft}px`;
    this.layer.style.top = `${canvas.offsetTop}px`;
    this.layer.style.width = canvas.style.width;
    this.layer.style.height = canvas.style.height;
    for (const item of items) {
      let el = this.els.get(item.key);
      if (!el) el = this.create(item);
      const [x0, y0, x1, y1] = item.rect;
      const s = el.box.style;
      s.left = `${Math.min(x0, x1) * scale}px`;
      s.top = `${(pageHeight - Math.max(y0, y1)) * scale}px`;
      s.width = `${Math.abs(x1 - x0) * scale}px`;
      s.height = `${Math.abs(y1 - y0) * scale}px`;
    }
  }

  clear() {
    for (const { video } of this.els.values()) { video.pause(); video.removeAttribute('src'); video.load(); }
    this.els.clear();
    this.layer.replaceChildren();
    this.page = 0;
  }

  private create(item: MediaItem) {
    const box = document.createElement('div');
    box.className = 'media';
    const video = document.createElement('video');
    video.preload = 'auto';
    video.playsInline = true;
    video.disablePictureInPicture = true;
    const bar = document.createElement('div');
    bar.className = 'media-bar';
    const play = document.createElement('button');
    play.className = 'media-play';
    const seek = document.createElement('input');
    seek.type = 'range';
    seek.min = '0';
    seek.step = '0.1';
    const time = document.createElement('span');
    time.className = 'media-time';
    bar.append(play, seek, time);
    const msg = document.createElement('div');
    msg.className = 'media-msg';
    msg.hidden = true;
    box.append(video, bar, msg);
    this.layer.append(box);

    const fail = (text: string) => { msg.hidden = false; msg.textContent = text; box.classList.add('failed'); };
    if (!item.src) fail(`Can't play ${item.name}: it isn't in the project folder.`);
    else video.src = item.src;
    video.addEventListener('error', () => {
      // A missing file also looks like "unsupported" to the <video>: ask the server which it is.
      const src = item.src!;
      void fetch(src, { method: 'HEAD' }).then((r) => r.ok, () => false).then((found) => fail(found
        ? `Can't play ${item.name}: its format isn't supported here. Use MP4 (H.264) or WebM.`
        : `Can't play ${item.name}: file not found.`));
    });
    video.addEventListener('loadedmetadata', () => { seek.max = String(video.duration || 0); this.sync(this.lastState); });

    // Clicks on a video play/pause it rather than moving to the next slide.
    for (const ev of ['click', 'contextmenu', 'pointerdown', 'dblclick'] as const) box.addEventListener(ev, (e) => e.stopPropagation());
    box.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('.media-bar')) this.hooks.toggle(item.key); });
    play.addEventListener('click', () => this.hooks.toggle(item.key));
    seek.addEventListener('input', () => this.hooks.seek(item.key, Number(seek.value)));
    for (const b of [play]) b.addEventListener('mouseup', () => b.blur());
    seek.addEventListener('change', () => seek.blur());
    video.addEventListener('timeupdate', () => {
      if (document.activeElement !== seek) seek.value = String(video.currentTime);
      time.textContent = `${fmt(video.currentTime)} / ${fmt(video.duration)}`;
    });

    const el = { item, box, video, applied: '', bar };
    this.els.set(item.key, el);
    this.sync(this.lastState);
    return el;
  }

  private lastState: Record<string, Play> = {};

  /** Follow the shared playback state; called on every change and a few times a second. */
  sync(media: Record<string, Play>) {
    this.lastState = media;
    const now = Date.now();
    for (const [key, el] of this.els) {
      const { item, box, video } = el;
      video.muted = !this.sound();
      const p = media[key];
      const playBtn = el.bar.querySelector('.media-play')!;
      if (!p) {
        // Not started: the slide's poster (or the first frame).
        box.classList.toggle('shown', item.poster);
        box.classList.remove('playing');
        if (!video.paused) video.pause();
        if (el.applied) { video.currentTime = 0; el.applied = ''; }
        playBtn.textContent = '▶';
        continue;
      }
      box.classList.add('shown');
      const pos = position(p, video.duration, item.loop, now);
      box.classList.toggle('playing', pos.playing);
      playBtn.textContent = pos.playing ? '❚❚' : '▶';
      const stamp = `${p.playing}:${p.time}:${p.at}`;
      const changed = stamp !== el.applied;
      el.applied = stamp;
      // Seek when told to, or when this window drifted off (more slack while playing: no stutter).
      const drift = Math.abs(video.currentTime - pos.time);
      if (video.readyState >= 1 && (changed ? drift > 0.05 : drift > (pos.playing ? 0.6 : 0.05))) video.currentTime = pos.time;
      if (pos.playing && video.paused) void video.play().catch(() => {});
      else if (!pos.playing && !video.paused) video.pause();
      video.loop = item.loop;
    }
  }

  /** Whether `key` can't play here (missing file, unsupported format): "next" then skips it. */
  failed(key: string): boolean {
    return !!this.els.get(key)?.box.classList.contains('failed');
  }

  /** The position of `key` in this window, for toggling and seeking from where it is now. */
  timeOf(key: string): { time: number; ended: boolean; playing: boolean } | null {
    const el = this.els.get(key);
    if (!el) return null;
    const v = el.video;
    return { time: v.currentTime, playing: !v.paused, ended: !el.item.loop && Number.isFinite(v.duration) && v.currentTime >= v.duration - 0.05 };
  }
}
