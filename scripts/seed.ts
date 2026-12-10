import dotenv from 'dotenv';
import { initDatabase } from '../server/db';
import { ensureCacheDirs } from '../server/cache';
import { logEvent } from '../server/logger';
import { warmCategoryRails } from '../server/sources';

dotenv.config();

async function main() {
  ensureCacheDirs();
  await initDatabase();
  logEvent({ stage: 'seed', outcome: 'info', message: 'Warming curated category rails from live sources...' });
  await warmCategoryRails();
  logEvent({ stage: 'seed', outcome: 'ok', message: 'Category rails seeded and cached.' });
}

main().catch((err) => {
  logEvent({ stage: 'seed', outcome: 'error', message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
