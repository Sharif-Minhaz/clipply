import { parseArgs } from 'node:util';

import { storeFor } from './boot';
import { checkStorage, openDatabase } from './checks';
import { loadConfig } from './config';
import { blobStore } from './modules/storage/blobs';
import { copyBlobs } from './modules/storage/migrate';

/**
 * One-off: copies every stored blob from the storage named by --from to the one STORAGE now selects,
 * so changing STORAGE does not strand existing images and files. Run with the API stopped (no uploads
 * meanwhile), after editing STORAGE and while the old storage's variables are still set. Rerunnable.
 *   node migrate-storage.mjs --from cloudinary
 */
const { values } = parseArgs({ options: { from: { type: 'string' } } });
if (values.from !== 'disk' && values.from !== 'cloudinary') throw new Error('usage: migrate-storage --from disk|cloudinary');

const target = loadConfig();
const source = loadConfig({ ...process.env, STORAGE: values.from });
if (source.STORAGE === target.STORAGE && (source.STORAGE !== 'disk' || source.STORAGE_DIR === target.STORAGE_DIR)) {
  throw new Error(`STORAGE is already ${target.STORAGE}: set it to the storage to copy to`);
}
await checkStorage(source);
await checkStorage(target);
const client = await openDatabase(target.MONGODB_URI, 2);
try {
  let last = 0;
  await copyBlobs(await storeFor(target, client), blobStore(source, Date.now), blobStore(target, Date.now), (done, total) => {
    if (done === total || Date.now() - last > 2000) {
      last = Date.now();
      console.log(`copied ${done} of ${total}`);
    }
  });
  console.log(`done: blobs are now in ${target.STORAGE}. Start the API. The copies in ${source.STORAGE} can be deleted once all is well.`);
} finally {
  await client.close();
}
