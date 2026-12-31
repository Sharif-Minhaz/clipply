import { createHash } from 'node:crypto';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { fromUtf8 } from '@clipply/crypto';
import { kvRepo, type SqlDb } from '@clipply/database';
import type { Logger } from '@clipply/logger';
import { ClipLibrary, ContentTooLargeError, htmlToText, isTrashed, saveFileName, type CaptureInput, type LinkPreview, type ManualInput } from '@clipply/sync-engine';

import type { ClipboardProvider, DecodedImage } from './clipboard/provider';
import { loadSettings, saveSettings, type Settings, type SettingsPatch } from './settings';

/** PNG signature check: the clipboard's image entry is always PNG. */
export const isPng = (b: Uint8Array): boolean => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** What the main process writes to the OS clipboard (Electron does the actual write). */
export type ClipboardWrite = { text: string; html?: string } | { png: Uint8Array };

/** Clip `n` of `total` in a paste queue is on the clipboard. */
export interface QueueStep {
  n: number;
  total: number;
}

export interface CoreDeps {
  db: SqlDb;
  library: ClipLibrary;
  provider: ClipboardProvider;
  writeClipboard: (data: ClipboardWrite) => Promise<void>;
  /** Writes text while another app has the focus (the paste queue); `writeClipboard` when left out. */
  writeUnfocused?: (text: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  /** Native save dialog; null when cancelled. */
  chooseSavePath?: (defaultName: string) => Promise<string | null>;
  /** Starts/stops the screenshot watcher for the current settings. */
  applyScreenshots: (settings: Settings) => void;
  applyAutostart: (enabled: boolean) => void;
  /** Open Graph preview for a URL (cached, public hosts only). */
  linkPreview?: (url: string) => Promise<LinkPreview | null>;
  /** Thumbnail + pixels for an image added by hand; null when it cannot be decoded. */
  decodeImage?: (data: Uint8Array) => DecodedImage | null;
  /** Window classes of the focused app, null when unknown (see clipboard/activeApp.ts). */
  activeApp?: () => Promise<string[] | null>;
  log: Logger;
  now?: () => number;
}

const DAY = 86_400_000;
/** How long our own clipboard write may take to come back as a clipboard change (GNOME's X mirror + one poll). */
const OWN_WRITE_MS = 5_000;

const digest = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
const textKey = (text: string): string => `txt:${digest(text)}`;
const imageKey = (pixels: Uint8Array): string => `img:${digest(pixels)}`;

/** What a copy is recognised by when it comes back from the clipboard: its plain text, or an image's pixels. */
function captureKey(input: CaptureInput): string | null {
  if (input.type === 'image') return input.pixels ? imageKey(input.pixels) : null;
  if (input.type === 'file' || input.text === undefined) return null;
  return textKey(input.text);
}

/**
 * Main-process application logic behind IPC: capture routing, user actions and settings.
 * Electron specifics are injected so this is unit-tested in plain Node.
 */
export class DesktopCore {
  private settingsValue: Settings | null = null;
  private retentionTimer: ReturnType<typeof setInterval> | null = null;
  private stopExpiry: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();
  /** Digest of what `copy`/`copyText` just put on the clipboard (never the content), so it is not captured again. */
  private ownWrite: { key: string; at: number } | null = null;

  /** Clips waiting to be pasted in order: ids only, read when their turn comes. */
  private queue: { ids: readonly string[]; at: number } | null = null;

  constructor(private readonly deps: CoreDeps) {
    deps.provider.onClipboardChanged((input) => void this.capture(input, 'clipboard'));
  }

  get settings(): Settings {
    if (!this.settingsValue) throw new Error('DesktopCore.start() has not run');
    return this.settingsValue;
  }

  async start(): Promise<void> {
    this.settingsValue = await loadSettings(kvRepo(this.deps.db));
    await this.deps.library.load();
    await this.applySettings();
    await this.runRetention();
    this.retentionTimer = setInterval(() => void this.runRetention(), 6 * 3_600_000);
    this.stopExpiry = this.deps.library.watchExpiry((error) => this.deps.log.error('deleting expired clips failed', { error }));
  }

  async stop(): Promise<void> {
    if (this.retentionTimer) clearInterval(this.retentionTimer);
    this.stopExpiry?.();
    await this.deps.provider.stop();
  }

  onStatusChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Logs ids and kinds only, never content. */
  async capture(captured: CaptureInput, source: 'clipboard' | 'screenshot'): Promise<void> {
    if (!this.settings.monitoring) return;
    if (source === 'clipboard' && this.isOwnWrite(captured)) return void this.deps.log.debug('skipped own copy');
    // Formatting is kept only when the user asked for it; HTML without a plain version has nothing else to keep.
    const input: CaptureInput =
      captured.type === 'html' && captured.text !== undefined && !this.settings.keepFormatting ? { type: 'text', text: captured.text } : captured;
    if (input.type === 'image' && !this.settings.captureImages) return;
    // Clipboard changes are seen within one poll of the copy, so the focused app is the source in practice.
    const excluded = this.settings.excludedApps;
    if (source === 'clipboard' && excluded.length > 0 && this.deps.activeApp) {
      const app = await this.deps.activeApp();
      if (app?.some((c) => excluded.includes(c))) return void this.deps.log.debug('skipped copy from excluded app');
    }
    try {
      const res = await this.deps.library.capture(input);
      if (res) this.deps.log.info('captured', { id: res.id, kind: input.type, source, duplicate: res.duplicate });
    } catch (error) {
      if (error instanceof ContentTooLargeError) this.deps.log.warn('skipped oversize item', { kind: input.type, source });
      else this.deps.log.error('capture failed', { error, kind: input.type, source });
    }
  }

  /**
   * Adds text, an image or a file the user picked (the + button). An explicit action, so it ignores
   * the monitoring pause and image-capture setting. An image that cannot be decoded is kept as a file.
   */
  async add(input: ManualInput): Promise<{ duplicate: boolean }> {
    let capture: CaptureInput;
    if (input.type === 'text') {
      const res = await this.deps.library.addText(input);
      return this.added(res, 'text');
    } else {
      const decoded = input.type === 'image' ? (this.deps.decodeImage?.(input.data) ?? null) : null;
      capture = decoded
        ? { type: 'image', mime: input.mime, data: input.data, pixels: decoded.pixels, thumb: decoded.thumb }
        : { type: 'file', mime: input.mime, data: input.data, name: input.name };
    }
    return this.added(await this.deps.library.capture(capture), capture.type);
  }

  private added(res: { id: string; duplicate: boolean } | null, kind: string): { duplicate: boolean } {
    if (!res) throw new Error('nothing to add: the text is empty');
    this.deps.log.info('added by hand', { id: res.id, kind, duplicate: res.duplicate });
    return { duplicate: res.duplicate };
  }

  /** Starts a paste queue with these text clips and puts the first on the clipboard. */
  async pasteInOrder(ids: readonly string[]): Promise<QueueStep | null> {
    this.queue = { ids: [...ids], at: 0 };
    return this.nextInQueue();
  }

  /** Puts the next waiting clip on the clipboard; null when none is left. Clips deleted meanwhile are passed over. */
  async nextInQueue(): Promise<QueueStep | null> {
    const q = this.queue;
    if (!q) return null;
    while (q.at < q.ids.length) {
      const id = q.ids[q.at++]!;
      const view = this.deps.library.get(id);
      if (!view || isTrashed(view.meta)) continue;
      if (q.at >= q.ids.length) this.queue = null;
      const text = await this.deps.library.plainText(id);
      await this.writeOwn({ text }, this.deps.writeUnfocused ? () => this.deps.writeUnfocused!(text) : undefined);
      return { n: q.at, total: q.ids.length };
    }
    this.queue = null;
    return null;
  }

  /** How many clips are still waiting. */
  get queued(): number {
    return this.queue ? this.queue.ids.length - this.queue.at : 0;
  }

  /** Copies an item back to the OS clipboard and tells the provider so it is not re-captured. */
  async copy(id: string): Promise<void> {
    const view = this.deps.library.get(id);
    if (!view) throw new Error('item not found');
    const body = await this.deps.library.readBody(id);
    if (view.meta.kind === 'file') throw new Error('files cannot be put back on the clipboard; use Save instead');
    if (view.meta.kind === 'image') await this.writeOwn({ png: body });
    else if (view.meta.kind === 'html') {
      const html = fromUtf8(body);
      await this.writeOwn({ text: htmlToText(html), html });
    } else await this.writeOwn({ text: fromUtf8(body) });
  }

  /** Plain text the user asked to copy (joined clips, recognized text); like `copy`, it is not re-captured. */
  async copyText(text: string): Promise<void> {
    await this.writeOwn({ text });
  }

  /** An image the UI made (edited or converted); like `copy`, it is not re-captured. */
  async copyImage(png: Uint8Array): Promise<void> {
    if (!isPng(png)) throw new Error('only PNG images can be put on the clipboard');
    await this.writeOwn({ png });
  }

  /**
   * Writes to the clipboard and keeps the result from being captured as a new clip. markCurrentAsSeen
   * alone is not enough: on GNOME Wayland it can run before the write reaches the X clipboard the
   * helper reads, and an image copied back (re-encoded as PNG) can hash differently from its item
   * (a phone hashes RGBA, the desktop BGRA), so it would land as a duplicate.
   */
  private async writeOwn(data: ClipboardWrite, write = () => this.deps.writeClipboard(data)): Promise<void> {
    const pixels = 'png' in data ? this.deps.decodeImage?.(data.png)?.pixels : undefined;
    const key = 'png' in data ? (pixels ? imageKey(pixels) : null) : textKey(data.text);
    this.ownWrite = key ? { key, at: this.now() } : null;
    await write();
    await this.deps.provider.markCurrentAsSeen();
  }

  /** True for the first clipboard change after our own write when it is that write; any other change ends the wait. */
  private isOwnWrite(input: CaptureInput): boolean {
    const own = this.ownWrite;
    if (!own || this.now() - own.at > OWN_WRITE_MS) return false;
    this.ownWrite = null;
    return captureKey(input) === own.key;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Preview for a link item; null when turned off in settings or the item is not a link. */
  async linkPreview(id: string): Promise<LinkPreview | null> {
    const view = this.deps.library.get(id);
    if (!this.settings.linkPreviews || !this.deps.linkPreview || view?.meta.kind !== 'url') return null;
    return this.deps.linkPreview(fromUtf8(await this.deps.library.readBody(id)).trim());
  }

  async openUrl(id: string): Promise<void> {
    const view = this.deps.library.get(id);
    if (view?.meta.kind !== 'url') throw new Error('item is not a link');
    await this.openLink(fromUtf8(await this.deps.library.readBody(id)));
  }

  /** Opens a web link in the system browser (a link item, or one read from a QR code); nothing else. */
  async openLink(link: string): Promise<void> {
    const url = new URL(link.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('only http(s) links can be opened');
    await this.deps.openExternal(url.toString());
  }

  /** Explicit user export of an item's contents (files, images); false when cancelled. */
  async saveFile(id: string): Promise<boolean> {
    const view = this.deps.library.get(id);
    if (!view) throw new Error('item not found');
    return this.saveAs(saveFileName(view.meta), async (file) => {
      // Piece by piece: a large file never has to fit in memory whole.
      for await (const part of this.deps.library.bodyParts(id)) await file.writeFile(part);
    });
  }

  /** Explicit user export of bytes the UI made (an edited or converted image); false when cancelled. */
  saveBytes(name: string, data: Uint8Array): Promise<boolean> {
    return this.saveAs(name, (file) => file.writeFile(data));
  }

  /** Asks where to save `name`, then writes it; a failed write leaves no partial file. */
  private async saveAs(name: string, write: (file: FileHandle) => Promise<void>): Promise<boolean> {
    if (!this.deps.chooseSavePath) throw new Error('saving files is not available');
    const path = await this.deps.chooseSavePath(name);
    if (!path) return false;
    const file = await open(path, 'w', 0o600);
    try {
      await write(file);
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    } finally {
      await file.close();
    }
    return true;
  }

  async updateSettings(patch: SettingsPatch): Promise<Settings> {
    const before = this.settings;
    this.settingsValue = await saveSettings(kvRepo(this.deps.db), before, patch);
    if (patch.launchAtLogin !== undefined && patch.launchAtLogin !== before.launchAtLogin) {
      this.deps.applyAutostart(this.settings.launchAtLogin);
    }
    await this.applySettings();
    if (patch.retentionDays !== undefined) await this.runRetention();
    return this.settings;
  }

  private async applySettings(): Promise<void> {
    if (this.settings.monitoring) await this.deps.provider.start();
    else await this.deps.provider.stop();
    this.deps.applyScreenshots(this.settings);
    for (const l of this.listeners) l();
  }

  private async runRetention(): Promise<void> {
    const days = this.settings.retentionDays;
    if (days <= 0) return;
    try {
      const removed = await this.deps.library.applyRetention(days * DAY);
      if (removed > 0) this.deps.log.info('retention removed items', { removed });
    } catch (error) {
      this.deps.log.error('retention failed', { error });
    }
  }
}
