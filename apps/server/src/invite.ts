import { parseArgs } from 'node:util';
import { AccountName } from '@clipply/shared-schemas';

import { connect, storeFor } from './boot';
import { loadConfig } from './config';
import { ACCOUNT_INVITE_TTL_MS, createInvite, nameKey, pendingAccountInvite } from './modules/auth/invites';

/**
 * The server owner's way in: prints a one-time code (valid 24 hours) for the app's sign-in screen.
 *   node invite.mjs --name "Sharif"   a new account, and its first device
 *   node invite.mjs --join "Sharif"   one more device for that account, when no connected device can show a
 *                                     join code (all signed out or lost); it still needs approval or the recovery key
 */
const { values } = parseArgs({ options: { name: { type: 'string' }, join: { type: 'string' } } });
const wanted = values.name ?? values.join;
if (!wanted || (values.name && values.join)) throw new Error('usage: invite --name <new account> | --join <existing account>');
const name = AccountName.parse(wanted);

const config = loadConfig();
const client = await connect(config.MONGODB_URI, 2);
try {
  const store = await storeFor(config, client);
  const user = await store.c.users.findOne({ nameKey: nameKey(name) });
  if (values.name && user) throw new Error(`an account named "${user.name}" already exists: use --join to add a device to it`);
  if (values.join && !user) throw new Error(`no account named "${name}"`);
  const pending = values.name ? await pendingAccountInvite(store, name, Date.now()) : null;
  if (pending) throw new Error(`an invite for "${pending.name}" is already waiting to be used (until ${pending.expiresAt.toISOString()})`);
  const invite = user ? { kind: 'device' as const, userId: user._id } : { kind: 'account' as const, name };
  const { code, expiresAt } = await createInvite(store, invite, ACCOUNT_INVITE_TTL_MS, Date.now());
  console.log(`\n  ${code}\n\nIn Clipply: Devices, enter this code. Valid once, until ${new Date(expiresAt).toISOString()}.`);
  console.log(user ? `It adds a device to "${user.name}".` : `It creates the account "${name}".`);
} finally {
  await client.close();
}
