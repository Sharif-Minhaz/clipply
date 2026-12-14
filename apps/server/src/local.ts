import { createServer } from 'node:http';
import { createLogger } from '@clipply/logger';

import { appFor } from './boot';
import { checkStorage, openDatabase } from './checks';
import { loadConfig } from './config';

/**
 * Long-running API: local development (`npm run server:dev`, reads apps/server/.env) and the
 * self-hosted Docker image (deploy/). Configured once by the deployer's environment variables;
 * a wrong database or storage stops it here, with the variable to fix in the log.
 */
const log = createLogger('api');
const port = Number(process.env.PORT ?? 8787);
const GC_EVERY_MS = 6 * 3_600_000;

const config = loadConfig();
await checkStorage(config);
const app = await appFor(config, await openDatabase(config.MONGODB_URI, 20), log);
createServer(app).listen(port, () => log.info(`clipply api on http://localhost:${port}/v1/health`, { storage: config.STORAGE }));

// What the Vercel cron does in the hosted setup: the same authenticated endpoint, on a timer.
const gc = (): void => {
  fetch(`http://127.0.0.1:${port}/v1/internal/gc`, { headers: { authorization: `Bearer ${config.CRON_SECRET}` } })
    .then((r) => { if (!r.ok) log.warn('gc failed', { status: r.status }); }, (error: unknown) => log.warn('gc failed', { error }));
};
setTimeout(gc, 60_000);
setInterval(gc, GC_EVERY_MS);
