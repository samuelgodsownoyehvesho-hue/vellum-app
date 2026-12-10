import 'dotenv/config';
import { checkLinksHealth, runCrawlPipeline } from '../server/crawler.ts';

async function main() {
  const targetBooks = Number(process.env.CRAWL_TARGET_BOOKS || 950);
  const delayMs = Number(process.env.CRAWL_DELAY_MS || 2000);
  console.log(`[crawl] Starting SHELF crawl pipeline (target=${targetBooks}, delayMs=${delayMs})`);
  const summary = await runCrawlPipeline({ targetBooks, delayMs, maxPagesPerQuery: 1 });
  console.log('[crawl] Completed catalog sync:', summary);

  if (process.argv.includes('--check-links')) {
    const health = await checkLinksHealth(100);
    console.log('[crawl] Link health check:', health);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('[crawl] Fatal error:', err);
  process.exit(1);
});
