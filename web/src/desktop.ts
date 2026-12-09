// Native features offered by the desktop app (electron/preload.cjs); absent in a browser.
type Desktop = {
  platform: string;
  pickFolder(defaultPath?: string): Promise<string | null>;
  revealPath(path: string): Promise<void>;
  /** Missing in desktop apps older than this button; resolves to '' or an error message. */
  openFolder?(path: string): Promise<string>;
  /** Missing in desktop apps older than multi-window support. */
  newWindow?(project?: string, opts?: { main?: string; file?: string }): Promise<void>;
  /** Missing in desktop apps older than presenting. */
  present?(opts: { main: string; root: string; page: number }): Promise<void>;
  presentEnd?(): Promise<void>;
  presentSwap?(): Promise<boolean>;
  /** Inject input into this presentation window (webContents.sendInputEvent), for the Rerun viewer. */
  presentInput?(ev: Record<string, unknown> & { type: string }): Promise<void>;
};

export const desktop: Desktop | null = (window as unknown as { desktop?: Desktop }).desktop ?? null;
