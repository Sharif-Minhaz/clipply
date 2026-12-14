import { MongoClient } from 'mongodb';
import type { Logger } from '@clipply/logger';

import { createApp } from './app';
import { loadConfig, type Config } from './config';
import { createStore, ensureIndexes, type Store } from './db';

export async function connect(uri: string, maxPoolSize: number): Promise<MongoClient> {
  const client = new MongoClient(uri, { maxPoolSize, serverSelectionTimeoutMS: 8000, appName: 'clipply-api' });
  await client.connect();
  return client;
}

export async function storeFor(config: Config, client: MongoClient): Promise<Store> {
  const store = createStore(client, client.db(config.MONGODB_DB));
  await ensureIndexes(store.c);
  return store;
}

/** The Express app for one configuration over a connected MongoDB; shared by the Vercel function and the long-running server. */
export async function appFor(config: Config, client: MongoClient, log: Logger): Promise<ReturnType<typeof createApp>> {
  return createApp({ config, store: await storeFor(config, client), log });
}

/** Vercel: config from the environment, no start-up checks (they would run on every cold start). */
export async function start(log: Logger, maxPoolSize: number): Promise<ReturnType<typeof createApp>> {
  const config = loadConfig();
  return appFor(config, await connect(config.MONGODB_URI, maxPoolSize), log);
}
