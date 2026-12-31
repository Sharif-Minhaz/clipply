import { useEffect, useRef, useState } from 'react';
import type { ManualInput } from '@clipply/sync-engine';

import { Sheet } from './menuSheet';
import { buttonClass } from './settings';

/** Clear for speech. With MAX_VOICE_MS about 7 MB, so a recording is never a chunked file, which old servers refuse. */
const BITS_PER_SECOND = 32_000;
export const MAX_VOICE_MS = 30 * 60_000;
const MIME = 'audio/webm';

const two = (n: number): string => String(n).padStart(2, '0');

/** "Voice 2026-12-31 14.05.09.webm", in local time; no colons, which Windows refuses in file names. */
export const voiceName = (t: Date): string =>
  `Voice ${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}.${two(t.getMinutes())}.${two(t.getSeconds())}.webm`;

const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${two(Math.floor(ms / 1000) % 60)}`;

function micError(e: unknown): string {
  switch ((e as { name?: string } | null)?.name) {
    case 'NotAllowedError':
      return 'Clipply may not use the microphone. Allow it in your system settings, then try again.';
    case 'NotFoundError':
      return 'No microphone was found. Connect one, then try again.';
    case 'NotReadableError':
      return 'The microphone could not be started. Another app may be using it.';
    default:
      return 'Recording does not work on this device.';
  }
}

type State =
  | { at: 'asking' }
  | { at: 'recording'; since: number }
  | { at: 'done'; blob: Blob; url: string; name: string; note?: string }
  | { at: 'failed'; message: string };

/**
 * Records a voice clip: starts at once, then lets the person listen before adding it. The sound stays in memory until
 * `onAdd`, which resolves true when it is stored. The microphone is released on stop, on close and when Clipply is
 * hidden, so it never listens unseen. Only Discard throws a recording away, not Escape or a click beside it.
 */
export function VoiceRecorder({ onAdd, onClose }: { onAdd: (input: ManualInput) => Promise<boolean>; onClose: () => void }) {
  const [state, setState] = useState<State>({ at: 'asking' });
  const [elapsed, setElapsed] = useState(0);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState(false);
  const stop = useRef<(note?: string) => void>(() => {});

  useEffect(() => {
    let closed = false;
    let stream: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let url: string | undefined;
    let note: string | undefined;
    const release = (): void => {
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    const fail = (message: string): void => {
      release();
      if (!closed) setState({ at: 'failed', message });
    };
    const start = async (): Promise<void> => {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Closed while the system was asking for permission.
      if (closed) return release();
      const parts: Blob[] = [];
      const begun = new Date();
      recorder = new MediaRecorder(stream, { mimeType: `${MIME};codecs=opus`, audioBitsPerSecond: BITS_PER_SECOND });
      recorder.ondataavailable = (e) => void parts.push(e.data);
      // Also reached when the microphone is unplugged: what was recorded so far is kept.
      recorder.onstop = () => {
        release();
        if (closed) return;
        const blob = new Blob(parts, { type: MIME });
        if (blob.size === 0) return fail('Nothing was recorded. Try again.');
        url = URL.createObjectURL(blob);
        setState({ at: 'done', blob, url, name: voiceName(begun), ...(note ? { note } : {}) });
      };
      recorder.start();
      const since = begun.getTime();
      setState({ at: 'recording', since });
      timer = setInterval(() => {
        const ms = Date.now() - since;
        setElapsed(ms);
        // Hidden already when the microphone opened: no event says so.
        if (document.visibilityState === 'hidden') onHidden();
        if (ms >= MAX_VOICE_MS) stop.current(`Stopped at ${MAX_VOICE_MS / 60_000} minutes, the longest a voice clip can be.`);
      }, 250);
    };
    stop.current = (why) => {
      if (recorder?.state !== 'recording') return;
      note = why;
      recorder.stop();
    };
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') stop.current('Stopped when Clipply was hidden.');
    };
    document.addEventListener('visibilitychange', onHidden);
    start().catch((e: unknown) => fail(micError(e)));
    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', onHidden);
      release();
      if (url) URL.revokeObjectURL(url);
    };
  }, []);

  const add = async (blob: Blob, name: string): Promise<void> => {
    setAdding(true);
    setError(false);
    const ok = await onAdd({ type: 'file', name, mime: MIME, data: new Uint8Array(await blob.arrayBuffer()) });
    if (ok) return onClose();
    setAdding(false);
    setError(true);
  };

  return (
    <Sheet role="dialog" label="Voice clip" onClose={() => (state.at === 'asking' || state.at === 'failed') && onClose()}>
      <div className="space-y-3 p-2">
        <p className="text-sm font-medium">Voice clip</p>
        {state.at === 'asking' && <p role="status" className="text-sm text-muted">Waiting for the microphone…</p>}
        {state.at === 'failed' && <p role="alert" className="text-sm text-danger">{state.message}</p>}
        {state.at === 'recording' && (
          <>
            <p role="status" className="flex items-center gap-2 text-sm text-muted"><span aria-hidden className="size-2 rounded-full bg-danger" />Recording</p>
            <p aria-label="Length" className="text-2xl tabular-nums">{clock(elapsed)}</p>
          </>
        )}
        {state.at === 'done' && (
          <>
            {state.note && <p role="status" className="text-xs text-muted">{state.note}</p>}
            <audio src={state.url} aria-label={state.name} controls className="w-full" />
            {error && <p role="alert" className="text-sm text-danger">It could not be added. The recording is still here: try again.</p>}
          </>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={adding} onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-muted hover:text-ink disabled:opacity-50">
            {state.at === 'recording' || state.at === 'done' ? 'Discard' : 'Close'}
          </button>
          {state.at === 'recording' && <button type="button" autoFocus onClick={() => stop.current()} className={buttonClass.primary}>Stop</button>}
          {state.at === 'done' && <button type="button" autoFocus disabled={adding} onClick={() => void add(state.blob, state.name)} className={buttonClass.primary}>Add</button>}
        </div>
      </div>
    </Sheet>
  );
}
