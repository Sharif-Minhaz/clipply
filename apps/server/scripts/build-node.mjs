// Self-hosted API: dist/server.mjs, and the owner's commands dist/invite.mjs and dist/migrate-storage.mjs; run with plain `node` (deploy/Dockerfile).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bundle } from './bundle.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
await bundle(join(root, 'src', 'local.ts'), join(root, 'dist', 'server.mjs'));
await bundle(join(root, 'src', 'migrateStorage.ts'), join(root, 'dist', 'migrate-storage.mjs'));
await bundle(join(root, 'src', 'invite.ts'), join(root, 'dist', 'invite.mjs'));
console.log('built', join(root, 'dist'));
