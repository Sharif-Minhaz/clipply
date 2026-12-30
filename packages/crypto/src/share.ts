import { concat, toB64, utf8 } from './encoding';
import { KEY_BYTES, pad } from './aead';

const NONCE_BYTES = 12;
const AAD = 'clipply/v1/share';

/**
 * Encrypts text for a secret link, under a key used for nothing else. AES-256-GCM through WebCrypto, not
 * libsodium: the reader's browser has it built in (apps/server/src/modules/share/page.ts opens it).
 * `key` belongs after the link's #, where no server sees it; `box` is `nonce || ciphertext || tag`.
 */
export async function sealShare(text: string): Promise<{ key: string; box: string }> {
  const { subtle } = globalThis.crypto;
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array(utf8(AAD)) }, key, new Uint8Array(pad(utf8(text))));
  return { key: toB64(raw), box: toB64(concat(iv, new Uint8Array(sealed))) };
}
