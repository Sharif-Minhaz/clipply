import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { InviteSignInRequest, RefreshRequest, type AuthResponse, type Device, type RegisterDeviceRequest } from '@clipply/shared-schemas';

import type { DeviceDoc, Store, UserDoc } from '../../db';
import { HttpError, parse } from '../../errors';
import { findInvite, nameKey, spendInvite } from './invites';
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
  now: () => number;
}

/**
 * Registers (or re-identifies) a device of `userId`. It is `pending` unless the account has no
 * authorized device yet; pending devices cannot touch vault data until an authorized device or the
 * recovery key enrolls them.
 */
async function registerDevice(store: Store, userId: string, body: RegisterDeviceRequest, existing: DeviceDoc | null, now: Date): Promise<DeviceDoc> {
  if (existing) {
    // `os` arrived in 0.1.18: devices registered before learn theirs on their next sign-in.
    const os = body.os ? { os: body.os } : {};
    await store.c.devices.updateOne({ _id: existing._id }, { $set: { appVersion: body.appVersion, lastSeenAt: now, ...os } });
    return { ...existing, appVersion: body.appVersion, lastSeenAt: now, ...os };
  }
  const hasAuthorized = (await store.c.devices.countDocuments({ userId, status: 'authorized' }, { limit: 1 })) > 0;
  const device: DeviceDoc = {
    _id: body.id, userId, name: body.name, platform: body.platform, ...(body.os ? { os: body.os } : {}), appVersion: body.appVersion, keys: body.keys,
    status: hasAuthorized ? 'pending' : 'authorized', createdAt: now, lastSeenAt: now,
  };
  await store.c.devices.insertOne(device);
  return device;
}

/** A new access token for this session, with the account and device the app shows. */
async function authResponse(d: AuthDeps, user: UserDoc, device: DeviceDoc, sessionId: string, refreshToken: string): Promise<AuthResponse> {
  const access = await signAccessToken(d.jwtSecret, { userId: user._id, deviceId: device._id, sessionId }, d.now());
  return { accessToken: access.token, accessExpiresAt: access.expiresAt, refreshToken, user: { id: user._id, name: user.name }, device: toDevice(device) };
}

/** Accounts from Google sign-in, before invites, have no name: they are not carried over; their devices sign in again. */
const isCurrentAccount = (user: UserDoc | null): user is UserDoc => !!user?.name;

/** Duplicate key: the unique account name was taken by a request that got there first. */
const isDuplicate = (error: unknown): boolean => (error as { code?: number }).code === 11000;

export function authRoutes(d: AuthDeps): Router {
  const r = Router();

  /**
   * Signs in with a one-time code: an owner's invite creates the account and this becomes its first
   * device; a join code adds this device to the account that issued it. Everything that can refuse
   * the device is checked before the code is spent, so a refused device keeps a usable code.
   */
  r.post('/invite', async (req, res) => {
    const body = parse(InviteSignInRequest, req.body);
    const now = new Date(d.now());
    const invite = await findInvite(d.store, body.code, d.now());
    if (!invite) throw new HttpError(401, 'invalid_invite');

    const existing = await d.store.c.devices.findOne({ _id: body.device.id });
    if (existing && (invite.kind === 'account' || existing.userId !== invite.userId)) throw new HttpError(409, 'device_id_taken');
    if (existing?.status === 'revoked') throw new HttpError(403, 'device_revoked');
    if (existing && (existing.keys.boxPublicKey !== body.device.keys.boxPublicKey || existing.keys.signPublicKey !== body.device.keys.signPublicKey)) {
      // Same id, different keys: a reinstall must register as a new device.
      throw new HttpError(409, 'device_keys_mismatch');
    }
    if (invite.kind === 'account' && (await d.store.c.users.countDocuments({ nameKey: nameKey(invite.name!) }, { limit: 1 }))) {
      throw new HttpError(409, 'account_name_taken');
    }
    if (!(await spendInvite(d.store, invite))) throw new HttpError(401, 'invalid_invite');

    let user: UserDoc | null;
    if (invite.kind === 'account') {
      user = { _id: randomUUID(), name: invite.name!, nameKey: nameKey(invite.name!), seq: 0, keyEpoch: 1, purgeFloor: 0, createdAt: now };
      await d.store.c.users.insertOne(user).catch((error: unknown) => {
        throw isDuplicate(error) ? new HttpError(409, 'account_name_taken') : error;
      });
    } else {
      user = await d.store.c.users.findOne({ _id: invite.userId! });
      if (!isCurrentAccount(user)) throw new HttpError(401, 'invalid_invite');
    }
    const device = await registerDevice(d.store, user._id, body.device, existing, now);
    const session = await createSession(d.store, user._id, device._id, d.now());
    res.json(await authResponse(d, user, device, session.sessionId, session.refreshToken));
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
