import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ClipplyProvider, type ClipplyClient } from './client';
import { ImageEditor } from './imageEditor';

// jsdom cannot decode or encode images: the editor gets a blank canvas and fixed PNG bytes.
vi.mock('./imageTools', async (original) => ({
  ...(await original<typeof import('./imageTools')>()),
  decode: async () => Object.assign(document.createElement('canvas'), { width: 4, height: 4 }),
  flatten: (base: HTMLCanvasElement) => base,
  encode: async () => new Uint8Array([137, 80, 78, 71]),
}));

describe('ImageEditor', () => {
  it('Copy & close shows the copy in progress and closes only once the image is on the clipboard', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const copyImage = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const onCopied = vi.fn();
    const client = { copyImage, copyImageTypes: ['image/png'] } as unknown as ClipplyClient;
    render(<ClipplyProvider client={client}><ImageEditor bytes={new Uint8Array()} mime="image/png" onClose={() => {}} onSaved={() => {}} onCopied={onCopied} /></ClipplyProvider>);
    const button = await screen.findByRole('button', { name: 'Copy & close' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await user.click(button);
    await waitFor(() => expect(copyImage).toHaveBeenCalledWith(new Uint8Array([137, 80, 78, 71]), 'image/png'));
    expect(screen.getByRole('status').textContent).toContain('Copying image…');
    expect(onCopied).not.toHaveBeenCalled();
    // A second click while copying does nothing, and the button keeps focus.
    await user.click(button);
    expect(copyImage).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(button);
    finish();
    await waitFor(() => expect(onCopied).toHaveBeenCalledOnce());
  });
});
