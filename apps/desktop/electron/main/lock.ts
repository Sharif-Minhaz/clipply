import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { KvRepo } from '@clipply/database';

import type { LockState, UnlockResult } from '../shared/api';

const derive = promisify<string, Buffer, number, Buffer>(scrypt);

const KEY = 'lock';
const Stored = z.object({ salt: z.string().min(1), hash: z.string().min(1) });

/** The window has not been in use for this long: ask again. */
export const LOCK_AFTER_MS = 5 * 60_000;
const FREE_TRIES = 5;
const RETRY_MS = 30_000;

/**
 * Asks for a passcode before the window shows anything. It keeps out people who use this computer's screen; it is not
 * encryption: whoever can read this login's files and keyring does not need it (docs/security.md). Capture, sync and
 * the paste queue go on while locked.
 */
export class AppLock {
  private stored: z.infer<typeof Stored> | null = null;
  private locked = false;
  private fails = 0;
  private waitUntil = 0;
  private awaySince: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly d: { kv: KvRepo; onChange: () => void; now?: () => number }) {}

  /** Clipply always starts locked. */
  async load(): Promise<void> {
    this.stored = Stored.safeParse(await this.d.kv.get(KEY)).data ?? null;
    this.locked = this.stored !== null;
  }

  get state(): LockState {
    return !this.stored ? 'off' : this.locked ? 'locked' : 'unlocked';
  }

  async unlock(passcode: string): Promise<UnlockResult> {
    const result = await this.check(passcode);
    if (result.ok) {
      this.locked = false;
      this.d.onChange();
    }
    return result;
  }

  async turnOn(passcode: string): Promise<void> {
    if (this.stored) throw new Error('A passcode is already set.');
    const salt = randomBytes(16);
    const stored = { salt: salt.toString('base64'), hash: (await derive(passcode, salt, 32)).toString('base64') };
    await this.d.kv.set(KEY, stored);
    this.stored = stored;
    this.d.onChange();
  }

  async turnOff(passcode: string): Promise<UnlockResult> {
    const result = await this.check(passcode);
    if (result.ok) {
      await this.d.kv.set(KEY, null);
      this.stored = null;
      this.locked = false;
      this.d.onChange();
    }
    return result;
  }

  lockNow(): void {
    if (this.state !== 'unlocked') return;
    this.locked = true;
    this.d.onChange();
  }

  /** The window lost focus or was hidden. */
  away(): void {
    if (this.awaySince !== null) return;
    this.awaySince = this.now();
    this.timer = setTimeout(() => this.lockNow(), LOCK_AFTER_MS);
  }

  /** The window is in use again. Timers stand still while the computer sleeps, so the clock decides here. */
  back(): void {
    clearTimeout(this.timer);
    if (this.awaySince !== null && this.now() - this.awaySince >= LOCK_AFTER_MS) this.lockNow();
    this.awaySince = null;
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private async check(passcode: string): Promise<UnlockResult> {
    if (!this.stored) return { ok: true, waitMs: 0 };
    const wait = this.waitUntil - this.now();
    if (wait > 0) return { ok: false, waitMs: wait };
    // Counted before the slow part, so guesses sent at once do not all get through.
    this.fails += 1;
    if (this.fails >= FREE_TRIES) this.waitUntil = this.now() + RETRY_MS;
    const { salt, hash } = this.stored;
    const ok = timingSafeEqual(await derive(passcode, Buffer.from(salt, 'base64'), 32), Buffer.from(hash, 'base64'));
    if (ok) {
      this.fails = 0;
      this.waitUntil = 0;
    }
    return { ok, waitMs: ok ? 0 : Math.max(0, this.waitUntil - this.now()) };
  }
}
