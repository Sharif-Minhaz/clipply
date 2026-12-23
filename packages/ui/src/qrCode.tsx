import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import type { ClipView } from '@clipply/sync-engine';
import { htmlToText } from '@clipply/sync-engine/html';

import { useClipply } from './client';
import { friendlyError } from './errors';

const utf8 = (s: string): number[] => [...new TextEncoder().encode(s)];
// The library's own default keeps one byte per character, which breaks everything but Latin letters.
qrcode.stringToBytes = utf8;

/** More than this makes squares too small for a phone to read off a screen. */
export const MAX_QR_BYTES = 1000;

/** An SVG path of the dark squares, and how many squares a side has. */
export function qrPath(text: string, level: 'L' | 'M'): { d: string; n: number } {
  const qr = qrcode(0, level);
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return { d, n };
}

/** Dark modules on a white square, so any scanner reads it in either theme. */
export function QrSvg({ text, label, level = 'M', className = 'size-56' }: { text: string; label: string; level?: 'L' | 'M'; className?: string }) {
  const path = useMemo(() => qrPath(text, level), [text, level]);
  const size = path.n + 8;
  return (
    <svg role="img" aria-label={label} viewBox={`-4 -4 ${size} ${size}`} shapeRendering="crispEdges" className={`mx-auto block rounded-lg ${className}`}>
      <rect x={-4} y={-4} width={size} height={size} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}

/** A text clip as a QR code, for a phone without Clipply to scan. */
export function ClipQr({ id, kind }: { id: string; kind: ClipView['meta']['kind'] }) {
  const client = useClipply();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    client.readBody(id).then(
      (body) => {
        const content = new TextDecoder().decode(body);
        if (alive) setText(kind === 'html' ? htmlToText(content) : content);
      },
      (e: unknown) => alive && setError(friendlyError(e)),
    );
    return () => {
      alive = false;
    };
  }, [client, id, kind]);
  if (error) return <p role="alert" className="text-sm text-danger">{error}</p>;
  if (text === null) return <div aria-busy="true" className="mx-auto size-72 animate-pulse rounded-lg bg-surface" />;
  if (utf8(text).length > MAX_QR_BYTES) return <p className="text-sm text-muted">This text is too long for a QR code. About {MAX_QR_BYTES.toLocaleString()} letters fit.</p>;
  return (
    <>
      <QrSvg text={text} label="QR code of this clip" level="L" className="size-72 max-w-full" />
      <p className="text-center text-xs text-muted">Anyone who scans it can read this clip.</p>
    </>
  );
}
