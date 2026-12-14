// Local API: bundles src/local.ts and runs it. `node scripts/dev.mjs invite --name me` runs src/invite.ts the same way.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bundle } from './bundle.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const entry = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv.splice(2, 1)[0] : 'local';
const outfile = join(root, '.local', `${entry}.mjs`);
await bundle(join(root, 'src', `${entry}.ts`), outfile);
await import(pathToFileURL(outfile).href);
