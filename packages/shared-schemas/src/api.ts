import { z } from 'zod';

import { Device, DeviceKeys, DeviceName, KeyEnvelope, RecoveryEnvelope, RegisterDeviceRequest } from './device';
import { MAX_BLOB_BYTES } from './item';
import { B64, Id, Key32, KeyEpoch, Millis, Signature } from './primitives';

// ── server address ──────────────────────────────────────────────────────────────────────────

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The sync server address a person enters: https, or plain http only to this machine (development,
 * `adb reverse`). Messages are shown as they are. Normalized to the origin.
 */
export const ServerUrl = z.string().trim().max(2048).transform((s, ctx) => {
  const fail = (message: string) => {
    ctx.addIssue({ code: 'custom', message });
    return z.NEVER;
  };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return fail('Enter the full server address, like https://clipply.example.com');
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) return fail('The server address must start with https://');
  if (u.username || u.password || u.search || u.hash) return fail('Enter only the server address, without a login, ? or #');
  // The server builds blob links from its own origin, so it must sit at the root of its host.
  if (u.pathname !== '/') return fail('Enter only the server address, without a path, like https://clipply.example.com');
  return u.origin;
});

/**
 * Error text of AccountController.setServerUrl when the change would delete this device's history and
 * keys of an account the new server does not know: the app asks the person, then retries with consent.
 */
export const ACCOUNT_DATA_AT_RISK = 'account_data_at_risk';

// ── auth ────────────────────────────────────────────────────────────────────────────────────

/** Crockford base32 without I, L, O and U: nothing to confuse when reading a code off another screen. */
export const JOIN_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const JOIN_CODE_LENGTH = 20;

/**
 * A connected device's one-time code that adds another device to its account. Typed as people like:
 * case, spaces and dashes do not matter, and O, I and L read as 0, 1 and 1 (Crockford). 100 random
 * bits; the server keeps only a hash.
 */
export const JoinCode = z.string().max(64)
  .transform((s) => s.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0'))
  .pipe(z.string().regex(new RegExp(`^[${JOIN_CODE_ALPHABET}]{${JOIN_CODE_LENGTH}}$`), 'That code is not complete. Check it and try again.'));

/** A fresh code from JOIN_CODE_LENGTH random bytes (256 is a multiple of 32, so every symbol is equally likely). */
export const joinCodeFrom = (random: Uint8Array): string => [...random.subarray(0, JOIN_CODE_LENGTH)].map((b) => JOIN_CODE_ALPHABET[b % JOIN_CODE_ALPHABET.length]).join('');

/**
 * `code`: the code to register instead of a random one. A new device picks it and shows it in its
 * pairing QR; the connected device that scans the QR registers it, and the new device signs in with it.
 */
export const JoinCodeRequest = z.object({ code: JoinCode.optional() });
export type JoinCodeRequest = z.infer<typeof JoinCodeRequest>;

/** Groups of five for reading and typing: ABCDE-FGHJK-MNPQR-STVWX. */
export const formatJoinCode = (code: string): string => code.match(/.{1,5}/g)?.join('-') ?? code;

/** The account's name, chosen when it is created (a name or an email); shown on every device. */
export const AccountName = z.string().trim().min(1, 'Enter the account name').max(64);

export const AccountInfo = z.object({ id: Id, name: AccountName });
export const RenameAccountRequest = z.object({ name: AccountName });

/** The server's sign-up password (SIGNUP_PASSWORD in the server's environment). */
export const ServerPassword = z.string().min(1, 'Enter the server password').max(256);

/**
 * Sign-in identifies the account only; it never grants vault access (docs/encryption.md §5).
 * Password: `create` makes the account with this as its first device; otherwise this device joins the
 * named account and waits for approval. Join code: this device joins the account that issued the code.
 */
export const PasswordSignInRequest = z.object({ name: AccountName, password: ServerPassword, create: z.boolean(), device: RegisterDeviceRequest });
export type PasswordSignInRequest = z.infer<typeof PasswordSignInRequest>;

export const JoinSignInRequest = z.object({ code: JoinCode, device: RegisterDeviceRequest });
export type JoinSignInRequest = z.infer<typeof JoinSignInRequest>;

/** How a person signs in, as the app hands it to AccountController (checked there; lengths bounded for IPC). */
export const SignInInput = z.union([
  z.object({ code: z.string().max(64) }),
  z.object({ name: z.string().max(64), password: z.string().max(256), create: z.boolean() }),
]);
export type SignInInput = z.infer<typeof SignInInput>;

export const JoinCodeResponse = z.object({ code: z.string(), expiresAt: Millis });
export type JoinCodeResponse = z.infer<typeof JoinCodeResponse>;

export const RefreshToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const AuthResponse = z.object({
  accessToken: z.string(),
  accessExpiresAt: Millis,
  refreshToken: RefreshToken,
  user: AccountInfo,
  device: Device,
});
export type AuthResponse = z.infer<typeof AuthResponse>;

export const RefreshRequest = z.object({ refreshToken: RefreshToken });
export type RefreshRequest = z.infer<typeof RefreshRequest>;

// ── devices ─────────────────────────────────────────────────────────────────────────────────

export const DeviceList = z.object({ devices: z.array(Device) });
export const RenameDeviceRequest = z.object({ name: DeviceName });

// ── storage (Cloudinary private raw assets holding ciphertext) ──────────────────────────────

export const UploadSignatureRequest = z.object({
  itemId: Id,
  size: z.number().int().positive().max(MAX_BLOB_BYTES),
});
export type UploadSignatureRequest = z.infer<typeof UploadSignatureRequest>;

/** Multipart fields to POST, together with the ciphertext as `file`, straight to `uploadUrl`. */
export const UploadSignatureResponse = z.object({
  uploadUrl: z.url(),
  key: z.string(),
  fields: z.record(z.string(), z.string()),
});
export type UploadSignatureResponse = z.infer<typeof UploadSignatureResponse>;

export const ConfirmUploadRequest = z.object({
  key: z.string().min(1).max(200),
  /** Cloudinary's upload response; its signature proves Cloudinary stored this public_id. */
  upload: z.object({
    public_id: z.string(),
    version: z.number().int().nonnegative(),
    signature: z.string().regex(/^[0-9a-f]{40}$/),
    bytes: z.number().int().positive().max(MAX_BLOB_BYTES),
  }),
});
export type ConfirmUploadRequest = z.infer<typeof ConfirmUploadRequest>;

export const DownloadUrlResponse = z.object({ url: z.url(), expiresAt: Millis });
export type DownloadUrlResponse = z.infer<typeof DownloadUrlResponse>;

// ── secret share links (docs/encryption.md §9) ──────────────────────────────────────────────

/** Longest text a link carries, as UTF-8 bytes. */
export const MAX_SHARE_BYTES = 256 * 1024;
/** Largest image or file a link carries: as base64url it still fits the API's 4 MB JSON limit, and Vercel's. */
export const MAX_SHARE_FILE_BYTES = 3_000_000;
export const SHARE_TTL_MS = 86_400_000;

/** `extra`: nonce and tag, the largest padding step (crypto's `pad`), and for a file its encrypted name and type; in base64url. */
const boxMax = (bytes: number, extra: number): number => Math.ceil(((bytes + extra) * 4) / 3);
/** A longer box can only be a file; the server allows fewer of those. */
export const SHARE_TEXT_BOX_MAX = boxMax(MAX_SHARE_BYTES, 4096 + 28);
const SHARE_BOX_MAX = boxMax(MAX_SHARE_FILE_BYTES, 65_536 + 28 + 4096);

/** 16 random bytes; all the server needs to hand the ciphertext out, so it is a secret too. */
export const ShareId = B64.length(22);

export const CreateShareRequest = z.object({ box: B64.min(1).max(SHARE_BOX_MAX) });
export type CreateShareRequest = z.infer<typeof CreateShareRequest>;

export const CreateShareResponse = z.object({ id: ShareId, expiresAt: Millis });
export type CreateShareResponse = z.infer<typeof CreateShareResponse>;

/** Answers with the ciphertext once, and deletes it. */
export const OpenShareRequest = z.object({ id: ShareId });
export const OpenShareResponse = z.object({ box: B64 });
export type OpenShareResponse = z.infer<typeof OpenShareResponse>;

/** A made link, as the app hands it to its UI. `url` holds the key: never log or store it. */
export interface ShareLink {
  url: string;
  expiresAt: number;
}

export const ApiErrorBody = z.object({ error: z.string() });

// ── vault (key distribution; the server only stores sealed, signed envelopes) ───────────────

export const MAX_PENDING_SHOWN = 10;

export const VaultStateResponse = z.object({
  initialized: z.boolean(),
  epoch: z.number().int().min(1),
  /** Bumped on every envelope change, so devices know when to re-fetch theirs. */
  version: z.number().int().nonnegative(),
  /** Devices waiting for approval, so connected devices can ask the user (defaults for older servers). */
  pendingDevices: z.array(z.object({ id: Id, name: DeviceName })).max(MAX_PENDING_SHOWN).default([]),
});
export type VaultStateResponse = z.infer<typeof VaultStateResponse>;

export const InitVaultRequest = z.object({ envelope: KeyEnvelope, recovery: RecoveryEnvelope });
export type InitVaultRequest = z.infer<typeof InitVaultRequest>;

const DevicePublic = z.object({ id: Id, name: DeviceName, keys: DeviceKeys });

export const EnvelopeResponse = z.object({ envelope: KeyEnvelope, signer: DevicePublic });
export type EnvelopeResponse = z.infer<typeof EnvelopeResponse>;

/** Page size of GET /vault/envelope-history; a full page means there may be more. */
export const ENVELOPE_HISTORY_PAGE = 100;

/**
 * The caller's past envelopes after vault version `since`, oldest first. A device that missed several
 * roster changes replays them, so each signer is vouched for by the roster before it.
 */
export const EnvelopeHistoryResponse = z.object({
  envelopes: z.array(z.object({ version: z.number().int().min(1), envelope: KeyEnvelope })).max(ENVELOPE_HISTORY_PAGE),
});
export type EnvelopeHistoryResponse = z.infer<typeof EnvelopeHistoryResponse>;

/** For a pending device: which authorized device claimed it (shown with the enrollment code). */
export const EnrollmentResponse = z.object({
  approver: DevicePublic.nullable(),
  /** Set when the approver scanned this device's pairing QR (docs/encryption.md §5). */
  proof: Key32.optional(),
});
export type EnrollmentResponse = z.infer<typeof EnrollmentResponse>;

/** Claim of a pending device; `proof` when the claimer scanned that device's pairing QR. */
export const ClaimDeviceRequest = z.object({ proof: Key32.optional() });
export type ClaimDeviceRequest = z.infer<typeof ClaimDeviceRequest>;

/** A pending device that scanned an authorized device's pairing QR asks it to approve. */
export const PairDeviceRequest = z.object({ approverId: Id, proof: Key32 });
export type PairDeviceRequest = z.infer<typeof PairDeviceRequest>;

export const PublishEnvelopesRequest = z.object({
  epoch: KeyEpoch,
  envelopes: z.array(KeyEnvelope).min(1).max(64),
  /** Required when `epoch` is a new (rotated) epoch. */
  recovery: RecoveryEnvelope.optional(),
  /** A pending device this caller claimed and now enrolls. */
  authorize: Id.optional(),
});
export type PublishEnvelopesRequest = z.infer<typeof PublishEnvelopesRequest>;

export const RecoverRequest = z.object({ timestamp: Millis, signature: Signature });
export type RecoverRequest = z.infer<typeof RecoverRequest>;

export const RecoverResponse = z.object({ recovery: RecoveryEnvelope });
export type RecoverResponse = z.infer<typeof RecoverResponse>;
