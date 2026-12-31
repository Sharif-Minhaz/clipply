import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ManualInput } from '@clipply/sync-engine';

import { MAX_VOICE_MS, voiceName, VoiceRecorder } from './voice';

/** jsdom has no microphone. As in browsers, `stop` hands over the sound first and then says it stopped. */
class FakeRecorder {
  static sound = 'sound';
  state = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob([FakeRecorder.sound]) });
    this.onstop?.();
  }
}

const track = { stop: vi.fn() };
const getUserMedia = vi.fn();
let visibility: DocumentVisibilityState;
const settle = (): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const button = (name: string): HTMLElement => screen.getByRole('button', { name });

async function open(onAdd: (input: ManualInput) => Promise<boolean> = async () => true) {
  const onClose = vi.fn();
  const view = render(<VoiceRecorder onAdd={onAdd} onClose={onClose} />);
  await settle();
  return { onClose, ...view };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 14, 5, 9) });
  FakeRecorder.sound = 'sound';
  visibility = 'visible';
  track.stop.mockReset();
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [track] });
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: { getUserMedia } } }));
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  URL.createObjectURL = vi.fn(() => 'blob:voice');
  URL.revokeObjectURL = vi.fn();
  // jsdom's Blob cannot be read.
  Blob.prototype.arrayBuffer ??= function (this: Blob) {
    return new Response(this).arrayBuffer();
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('VoiceRecorder', () => {
  it('records, frees the microphone and adds the sound as a dated file', async () => {
    const onAdd = vi.fn(async (_: ManualInput) => true);
    const { onClose } = await open(onAdd);
    await act(async () => void (await vi.advanceTimersByTimeAsync(65_000)));
    expect(screen.getByLabelText('Length').textContent).toBe('1:05');
    fireEvent.click(button('Stop'));
    expect(track.stop).toHaveBeenCalled();
    fireEvent.click(button('Add'));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'file', name: 'Voice 2026-12-31 14.05.09.webm', mime: 'audio/webm' }));
  });

  it('keeps the recording when adding fails, for another try', async () => {
    const { onClose } = await open(async () => false);
    fireEvent.click(button('Stop'));
    fireEvent.click(button('Add'));
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain('still here'));
    expect(button('Add').hasAttribute('disabled')).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not lose a recording to Escape, only to Discard', async () => {
    const { onClose } = await open();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(button('Stop'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button('Discard'));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stops listening when Clipply is hidden and keeps what was said', async () => {
    await open();
    visibility = 'hidden';
    fireEvent(document, new Event('visibilitychange'));
    expect(track.stop).toHaveBeenCalled();
    expect(screen.getByText('Stopped when Clipply was hidden.')).toBeTruthy();
    expect(button('Add')).toBeTruthy();
  });

  it('stops by itself at the longest length', async () => {
    await open();
    await act(async () => void (await vi.advanceTimersByTimeAsync(MAX_VOICE_MS - 1_000)));
    expect(button('Stop')).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(screen.getByText(/^Stopped at 30 minutes/)).toBeTruthy();
  });

  it('frees a microphone that is granted only after closing', async () => {
    let grant!: (s: unknown) => void;
    getUserMedia.mockReturnValue(new Promise((r) => (grant = r)));
    const { unmount } = await open();
    unmount();
    grant({ getTracks: () => [track] });
    await settle();
    expect(track.stop).toHaveBeenCalled();
  });

  it('frees the microphone when closed while recording', async () => {
    const { unmount } = await open();
    unmount();
    expect(track.stop).toHaveBeenCalled();
  });

  it.each([
    ['NotAllowedError', /may not use the microphone/],
    ['NotFoundError', /No microphone was found/],
  ])('says what to do after %s', async (name, message) => {
    getUserMedia.mockRejectedValue(new DOMException('x', name));
    const { onClose } = await open();
    expect(screen.getByRole('alert').textContent).toMatch(message);
    fireEvent.click(button('Close'));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('refuses an empty recording', async () => {
    FakeRecorder.sound = '';
    await open();
    fireEvent.click(button('Stop'));
    expect(screen.getByRole('alert').textContent).toContain('Nothing was recorded');
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });
});

it('pads the parts of a recording name', () => {
  expect(voiceName(new Date(2027, 0, 2, 3, 4, 5))).toBe('Voice 2027-01-02 03.04.05.webm');
});
