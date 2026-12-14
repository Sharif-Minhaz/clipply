import { describe, expect, it } from 'vitest';

import { errorText, friendlyError } from './errors';

class ApiError extends Error {
  override name = 'ApiError';
}

describe('friendlyError', () => {
  it('turns known server codes into sentences, also through Electron IPC wrapping', () => {
    const shown = friendlyError(new ApiError('GET /v1/vault/envelope → 404: no_envelope'));
    expect(shown).toBe('The other device has not finished approving this one yet. Confirm the same code there, then try again.');
    expect(friendlyError(new Error("Error invoking remote method 'account:acceptEnrollment': ApiError: GET /v1/vault/envelope → 404: no_envelope"))).toBe(shown);
    expect(friendlyError('POST /v1/auth/password → 401: wrong_server_password')).toBe('That server password is not right. It is SIGNUP_PASSWORD in your server\'s settings.');
  });

  it('falls back by status and kind, never showing paths or codes', () => {
    const cases = [
      'POST /v1/vault/claim/abc → 409: something_new',
      'POST /v1/sync/push → 503',
      'GET /v1/sync/pull → 429: rate_limited',
      'GET /v1/devices failed: network error',
      'GET /v1/devices timed out',
      'GET /v1/devices: response failed validation',
    ].map(friendlyError);
    expect(cases).toEqual([
      'Something went wrong. Please try again.',
      'The Clipply server had a problem. Try again in a moment.',
      'Too many attempts. Wait a minute and try again.',
      'Could not reach the Clipply server. Check your internet connection and try again.',
      'Could not reach the Clipply server. Check your internet connection and try again.',
      'The Clipply server sent an unexpected answer. Try again, or update Clipply if this keeps happening.',
    ]);
    for (const c of cases) expect(c).not.toMatch(/\/v1|_/);
  });

  it('leaves messages written for people alone', () => {
    expect(friendlyError(new Error('This device was removed from your account.'))).toBe('This device was removed from your account.');
    expect(errorText(new ApiError('POST /v1/auth/password → 409: device_id_taken'))).toMatch(/device_id_taken$/);
  });
});
