# Holt Village Boules Tournament

Publicly viewable **64-team single-elimination knockout** web application with role-separated administration (**Team Admins**, **Referees**, and **Super Admin**), pitch scheduling, and live point-by-point match tracking — engineered for always-on tournament-day availability on the **Cloudflare Free Tier ($0/year)**.

---

## Architecture Overview

- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS SPA:
  - Outdoor high-contrast mobile-first **Round View** and interactive **64-team Knockout Bracket Tree**.
  - Instant team search with highlighted **"Next Match"** card (match ID, round, opponent, live status, and assigned **Pitch**) and **full projected route to the Final (`R6-M01`)**.
  - Real-time `● LIVE` and `⏸ PAUSED` match badges, `localStorage` offline cache (`hvb_snapshot_v2`), and minimal app-shell Service Worker.
- **Backend:** Hono API on **Cloudflare Workers** (served alongside Static Assets via `wrangler.jsonc` with `run_worker_first: ["/api/*"]`).
- **Role-Separated Administration & Match Lifecycle:**
  - **Super Admin:** Manages accounts (email + unique `@username`), creates/renames/deletes **Pitches**, assigns **Referees** to pitches (strict **1-to-1** ownership), assigns pitches to matches (auto-locked once started), manages tournament lock/name, audit logs, emergency cascade resets, and v2 JSON backups.
  - **Team Admin:** Manages the 64-slot draw (add/edit/rename/remove teams, swap slots, BYE auto-advance) with private contact notes never exposed publicly.
  - **Referee (`score_admin`):** Signs in via **username or email**, sees **"Your Assigned Pitch"** and defaults to **"My Matches"**, and runs the full match lifecycle (**Start Match** → **Live Score** with ties allowed → **Pause / Resume** → **End Match & Advance Winner** → **Amend Final Score / Undo**). Enforces max 1 `in_progress` match per pitch and per Referee at both app and D1 partial-unique-index levels.
- **Storage & Live Sync:**
  - **Cloudflare D1:** Authoritative SQLite database (`tournaments`, `pitches`, `teams`, `matches`, `users`, `sessions`, `audit_logs`, `idempotency_keys`, `login_attempts`) migrated through `0003_pitches_referees_match_lifecycle.sql`, with atomic optimistic-locking batches and 7-day Time Travel recovery.
  - **Cloudflare Durable Objects (`TournamentHub`):** Strongly consistent SQLite-backed snapshot cache and Hibernatable WebSocket broadcaster (`ping` → `pong` auto-response for zero idle cost).
  - **Cloudflare KV (`SNAPSHOT_KV`):** Single-key (`snapshot:latest`) disaster-recovery fallback (`DO → D1 → KV`). High-frequency `SCORE_LIVE_UPDATE` mutations skip KV writes (`skipKv: true`) while staying 100% real-time via D1, Durable Object, and WebSockets — keeping tournament-day KV writes well below the Free Tier's 1,000 writes/day limit.
  - **Google Sheets Live Mirror (Optional, Free):** Instant webhook push + 1-minute `If-None-Match` safety-net pull with a `Pitch` column and 1-click offline takeover tab (`Continue_Offline`).

---

## Local Development

### Prerequisites

- Node.js `>= 22` (tested on Node 24)
- npm

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Local Secret (`.dev.vars`)

Create a gitignored `.dev.vars` file in the project root with a strong random pepper used for HMAC-SHA256 + PBKDF2-SHA256 password hashing:

```bash
echo "PASSWORD_PEPPER=$(openssl rand -base64 32)" > .dev.vars
```

### 3. Apply Local D1 Migrations & Seed Initial Super Admin

```bash
npm run db:migrate:local
npm run seed:admin -- --execute-local
```

Applies `0001_initial_schema.sql`, `0002_login_rate_limits.sql`, and `0003_pitches_referees_match_lifecycle.sql`. `seed:admin` prompts for the initial Super Admin email, username (defaulted from email or passed via `--username`), display name, and password (`>= 10` characters), reads `PASSWORD_PEPPER` from `.dev.vars` automatically, seeds the 63-match knockout skeleton and `super_admin` user, and deletes the temporary SQL file afterward.

### 4. Start the Local Dev Server

```bash
npm run dev
```

- Public live draw: `http://localhost:5173/`
- Admin & Referee portal (sign in with email or username): `http://localhost:5173/admin`
- Deep health check: `http://localhost:5173/api/health`

---

## Tournament-Day Setup Workflow

1. **Super Admin** signs in at `/admin` (email or username) and creates **Pitches** (e.g. `Pitch 1`, `Pitch 2`, …).
2. **Super Admin** creates **Referee** accounts (unique `@username`, email, display name, temporary password) and assigns each Referee **1-to-1** to a pitch.
3. **Team Admins** (or Super Admin) populate the 64 bracket slots and mark any `BYE` slots.
4. **Super Admin** assigns pitches to matches (visible live to all players; automatically locks once a Referee starts the match).
5. **Referees** sign in by `@username`, view **My Matches**, tap **Start Match**, record live scores as ends are played (ties like `6–6` broadcast live immediately), **Pause / Resume** if needed, and tap **End Match & Advance Winner** when finished.

---

## Testing & Verification

| Command | What It Runs |
| --- | --- |
| `npm test` | Vitest unit tests (`tests/unit/`) + Cloudflare Workers runtime integration tests (`tests/integration/` with Miniflare D1, Durable Objects, KV) |
| `npm run test:watch` | Interactive Vitest watch mode |
| `npm run test:e2e` | Playwright end-to-end suite (`tests/e2e/tournament-flow.spec.ts`) against an isolated local Wrangler server (install Chromium once with `npx playwright install chromium`) |
| `npm run build` | Production Vite build (Worker bundle + hashed SPA assets + root `dist/client/sw.js`) |
| `npm run check` | Full verification gate: `tsc --noEmit && npm run test && npm run build && npm run test:e2e` |

---

## Cloudflare Deployment (Free Tier — Manual Release Workflow)

Full machine-readable deployment steps are also documented in [docs/cloudflare-deployment.json](docs/cloudflare-deployment.json).

### 1. Provision Cloudflare Resources (One-Time)

Create a D1 database and KV namespace in your Cloudflare account:

```bash
npx wrangler d1 create holt-village-boules-db
npx wrangler kv namespace create SNAPSHOT_KV
```

Update `d1_databases[0].database_id` and `kv_namespaces[0].id` in [wrangler.jsonc](wrangler.jsonc) with the returned IDs and commit them (these are non-secret resource IDs). Do **not** manually create the Durable Object — `TournamentHub` is provisioned automatically on first deploy.

### 2. Link Repository in Cloudflare Workers Builds (or Deploy via CLI)

Use **Cloudflare Workers Builds** (not legacy Cloudflare Pages, because Durable Objects require Workers):

1. Go to **Compute (Workers) → Workers & Pages → Create → Continue with GitHub** and select `SteveWD/HoltVillageBoules`.
2. Configure:
   - **Project name:** `holt-village-boules` *(must match `name` in `wrangler.jsonc`)*
   - **Production branch:** `main`
   - **Build command:** `npm run build`
   - **Deploy command:** `npm run deploy:production` *(applies remote D1 migrations including `0003` and deploys Worker + Static Assets + Durable Object atomically)*
   - **Preview command:** *(leave blank so non-production branches never migrate production D1)*
3. Prefer **manual deployments** (trigger via the Cloudflare Dashboard or run `npm run build && npm run deploy:production` locally) so pushes before/during tournament day never unexpectedly modify the live site.

### 3. Configure Worker Secrets

Under **Worker → Settings → Variables and Secrets** (or via `npx wrangler secret put`):

| Secret | Required | Purpose |
| --- | :---: | --- |
| `PASSWORD_PEPPER` | **Yes** | High-entropy secret (`openssl rand -base64 32`) mixed into password hashes. Save in a password manager — you need the exact same value when seeding production. |
| `SHEETS_WEBHOOK_URL` | Optional | Google Apps Script Web App URL for instant tournament-day mirror pushes. |
| `SHEETS_SYNC_SECRET` | Optional | Shared secret (`openssl rand -base64 32`) matching `scripts/google-sheets-sync.gs`. |

### 4. Seed Production D1 (One-Time)

```bash
npm run seed:admin -- --execute-remote
```

Enter the Super Admin email, username, display name, password (`>= 10` characters), and the exact `PASSWORD_PEPPER` configured above.

---

## Optional: Google Sheets Live Mirror (Total-Outage Continuity)

If Cloudflare is ever completely unreachable on tournament day, the Google Sheets Mirror keeps an up-to-date copy and lets organisers continue scoring immediately in Sheets:

1. Create a Google Sheet and open **Extensions → Apps Script**.
2. Paste [scripts/google-sheets-sync.gs](scripts/google-sheets-sync.gs) into `Code.gs` and save.
3. Run `setupTabs()` once to create (or auto-upgrade to v2 with the `Pitch` column) `Status`, `Teams`, `Matches`, and `Continue_Offline`.
4. In **Project Settings → Script Properties**, add:
   - `CLOUDFLARE_BASE_URL` (e.g., `https://holt-village-boules.<your-subdomain>.workers.dev`)
   - `SHEETS_SYNC_SECRET` (same value as the Wrangler secret)
5. Deploy via **Deploy → New deployment → Web app** (*Execute as: Me*, *Who has access: Anyone*) and set the resulting URL as `SHEETS_WEBHOOK_URL` in Cloudflare Worker Secrets.
6. On tournament morning, run `installOneMinuteTrigger()` for the 1-minute `If-None-Match` safety-net pull (run `removeTriggers()` after the event ends).
7. **Emergency offline switchover:** Tick cell **`Status!B5` (`TRUE`)** to freeze sync immediately and continue entering scores in the formula-driven `Continue_Offline` tab.

---

## Rollback & Recovery Commands

- **Instant Worker rollback (code + static assets):**
  ```bash
  npx wrangler rollback
  ```
- **D1 point-in-time recovery (7-day retention on Free Tier):**
  ```bash
  npx wrangler d1 time-travel restore holt-village-boules-db --timestamp=<ISO_8601_UTC>
  ```
- **Application-level JSON backup & restore:**
  - Super Admins can export (`GET /api/admin/backup/export`, v2 with pitches & match lifecycle) and atomically restore (`POST /api/admin/backup/restore`, supports both v2 and legacy v1 backups) directly from the **Super Admin** tab in `/admin`.
