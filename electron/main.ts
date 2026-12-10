// The desktop app: runs the editor's back end inside this process and shows the UI in a window.
// Built with esbuild into build/electron/main.mjs (npm run electron:build).
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Recent Ubuntu releases block the unprivileged namespaces Chromium's sandbox needs, so an
// AppImage (which can't install the setuid helper) wouldn't start. The window only ever shows
// the app's own local page, so run it without that sandbox there. The switch has to be on the
// real command line: set from here (app.commandLine.appendSwitch) it comes too late, Chromium's
// helper processes are already sandboxed and crash, and the window stays blank. So start again
// with it, through the AppImage itself (this process's executable is inside its mount, which
// goes away when we exit).
if (process.platform === 'linux' && process.env.APPIMAGE && !process.argv.includes('--no-sandbox')
  && userNamespacesRestricted()) {
  app.relaunch({ execPath: process.env.APPIMAGE, args: [...process.argv.slice(1), '--no-sandbox'] });
  app.exit(0);
  await new Promise(() => {}); // run nothing else in this instance
}
function userNamespacesRestricted(): boolean {
  try { return fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1'; }
  catch { return false; }
}

// The presenter view gets a live copy of the Rerun viewer in the slides' window over WebRTC
// (web/src/present-rerun.ts). Let that work over loopback too: a laptop at a talk may have no network.
app.commandLine.appendSwitch('allow-loopback-in-peer-connection');

// Development runs keep their data apart from the installed app's.
if (!app.isPackaged) app.setName("Mike's Quill Dev");
// The app was released as "LaTeX Editor", then as "Mike's": carry the newest of their data (recent
// projects, installed TeX packages, window and UI settings) over once. Electron has already created
// the new folder by now, so move the items rather than the folder.
if (app.isPackaged) {
  const dataDir = app.getPath('userData');
  const legacy = ["Mike's", 'LaTeX Editor'].map((n) => path.join(path.dirname(dataDir), n))
    .find((d) => fs.existsSync(path.join(d, 'projects.json'))) ?? '';
  if (legacy && !fs.existsSync(path.join(dataDir, 'projects.json'))) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      for (const item of ['projects.json', 'window.json', 'present.json', 'tex', 'Sample Project', 'Local Storage']) {
        const from = path.join(legacy, item);
        const to = path.join(dataDir, item);
        if (!fs.existsSync(from)) continue;
        fs.rmSync(to, { recursive: true, force: true });
        fs.renameSync(from, to);
      }
      // Recent projects may point into the old folder (the sample project).
      const recent = path.join(dataDir, 'projects.json');
      if (fs.existsSync(recent)) fs.writeFileSync(recent, fs.readFileSync(recent, 'utf8').split(legacy).join(dataDir));
      fs.rmSync(legacy, { recursive: true, force: true }); // what's left is Chromium caches
    } catch { /* start fresh */ }
  }
}

const appDir = app.getAppPath(); // holds dist/, examples/ and package.json
const userData = app.getPath('userData'); // ~/Library/Application Support/Mike's Quill, ~/.config/Mike's Quill
// Recent projects etc. live with the app's data, not with the browser version's.
process.env.LATEX_EDITOR_CONFIG = userData;

// Imported after LATEX_EDITOR_CONFIG is set.
const { startServer } = await import('../server/app.ts');
const { configureTex } = await import('../server/tex.ts');
const { lastProject } = await import('../server/projects.ts');

// A fixed port keeps the window's origin, and with it the UI's saved settings, the same across
// launches. If it's taken, any free port works (settings then start fresh for that session).
const PREFERRED_PORT = app.isPackaged ? 47801 : 47802;

if (!app.requestSingleInstanceLock()) app.exit(0);

/** The bundled TeX Live: in the app's resources when packaged, build/texlive while developing. */
function texBase(): string | null {
  const candidates = [
    process.env.LATEX_EDITOR_TEX_BASE,
    app.isPackaged ? path.join(process.resourcesPath, 'texlive') : path.join(appDir, 'build', 'texlive'),
  ];
  return candidates.find((c) => c && fs.existsSync(path.join(c, 'texmf-dist'))) ?? null;
}

/** The project to open first: the last one, or a copy of the sample (the app's own is read-only). */
async function firstProject(): Promise<string> {
  const last = await lastProject();
  if (last) return last;
  const sample = path.join(userData, 'Sample Project');
  if (!fs.existsSync(sample)) fs.cpSync(path.join(appDir, 'examples', 'sample'), sample, {
    recursive: true,
    filter: (src) => !src.includes('.latex-editor-build'),
  });
  return sample;
}

// ---- window position and size, remembered between launches ----
type Bounds = { x?: number; y?: number; width: number; height: number; maximized?: boolean };
const boundsFile = path.join(userData, 'window.json');
function loadBounds(): Bounds {
  try { return { width: 1400, height: 900, ...JSON.parse(fs.readFileSync(boundsFile, 'utf8')) }; }
  catch { return { width: 1400, height: 900 }; }
}
function saveBounds(win: BrowserWindow) {
  try {
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(boundsFile, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch { /* not important */ }
}

/** Open editor windows; each has its own project. */
const windows = new Set<BrowserWindow>();
let server: Awaited<ReturnType<typeof startServer>> | null = null;

// The window's icon on Linux (macOS takes the bundle's). dist/ when built, web/public/ otherwise.
const windowIcon = [path.join(appDir, 'dist', 'icon-512.png'), path.join(appDir, 'web', 'public', 'icon-512.png')]
  .find((p) => fs.existsSync(p));

/**
 * An AppImage installs nothing, so GNOME's dock has no launcher to match the window to (by its
 * WM_CLASS, "mikes-quill") and shows a generic icon, which can't be pinned either. Register one under
 * ~/.local/share, pointing at this AppImage; rewritten when the AppImage moves.
 */
function registerAppImageLauncher() {
  const appImage = process.env.APPIMAGE;
  if (process.platform !== 'linux' || !appImage || !windowIcon) return;
  try {
    const share = process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share');
    const iconFile = path.join(share, 'icons', 'hicolor', '512x512', 'apps', 'mikes-quill.png');
    const desktopFile = path.join(share, 'applications', 'mikes-quill.desktop');
    // The launcher from when the app was called "Mike's", if it was this app's (an AppImage).
    const oldDesktop = path.join(share, 'applications', 'mikes.desktop');
    if (fs.existsSync(oldDesktop) && /^Exec=.*Mikes-[^/]*\.AppImage/m.test(fs.readFileSync(oldDesktop, 'utf8'))) {
      fs.rmSync(oldDesktop, { force: true });
      fs.rmSync(path.join(share, 'icons', 'hicolor', '512x512', 'apps', 'mikes.png'), { force: true });
    }
    const icon = fs.readFileSync(windowIcon);
    if (!fs.existsSync(iconFile) || !fs.readFileSync(iconFile).equals(icon)) {
      fs.mkdirSync(path.dirname(iconFile), { recursive: true });
      fs.writeFileSync(iconFile, icon);
    }
    const quoted = `"${appImage.replace(/(["`$\\])/g, '\\$1')}"`;
    const entry = `[Desktop Entry]
Type=Application
Name=Mike's Quill
Comment=Review and revise LaTeX papers with a visual editor
Exec=${quoted} %U
TryExec=${appImage}
Icon=${iconFile}
Terminal=false
Categories=Office;
StartupWMClass=mikes-quill
StartupNotify=true
`;
    // The AppImage file itself: file managers don't read icons from inside executables, but GNOME's
    // (Files, the desktop) show a file's custom-icon metadata. Set on every start, wherever it was moved.
    execFile('gio', ['set', appImage, 'metadata::custom-icon', `file://${iconFile}`], () => { /* no gio: generic icon */ });
    if (fs.existsSync(desktopFile) && fs.readFileSync(desktopFile, 'utf8') === entry) return;
    fs.mkdirSync(path.dirname(desktopFile), { recursive: true });
    fs.writeFileSync(desktopFile, entry, { mode: 0o755 });
  } catch { /* the window still works, just with a generic dock icon */ }
}

/**
 * Open an editor window on the server at `origin`. `query` says what it shows first: `project=<dir>`
 * (a project opened for it), `pick=1` (the project picker), or nothing (the last project).
 */
function createWindow(origin: string, query = '') {
  const b = loadBounds();
  // Further windows open a little down and right of the one in front, not on top of it.
  const front = BrowserWindow.getFocusedWindow() ?? [...windows].pop();
  const fb = front?.getNormalBounds();
  const at: Bounds = fb ? { ...fb, x: fb.x + 32, y: fb.y + 32 } : b;
  const win = new BrowserWindow({
    x: at.x, y: at.y, width: at.width, height: at.height, minWidth: 700, minHeight: 450,
    title: "Mike's Quill",
    icon: process.platform === 'linux' ? windowIcon : undefined,
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(appDir, 'electron', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  if (!front && b.maximized) win.maximize();
  windows.add(win);
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    saveBounds(win);
    if (closeChecked.has(win)) return;
    // Save first. A window with edits that can't be saved asks, instead of refusing to close.
    e.preventDefault();
    void confirmClose(win);
  });
  win.on('closed', () => { windows.delete(win); });

  // Links to the web open in the user's browser; the window itself never leaves the editor.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/.test(target) && !target.startsWith(origin)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (!target.startsWith(origin)) { e.preventDefault(); if (/^https?:/.test(target)) void shell.openExternal(target); }
  });
  void win.loadURL(query ? `${origin}/?${query}` : origin);
}

/** Windows that may close now: their edits were saved, or the user chose to close anyway. */
const closeChecked = new WeakSet<BrowserWindow>();
const closing = new WeakSet<BrowserWindow>();

async function confirmClose(win: BrowserWindow) {
  if (closing.has(win)) return; // already saving for a close
  closing.add(win);
  try {
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 8000));
    const unsaved = await Promise.race([
      win.webContents.executeJavaScript('window.mikesBeforeClose ? window.mikesBeforeClose() : []', true)
        .catch(() => null) as Promise<string[] | null>,
      timeout,
    ]);
    if (win.isDestroyed()) return;
    if (unsaved && unsaved.length === 0) {
      closeChecked.add(win);
      win.close();
      return;
    }
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Keep Window Open', 'Close Without Saving'],
      defaultId: 0,
      cancelId: 0,
      message: unsaved ? 'Some edits could not be saved.' : 'The editor did not answer, so your edits may not be saved.',
      detail: unsaved ? unsaved.join('\n') : 'Close anyway?',
    });
    if (response === 1 && !win.isDestroyed()) {
      closeChecked.add(win);
      win.destroy(); // skips the page's own unsaved-edits check
    }
  } finally {
    closing.delete(win);
  }
}

/**
 * AI agents' key for the MCP server (server/agents.ts): made once and kept, so projects set up for
 * agents keep working across restarts. Stored, readable by the user only, as the headers agents send:
 * JSON for .mcp.json's headersHelper, and lines for curl -H @file in the hook.
 */
function agentKey(): { token: string; files: { json: string; curl: string } } {
  const dir = path.join(app.getPath('userData'), 'agents');
  const keyFile = path.join(dir, 'key');
  const files = { json: path.join(dir, 'headers.json'), curl: path.join(dir, 'headers.txt') };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let token = '';
  try { token = fs.readFileSync(keyFile, 'utf8').trim(); } catch { /* first run */ }
  if (!/^[0-9a-f]{48}$/.test(token)) {
    token = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(keyFile, token, { mode: 0o600 });
  }
  fs.writeFileSync(files.json, JSON.stringify({ Authorization: `Bearer ${token}` }), { mode: 0o600 });
  fs.writeFileSync(files.curl, `Authorization: Bearer ${token}\n`, { mode: 0o600 });
  return { token, files };
}

/**
 * A new window: on `project` (already opened on the server), else showing the project picker.
 * `main` and `file` pick its main file and the file it opens first.
 */
function newWindow(project?: string, opts: { main?: string; file?: string } = {}) {
  if (!server) return;
  if (!project) { createWindow(server.url, 'pick=1'); return; }
  const q = new URLSearchParams({ project });
  if (opts.main) q.set('main', opts.main);
  if (opts.file) q.set('file', opts.file);
  createWindow(server.url, q.toString());
}

// Launching the app again (e.g. the dock's "New Window") opens another window.
app.on('second-instance', () => newWindow());

ipcMain.handle('new-window', (_e, project?: unknown, opts?: unknown) => {
  const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  newWindow(str(project), { main: str(o.main), file: str(o.file) });
});

ipcMain.handle('pick-folder', async (e, defaultPath?: string) => {
  const parent = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(parent!, {
    title: 'Open LaTeX project folder',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: typeof defaultPath === 'string' ? defaultPath : undefined,
  });
  return r.canceled ? null : r.filePaths[0] ?? null;
});

ipcMain.handle('reveal-path', (_e, p: unknown) => {
  if (typeof p === 'string' && path.isAbsolute(p)) shell.showItemInFolder(p);
});

// Open a folder (the project's) in Finder / the file manager. Folders only: never runs a file.
ipcMain.handle('open-folder', async (_e, p: unknown) => {
  if (typeof p !== 'string' || !path.isAbsolute(p) || !fs.statSync(p, { throwIfNoEntry: false })?.isDirectory()) return 'not a folder';
  return shell.openPath(p); // '' on success, else the error
});

// ---- presenting: the slides full screen on another display, the presenter view on this one ----

type Presentation = {
  query: string;
  audience: BrowserWindow;
  presenter: BrowserWindow | null;
  editor: BrowserWindow | null;
  /** The editor's display, where the presenter view goes (unless swapped). */
  home: number;
  swapped: boolean;
};
let presentation: Presentation | null = null;
/** Whether the user swapped the displays last time (slides on the editor's display): kept for next time. */
const presentFile = path.join(userData, 'present.json');
function savedSwap(): boolean {
  try { return JSON.parse(fs.readFileSync(presentFile, 'utf8')).swapped === true; } catch { return false; }
}
function saveSwap(swapped: boolean) {
  try { fs.writeFileSync(presentFile, JSON.stringify({ swapped })); } catch { /* not important */ }
}
/** Presentation windows closed by us (a display went away), not by the user ending it. */
const closedByLayout = new WeakSet<BrowserWindow>();

/** A window of size that fits on `display`, not full screen: where windows start before placing. */
function windowedOn(display: Electron.Display): Electron.Rectangle {
  const { x, y, width, height } = display.workArea;
  return { x: x + 40, y: y + 40, width: Math.max(400, Math.min(1200, width - 80)), height: Math.max(300, Math.min(800, height - 80)) };
}

/** Move `win` to `display`: full screen (the slides) or maximized (the presenter view). */
async function place(win: BrowserWindow, display: Electron.Display, fullscreen: boolean) {
  if (win.isDestroyed()) return;
  if (win.isFullScreen()) {
    // Leaving full screen is asynchronous (the window manager animates it); moving before it's done
    // leaves the window where it was.
    const left = new Promise<void>((r) => { win.once('leave-full-screen', () => r()); setTimeout(r, 1000); });
    win.setFullScreen(false);
    await left;
  }
  if (win.isDestroyed()) return;
  if (win.isMaximized()) win.unmaximize();
  win.setBounds(windowedOn(display));
  if (fullscreen) win.setFullScreen(true);
  else win.maximize();
}

function presentWindow(role: 'audience' | 'presenter', query: string, display: Electron.Display): BrowserWindow {
  const win = new BrowserWindow({
    ...windowedOn(display),
    title: role === 'presenter' ? "Presenter View · Mike's Quill" : "Presentation · Mike's Quill",
    icon: process.platform === 'linux' ? windowIcon : undefined,
    show: false,
    backgroundColor: role === 'presenter' ? '#18191b' : '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(appDir, 'electron', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => {
    win.show();
    void place(win, display, role === 'audience');
    if (role === 'audience') win.focus(); // the clicker's keys go to the slides
  });
  win.on('closed', () => {
    const p = presentation;
    if (!p) return;
    if (p.presenter === win) p.presenter = null;
    if (!closedByLayout.has(win)) endPresentation(); // the user closed one: end it all
  });
  void win.loadURL(`${server!.url}/present.html?${query}&role=${role}`);
  return win;
}

/** Put the presentation's windows on the displays there are now. */
function layoutPresentation() {
  const p = presentation;
  if (!p || p.audience.isDestroyed()) return;
  const displays = screen.getAllDisplays();
  const home = displays.find((d) => d.id === p.home) ?? screen.getPrimaryDisplay();
  p.home = home.id;
  const other = displays.find((d) => d.id !== home.id);
  if (!other) {
    // A single display: the slides only (S switches that window to the presenter view).
    if (p.presenter) { closedByLayout.add(p.presenter); p.presenter.destroy(); p.presenter = null; }
    void place(p.audience, home, true);
    return;
  }
  const [slides, notes] = p.swapped ? [home, other] : [other, home];
  void place(p.audience, slides, true);
  if (p.presenter) void place(p.presenter, notes, false);
  else p.presenter = presentWindow('presenter', p.query, notes);
  // It may have been switched to the presenter view while it was alone.
  p.audience.webContents.executeJavaScript('window.presentSetRole && window.presentSetRole("audience")').catch(() => {});
}

function endPresentation() {
  const p = presentation;
  if (!p) return;
  presentation = null;
  for (const w of [p.audience, p.presenter]) if (w && !w.isDestroyed()) w.destroy();
  if (p.editor && !p.editor.isDestroyed()) p.editor.focus();
}

ipcMain.handle('present-start', (e, opts: unknown) => {
  const o = (opts ?? {}) as { main?: unknown; root?: unknown; page?: unknown };
  if (!server || typeof o.main !== 'string' || typeof o.root !== 'string') return;
  endPresentation();
  const editor = BrowserWindow.fromWebContents(e.sender);
  const home = editor ? screen.getDisplayMatching(editor.getBounds()) : screen.getPrimaryDisplay();
  const other = screen.getAllDisplays().find((d) => d.id !== home.id);
  const query = new URLSearchParams({
    main: o.main, root: o.root, page: String(Number(o.page) || 1), t0: String(Date.now()),
  }).toString();
  const swapped = savedSwap();
  presentation = { query, editor, home: home.id, swapped, audience: null!, presenter: null };
  const [slides, notes] = !other ? [home, null] : swapped ? [home, other] : [other, home];
  presentation.audience = presentWindow('audience', query, slides);
  if (notes) presentation.presenter = presentWindow('presenter', query, notes);
});

ipcMain.handle('present-end', () => endPresentation());

// The presenter view works the Rerun viewer in the slides' window: its mouse and keys arrive there
// as real input (synthetic DOM events wouldn't do). Only a presentation window, into itself.
const INPUT_TYPES = new Set(['mouseDown', 'mouseUp', 'mouseMove', 'mouseWheel', 'keyDown', 'keyUp', 'char']);
ipcMain.handle('present-input', (e, ev: unknown) => {
  const p = presentation;
  if (!p || ![p.audience, p.presenter].some((w) => w && !w.isDestroyed() && w.webContents === e.sender)) return;
  const input = ev as { type?: unknown };
  if (!input || typeof input.type !== 'string' || !INPUT_TYPES.has(input.type)) return;
  e.sender.sendInputEvent(input as Electron.MouseInputEvent | Electron.MouseWheelInputEvent | Electron.KeyboardInputEvent);
});

ipcMain.handle('present-swap', () => {
  if (!presentation?.presenter) return false;
  presentation.swapped = !presentation.swapped;
  saveSwap(presentation.swapped);
  layoutPresentation();
  return true;
});

app.whenReady().then(async () => {
  registerAppImageLauncher();
  // A projector plugged in or out while presenting: move the windows to suit.
  screen.on('display-added', () => layoutPresentation());
  screen.on('display-removed', () => layoutPresentation());
  // Under the app's data folder: the writable layer for packages installed from the app.
  await configureTex({ base: texBase(), userDir: path.join(userData, 'tex') });
  const token = crypto.randomBytes(24).toString('hex');
  const agents = agentKey();
  try {
    server = await startServer({
      root: await firstProject(),
      appDir,
      port: PREFERRED_PORT,
      portFallback: true,
      production: app.isPackaged || process.env.NODE_ENV === 'production',
      token,
      agentToken: agents.token,
      agentHeaderFiles: agents.files,
    });
  } catch (e) {
    dialog.showErrorBox("Mike's Quill", `The editor couldn't start:\n${(e as Error).message}`);
    app.quit();
    return;
  }
  // Every request from the window carries the token; nothing else on this machine has it.
  const origin = server.url;
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    callback({ requestHeaders: { ...details.requestHeaders, 'X-App-Token': token } });
  });
  // The editor needs no camera, location, notifications, ...
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate(macMenu()));
    app.dock?.setMenu(Menu.buildFromTemplate([{ label: 'New Window', click: () => newWindow() }]));
  } else Menu.setApplicationMenu(null);
  createWindow(origin);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { void server?.close(); });

function macMenu(): Electron.MenuItemConstructorOptions[] {
  return [
    { role: 'appMenu' },
    { label: 'File', submenu: [{ label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => newWindow() }, { type: 'separator' }, { role: 'close' }] },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: 'Source code (AGPL-3.0)', click: () => void shell.openExternal('https://github.com/mikexyl/mikes-latex-editor') }],
    },
  ];
}
