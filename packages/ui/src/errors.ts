/**
 * Plain-language messages for errors shown in the UI. API errors arrive as text like
 * `GET /v1/vault/envelope → 404: no_envelope` (on desktop, also wrapped by Electron's IPC as
 * "Error invoking remote method …: ApiError: …"), which means nothing to a user. Known server codes
 * get a specific sentence, the rest a generic one by HTTP status. Messages Clipply writes for people
 * (anything that is not an API error) pass through unchanged.
 */

const CODES: Record<string, string> = {
  no_envelope: 'The other device has not finished approving this one yet. Confirm the same code there, then try again.',
  approver_not_found: 'The device that was approving this one is no longer available. Start the approval again from a connected device.',
  pending_device_not_found: 'That device is no longer waiting to join. Ask it to sign in again.',
  device_not_pending: 'That device is already connected or was removed.',
  not_claimed_by_caller: 'Another device is already approving that device.',
  device_not_authorized: 'This device is not connected to your account yet. Approve it from a connected device or use your recovery key.',
  device_revoked: 'This device was removed from your account.',
  device_not_found: 'That device is no longer part of your account.',
  invalid_recovery_proof: 'That recovery key does not match this account. Check it and try again.',
  recovery_key_changed: 'The recovery key was replaced on another device. Use the newest one.',
  recovery_epoch_mismatch: 'The recovery key was replaced on another device. Use the newest one.',
  stale_proof: 'The request took too long. Check that this device’s clock is correct, then try again.',
  invalid_join_code: 'That join code is not valid any more. Codes work once and expire after 15 minutes: show a new one.',
  wrong_server_password: 'That server password is not right. It is SIGNUP_PASSWORD in your server\'s settings.',
  unknown_account: 'There is no account with that name on this server. Check the name, or create the account.',
  account_name_taken: 'An account with that name already exists on this server. To use it here, choose "Add this device to my account".',
  account_name_in_use: 'Another account on this server already has that name. Choose a different one.',
  invalid_token: 'Your session has expired. Sign in again.',
  invalid_refresh_token: 'Your session has expired. Sign in again.',
  unauthenticated: 'Your session has expired. Sign in again.',
  unknown_user: 'Your session has expired. Sign in again.',
  vault_not_initialized: 'This account has no connected device yet. Sign in on your first device to set it up.',
  share_limit: 'You have made 50 secret links today, which is the limit. Try again tomorrow.',
  share_file_limit: 'You have made 20 secret links to larger files today, which is the limit. Text and small files still work.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
};

const GENERIC = 'Something went wrong. Please try again.';

/** The API error inside `text`: its HTTP status and server code, if it is one. */
function apiError(text: string): { status?: number; code?: string; kind?: 'network' | 'timeout' | 'bad_response' } | null {
  const http = /\/v1\/\S*\s+→\s+(\d{3})(?::\s*([a-z_]+))?/.exec(text);
  if (http) return { status: Number(http[1]), ...(http[2] ? { code: http[2] } : {}) };
  if (/\/v1\/\S*\s+timed out/.test(text)) return { kind: 'timeout' };
  if (/\/v1\/\S*\s+failed: network error/.test(text)) return { kind: 'network' };
  if (/\/v1\/\S*:\s+(unexpected empty response|response is not JSON|response failed validation)/.test(text)) return { kind: 'bad_response' };
  return null;
}

/** The raw text of an error, without "Error invoking remote method 'x':" and "ApiError:"-style prefixes. */
export function errorText(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return text.replace(/^Error invoking remote method '[^']*': /, '').replace(/^(\w+Error: )+/, '');
}

/** What to show a person for `e`. */
export function friendlyError(e: unknown): string {
  const text = errorText(e);
  const api = apiError(text);
  if (!api) return text || GENERIC;
  if (api.code && CODES[api.code]) return CODES[api.code]!;
  if (api.kind === 'network' || api.kind === 'timeout') return 'Could not reach the Clipply server. Check your internet connection and try again.';
  if (api.kind === 'bad_response') return 'The Clipply server sent an unexpected answer. Try again, or update Clipply if this keeps happening.';
  if (api.status === 401) return 'Your session has expired. Sign in again.';
  if (api.status === 429) return CODES.rate_limited!;
  if (api.status !== undefined && api.status >= 500) return 'The Clipply server had a problem. Try again in a moment.';
  return GENERIC;
}
