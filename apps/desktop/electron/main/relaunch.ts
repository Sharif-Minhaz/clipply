import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * Starts Clipply again once process `pid` (this one) has exited, so the new instance gets the single-instance
 * lock. Not app.relaunch(): Chromium starts that process with no_new_privs, and pkexec, which installs a .deb
 * update, then refuses to run ("pkexec must be setuid root") until the user reopens Clipply by hand. Inside an
 * AppImage the AppImage file is started: its mount goes away with this process.
 */
export function relaunchAfterExit(args: readonly string[], pid = process.pid, exe = process.env.APPIMAGE ?? process.execPath): void {
  spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; shift; exec "$@"', 'clipply-relaunch', String(pid), exe, ...args], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

/** True when this process may not gain privileges (no_new_privs), so pkexec cannot ask for the admin password. */
export function cannotElevate(status = (): string => readFileSync('/proc/self/status', 'utf8')): boolean {
  try {
    return /^NoNewPrivs:\s*1$/m.test(status());
  } catch {
    return false;
  }
}
