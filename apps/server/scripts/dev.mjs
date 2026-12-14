// Local API: bundles src/local.ts and runs it.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bundle } from './bundle.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(root, '.local', 'server.mjs');
await bundle(join(root, 'src', 'local.ts'), outfile);
await import(pathToFileURL(outfile).href);
