import { concat, toB64, utf8 } from './encoding';
import { KEY_BYTES, pad } from './aead';

const NONCE_BYTES = 12;
/** One per kind of contents, so a file never opens as a text or the other way round. */
const TEXT_AAD = 'clipply/v1/share';
const FILE_AAD = 'clipply/v1/share-file';

/**
 * Encrypts what a secret link shows, under a key used for nothing else. AES-256-GCM through WebCrypto, not
 * libsodium: the reader's browser has it built in (apps/server/src/modules/share/page.ts opens it).
 * `key` belongs after the link's #, where no server sees it; `box` is `nonce || ciphertext || tag`.
 */
async function seal(plain: Uint8Array, aad: string): Promise<{ key: string; box: string }> {
  const { subtle } = globalThis.crypto;
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array(utf8(aad)) }, key, new Uint8Array(pad(plain)));
  return { key: toB64(raw), box: toB64(concat(iv, new Uint8Array(sealed))) };
}

export const sealShare = (text: string): Promise<{ key: string; box: string }> => seal(utf8(text), TEXT_AAD);

/** An image or a file: a line of JSON with its name and type (JSON has no bare line breaks), then its bytes. */
export const sealShareFile = ({ name, mime, data }: { name: string; mime: string; data: Uint8Array }): Promise<{ key: string; box: string }> =>
  seal(concat(utf8(`${JSON.stringify({ name, mime })}\n`), data), FILE_AAD);
