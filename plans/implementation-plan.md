# Holt Village Boules Tournament — Website Architecture & Implementation Plan

> **Purpose:** Complete technical design and phased implementation plan for an AI coding agent to build, test, and deploy the **Holt Village Boules Tournament** web application.
>
> **Core Mandate:** Publicly viewable 64-team knockout tournament with role-separated administration (Team Admins, Score Admins, Super Admin), engineered with **always-on availability, strict data integrity, and real-time accuracy** as Priority #1.

---

## 1. Goals & Non-Negotiable Requirements

| Requirement | Specification |
| --- | --- |
| **Tournament Format** | Single-elimination 64-team knockout (6 rounds, 63 matches: Round of 64 → Round of 32 → Round of 16 → Quarter-Finals → Semi-Finals → Final). Supports `< 64` teams cleanly via optional `BYE` slots. |
| **Public Access** | Open to anyone online without login. Mobile-first, fast on weak village-green mobile connections, readable in outdoor daylight. |
| **Role-Based Admin** | Individual email/password accounts managed by a **Super Admin**, strictly separating **Team Admins** (team entry & bracket slot assignment) and **Score Admins** (numeric match score entry, winner advancement, safe correction/undo), with a full **Audit Log**. |
| **Priority #1: Always Up & Correctly Updated** | Zero sleep/cold-start downtime, global edge delivery, resilient read path decoupled from database writes, real-time updates to all viewers without stale/backwards data, optimistic locking to prevent conflicting score overwrites, offline viewer resilience, and point-in-time + JSON snapshot backups. |
| **Stack** | Full-stack TypeScript: **React + Vite** SPA served alongside a **Hono** API on **Cloudflare Workers (with Static Assets)**, **Cloudflare D1** (authoritative SQL), **Cloudflare Durable Objects** (strongly consistent live snapshot + WebSocket fan-out), and **Cloudflare KV** (globally replicated disaster-recovery read fallback). |

---

## 2. Priority #1: High-Availability & Consistency Architecture

### 2.1 Why Tournament Sites Fail (and How This Design Eliminates Each Failure)

| Failure Mode | Mitigation in This Architecture |
| --- | --- |
| **Traffic spike crashes DB** (hundreds of spectators refreshing phones between rounds) | **Read/Write Separation:** Public reads never hit D1 during normal operation. They are served from an in-memory snapshot in a Durable Object (and edge-cached HTTP fallback), keeping D1 load near zero. |
| **Free-tier sleep / project pausing** (annual tournament wakes up to a paused DB) | **Cloudflare Workers + D1 + Durable Objects** never pause or sleep, even if untouched for 364 days a year. Designed explicitly to run **100% on the Cloudflare Free Tier (\$0/year)** with strict quota guardrails (see Section 2.5). |
| **Stale or backwards updates** (eventual consistency shows an older score after a newer one) | **Monotonic Revision Numbers:** Every committed write increments `tournament.revision` atomically in D1. The Durable Object holds the strongly consistent latest snapshot and pushes it over WebSockets in < 200 ms. Clients reject any snapshot with `revision < lastSeenRevision`. |
| **Two Score Admins overwrite each other** | **Optimistic Concurrency Control + Idempotency:** Every match carries an integer `version`. Writes verify `WHERE id = ? AND version = ?` and return `409 Conflict` with the latest match state if changed concurrently. Retryable mobile requests use an `Idempotency-Key`. |
| **Accidental wrong score breaks later rounds** | **Downstream Guard & Audit Log:** Score Admins can fix typos anytime, and can change a winner/undo a match **only if** the next-round match has not been scored yet. If a later round is already scored, the API blocks the overwrite and requires undoing downstream first (or Super Admin confirmed cascade-reset). |
| **Flaky village-green 3G/4G signal** | **Multi-transport + Offline Cache:** Clients auto-fallback from WebSockets to lightweight `ETag`/`If-None-Match` HTTP polling. A Service Worker + `localStorage` caches the last valid bracket so spectators still see the bracket offline with an `"Offline — last updated HH:MM"` indicator. |
| **Database hiccup or bad deploy** | **Multi-layer Read Fallback & Instant Rollback:** Public reads cascade `Durable Object → D1 → KV Backup Snapshot`. Deployments are atomic (frontend + API bundled in one Worker version) with one-command `wrangler rollback`. D1 Time Travel provides 7-day per-minute point-in-time recovery on the Free Tier, plus 1-click JSON export/restore. |

### 2.2 System Architecture Diagram

```mermaid
flowchart LR
    subgraph Clients["Users (Phones & Desktops)"]
        Pub["Public Viewers\n(SPA + Local Cache)"]
        Adm["Admins\n(Team / Score / Super)"]
    end

    subgraph Edge["Cloudflare Global Edge (Single Worker + Static Assets)"]
        Assets["Static SPA Bundle\n(React + Vite, Edge Cached)"]
        API["Hono API Worker\n(Auth, RBAC, Validation)"]
        DO["Durable Object: TournamentHub\n(Strongly Consistent Snapshot\n+ Hibernatable WebSockets)"]
        D1[("Cloudflare D1\n(Authoritative SQLite DB\n+ 7-day Time Travel)")]
        KV[("Cloudflare KV\n(Global Disaster-Recovery\nSnapshot Fallback)")]
    end

    Pub -->|"GET / (CDN)"| Assets
    Pub <-->|"WSS /api/public/live\n(Instant Push)"| DO
    Pub -->|"GET /api/public/tournament\n(Polling / Initial Load)"| API
    Adm -->|"HTTPS Admin API\n(HttpOnly Cookie + Version Check)"| API

    API -->|"1. Atomic SQL Write\n+ Audit Log + Rev++"| D1
    API -->|"2. Sync Push Snapshot\n(Strong Consistency)"| DO
    API -.->|"3. Async Snapshot Backup"| KV
    API -->|"Read Priority:\n1. DO  2. D1  3. KV"| DO
    API -.->|"Fallback 1"| D1
    API -.->|"Fallback 2"| KV
```

### 2.3 Exact Write & Fan-Out Flow

```mermaid
sequenceDiagram
    participant Admin as Score/Team Admin
    participant API as Hono Worker
    participant D1 as Cloudflare D1
    participant DO as TournamentHub DO
    participant KV as Cloudflare KV
    participant Viewers as Connected Viewers

    Admin->>API: PUT /api/scores/matches/:id (expectedVersion, Idempotency-Key)
    API->>API: Verify Session Cookie, Role & Payload
    API->>D1: Atomic DB.batch(): validate version, update match, advance winner, rev++, insert audit_log
    alt Version Conflict (0 rows updated)
        D1-->>API: Conflict
        API-->>Admin: 409 Conflict + latest match state
    else Commit Succeeded
        D1-->>API: Committed (revision = N)
        API->>D1: Query full public snapshot (64 teams + 63 matches, ~20KB)
        API->>DO: POST /internal/publish (revision N, snapshot JSON)
        DO->>DO: Store in DO state (if N > currentRev)
        DO-->>Viewers: Broadcast WSS {"type":"snapshot","revision":N,"data":...}
        API-)KV: waitUntil(KV.put("snapshot:latest", json) — 1 write/mutation, error-safe)
        API-->>Admin: 200 OK (updated match + revision N)
    end
```

### 2.4 Public Read Fallback Chain

When `GET /api/public/tournament` is called:
1. **Primary (Fastest & Strongly Consistent):** Fetch latest serialized JSON from `TournamentHub` Durable Object.
2. **Fallback 1 (if DO errors/times out):** Reconstruct snapshot directly from D1 and return it (with `X-Data-Source: d1-fallback`).
3. **Fallback 2 (if both DO and D1 fail):** Read `snapshot:latest` from Cloudflare KV (with `X-Data-Source: kv-fallback`).
4. **HTTP Conditional Requests:** Compare request `If-None-Match` against `ETag: "rev-<revision>"`; return `304 Not Modified` when unchanged to save mobile bandwidth.
5. **Client Monotonic Guard:** The React client stores `revision` in memory and `localStorage` (`hvb_snapshot_v1`). It ignores any incoming response or WebSocket frame with `revision < currentRevision` (except explicit Super Admin tournament reset which carries a new `tournamentId` or higher `revision`).

### 2.5 Cloudflare Free Tier (\$0/Year) Quota Budget & Guardrails

Every service in this architecture is available on the **Cloudflare Free Tier** (no paid plan or credit card required). Because Free Tier limits reset daily at `00:00 UTC` and enforce hard caps if exceeded, the implementation MUST include the four guardrails below so a full tournament day (64 teams, ~500 spectators, 8–10 hours) uses only a small fraction of each quota:

| Cloudflare Resource | Free Tier Limit (Daily) | Projected Tournament-Day Usage | Margin |
| --- | --- | --- | --- |
| **Static Assets (HTML/JS/CSS)** | Unlimited | ~5,000 loads | Unlimited |
| **Workers Requests** | 100,000 / day | ~4,000–8,000 (initial API loads, WS upgrades, admin writes) | **< 10% used** |
| **Worker CPU Time** | 10 ms / request | ~1–4 ms per request (PBKDF2 capped at 50k iters) | **Safe** |
| **Durable Objects Requests** | 100,000 / day | ~3,000–5,000 (WS connects + ~150 publishes; broadcasts & auto-pongs are free) | **< 5% used** |
| **Durable Objects Duration** | 13,000 GB-s / day | < 50 GB-s (Hibernatable WebSockets sleep when idle) | **< 1% used** |
| **D1 Rows Read / Written** | 5,000,000 read / 100,000 written | ~30,000 read / ~5,000 written (127 total tournament rows) | **< 5% used** |
| **KV Reads / Writes** | 100,000 read / **1,000 write** | ~0 reads (fallback only) / ~150–250 writes (`snapshot:latest` only) | **< 25% used** |
| **D1 Time Travel** | 7-day per-minute recovery | Covers pre-event setup + full tournament day | **Included** |

**Mandatory Free-Tier Guardrails (Must Be Implemented):**
1. **Zero-Cost WebSocket Keepalives:** In `TournamentHub`, configure `this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))` and strictly use the Hibernation API (`this.ctx.acceptWebSocket(server)`) with no active `setInterval` timers, so idle spectators consume **0 requests and 0 GB-s**.
2. **Thrifty Polling Fallback & Visibility Pause:** HTTP polling only runs when WebSocket is disconnected, uses a **30-second** interval, and **pauses whenever `document.hidden === true`** (phone screen off / tab backgrounded). Also cache `GET /api/public/tournament` via `caches.default` (5 s TTL) to absorb bursts.
3. **Strict 1-Write-Per-Mutation KV Discipline:** Only write the single `snapshot:latest` key to KV (no multi-key ring buffer in KV, and never use KV for rate limiting). Wrap `KV.put` in `try/catch` inside `ctx.waitUntil()` so KV's 1-write/sec per-key limit or quota cap can never break an admin save.
4. **Stay Safely Under the 10 ms Worker CPU Limit:** Use `50,000` PBKDF2-SHA256 iterations with a secret server-side HMAC pepper (see Section 6.2) so admin logins complete in ~2–4 ms CPU and never trigger Free Tier Error `1102`.

### 2.6 Total-Outage Continuity — Live Google Sheets Mirror (Free Tier)

To guarantee the tournament can continue seamlessly even if **all of Cloudflare goes offline**, the system supports a live **Google Sheets Mirror** running 100% free on a standard `@gmail.com` account:

- **Why Instant Webhook Push + 1-Minute Pull (Instead of 30-Second Sleep Polling):**
  - *Cloudflare side:* Polling every 30 s is only ~1,200 requests over a 10-hour tournament day (~1.2% of Cloudflare's 100,000/day Free Tier limit — completely fine).
  - *Google Apps Script side (free `@gmail.com` limit):* Google caps time-driven triggers at **90 minutes of total runtime per day** and has a minimum trigger interval of **1 minute**. Sleeping 30 s inside a 1-minute trigger (`Utilities.sleep(30000)`) burns ~31 minutes/hour and would exhaust Google's daily quota in under 3 hours.
  - *Solution (Faster than 30 s & Quota-Safe):* Combine two lightweight mechanisms:
    1. **Instant Webhook Push (~1–2 s latency):** On every committed team or score write, the Worker fires an optional, error-safe `POST` inside `ctx.waitUntil()` to a free Google Apps Script Web App (`SHEETS_WEBHOOK_URL` + shared `SHEETS_SYNC_SECRET` Wrangler secrets). Over ~200 tournament mutations, this takes only ~5 minutes total Google runtime and 0 extra Cloudflare inbound requests.
    2. **1-Minute Safety-Net Pull Trigger (~10 min/day Google runtime):** A 1-minute Google Apps Script trigger fetches `GET /api/public/tournament` (or `/api/public/export/matches.csv`) with `If-None-Match: "rev-<lastRev>"`. Unchanged minutes return `304 Not Modified` in ~0.4 s (~600 requests/day = 0.6% of Cloudflare's limit, ~8–15 min/day of Google's 90-minute runtime limit, and 3% of Google's 20,000/day `UrlFetchApp` limit).
- **Failure-Safe Retention & Switchover Rules (in `scripts/google-sheets-sync.gs`):**
  - Uses `LockService.getScriptLock()` and stores `lastRevision` in `PropertiesService` — rejects any payload where `revision <= lastRevision` so push and pull never race or regress.
  - **Never clears data on error:** If Cloudflare is unreachable, times out, or returns non-200, the script leaves all synced rows untouched and updates a visible banner cell (`Status!B2`) to `"OFFLINE — Last synced HH:MM (Rev N)"`.
  - **Sheet Layout for Instant Continuation:**
    - `Status` tab: Sync state (`LIVE` / `OFFLINE`), `lastRevision`, `lastSyncedAt`, and a manual `"Pause Sync (Take Over Locally)"` toggle cell (`Status!B5 = TRUE`) so organisers can freeze sync in 1 click without touching triggers.
    - `Teams` tab: All 64 Round 1 slots (`Slot`, `Team Name`, `Players`, `BYE`).
    - `Matches` tab: All 63 matches (`Match #`, `Round`, `Match ID`, `Team A`, `Score A`, `Score B`, `Team B`, `Winner`, `Status`, `Feeds Into`, `Updated At`).
    - `Continue_Offline` tab: Formula-driven copy referencing `Matches` (or editable directly once `Status!B5 = TRUE`) with standard winner-advancement formulas (`=IF(ISBLANK(E2),"",IF(E2>F2,D2,G2))`) so organisers can keep typing scores in Google Sheets (or downloaded to Excel/LibreOffice Calc) if Cloudflare stays down.

---

## 3. Tech Stack & Repository Structure

### 3.1 Selected Technologies

- **Runtime & Hosting:** Cloudflare Workers (with Static Assets via `wrangler.jsonc` and `@cloudflare/vite-plugin`), deployed as a single atomic unit.
- **Backend Framework:** `hono` (TypeScript, zero-bloat routing, middleware, Zod validation via `@hono/zod-validator`).
- **Validation:** `zod` (shared schemas between frontend and backend in `src/shared/`).
- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS + `lucide-react` (minimal icon set).
- **State / Live Data:** Lightweight custom React hook (`useTournamentLive`) managing WebSocket + `ETag` polling fallback + `localStorage` offline cache (no heavy client state library needed).
- **Testing:**
  - Unit & Worker Integration: `vitest` + `@cloudflare/vitest-pool-workers` (runs directly against local Miniflare D1, Durable Objects, and KV).
  - End-to-End: `playwright` (tests public bracket, role enforcement, concurrent score entry, and live updates across two browser tabs).

### 3.2 Recommended Repository Layout

```text
HoltVillageBoules/
├── plans/
│   └── implementation-plan.md          # This document
├── migrations/
│   └── 0001_initial_schema.sql         # D1 SQL schema & indexes
├── scripts/
│   ├── seed-admin.ts                   # CLI helper to generate/seed initial Super Admin SQL
│   └── google-sheets-sync.gs           # Ready-to-paste Google Apps Script (instant webhook + 1-min pull mirror)
├── src/
│   ├── shared/                         # Shared pure TypeScript (zero Cloudflare/DOM deps)
│   │   ├── types.ts                    # Domain & API response types
│   │   ├── schemas.ts                  # Zod request/response schemas
│   │   ├── bracket.ts                  # Pure 64-team bracket topology & state transitions
│   │   └── permissions.ts              # Role capability matrix
│   ├── worker/                         # Cloudflare Worker backend
│   │   ├── index.ts                    # Hono app entry + DO export + scheduled backup hook
│   │   ├── env.ts                      # Typed Cloudflare Env bindings
│   │   ├── durable-objects/
│   │   │   └── tournament-hub.ts       # Hibernatable WebSocket broadcaster + snapshot cache
│   │   ├── db/
│   │   │   ├── tournament.ts           # D1 queries & atomic batch transactions
│   │   │   ├── users.ts                # User & session queries
│   │   │   └── audit.ts                # Audit log helpers
│   │   ├── auth/
│   │   │   ├── crypto.ts               # Web Crypto PBKDF2-SHA256 & token hashing
│   │   │   └── middleware.ts           # Session cookie auth, RBAC guards, CSRF origin check, rate limit
│   │   └── routes/
│   │       ├── public.ts               # Public snapshot, live WS upgrade, health check
│   │       ├── auth.ts                 # Login, logout, /me, change password
│   │       ├── teams.ts                # Team Admin endpoints
│   │       ├── scores.ts               # Score Admin endpoints
│   │       └── admin.ts                # Super Admin user management, audit log, backups, reset
│   └── client/                         # React + Vite SPA
│       ├── main.tsx
│       ├── App.tsx
│       ├── styles/index.css            # Tailwind + outdoor high-contrast tokens
│       ├── hooks/
│       │   ├── useTournamentLive.ts    # WS + polling fallback + offline cache + monotonic rev guard
│       │   └── useAuth.ts              # Current admin session state
│       ├── lib/
│       │   └── api.ts                  # Typed fetch wrapper with Idempotency-Key & 409 handling
│       ├── components/
│       │   ├── Header.tsx              # Title, Live/Offline status pill, View toggle, Admin link
│       │   ├── PublicRoundView.tsx     # Mobile-first round tabs + team search + match cards
│       │   ├── PublicBracketView.tsx   # Full 64-team interactive knockout tree + team path highlight
│       │   ├── TeamAdminPanel.tsx      # 64-slot board, add/edit/swap/remove teams, BYE toggles
│       │   ├── ScoreAdminPanel.tsx     # Filterable match list, score modal, undo, conflict resolver
│       │   ├── SuperAdminPanel.tsx     # User CRUD, Audit Log table, JSON Export/Restore, Reset
│       │   └── LoginModal.tsx          # Email/password login form
│       └── sw.ts                       # Minimal Service Worker for app-shell offline resilience
├── tests/
│   ├── unit/
│   │   ├── bracket.test.ts             # Pure 64-team math, advancement, undo, BYE rules
│   │   └── crypto.test.ts              # Password hashing & verification
│   ├── integration/
│   │   ├── rbac.test.ts                # Role isolation across every endpoint
│   │   ├── scoring-concurrency.test.ts # Optimistic locking 409, idempotency, downstream blocks
│   │   └── resilience.test.ts          # DO→D1→KV fallback chain & monotonic revision checks
│   └── e2e/
│       └── tournament-flow.spec.ts     # Playwright multi-tab live update & full role walkthrough
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── vitest.config.ts
└── wrangler.jsonc
```

### 3.3 Cloudflare Bindings (`wrangler.jsonc`)

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "holt-village-boules",
  "main": "src/worker/index.ts",
  "compatibility_date": "2026-01-01",
  "assets": {
    "directory": "./dist/client",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"]
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "holt-village-boules-db",
      "database_id": "<PROVISIONED_D1_ID>",
      "migrations_dir": "migrations"
    }
  ],
  "kv_namespaces": [
    {
      "binding": "SNAPSHOT_KV",
      "id": "<PROVISIONED_KV_ID>"
    }
  ],
  "durable_objects": {
    "bindings": [
      {
        "name": "TOURNAMENT_HUB",
        "class_name": "TournamentHub"
      }
    ]
  },
  "migrations": [
    {
      "tag": "v1",
      "new_sqlite_classes": ["TournamentHub"]
    }
  ]
}
```

> **Implementation Note:** Setting `"run_worker_first": ["/api/*"]` ensures static assets are served directly at Cloudflare's edge (zero Worker invocations for HTML/JS/CSS) while `/api/*` routes execute in the Worker.

### 3.4 Deployment via Cloudflare Workers Builds (Manual Releases Preferred)

This repository deploys via **Cloudflare Workers Builds** (Cloudflare's native GitHub integration for Workers — **not** legacy Cloudflare Pages, since Durable Objects require Workers) using **manual deployments** so pushes to GitHub never unexpectedly alter the live tournament site. See `docs/cloudflare-deployment.json` for the complete account-migration runbook.

- **Required `package.json` scripts:**
  ```json
  {
    "scripts": {
      "dev": "vite",
      "build": "vite build",
      "deploy:production": "npx wrangler d1 migrations apply holt-village-boules-db --remote && npx wrangler deploy",
      "check": "tsc --noEmit && npm run test && npm run build"
    }
  }
  ```
- **One-Time Cloudflare Dashboard Setup:**
  1. Provision D1 database `holt-village-boules-db` and KV namespace `SNAPSHOT_KV` in Cloudflare, and commit their IDs into `wrangler.jsonc`. *(Do not manually create the Durable Object — `wrangler deploy` creates `TournamentHub` automatically from `wrangler.jsonc`.)*
  2. In Cloudflare Dashboard go to **Workers & Pages → Create → Continue with GitHub** and link `SteveWD/HoltVillageBoules`:
     - **Project name:** `holt-village-boules` *(must match `"name"` in `wrangler.jsonc`)*
     - **Build command:** `npm run build`
     - **Deploy command:** `npm run deploy:production` *(runs D1 remote migrations automatically before deploying the Worker + Static Assets + Durable Object atomically)*
     - **Preview command:** *(leave blank — never run `deploy:production` on non-production branches)*
  3. Under the Worker's **Settings → Variables and Secrets**, add:
     - `PASSWORD_PEPPER` *(required — random 32+ char secret)*
     - `SHEETS_WEBHOOK_URL` *(optional — Google Apps Script Web App URL)*
     - `SHEETS_SYNC_SECRET` *(optional — shared secret matching `scripts/google-sheets-sync.gs`)*
  4. Run the one-time initial seed (`npm run seed:admin -- --execute-remote`) to create the 63-match skeleton and first `super_admin` user.
- **Ongoing Deploys (Manual):** Trigger deployments manually in the Cloudflare Dashboard (under **Builds / Deployments**) or run `npm run build && npm run deploy:production` locally, with 1-click rollback in the Cloudflare Dashboard (or `npx wrangler rollback`).

---

## 4. Data Model & D1 SQLite Schema

File: `migrations/0001_initial_schema.sql`

```sql
PRAGMA foreign_keys = ON;

-- 1. Singleton active tournament metadata & monotonic revision counter
CREATE TABLE tournaments (
  id TEXT PRIMARY KEY,                      -- e.g., 'holt-2026'
  name TEXT NOT NULL,                       -- e.g., 'Holt Village Boules Tournament 2026'
  status TEXT NOT NULL DEFAULT 'registration'
    CHECK (status IN ('registration', 'in_progress', 'completed')),
  revision INTEGER NOT NULL DEFAULT 1,      -- Monotonic counter incremented on EVERY public state change
  registration_locked INTEGER NOT NULL DEFAULT 0 CHECK (registration_locked IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Teams (up to 64 teams mapped to Round 1 bracket slots 1..64)
CREATE TABLE teams (
  id TEXT PRIMARY KEY,                      -- UUID v4
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                       -- Public team display name (2..60 chars)
  players TEXT,                             -- Optional public player names (e.g., "Alice & Bob")
  contact_note TEXT,                        -- Admin-only note (NEVER included in public snapshot)
  slot_number INTEGER NOT NULL CHECK (slot_number BETWEEN 1 AND 64),
  is_bye INTEGER NOT NULL DEFAULT 0 CHECK (is_bye IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tournament_id, slot_number),
  UNIQUE (tournament_id, name COLLATE NOCASE)
);

-- 3. Deterministic 63-match knockout tree (pre-seeded for rounds 1..6)
CREATE TABLE matches (
  id TEXT PRIMARY KEY,                      -- e.g., 'R1-M01' .. 'R6-M01'
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 6),
  position INTEGER NOT NULL,                -- 1..32 (R1), 1..16 (R2), ..., 1 (R6)
  match_number INTEGER NOT NULL CHECK (match_number BETWEEN 1 AND 63),
  next_match_id TEXT REFERENCES matches(id),
  next_match_slot TEXT CHECK (next_match_slot IN ('A', 'B') OR next_match_slot IS NULL),

  team_a_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  team_b_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  score_a INTEGER CHECK (score_a IS NULL OR (score_a >= 0 AND score_a <= 99)),
  score_b INTEGER CHECK (score_b IS NULL OR (score_b >= 0 AND score_b <= 99)),
  winner_team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,

  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'ready', 'completed', 'bye')),
  version INTEGER NOT NULL DEFAULT 1,       -- Optimistic lock for concurrent score updates
  scored_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  scored_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),

  UNIQUE (tournament_id, match_number),
  UNIQUE (tournament_id, round, position)
);

-- 4. Admin users (strict role separation)
CREATE TABLE users (
  id TEXT PRIMARY KEY,                      -- UUID v4
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'team_admin', 'score_admin')),
  password_hash TEXT NOT NULL,              -- Format: pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 5. Server-side revocable sessions (token stored as SHA-256 hash)
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                      -- UUID v4
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,          -- SHA-256 hex of raw cookie token
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 6. Immutable Audit Log for every admin mutation
CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  user_email TEXT NOT NULL,
  user_role TEXT NOT NULL,
  action TEXT NOT NULL,                     -- e.g., 'TEAM_CREATE', 'SCORE_SET', 'SCORE_UNDO', 'USER_DISABLE'
  entity_type TEXT NOT NULL,                -- 'team' | 'match' | 'user' | 'tournament'
  entity_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  tournament_revision INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7. Short-lived Idempotency Keys (prevents duplicate writes on flaky mobile retries)
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_teams_tournament ON teams(tournament_id, slot_number);
CREATE INDEX idx_matches_tournament_round ON matches(tournament_id, round, position);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
CREATE INDEX idx_audit_created ON audit_logs(created_at DESC);
```

### 4.1 Critical Privacy Invariant
`contact_note` on `teams` and all `users` / `sessions` / `audit_logs` tables are **strictly excluded** from the public snapshot query. Only `id`, `name`, `players`, `slot_number`, and `is_bye` are ever serialized into the public payload.

---

## 5. Domain Rules & 64-Team Knockout State Machine

All core bracket rules MUST live in `src/shared/bracket.ts` as pure, side-effect-free TypeScript functions tested thoroughly by unit tests.

### 5.1 Deterministic Bracket Topology

When a tournament is initialized, all 63 matches are pre-created:
- **Round 1 (`round = 1`)**: 32 matches (`position = 1..32`, `match_number = 1..32`, IDs `R1-M01`..`R1-M32`).
  - Slot mapping: Slot `s` (`1..64`) maps to `position = Math.ceil(s / 2)`, side `s % 2 === 1 ? 'A' : 'B'`.
- **Round 2 (`round = 2`)**: 16 matches (`position = 1..16`, `match_number = 33..48`, IDs `R2-M01`..`R2-M16`).
- **Round 3 (`round = 3`)**: 8 matches (`position = 1..8`, `match_number = 49..56`, IDs `R3-M01`..`R3-M08`).
- **Round 4 (`round = 4`, Quarter-Finals)**: 4 matches (`position = 1..4`, `match_number = 57..60`, IDs `R4-M01`..`R4-M04`).
- **Round 5 (`round = 5`, Semi-Finals)**: 2 matches (`position = 1..2`, `match_number = 61..62`, IDs `R5-M01`..`R5-M02`).
- **Round 6 (`round = 6`, Final)**: 1 match (`position = 1`, `match_number = 63`, ID `R6-M01`, `next_match_id = NULL`).
- **Parent Link Formula**: For any match `(round r < 6, position p)`:
  - `next_match_id` = match at `(round = r + 1, position = Math.ceil(p / 2))`
  - `next_match_slot` = `p % 2 === 1 ? 'A' : 'B'`

### 5.2 Team Admin Rules

1. **Adding a Team:**
   - Assigns to an explicit unoccupied `slot_number` (`1..64`), or automatically picks the lowest available slot if omitted.
   - Updates the corresponding Round 1 match's `team_a_id` or `team_b_id`, and recomputes that match's `status` (`pending` → `ready` if both sides are real teams; or `bye` if the opposing side is a `BYE`, auto-advancing the real team to Round 2).
2. **Editing a Team:**
   - Updating `name`, `players`, or `contact_note` is allowed anytime (even mid-tournament to fix a typo in a team's name) without disturbing scores.
3. **Moving / Swapping Slots or Removing a Team:**
   - **Allowed** only if the team's Round 1 match has NOT been scored (`status !== 'completed'`) AND (if the slot triggered a `BYE` auto-advance) the resulting Round 2 match has NOT been scored.
   - **Blocked (`409 Conflict`)** once a match involving that team has been scored, preventing bracket corruption.
4. **Marking a Slot as `BYE` (for `< 64` teams):**
   - Team Admin can mark any empty Round 1 slot as `BYE` (stored as a team row with `is_bye = 1`, `name = 'BYE #<slot>'`).
   - If the paired slot holds a real team, the Round 1 match automatically gets `status = 'bye'`, `winner_team_id = <real_team_id>`, and places `<real_team_id>` into the Round 2 parent slot.
   - Two `BYE`s cannot be placed in the same Round 1 match (rejected with `400 Bad Request`).
5. **Registration Lock:**
   - Super Admin can toggle `registration_locked = 1` once the tournament begins to prevent accidental slot changes (while still allowing typo fixes to team names if desired, or fully freezing team edits).

### 5.3 Score Admin Rules (Scoring, Advancement & Safe Correction/Undo)

1. **Recording a Score (`PUT /api/scores/matches/:id`):**
   - Payload: `{ scoreA: number, scoreB: number, expectedVersion: number }`.
   - Validation:
     - `scoreA` and `scoreB` must be integers `0..99`.
     - `scoreA !== scoreB` (knockout matches must produce a winner).
     - Match must have both `team_a_id` and `team_b_id` present and neither can be a `BYE`.
     - `match.version === expectedVersion` (else `409 Conflict` returning the latest match object).
   - Winner determination: `winnerId = scoreA > scoreB ? team_a_id : team_b_id`.
   - Atomic state update (single D1 batch transaction):
     - Set `score_a`, `score_b`, `winner_team_id`, `status = 'completed'`, `version = version + 1`, `scored_by_user_id`, `scored_at`.
     - If `next_match_id` is not null: place `winnerId` into `next_match`'s `team_a_id` or `team_b_id` (per `next_match_slot`), increment `next_match.version`, and set `next_match.status = 'ready'` if both slots are now filled (else `'pending'`).
     - If `round === 6` (Final): set `tournaments.status = 'completed'`; otherwise if `tournaments.status === 'registration'`, set `'in_progress'`.
     - Increment `tournaments.revision`.
     - Insert `audit_logs` record with `before_json` and `after_json`.

2. **Correcting an Existing Score (Safe Edit):**
   - **Same winner** (e.g., changing `13–7` to `13–8`): Always allowed (with `expectedVersion` check). Downstream bracket is untouched.
   - **Different winner** (e.g., changing `13–7` to `7–13`):
     - Check immediate parent match (`next_match_id`):
       - If parent match `status !== 'completed'`: **Allowed!** Atomically replaces the parent match's `team_a_id`/`team_b_id` with the new winner.
       - If parent match `status === 'completed'`: **Blocked (`409 Conflict`)** with error code `DOWNSTREAM_MATCH_SCORED` and details of the blocking match (e.g. `"Match R2-M06 has already been scored. Undo R2-M06 first or contact a Super Admin."`).

3. **Undoing / Clearing a Score (`DELETE /api/scores/matches/:id/score`):**
   - Requires `expectedVersion`.
   - Blocked (`409 Conflict`, `DOWNSTREAM_MATCH_SCORED`) if `next_match_id` has `status === 'completed'`.
   - Otherwise atomically clears `score_a`, `score_b`, `winner_team_id`, resets match `status = 'ready'`, clears the corresponding slot on `next_match_id` (setting `next_match.status = 'pending'`), increments `tournaments.revision`, and logs `SCORE_UNDO`.

4. **Super Admin Emergency Cascade Reset (`POST /api/admin/matches/:id/cascade-reset`):**
   - Requires `super_admin` role + explicit `confirmPhrase: "RESET <match_id>"`.
   - Traverses ancestors from `match_id` up to `R6-M01`, clears scores on the target match and all affected downstream matches, resets downstream team slots cleanly, increments `revision`, and writes a detailed `CASCADE_RESET` audit entry.

---

## 6. Authentication, RBAC & Security

### 6.1 Role Permissions Matrix

| Capability | Public | `team_admin` | `score_admin` | `super_admin` |
| --- | :---: | :---: | :---: | :---: |
| View live bracket, matches, scores, search teams | Yes | Yes | Yes | Yes |
| Add / edit / swap / remove teams & BYE slots | No | **Yes** | No | **Yes** (override) |
| Enter / edit / safely undo match scores | No | No | **Yes** | **Yes** (override) |
| Emergency downstream cascade reset | No | No | No | **Yes** |
| Create / disable / reset admin user accounts | No | No | No | **Yes** |
| View Audit Log | No | No | No | **Yes** |
| Lock registration / Export & Restore JSON backup | No | No | No | **Yes** |

> **Strict Separation Rule:** Every mutating API route explicitly checks `user.role` in server-side middleware. A `team_admin` calling `/api/scores/*` receives `403 Forbidden`; a `score_admin` calling `/api/teams/*` receives `403 Forbidden`.

### 6.2 Password Hashing & Session Security (Cloudflare Workers Free-Tier Compatible)

- **Password Hashing:** Use standard Web Crypto (`crypto.subtle`) **HMAC-SHA256 pepper + PBKDF2-SHA256** with **50,000 iterations** and a 16-byte random salt (`crypto.getRandomValues`), constant-time comparison on verify.
  - *Why 50,000 iterations + secret pepper:* Cloudflare Workers enforces a hard 100,000-iteration PBKDF2 cap AND the **Free Tier enforces a 10 ms CPU limit per request**. Running 100,000 iterations can occasionally cross 10 ms on Free Tier edge nodes (Error `1102`). Using `50,000` native Web Crypto iterations keeps login CPU time safely at ~2–4 ms, while pre-mixing a high-entropy Wrangler secret (`PASSWORD_PEPPER`) via HMAC-SHA256 plus strict login rate limiting provides strong defense-in-depth for admin accounts. Store the iteration count inside `password_hash` (`pbkdf2_sha256$50000$<salt_b64>$<hash_b64>`) so it can be tuned without breaking existing hashes.
- **Sessions:**
  - Generate 32 random bytes (base64url) for the raw session token.
  - Store only `SHA-256(token)` in D1 `sessions.token_hash`.
  - Set cookie: `hvb_session=<token>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400` (24-hour sliding window; omit `Secure` only when `request.url` is `http://localhost` during local dev).
  - Disabling a user immediately deletes all rows in `sessions` for that `user_id`.
- **CSRF & Origin Protection:**
  - All state-changing endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) verify the `Origin` header matches the Worker's host (and require `Content-Type: application/json` or custom header `X-Requested-With: fetch`).
- **Login Rate Limiting (Free-Tier KV-Safe):**
  - Track failed login attempts per IP + email in **D1** (or inside `TournamentHub` Durable Object memory/SQLite) — **never in KV**, preserving KV's 1,000 writes/day Free Tier quota. Block after 10 failed attempts per 15 minutes (`429 Too Many Requests`).
- **Secure Initial Super Admin Bootstrap:**
  - Never commit default passwords into the repository.
  - Provide `scripts/seed-admin.ts` which prompts for (or reads from env) email + password, computes the PBKDF2 hash locally, and outputs a parameterized SQL file (or executes `wrangler d1 execute --remote` / `--local`) to seed the initial `super_admin` and the 63-match tournament skeleton.

---

## 7. API Contract

### 7.1 Public Endpoints (No Auth Required)

| Method & Path | Purpose | Notes |
| --- | --- | --- |
| `GET /api/public/tournament` | Full public snapshot (`tournament`, `teams`, `matches`, `revision`, `updatedAt`) | Supports `If-None-Match` (`304 Not Modified`). Read chain: `DO → D1 → KV`. Sets `Cache-Control: public, max-age=2, stale-while-revalidate=30, stale-if-error=86400`. |
| `GET /api/public/live` | WebSocket upgrade (`Upgrade: websocket`) | Handled by `TournamentHub` Durable Object using Hibernatable WebSockets. Immediately sends current snapshot on connect; pushes updates on every commit; auto-responds to plain text `"ping"` with `"pong"` without waking the DO. |
| `GET /api/public/export/matches.csv` | Spreadsheet-ready CSV of all 63 matches | Served from the same `DO → D1 → KV` cached snapshot with `ETag: "rev-<N>"` (`304 Not Modified`) and CSV-injection sanitization (prefixing leading `=`, `+`, `-`, `@` in team names). |
| `GET /api/public/export/teams.csv` | Spreadsheet-ready CSV of all 64 Round 1 slots | Public fields only (`slot`, `name`, `players`, `is_bye`; excludes `contact_note`), `ETag`/`304` supported, CSV-injection sanitized. |
| `GET /api/health` | Deep health check | Verifies Worker, D1 query (`SELECT revision FROM tournaments`), DO reachability, and KV read. Returns `200` (healthy) or `503` (degraded with per-component status) for external uptime monitors. |

### 7.2 Auth Endpoints

| Method & Path | Role | Purpose |
| --- | --- | --- |
| `POST /api/auth/login` | Public | Verify email/password, create session, set `HttpOnly` cookie, return user profile. |
| `POST /api/auth/logout` | Any Auth | Delete current session from D1, clear cookie. |
| `GET /api/auth/me` | Any Auth | Return `{ id, email, displayName, role, mustChangePassword }` or `401`. |
| `POST /api/auth/change-password` | Any Auth | Verify current password, update hash, invalidate other sessions. |

### 7.3 Team Admin Endpoints (`team_admin` or `super_admin`)

| Method & Path | Purpose |
| --- | --- |
| `GET /api/teams` | List all 64 slots + teams (including admin-only `contactNote`). |
| `POST /api/teams` | Create team (`name`, `players?`, `contactNote?`, `slotNumber?`). |
| `PATCH /api/teams/:id` | Edit team details (`name`, `players`, `contactNote`, `expectedVersion`). |
| `POST /api/teams/swap` | Swap two Round 1 slots (`slotA`, `slotB`) if neither match has been scored. |
| `POST /api/teams/bye` | Toggle a Round 1 slot as `BYE` (`slotNumber`, `isBye: boolean`). |
| `DELETE /api/teams/:id` | Remove team from its slot (blocked if match already scored). |

### 7.4 Score Admin Endpoints (`score_admin` or `super_admin`)

| Method & Path | Purpose |
| --- | --- |
| `PUT /api/scores/matches/:id` | Set or update score (`scoreA`, `scoreB`, `expectedVersion`). Supports `Idempotency-Key` header. Returns `409` on version conflict or `DOWNSTREAM_MATCH_SCORED`. |
| `DELETE /api/scores/matches/:id/score` | Undo/clear score (`expectedVersion`). Blocked with `409` if downstream match is scored. |

### 7.5 Super Admin Endpoints (`super_admin` only)

| Method & Path | Purpose |
| --- | --- |
| `GET /api/admin/users` | List all admin accounts. |
| `POST /api/admin/users` | Create `team_admin`, `score_admin`, or `super_admin` account with temporary password. |
| `PATCH /api/admin/users/:id` | Change role, toggle `isActive` (revokes sessions immediately on disable), or reset password. |
| `GET /api/admin/audit-logs` | Paginated audit log (`?limit=50&beforeId=...&action=...`). |
| `PATCH /api/admin/tournament` | Update tournament name or toggle `registrationLocked`. |
| `POST /api/admin/matches/:id/cascade-reset` | Emergency cascade-reset of a match and its downstream ancestors. |
| `GET /api/admin/backup/export` | Download complete canonical JSON backup (`tournament`, `teams`, `matches`, `revision`, `exportedAt`). |
| `POST /api/admin/backup/restore` | Restore tournament state from an exported JSON backup (atomic D1 replace + DO/KV republish). |

---

## 8. Frontend & UX Design

### 8.1 Visual & Usability Principles (Village Green Context)

- **Outdoor-Sunlight Readability:** Crisp high-contrast light palette (warm stone/cream background, deep slate text, forest green accent evoking a village green / boules terrain, subtle amber/emerald status indicators). Avoid low-contrast pastel text.
- **Zero-Friction Public Experience:**
  - **Mobile Default — Round-by-Round View:**
    - Sticky top bar: Tournament title, live status badge (`● Live`, `Reconnecting…`, `Offline — HH:MM`), manual refresh button.
    - Prominent **"Find a Team"** search input: typing a team name instantly filters to all matches (past & upcoming) for that team and highlights their current round/status.
    - Horizontal pill tabs: `R64 (32)` · `R32 (16)` · `R16 (8)` · `QF (4)` · `SF (2)` · `Final` — auto-defaults to the **currently active round** (lowest round with unscored `ready` matches, or `Final` when completed).
    - Compact Match Cards showing Match #, Team A + Score, Team B + Score, bolded winner row, and subtle `"Updated"` flash animation when a live score arrives.
  - **Desktop Default (and Mobile Toggle) — Full 64-Team Bracket Tree:**
    - Classic symmetrical or left-to-right 6-column knockout tree with smooth SVG/CSS connector lines.
    - Clicking any team highlights their entire path through the bracket.
    - Zoom/pan controls and round jump buttons for smaller screens.
- **Role-Scoped Admin Experience (`/admin`):**
  - Clean login screen; once logged in, navigation shows **only** tabs permitted for the user's role.
  - **Team Admin Tab:**
    - Progress counter (`48 / 64 teams entered`).
    - Quick-add bar (adds to next open slot) + 32-pair Round 1 Matchup grid so admins immediately see who plays whom, with 1-click Edit, Swap Slot, Remove, or Mark `BYE`.
    - Locked slots (already scored) show a lock badge explaining why they cannot be moved.
  - **Score Admin Tab:**
    - Filter pills: `Ready to Score` (default), `Completed`, `All`, plus Round filter and Team search.
    - Tapping a match opens a large touch-friendly **Score Entry Modal** with numeric keypad inputs (`inputMode="numeric"`), live winner preview (`"Winner: Holt Flyers → advances to R2-M04"`), explicit **"Confirm & Save Score"** button, and clear Undo Score button with confirmation.
    - **Conflict Resolution Dialog (`409`):** If another Score Admin saved a score simultaneously, displays side-by-side `"Your entry"` vs `"Current saved score (by <Admin>)"` with options to discard or reload & update.
    - Preserves form inputs locally if a submit fails due to dropped mobile signal, with a clear `"Retry Save"` button (reusing the same `Idempotency-Key`).
  - **Super Admin Tab:**
    - User management table (Add Admin, Disable, Reset Password).
    - Filterable Audit Log viewer.
    - Registration Lock toggle, Download JSON Backup, Restore from Backup (with double confirmation), and Emergency Match Cascade Reset.
- **Offline App-Shell Resilience (PWA):**
  - Minimal Service Worker caches the static Vite build assets (stale-while-revalidate for HTML, cache-first for hashed JS/CSS) so reloading the page during a temporary signal drop still opens the app and shows the cached bracket from `localStorage`.

---

## 9. Testing, Verification & Load-Testing Strategy

The implementing agent MUST verify every layer before marking the work complete:

1. **Unit Tests (`tests/unit/`):**
   - 64-team bracket generator produces exact 63 matches with valid parent links (`R1-M01..R6-M01`).
   - Slot-to-match mapping for all 64 slots.
   - Score validation (rejects negatives, ties, non-integers, unscored/missing opponents).
   - Winner advancement, safe same-winner edit, winner-change edit when downstream unscored, blocked winner-change/undo when downstream scored, `BYE` auto-advance and revert, cascade-reset.
   - PBKDF2 hash/verify correctness and timing-safe checks.
2. **Worker Integration Tests (`tests/integration/` with `@cloudflare/vitest-pool-workers`):**
   - **RBAC Matrix Test:** Exhaustively tests every endpoint with `unauthenticated`, `team_admin`, `score_admin`, and `super_admin` — confirming strict `401`/`403` enforcement.
   - **Concurrency & Idempotency Test:** Fires two simultaneous score submissions with the same `expectedVersion` — verifies exactly one succeeds (`200`) and one fails (`409`); verifies duplicate submission with the same `Idempotency-Key` returns the cached result without double-mutation.
   - **Resilience & Fallback Test:** Simulates DO failure → verifies `/api/public/tournament` falls back to D1; simulates DO + D1 failure → verifies fallback to KV snapshot; verifies `ETag`/`304` and monotonic revision increments.
   - **Privacy Test:** Confirms `contact_note`, user emails, and password hashes never appear in `/api/public/tournament`.
3. **End-to-End Tests (`tests/e2e/` with Playwright):**
   - Full tournament walkthrough: Super Admin creates a Team Admin and Score Admin → Team Admin enters teams (and a `BYE`) → Public Viewer tab #1 sees updates live via WebSocket without refreshing → Score Admin enters scores across rounds through to the Final → Score Admin attempts invalid downstream edit (blocked cleanly) → Undo works when downstream unscored → Super Admin verifies Audit Log and JSON backup export/restore.
   - Mobile viewport (`375×812`) verification confirming no horizontal overflow in Round View and touch-friendly score entry.
4. **Load & Stability Verification (Pre-Tournament Rehearsal):**
   - Run a synthetic load script (e.g., `k6` or `autocannon`) against staging simulating 500 concurrent public viewers + WebSocket connections while Score Admins submit scores rapidly — confirm 0% error rate, p99 latency < 200 ms, and consistent final `revision` across all viewers.

---

## 10. Phased Implementation Plan (For the Coding Agent)

Execute these phases in order. Do not advance to the next phase until all acceptance criteria for the current phase pass.

### Phase 1 — Project Scaffolding & Cloudflare Configuration
- [x] Initialize TypeScript project (`package.json` including `dev`, `build`, `deploy:production`, and `check` scripts, `tsconfig.json`, Vite + React + Tailwind CSS, Hono, Zod, Wrangler, Vitest + `@cloudflare/vitest-plugin`, Playwright).
- [x] Create `wrangler.jsonc` with Static Assets (`run_worker_first: ["/api/*"]`), D1 (`DB`), KV (`SNAPSHOT_KV`), and SQLite Durable Object (`TOURNAMENT_HUB`).
- [x] Create `migrations/0001_initial_schema.sql` and verify `wrangler d1 migrations apply --local` succeeds cleanly.
- [x] **Done when:** `npm run dev` serves the placeholder React page and `GET /api/health` returns `200 OK` locally.

### Phase 2 — Shared Domain Logic & Pure Bracket Engine
- [x] Implement `src/shared/types.ts`, `src/shared/schemas.ts`, `src/shared/permissions.ts`, and `src/shared/bracket.ts`.
- [x] Implement deterministic 63-match generation, slot-to-Round-1 mapping, `BYE` auto-advance logic, score validation, winner advancement, safe edit/undo guards, and cascade-reset planner.
- [x] Write comprehensive unit tests in `tests/unit/bracket.test.ts`.
- [x] **Done when:** All unit tests pass (`npm test`) covering every edge case including Round 1→Final progression, `BYE`s, and downstream blocking.

### Phase 3 — Authentication, Sessions, RBAC & Bootstrap Script
- [x] Implement Web Crypto HMAC-pepper + PBKDF2-SHA256 (`50,000` iterations for Free-Tier 10 ms CPU safety) and SHA-256 session token hashing in `src/worker/auth/crypto.ts`.
- [x] Implement auth/session/RBAC/CSRF/rate-limit middleware in `src/worker/auth/middleware.ts` (storing rate-limit counters in D1 or DO, not KV).
- [x] Implement `/api/auth/*` routes (`login`, `logout`, `me`, `change-password`) and `/api/admin/users*` routes.
- [x] Create `scripts/seed-admin.ts` to seed the initial tournament skeleton (63 matches) and first `super_admin` securely without hardcoded credentials in git.
- [x] **Done when:** Auth & RBAC unit/integration tests pass; login/logout/role-isolation/account-disable work end-to-end.

### Phase 4 — Authoritative Write APIs, Durable Object Hub & Fallback Read Path
- [x] Resolve Phase 2 shared-module review follow-ups before wiring D1 writes:
  - **Reserved `BYE #N` team name collision:** Reject reserved `BYE` / `BYE #<n>` names on real teams in `teamNameSchema` (`src/shared/schemas.ts`), `planTeamAdd`, and `planTeamUpdate` (`src/shared/bracket.ts`), and check `hasDuplicateName` inside `planByeToggle` so `UNIQUE (tournament_id, name COLLATE NOCASE)` can never trigger a raw D1 constraint error.
  - **Backup restore schema hardening:** Extend `tournamentBackupSchema.superRefine` (`src/shared/schemas.ts`) to also reject duplicate `team.id`, duplicate case-insensitive `team.name`, duplicate `matchNumber` / `(round, position)`, mismatches between `match.id` and `(match.round, match.position)`, and mismatches where `backup.revision !== backup.tournament.revision` (plus unit tests in `tests/unit/schemas.test.ts` and `tests/unit/bracket.test.ts`).
- [x] Implement D1 atomic batch operations for Team Admin (`/api/teams/*`), Score Admin (`/api/scores/*`), and Super Admin (`/api/admin/*` including audit logs, cascade reset, JSON export/restore).
- [x] Implement `TournamentHub` Durable Object (`src/worker/durable-objects/tournament-hub.ts`) using Cloudflare Hibernatable WebSockets + `setWebSocketAutoResponse("ping", "pong")` (zero idle cost/requests) to cache the latest snapshot and broadcast updates on every commit.
- [x] Implement post-commit publish pipeline: `D1 commit → DO publish + WS broadcast → async error-safe KV.put("snapshot:latest", json) + optional async webhook POST to SHEETS_WEBHOOK_URL` (1 KV write per mutation; webhook wrapped in `try/catch` inside `ctx.waitUntil`, passing `secret` in the JSON body since Google Apps Script `doPost(e)` does not expose custom HTTP headers).
- [x] Implement `/api/public/tournament` (`DO → D1 → KV` fallback chain + `caches.default` 5 s edge cache + `ETag`/`304` + `stale-if-error` headers), `/api/public/export/matches.csv`, `/api/public/export/teams.csv` (with CSV formula-injection sanitization), `/api/public/live`, and deep `/api/health`.
- [x] Create `scripts/google-sheets-sync.gs` implementing `doPost(e)` (instant webhook receiver), `syncFromCloudflare()` (1-minute `If-None-Match` safety-net pull), `LockService` + monotonic `revision` guard, failure-safe offline banner retention, and `Status!B5` 1-click pause/takeover flag.
- [x] Resolve Phase 4 review issues before tournament use:
  - **Bug #1 (`scripts/google-sheets-sync.gs` `Continue_Offline` formula):** In `initializeContinueOfflineTab_`, replace `IF(D<r>="",IF(G<r>="","",G<r>),...)` so an empty Team A waiting on an earlier round does NOT auto-advance Team B to Champion, and require both `E<r>` and `F<r>` to be non-blank before comparing scores: `=IF(AND(ISBLANK(E<r>),ISBLANK(F<r>)),IF(AND(D<r><>"",LEFT(G<r>,3)="BYE"),D<r>,IF(AND(G<r><>"",LEFT(D<r>,3)="BYE"),G<r>,"")),IF(OR(ISBLANK(E<r>),ISBLANK(F<r>)),"",IF(E<r>>F<r>,D<r>,IF(F<r>>E<r>,G<r>,"TIE"))))`.
  - **Bug #2 (`src/worker/routes/teams.ts` two-team swap version guard):** In `POST /api/teams/swap`, add a guarded `UPDATE teams SET version = CASE WHEN version = ? THEN version ELSE NULL END WHERE tournament_id = ? AND id = ?` for `toDelete` immediately before `DELETE FROM teams` in the same `DB.batch()` so a concurrent rename (`PATCH /api/teams/:id`) of `toDelete` fails with `409 VERSION_CONFLICT` instead of being silently overwritten on re-insert (plus an integration test covering concurrent rename + swap).
  - **Minor (`src/worker/index.ts` `/api/health`):** Keep raw internal `error: message` details in `console.error` only and omit raw exception strings from the unauthenticated `/api/health` JSON response.
- [x] **Done when:** All `tests/integration/` suites (RBAC matrix, concurrency 409, idempotency, DO→D1→KV resilience, CSV export & sanitization, webhook failure isolation, privacy leak check) pass.

### Phase 5 — Public Frontend (Mobile-First + Full 64-Team Bracket + Offline Resilience)
- [x] Build `useTournamentLive` hook: WebSocket connection with auto-reconnect, thrifty 30 s `ETag` polling fallback (paused when `document.hidden === true`), `localStorage` persistence, and strict monotonic `revision` guard.
- [x] Build outdoor-readable UI: `Header` (with `Live`/`Reconnecting`/`Offline` indicator), `PublicRoundView` (default on mobile, round tabs, instant Team Search, match cards with update highlight), and `PublicBracketView` (interactive 64-team knockout tree with team-path highlighting).
- [x] Add minimal Service Worker (`src/client/sw.ts`) for offline app-shell caching.
- [x] Resolve Phase 5 review issues before tournament use:
  - **Issue #1 (`src/client/sw.ts` first-visit offline reload):** In the `install` handler, fetch `/` HTML, extract its `/assets/...` `<script>` and `<link>` URLs, and pre-cache them alongside `/` so a spectator who visits once and immediately loses signal can still reload offline without a blank screen; also add a `.catch` fallback in the `/assets/` fetch handler.
  - **Issue #2 (`src/client/components/PublicBracketView.tsx` scroll jump on live updates/zoom):** Change the team-highlight auto-scroll `useEffect` so it triggers only when `highlightedTeamId` changes (reading `snapshot.matches` and `zoom` via refs), preventing live score arrivals or zoom clicks from snapping the user back to Round 1.
  - **Minor (`src/client/hooks/useTournamentLive.ts` mobile wake-up):** In `handleVisibilityChange`, when returning to visible while online, send an immediate `"ping"` (zero DO cost) and trigger a lightweight `If-None-Match` HTTP check even if `ws.readyState === WebSocket.OPEN`, catching half-open dead mobile sockets immediately after phone sleep.
  - **Minor (`src/client/components/PublicBracketView.tsx` card height):** Bump `CARD_HEIGHT` from `76` to `78` so inner rows (`22 + 1 + 26 + 1 + 26 = 76px`) aren't clipped by the card's `2px` outer border.
- [x] **Done when:** Public UI renders cleanly on mobile (375px) and desktop (1440px), updates in real time without refresh, and stays readable when network is throttled/offline.

### Phase 6 — Admin Frontend (Team Admin, Score Admin, Super Admin)
- [x] Build `useAuth` hook and `LoginModal` / `/admin` route with role-scoped navigation.
- [x] Build `TeamAdminPanel` (64-slot board paired into 32 Round 1 matches, quick-add, edit, swap, remove, `BYE` toggle, locked-match indicators).
- [x] Build `ScoreAdminPanel` (filterable by Ready/Completed/Round/Search, touch-friendly Score Modal, live winner preview, Undo Score, `409` Conflict Resolution dialog, retryable offline error handling with `Idempotency-Key`).
- [x] Build `SuperAdminPanel` (User management, Audit Log viewer, Registration Lock, JSON Backup Export/Restore, Emergency Cascade Reset).
- [ ] Resolve Phase 6 review issues before tournament use:
  - **Issue #1 (`TeamAdminPanel.tsx` & `SuperAdminPanel.tsx` modal errors hidden behind backdrop):** Render a modal-scoped error banner inside the Edit Team, Remove Team, Reset Password, and Restore Backup modals so failed submissions (e.g., duplicate/reserved team name, version conflict, or restore error) are visible inside the active dialog instead of hidden behind the `z-50` overlay.
  - **Issue #2 (`SuperAdminPanel.tsx` Audit Log action filter):** Replace the un-debounced free-text action filter with a `<select>` dropdown of the `AuditAction` enum values (matching the backend's exact `WHERE action = ?` query) and ignore stale out-of-order `loadLogs` responses via a request sequence ref.
  - **Minor (`ScoreAdminPanel.tsx` conflict & undo retry UX):** Reset `setConfirmUndo(false)` inside `handleReloadConflict`, and track save vs. undo network-retryable state separately so a dropped-signal error during Undo doesn't relabel the primary Save button to `"Retry Save"`.
- [x] **Done when:** Each role sees and can perform only its authorized workflows; errors and conflicts are clearly surfaced in the UI.

### Phase 7 — End-to-End Verification, Documentation & Deployment Readiness
- [ ] Write and run Playwright E2E suite (`tests/e2e/tournament-flow.spec.ts`) covering all 3 admin roles, live multi-tab WebSocket updates, concurrency conflicts, and mobile responsiveness.
- [ ] Update `README.md` with local development commands, Cloudflare Workers Builds GitHub auto-deploy steps (D1/KV provisioning, Build/Deploy commands, Dashboard secrets), seeding instructions, Google Sheets Mirror setup (`scripts/google-sheets-sync.gs` + `SHEETS_WEBHOOK_URL`/`SHEETS_SYNC_SECRET`), and rollback commands.
- [ ] Verify production build (`npm run build`), type-check (`tsc --noEmit`), and all automated test suites pass with zero errors.
- [ ] **Done when:** `npm run check` (typecheck + unit + integration + e2e + production build) exits `0`.

---

## 11. Operational Runbook & Pre-Tournament Checklist

Because **uptime on tournament day is the #1 priority**, complete this checklist at least 1 week before the event:

1. **Cloudflare Free Tier & GitHub Auto-Deploy Verification (\$0/year):** Verify the repo is linked via **Workers Builds** (not legacy Pages) with Build command `npm run build` and Deploy command `npm run deploy:production`, all bindings (Static Assets, D1, SQLite Durable Object, KV) are active under the Free Tier, and `PASSWORD_PEPPER` is set under **Settings → Variables and Secrets**. Run the dry-run rehearsal at least 1 day **before** tournament day so daily Free Tier quotas reset fresh at `00:00 UTC` on the morning of the tournament.
2. **Custom Domain & SSL (Optional / Free):** Either use the free `*.workers.dev` URL or attach an existing village domain on Cloudflare's Free DNS plan with `Full (Strict)` SSL and `Always Use HTTPS`.
3. **External Uptime Monitoring (Free):** Point a free monitor (e.g., UptimeRobot free tier) at `https://<domain>/api/health` on a **5-minute** interval (~288 requests/day, keeping Worker/D1 usage negligible) with email alerts to the Super Admin.
4. **Admin Accounts & Dry Run (48–72 hours prior):**
   - Create individual accounts for each volunteer Team Admin and Score Admin (never share one login).
   - Run a 10-minute rehearsal on volunteers' actual phones on mobile data (entering test teams, scoring matches, checking live updates, then resetting cleanly).
5. **Google Sheets Live Mirror & Pre-Start Backup:**
   - Paste `scripts/google-sheets-sync.gs` into the backup Google Sheet, deploy as a Web App, set `SHEETS_WEBHOOK_URL` and `SHEETS_SYNC_SECRET` via `wrangler secret put`, and enable the 1-minute `syncFromCloudflare` safety-net trigger on the morning of the tournament (turn it off after the event ends).
   - Enable **Google Docs Offline** in Chrome on the control-tent laptop so the mirrored sheet stays readable even if venue internet drops.
   - Once all 64 teams are entered and the draw is finalized, the Super Admin locks registration and downloads a local JSON backup (`GET /api/admin/backup/export`) to a laptop/phone.
6. **Zero-Downtime Rollback & Total-Outage Switchover Plan:** Do **not** deploy code changes during the tournament. If an emergency deploy causes an issue, immediately revert via `npx wrangler rollback`. If data is ever mis-entered catastrophically, restore from the JSON backup or Cloudflare D1 Time Travel (`wrangler d1 time-travel restore`, 7-day retention on Free Tier). If Cloudflare goes completely offline, flip `Status!B5` to `TRUE` in the Google Sheet to freeze sync and continue entering scores directly in the sheet.
