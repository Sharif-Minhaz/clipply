import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { JoinSignInRequest, PasswordSignInRequest, RefreshRequest, RenameAccountRequest, type AuthResponse, type Device, type RegisterDeviceRequest } from '@clipply/shared-schemas';

import { isDuplicate, type DeviceDoc, type Store, type UserDoc } from '../../db';
import { HttpError, parse } from '../../errors';
import { requireAuth, requireAuthorizedDevice } from '../../middleware/auth';
import { findJoinCode, nameKey, spendJoinCode } from './joinCodes';
import { createSession, hash, revokeSessionByToken, rotateSession, signAccessToken } from './tokens';

export function toDevice(d: DeviceDoc): Device {
  return {
    id: d._id, name: d.name, platform: d.platform, ...(d.os ? { os: d.os } : {}), appVersion: d.appVersion, keys: d.keys, status: d.status,
    createdAt: d.createdAt.getTime(), lastSeenAt: d.lastSeenAt.getTime(),
    ...(d.lastSyncAt ? { lastSyncAt: d.lastSyncAt.getTime() } : {}),
  };
}

export interface AuthDeps {
  store: Store;
  jwtSecret: string;
  /** SIGNUP_PASSWORD: creates accounts and adds devices to them. */
  signupPassword: string;
  now: () => number;
}

/**
 * Registers (or re-identifies) a device of `userId`. A new device is `authorized` only as the first
 * device of an account it just created; every other one waits (`pending`) and cannot touch vault data
 * until an authorized device or the recovery key enrolls it. A known device keeps its status.
 */
async function registerDevice(store: Store, userId: string, body: RegisterDeviceRequest, existing: DeviceDoc | null, firstDevice: boolean, now: Date): Promise<DeviceDoc> {
  if (existing) {
    // `os` arrived in 0.1.18: devices registered before learn theirs on their next sign-in.
    const os = body.os ? { os: body.os } : {};
    await store.c.devices.updateOne({ _id: existing._id }, { $set: { appVersion: body.appVersion, lastSeenAt: now, ...os } });
    return { ...existing, appVersion: body.appVersion, lastSeenAt: now, ...os };
  }
  const device: DeviceDoc = {
    _id: body.id, userId, name: body.name, platform: body.platform, ...(body.os ? { os: body.os } : {}), appVersion: body.appVersion, keys: body.keys,
    status: firstDevice ? 'authorized' : 'pending', createdAt: now, lastSeenAt: now,
  };
  await store.c.devices.insertOne(device);
  return device;
}

/**
 * The device as already known to the server, after refusing what must not sign in: an id held by
 * another account (`userId` null: a new account, so any known id), a removed device, or a reinstall
 * reusing an id with new keys. Checked before anything is created or spent.
 */
async function knownDevice(store: Store, body: RegisterDeviceRequest, userId: string | null): Promise<DeviceDoc | null> {
  const existing = await store.c.devices.findOne({ _id: body.id });
  if (!existing) return null;
  if (existing.userId !== userId) throw new HttpError(409, 'device_id_taken');
  if (existing.status === 'revoked') throw new HttpError(403, 'device_revoked');
  if (existing.keys.boxPublicKey !== body.keys.boxPublicKey || existing.keys.signPublicKey !== body.keys.signPublicKey) {
    // Same id, different keys: a reinstall must register as a new device.
    throw new HttpError(409, 'device_keys_mismatch');
  }
  return existing;
}

/** A new access token for this session, with the account and device the app shows. */
async function authResponse(d: AuthDeps, user: UserDoc, device: DeviceDoc, sessionId: string, refreshToken: string): Promise<AuthResponse> {
  const access = await signAccessToken(d.jwtSecret, { userId: user._id, deviceId: device._id, sessionId }, d.now());
  return { accessToken: access.token, accessExpiresAt: access.expiresAt, refreshToken, user: { id: user._id, name: user.name }, device: toDevice(device) };
}

async function signedIn(d: AuthDeps, user: UserDoc, device: DeviceDoc): Promise<AuthResponse> {
  const session = await createSession(d.store, user._id, device._id, d.now());
  return authResponse(d, user, device, session.sessionId, session.refreshToken);
}

/** Accounts from Google sign-in, before names, have no name: they are not carried over; their devices sign in again. */
const isCurrentAccount = (user: UserDoc | null): user is UserDoc => !!user?.name;

/** Duplicate key: the unique account name was taken by a request that got there first. */

/** Compared as hashes, so neither the time taken nor the length gives the password away. */
const samePassword = (given: string, expected: string): boolean =>
  timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(expected).digest());

/** The signed-in account itself. Renaming changes only what people see and type to sign in; sessions, devices and keys go by id. */
export function accountRoutes(store: Store): Router {
  const r = Router();
  r.patch('/', requireAuthorizedDevice, async (req, res) => {
    const { userId } = requireAuth(req);
    const { name } = parse(RenameAccountRequest, req.body);
    const { matchedCount } = await store.c.users.updateOne({ _id: userId }, { $set: { name, nameKey: nameKey(name) } }).catch((error: unknown) => {
      throw isDuplicate(error) ? new HttpError(409, 'account_name_in_use') : error;
    });
    if (!matchedCount) throw new HttpError(401, 'unknown_user');
    res.json({ id: userId, name });
  });
  return r;
}

export function authRoutes(d: AuthDeps): Router {
  const r = Router();

  /** The server password, with an account name: creates the account (`create`) or adds this device to it. */
  r.post('/password', async (req, res) => {
    const body = parse(PasswordSignInRequest, req.body);
    if (!samePassword(body.password, d.signupPassword)) throw new HttpError(401, 'wrong_server_password');
    const now = new Date(d.now());
    const found = await d.store.c.users.findOne({ nameKey: nameKey(body.name) });
    if (body.create && found) throw new HttpError(409, 'account_name_taken');
    if (!body.create && !isCurrentAccount(found)) throw new HttpError(404, 'unknown_account');
    const existing = await knownDevice(d.store, body.device, found?._id ?? null);

    let user: UserDoc;
    if (body.create) {
      user = { _id: randomUUID(), name: body.name, nameKey: nameKey(body.name), seq: 0, keyEpoch: 1, purgeFloor: 0, createdAt: now };
      await d.store.c.users.insertOne(user).catch((error: unknown) => {
        throw isDuplicate(error) ? new HttpError(409, 'account_name_taken') : error;
      });
    } else {
      user = found!;
    }
    const device = await registerDevice(d.store, user._id, body.device, existing, body.create, now);
    res.json(await signedIn(d, user, device));
  });

  /** A join code from a connected device: adds this device to that account. Refusals come before the code is spent. */
  r.post('/join', async (req, res) => {
    const body = parse(JoinSignInRequest, req.body);
    const joinCode = await findJoinCode(d.store, body.code, d.now());
    if (!joinCode) throw new HttpError(401, 'invalid_join_code');
    const existing = await knownDevice(d.store, body.device, joinCode.userId);
    const user = await d.store.c.users.findOne({ _id: joinCode.userId });
    if (!isCurrentAccount(user)) throw new HttpError(401, 'invalid_join_code');
    if (!(await spendJoinCode(d.store, joinCode))) throw new HttpError(401, 'invalid_join_code');
    const device = await registerDevice(d.store, user._id, body.device, existing, false, new Date(d.now()));
    res.json(await signedIn(d, user, device));
  });

  r.post('/refresh', async (req, res) => {
    const { refreshToken } = parse(RefreshRequest, req.body);
    const rotated = await rotateSession(d.store, refreshToken, d.now());
    if (!rotated.ok) {
      // Tell a removed device it was removed, rather than "sign in again".
      const old = await d.store.c.sessions.findOne({ tokenHash: hash(refreshToken) });
      const dev = old && (await d.store.c.devices.findOne({ _id: old.deviceId, userId: old.userId }));
      if (dev?.status === 'revoked') throw new HttpError(403, 'device_revoked');
      throw new HttpError(401, 'invalid_refresh_token');
    }
    const device = await d.store.c.devices.findOne({ _id: rotated.deviceId, userId: rotated.userId });
    if (!device || device.status === 'revoked') throw new HttpError(403, 'device_revoked');
    const user = await d.store.c.users.findOne({ _id: rotated.userId });
    if (!isCurrentAccount(user)) throw new HttpError(401, 'invalid_refresh_token');
    await d.store.c.devices.updateOne({ _id: device._id }, { $set: { lastSeenAt: new Date(d.now()) } });
    res.json(await authResponse(d, user, device, rotated.sessionId, rotated.refreshToken));
  });

  r.post('/logout', async (req, res) => {
    const { refreshToken } = parse(RefreshRequest, req.body);
    await revokeSessionByToken(d.store, refreshToken);
    res.status(204).end();
  });

  return r;
}
