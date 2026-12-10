# Vellum

Book discovery and in-browser reading platform featuring Netflix-style browsing rails, Apple Liquid Glass visual language, live mirror resolution, strict binary validation, and multi-format reading (EPUB, PDF, CBZ).

## Local Run

1. Copy `.env.example` to `.env` and adjust limits or egress settings as needed.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run unit tests:
   ```bash
   npm test
   ```
4. Seed initial category rails (optional, also warms automatically on startup):
   ```bash
   npm run seed
   ```
5. Start the development server on port `3000`:
   ```bash
   npm run dev
   ```
6. Or launch the full stack with Postgres, Redis, and persistent cache volume via Docker Compose:
   ```bash
   docker compose up --build
   ```

## Architecture & Mirror Rotation

- **Two-hop resolution**: Every file fetch resolves a fresh signed `get.php?md5=...&key=...` link from `ads.php?md5=...` immediately before streaming; keys are never cached.
- **Inactivity streaming**: Binary downloads stream to disk using a 20-second *inactivity* timeout reset on every chunk (never a total-duration timeout), allowing large 10 MB+ volumes to complete reliably.
- **Mirror rotation & health**: Primary `libgen.li` rotates across `libgen.bz`, `libgen.gl`, `libgen.la`, and `libgen.vg` guided by `libgen.help/monitor` and `open-slum.org`. Concurrency is capped at 2 in-flight requests per mirror, with exponential backoff on `429/503/524`, 10-minute bans after 3 consecutive failures, and automatic demotion when the rolling 7-day success rate drops below 70%.
- **Legal fallback tier**: Gutendex (`gutendex.com`) and Open Library (`openlibrary.org`) supplement searches and are distinctly badged; Anna's Archive links are provided as secondary external lookups.

## Datacenter IP & Egress Warning

When running with `EGRESS_MODE=direct` on a datacenter or cloud IP, upstream mirrors protected by Cloudflare may eventually return HTTP `403` challenges. Drop a residential or mobile HTTP/SOCKS proxy URL into `PROXY_URL` and set `EGRESS_MODE=proxy` in your environment with no code changes required.

## Storage & Eviction

- Files exceeding `MAX_FILE_MB` (default `150` MB) are rejected and marked oversized.
- Disk cache is bounded by `CACHE_MAX_GB` (default `50` GB) using LRU eviction that protects any file with an active read in the last 24 hours. An alert surfaces on `/api/health` and `/api/status` above 80% utilization.

## Legal Notice

Nothing indexed from external mirrors is licensed or claimed to be hosted permanently by Vellum. Public domain books are sourced and badged from Gutendex and Open Library. Copyright takedown requests are handled via `/dmca` (`DMCA_CONTACT_EMAIL`).
