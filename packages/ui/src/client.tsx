import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import type { ClipKind, OcrLanguage, ShareLink } from '@clipply/shared-schemas';
import type { ClipFlags, ClipPage, ClipView, LinkPreview, ListFilter, ManualInput, StorageStats } from '@clipply/sync-engine';

import type { ImageType } from './imageTools';
import { optimistic, type UiClient } from './optimistic';

/**
 * Everything the shared UI may ask of a platform. Desktop implements it over IPC to the main
 * process; Android implements it directly over the sync engine in the WebView.
 */
export interface ClipplyClient {
  /** One page of history (`offset`/`limit` in the filter) and the total number of matches. */
  list(filter: ListFilter): Promise<ClipPage>;
  /** Fires after any change to history; returns an unsubscribe function. */
  subscribe(onChange: () => void): () => void;
  readThumb(id: string): Promise<Uint8Array | null>;
  /** Full decrypted body for preview/editing. The UI keeps it in memory only. */
  readBody(id: string): Promise<Uint8Array>;
  /** Open Graph image/title for a link item, fetched by this device; null when off, missing or unreachable. */
  linkPreview(id: string): Promise<LinkPreview | null>;
  /** Opens a link item in the system browser (http/https only, checked by the platform). */
  openUrl(id: string): Promise<void>;
  /** Opens a web link in the system browser (one read from a QR code); http/https only, checked by the platform. */
  openLink(link: string): Promise<void>;
  /** Writes the item to the OS clipboard (an explicit user action, never automatic). */
  copy(id: string): Promise<void>;
  /** Writes plain text to the OS clipboard (joined clips, recognized text); it is not captured again. */
  copyText(text: string): Promise<void>;
  /**
   * Puts these text clips on the OS clipboard one at a time, in this order; the first right away. Resolves with a
   * sentence for the person: how to get the next one here.
   */
  pasteInOrder(ids: readonly string[]): Promise<string>;
  /** Encrypts a text clip and makes a link that shows it once, within 24 hours, to anyone who has the link. */
  shareClip(id: string): Promise<ShareLink>;
  /** The image types `copyImage` takes: those other apps can paste from this platform's clipboard. */
  readonly copyImageTypes: readonly ImageType[];
  /** Writes an image the UI made (edited or converted) to the OS clipboard; it is not captured again. */
  copyImage(data: Uint8Array, mime: ImageType): Promise<void>;
  /**
   * Recognizes the text in an image item on this device and stores it with the item; resolves with the text.
   * `languages`: what to read for this scan (English always; [] = English only); the device's setting when left out.
   */
  recognizeText(id: string, languages?: readonly OcrLanguage[]): Promise<string>;
  /** Recognizes the text in a PNG the UI cut out (part of an image); nothing is stored. */
  recognizeImage(png: Uint8Array, languages?: readonly OcrLanguage[]): Promise<string>;
  /** All text recognized in an image so far ('' = scanned, none found); null when it was never scanned. */
  imageText(id: string): Promise<string | null>;
  /** Groups of text clips that say nearly the same; the first of each is the one to keep. */
  similarTexts(): Promise<ClipView[][]>;
  /** Saves the item's contents to a file the user picks (files, images); false when cancelled. */
  saveFile(id: string): Promise<boolean>;
  /** Saves bytes the UI made (an exported image) to a file the user picks, `name` suggested; false when cancelled. */
  saveBytes(name: string, data: Uint8Array): Promise<boolean>;
  setFlags(id: string, flags: ClipFlags): Promise<void>;
  editText(id: string, text: string): Promise<void>;
  /** Adds text, an image or a file by hand. Works while clipboard watching is paused (explicit action). */
  add(input: ManualInput): Promise<{ duplicate: boolean }>;
  /** Moves clips to the trash, listed with the `trashed` filter; they are deleted for good some days later. */
  remove(ids: readonly string[]): Promise<void>;
  /** Brings clips back from the trash, to the top of history. */
  restore(ids: readonly string[]): Promise<void>;
  /** Deletes these clips for good if they are in the trash. */
  removeForGood(ids: readonly string[]): Promise<void>;
  /** Deletes everything in the trash for good; resolves with the count. */
  emptyTrash(): Promise<number>;
  storage(): Promise<StorageStats>;
  /** Moves unpinned, non-favorite items (of `kinds`, if given) to the trash; resolves with the count. */
  clear(kinds?: readonly ClipKind[]): Promise<number>;
}

const ClipplyContext = createContext<UiClient | null>(null);

/** Wraps `client` in the optimistic layer: adds, deletes and flag changes show before the platform confirms. */
export function ClipplyProvider({ client, children }: { client: ClipplyClient; children: ReactNode }) {
  const value = useMemo(() => optimistic(client), [client]);
  // Deletes waiting for an undo happen when the app is left: the system may end it before their time is up.
  useEffect(() => {
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') value.flushRemovals();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', value.flushRemovals);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', value.flushRemovals);
    };
  }, [value]);
  return <ClipplyContext.Provider value={value}>{children}</ClipplyContext.Provider>;
}

export function useClipply(): UiClient {
  const client = useContext(ClipplyContext);
  if (!client) throw new Error('useClipply() needs a <ClipplyProvider>');
  return client;
}
