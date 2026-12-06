import jsQR from 'jsqr';

/** Large photos are scanned at this many pixels on the long side: enough for a QR code, fast on a phone. */
const SCAN_SIDE = 1600;

/** The text of a QR code in the image, or null when there is none (or the image cannot be read). Runs on this device. */
export async function findQr(bytes: Uint8Array, mime: string): Promise<string | null> {
  try {
    const bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
    const scale = Math.min(1, SCAN_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    return jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' })?.data || null;
  } catch {
    return null;
  }
}

/** True for a link the system browser may open. */
export function isWebLink(text: string): boolean {
  try {
    const u = new URL(text.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}
