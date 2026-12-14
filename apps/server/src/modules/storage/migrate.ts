import type { Store } from '../../db';
import type { BlobStore } from './blobs';

const LIVE = { status: { $in: ['uploaded', 'attached'] as Array<'uploaded' | 'attached'> } };

/**
 * Copies every stored blob from one storage to the other, keeping its key. Blobs deleted while this
 * runs are skipped. The old copies stay where they were; nothing reads them after the switch.
 * shortcut: one blob at a time; copy a few in parallel if large libraries make this slow.
 */
export async function copyBlobs(store: Store, from: BlobStore, to: BlobStore, progress: (done: number, total: number) => void): Promise<void> {
  const total = await store.c.objects.countDocuments(LIVE);
  let done = 0;
  progress(done, total);
  for await (const o of store.c.objects.find(LIVE, { projection: { _id: 1 } })) {
    let data: Uint8Array;
    try {
      data = await from.get(o._id);
    } catch (error) {
      if (!(await store.c.objects.findOne({ _id: o._id, ...LIVE }, { projection: { _id: 1 } }))) continue;
      throw error;
    }
    await to.put(o._id, data);
    progress(++done, Math.max(total, done));
  }
  progress(Math.max(total, done), Math.max(total, done));
}
