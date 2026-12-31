import { useEffect, useState } from 'react';
import type { ClipKind } from '@clipply/shared-schemas';
import { TEXT_KINDS } from '@clipply/sync-engine/flags';

import { useClipply } from './client';
import { friendlyError } from './errors';
import { buttonClass } from './settings';

/** Makes a secret link for a clip and shows it to copy. The link is not kept: closing this forgets it. */
export function SecretLink({ id, kind }: { id: string; kind: ClipKind }) {
  const client = useClipply();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    client.shareClip(id).then(
      (link) => alive && setUrl(link.url),
      (e: unknown) => alive && setError(friendlyError(e)),
    );
    return () => {
      alive = false;
    };
  }, [client, id]);
  const copy = (): void => {
    client.copyText(url!).then(() => {
      setError(null);
      setCopied(true);
    }, (e: unknown) => setError(friendlyError(e)));
  };
  const problem = error && <p role="alert" className="text-sm text-danger">{error}</p>;
  if (url === null) return problem || <p role="status" className="text-sm text-muted">Making the link…</p>;
  return (
    <>
      <input readOnly aria-label="Secret link" value={url} onFocus={(e) => e.target.select()} className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 font-mono text-sm max-sm:text-base" />
      <p className="text-xs text-muted">Anyone with this link can {TEXT_KINDS.has(kind) ? 'read the text' : `open the ${kind}`}, once. It stops working after 24 hours. It is not shown here again.</p>
      {kind === 'image' && <p className="text-xs text-muted">The image is sent unchanged, with any location saved in the photo.</p>}
      {problem}
      <div className="flex justify-end">
        <button type="button" autoFocus onClick={copy} className={buttonClass.primary}>{copied ? 'Copied' : 'Copy link'}</button>
      </div>
    </>
  );
}
