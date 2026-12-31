# Holt Village Boules — Story Map Gap Analysis & Phased Implementation Plan

> **Purpose:** Close all functional gaps between the currently deployed v1 application (Phases 1–7 of `plans/implementation-plan.md`) and the three persona story maps in `docs/storymaps/`:
> - `docs/storymaps/holt-boules-player-persona.storymap.json` (`ST-001`–`ST-005`)
> - `docs/storymaps/referee-persona.storymap.json` (`RE-001`–`RE-006`)
> - `docs/storymaps/superadmin-persona.storymap.json` (`SA-001`–`SA-006`)
>
> **Core Constraint Preserved:** 100% compatible with the **Cloudflare Free Tier (\$0/year)**, zero-downtime live updates via `TournamentHub` Durable Object WebSockets, `DO → D1 → KV` fallback reads, and backward-compatible D1 migrations on top of `0001` and `0002`.

---

## 1. Story-by-Story Gap Matrix (Current State vs. Story Maps)

### 1.1 Player Persona (`ST-001`–`ST-005`)

| Story ID | Title | Current Status | Gap to Close |
| --- | --- | :---: | --- |
| `ST-001` | User loads the website | **Done** | Public `/` already loads without login on mobile & desktop with Rounds and Bracket views. |
| `ST-002` | Search for a Team Name | **Partial** | `PublicRoundView` has instant search + empty-state message. `PublicBracketView` filter dropdown currently shows nothing on zero matches — add an explicit `"No team matches …"` message there too. |
| `ST-003` | Show Team Route to the Final | **Partial** | `PublicBracketView` currently highlights only matches the team has *already played/entered*. Extend to highlight the team's **entire projected route to `R6-M01` (Final)** (solid connectors for played path, dashed connectors + soft highlight for remaining potential rounds while not eliminated). |
| `ST-004` | Find Where the Team is Playing | **Missing** | No pitch concept exists yet. Add pitches to data model, public snapshot, match cards, bracket nodes, CSV exports, and Google Sheets mirror. |
| `ST-005` | Show the Next Match | **Missing** | Add a dedicated **"Next Match"** highlight card (showing match ID, round, opponent/TBD, live status, and **assigned pitch**) whenever a team is searched or selected in both Round View and Bracket View. |

### 1.2 Referee Persona (`RE-001`–`RE-006`)

| Story ID | Title | Current Status | Gap to Close |
| --- | --- | :---: | --- |
| `RE-001` | Login via Username and Password | **Partial** | Login currently accepts email only, users have no `username` column, and role is labeled `"Score Admin"`. Add unique `username` to `users`, allow login with **email or username**, show `@username` when signed in, and relabel `score_admin` as **"Referee"** in the UI (keeping `team_admin` intact). |
| `RE-002` | Highlight My Matches | **Missing** | Add Referee-to-Pitch ownership (`1-to-1`), highlight matches on the Referee's pitch, default Referees to a **"My Matches"** view, and restrict Referees to running/scoring only matches on their assigned pitch (Super Admin can override any match). |
| `RE-003` | Identify Pitches | **Missing** | Display a prominent **"Your Assigned Pitch"** banner in the Referee portal (or a clear notice if unassigned) and show pitch badges on every match card. |
| `RE-004` | Start the Match | **Missing** | Add `in_progress` and `paused` match statuses. Referees start a `ready` match (requires an assigned pitch), can pause/resume it, all visible live to public users. Enforce max **1 `in_progress` match per pitch** AND max **1 `in_progress` match per Referee** (starting another match is allowed only once the current match is `paused` or `completed`). |
| `RE-005` | Add Scores | **Partial** | Currently saving scores immediately completes the match and advances the winner. Separate **live score updates** during `in_progress`/`paused` (allowing tied scores like `6–6`, broadcast live to all public users without advancing a winner) from **End Match**. |
| `RE-006` | End the Match | **Partial** | Require explicit **End Match** action: blocked if match was never started (`ready`/`pending`/`bye`), requires non-tied scores, transitions to `completed` and advances winner. Completed matches can still have their final scores amended and re-ended (subject to existing downstream-match safety guards). |

### 1.3 SuperAdmin Persona (`SA-001`–`SA-006`)

| Story ID | Title | Current Status | Gap to Close |
| --- | --- | :---: | --- |
| `SA-001` | Login with email and password | **Done** | Already implemented (will also accept username). |
| `SA-002` | Add a Referee to the system | **Partial** | Already creates `score_admin` with email + temporary password. Add required unique `username` field and relabel role option as `"Referee"`. |
| `SA-003` | Add a Pitch to the system | **Missing** | Add Pitches CRUD (create unique pitch name, rename pitch, delete unassigned pitch). |
| `SA-004` | Assign a Pitch to a Match | **Missing** | Add Super Admin match-to-pitch assignment API + UI, publicly viewable on all matches, and **locked once the match has been started** (`in_progress`, `paused`, or `completed`). |
| `SA-005` | Assign a Referee to a Pitch | **Missing** | Enforce strict **1-to-1** Referee ↔ Pitch assignment (at most 1 Referee per pitch, at most 1 pitch per Referee), allow unselecting a Referee, and filter the assignment dropdown to unassigned active Referees only. |
| `SA-006` | Add Team to the bracket | **Done** | Already implemented (`TeamAdminPanel`, accessible to both `team_admin` and `super_admin` with unique name, live public visibility, and renaming). |

---

## 2. Confirmed Design Decisions

1. **Roles & Login:**
   - Retain existing DB role values (`super_admin`, `team_admin`, `score_admin`) to preserve zero-breaking migration and existing RBAC middleware.
   - Relabel `score_admin` as **"Referee"** across all UI screens (`AdminPortal`, `ScoreAdminPanel`, `SuperAdminPanel`, `README`).
   - Add a case-insensitively unique `username` (`3..32` chars, `[a-zA-Z0-9._-]`) to `users`. Login accepts **either email or username** (same field `identifier`, backward-compatible with `email` key in API payloads).
2. **Strict 1-to-1 Referee ↔ Pitch Ownership:**
   - Each pitch has at most **1** assigned Referee (`pitches.referee_user_id`).
   - Each Referee is assigned to at most **1** pitch (`UNIQUE` partial index on `(tournament_id, referee_user_id)` where `referee_user_id IS NOT NULL`).
   - Referees (`score_admin`) can only start, pause, resume, live-score, end, amend, or undo matches assigned to **their own pitch** (server-enforced `403 FORBIDDEN` on other pitches).
   - `super_admin` retains full emergency override capability across all pitches (still respecting per-pitch single active match and pitch-required-to-start rules).
   - Disabling a Referee or changing their role away from `score_admin` automatically clears their `pitches.referee_user_id` inside the same D1 batch.
3. **Match Lifecycle & Live Scoring Rules:**
   - Match statuses: `pending` → `ready` → `in_progress` ↔ `paused` → `completed` (plus `bye` for Round 1 auto-advance).
   - **Pitch required to start:** A `ready` match must have `pitch_id IS NOT NULL` before it can be started.
   - **Multiple matches per pitch across rounds:** Any number of matches (e.g., R1, R2, QF) can be pre-assigned to the same pitch, **but at most 1 match can be `in_progress` on a given pitch at once**.
   - **Single active match per Referee:** A Referee can have at most **1 `in_progress` match at once**. Once their current match is `paused` or `completed`, they may start (or resume) another match on their pitch (subject to the 1 `in_progress` per pitch rule).
   - **Starting a match** initializes `score_a = 0, score_b = 0` (if previously null), sets `status = 'in_progress'`, records `started_by_user_id` and `started_at`, and broadcasts immediately over WebSockets.
   - **Live scoring (`in_progress` or `paused`):** Allows any integer scores `0..99`, **including ties** (e.g., `6–6`), updates scores live without setting `winner_team_id` or advancing the next round.
   - **Ending a match (`in_progress` or `paused` → `completed`):** Blocked on `pending`/`ready`/`bye` matches. Requires non-tied integer scores (`scoreA !== scoreB`), sets `winner_team_id`, advances the winner to `next_match_id`, updates tournament status (`in_progress` / `completed` on Final), and broadcasts live.
   - **Amending a `completed` match:** Allowed for the pitch's Referee or Super Admin (`scoreA !== scoreB`). Same-winner fixes are always allowed; winner changes and undos are **blocked (`409 DOWNSTREAM_MATCH_SCORED`)** if `next_match_id` is `in_progress`, `paused`, OR `completed`.
   - **Downstream & Slot Locks Expanded:** Round 1 slot swaps/removals/BYE toggles are blocked whenever the Round 1 match (or BYE-advanced Round 2 match) is `in_progress`, `paused`, or `completed`. Pitch reassignment on a match (`SA-004`) is allowed only while the match is `pending` or `ready`.

---

## 3. Database Migration (`migrations/0003_pitches_referees_match_lifecycle.sql`)

Apply cleanly on top of `0001_initial_schema.sql` and `0002_login_rate_limits.sql` without data loss:

```sql
-- 1. Add unique username to users (backfill existing users safely)
ALTER TABLE users ADD COLUMN username TEXT;

UPDATE users
SET username = LOWER(SUBSTR(email, 1, INSTR(email, '@') - 1)) || '-' || SUBSTR(id, 1, 4)
WHERE username IS NULL;

CREATE UNIQUE INDEX idx_users_username_nocase
  ON users(username COLLATE NOCASE)
  WHERE username IS NOT NULL;

-- 2. Pitches table with strict 1-to-1 Referee assignment per tournament
CREATE TABLE pitches (
  id TEXT PRIMARY KEY,                      -- UUID v4
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                       -- Unique pitch name (2..40 chars)
  referee_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tournament_id, name COLLATE NOCASE)
);

CREATE UNIQUE INDEX idx_pitches_referee_unique
  ON pitches(tournament_id, referee_user_id)
  WHERE referee_user_id IS NOT NULL;

CREATE INDEX idx_pitches_tournament
  ON pitches(tournament_id, name COLLATE NOCASE);

-- 3. Rebuild matches table to expand status CHECK constraint and add pitch + lifecycle columns
CREATE TABLE matches_new (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 6),
  position INTEGER NOT NULL,
  match_number INTEGER NOT NULL CHECK (match_number BETWEEN 1 AND 63),
  next_match_id TEXT REFERENCES matches_new(id),
  next_match_slot TEXT CHECK (next_match_slot IN ('A', 'B') OR next_match_slot IS NULL),

  pitch_id TEXT REFERENCES pitches(id) ON DELETE SET NULL,
  team_a_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  team_b_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  score_a INTEGER CHECK (score_a IS NULL OR (score_a >= 0 AND score_a <= 99)),
  score_b INTEGER CHECK (score_b IS NULL OR (score_b >= 0 AND score_b <= 99)),
  winner_team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,

  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'ready', 'in_progress', 'paused', 'completed', 'bye')),
  version INTEGER NOT NULL DEFAULT 1,
  started_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  started_at TEXT,
  paused_at TEXT,
  scored_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  scored_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),

  UNIQUE (tournament_id, match_number),
  UNIQUE (tournament_id, round, position)
);

-- Copy parent-first (R6 -> R1) so self-referencing next_match_id FK holds immediately
INSERT INTO matches_new (
  id, tournament_id, round, position, match_number, next_match_id, next_match_slot,
  team_a_id, team_b_id, score_a, score_b, winner_team_id,
  status, version, scored_by_user_id, scored_at, updated_at
)
SELECT
  id, tournament_id, round, position, match_number, next_match_id, next_match_slot,
  team_a_id, team_b_id, score_a, score_b, winner_team_id,
  status, version, scored_by_user_id, scored_at, updated_at
FROM matches
ORDER BY round DESC, position ASC;

DROP TABLE matches;
ALTER TABLE matches_new RENAME TO matches;

CREATE INDEX idx_matches_tournament_round ON matches(tournament_id, round, position);
CREATE INDEX idx_matches_pitch ON matches(tournament_id, pitch_id);

-- DB-enforced concurrency invariants (impossible to race even under simultaneous taps):
-- 1) At most one in_progress match per pitch
CREATE UNIQUE INDEX idx_matches_one_active_per_pitch
  ON matches(tournament_id, pitch_id)
  WHERE status = 'in_progress' AND pitch_id IS NOT NULL;

-- 2) At most one in_progress match per Referee
CREATE UNIQUE INDEX idx_matches_one_active_per_referee
  ON matches(tournament_id, started_by_user_id)
  WHERE status = 'in_progress' AND started_by_user_id IS NOT NULL;
```

> **Note:** Check `matches_new` self-reference rename behavior in SQLite/D1: SQLite automatically rewrites self-referencing `REFERENCES matches_new(id)` to `REFERENCES matches(id)` on `ALTER TABLE matches_new RENAME TO matches` — verify explicitly in integration tests by inserting and querying Round 1→Round 6 matches after applying `0003`.

---

## 4. API Contract Additions & Updates

### 4.1 Auth & Users Updates

| Method & Path | Role | Changes |
| --- | --- | --- |
| `POST /api/auth/login` | Public | Accept `{ identifier, password }` (also accept `{ email, password }` for backward compatibility). Looks up by `email COLLATE NOCASE` OR `username COLLATE NOCASE`. Rate-limit key uses resolved normalized identifier (`IP::identifier`). |
| `GET /api/auth/me` | Any Auth | Include `username: string` and `assignedPitch: { id: string; name: string } | null` on `AuthUser`. |
| `POST /api/admin/users` | `super_admin` | Require unique `username` (`3..32` chars, `[a-zA-Z0-9._-]`, stored lowercase). Returns `409 DUPLICATE_USERNAME` on collision. |
| `PATCH /api/admin/users/:id` | `super_admin` | Optional `username` update (unique-checked). If user is disabled or role changes away from `score_admin`, automatically clears `pitches.referee_user_id` in the same D1 batch and republishes snapshot if needed. |

### 4.2 New Pitch Management Endpoints (`src/worker/routes/pitches.ts`)

| Method & Path | Role | Purpose |
| --- | --- | --- |
| `GET /api/pitches` | Any Auth (`super_admin`, `score_admin`, `team_admin`) | List all pitches for the active tournament with `id`, `name`, `refereeUserId`, `refereeDisplayName`, `refereeUsername`, `version`, and assigned match count. |
| `POST /api/pitches` | `super_admin` | Create pitch (`{ name }`, unique per tournament). Increments revision, writes `PITCH_CREATE` audit log, publishes snapshot. |
| `PATCH /api/pitches/:id` | `super_admin` | Rename pitch (`{ name, expectedVersion }`). Increments revision, writes `PITCH_RENAME` audit log, publishes snapshot. |
| `DELETE /api/pitches/:id` | `super_admin` | Delete pitch (blocked with `409 PITCH_IN_USE` if assigned to any match). Writes `PITCH_DELETE` audit log, publishes snapshot. |
| `PUT /api/pitches/:id/referee` | `super_admin` | Assign or unassign a Referee (`{ refereeUserId: string \| null, expectedVersion }`). Validates target user is an active `score_admin` and not already assigned to another pitch (`409 REFEREE_ALREADY_ASSIGNED`). Writes `PITCH_REFEREE_ASSIGN` / `PITCH_REFEREE_CLEAR` audit log. |
| `PUT /api/pitches/matches/:matchId` | `super_admin` | Assign, change, or clear pitch on a match (`{ pitchId: string \| null, expectedVersion }`). Blocked (`409 MATCH_ALREADY_STARTED`) if match status is `in_progress`, `paused`, or `completed`. Increments revision, writes `MATCH_PITCH_ASSIGN` audit log, publishes snapshot. |

### 4.3 Match Lifecycle & Scoring Endpoints (`src/worker/routes/scores.ts`)

All endpoints require `MANAGE_SCORES` (`score_admin` or `super_admin`). For `score_admin`, the server **strictly verifies** `match.pitchId !== null` AND the pitch's `referee_user_id === auth.user.id` (else `403 NOT_ASSIGNED_TO_PITCH`).

| Method & Path | Purpose | Key Rules |
| --- | --- | --- |
| `POST /api/scores/matches/:id/start` | Start a `ready` match (`{ expectedVersion }`, supports `Idempotency-Key`) | Requires `match.status === 'ready'`, `match.pitchId !== null`, no other `in_progress` match on that pitch (`409 PITCH_BUSY`), and no other `in_progress` match for this Referee (`409 REFEREE_BUSY`). Initializes `scoreA = 0, scoreB = 0`, sets `status = 'in_progress'`, `startedByUserId = auth.user.id`, `startedAt = nowIso`, bumps revision, logs `MATCH_START`, broadcasts live. |
| `POST /api/scores/matches/:id/pause` | Pause an `in_progress` match (`{ expectedVersion }`, supports `Idempotency-Key`) | Requires `match.status === 'in_progress'`. Sets `status = 'paused'`, `pausedAt = nowIso`, bumps revision, logs `MATCH_PAUSE`, broadcasts live. Frees pitch & Referee to start another match if needed. |
| `POST /api/scores/matches/:id/resume` | Resume a `paused` match (`{ expectedVersion }`, supports `Idempotency-Key`) | Requires `match.status === 'paused'`, checks `PITCH_BUSY` & `REFEREE_BUSY`. Sets `status = 'in_progress'`, `startedByUserId = auth.user.id`, `pausedAt = null`, bumps revision, logs `MATCH_RESUME`, broadcasts live. |
| `PATCH /api/scores/matches/:id/live-score` | Update mid-game scores (`{ scoreA, scoreB, expectedVersion }`, supports `Idempotency-Key`) | Requires `match.status === 'in_progress'` or `'paused'`. **Tied scores allowed** (`0..99`). Updates `scoreA`/`scoreB` only (does NOT advance winner), logs `SCORE_LIVE_UPDATE`, broadcasts live. |
| `POST /api/scores/matches/:id/end` | End a started match & advance winner (`{ scoreA, scoreB, expectedVersion }`, supports `Idempotency-Key`) | Requires `match.status === 'in_progress'` or `'paused'` (rejects `ready` with `400 MATCH_NOT_STARTED`). Rejects ties (`400 TIED_SCORE`). Atomically marks `completed`, sets `winnerTeamId`, advances winner into `nextMatch`, updates tournament status, logs `MATCH_END`, broadcasts live. |
| `PUT /api/scores/matches/:id` | Amend final scores on an already `completed` match (`{ scoreA, scoreB, expectedVersion }`, supports `Idempotency-Key`) | Requires `match.status === 'completed'` (cannot bypass Start Match!). Same-winner edits always allowed; winner-change blocked if downstream match is `in_progress`, `paused`, or `completed`. Logs `SCORE_UPDATE`, broadcasts live. |
| `DELETE /api/scores/matches/:id/score` | Undo a `completed` match back to `ready` (`{ expectedVersion }`, supports `Idempotency-Key`) | Blocked if downstream match is `in_progress`, `paused`, or `completed`. Clears scores, winner, `startedAt`, `pausedAt`, resets status to `ready`, removes winner from `nextMatch`, logs `SCORE_UNDO`, broadcasts live. |

### 4.4 Public Snapshot, CSV, Backup & Google Sheets Updates

- **`PublicSnapshot`:** Adds `pitches: Array<{ id: string; name: string }>` (no referee emails/IDs exposed publicly!). Each `PublicMatch` adds `pitchId: string | null`, `startedAt: string | null`, `pausedAt: string | null`.
- **`GET /api/public/export/matches.csv`:** Adds `Pitch` column right after `Match ID`.
- **`TournamentBackup` (`version: 2`):** Includes `pitches: AdminPitch[]` and match lifecycle/pitch fields; `POST /api/admin/backup/restore` accepts both `version: 2` and legacy `version: 1` backups (restoring `pitches` before `matches` for FK safety, verifying `refereeUserId` exists in `users`, and sanitizing dangling user IDs to `null`).
- **`scripts/google-sheets-sync.gs`:** Adds `Pitch` column to `Matches` and `Continue_Offline` tabs (updating column indices cleanly and preserving the verified winner formula).

---

## 5. Phased Implementation Plan (For the Coding Agent)

Execute these phases in order. Do not advance to the next phase until all acceptance criteria for the current phase pass.

### Phase A — Schema Migration, Shared Types, Schemas & Pure Match Lifecycle Engine
- [x] Create `migrations/0003_pitches_referees_match_lifecycle.sql` (username column + unique index, `pitches` table + 1-to-1 unique referee index, `matches` rebuild with `in_progress`/`paused` + `pitch_id`/`started_by_user_id`/`started_at`/`paused_at` + partial unique indexes `idx_matches_one_active_per_pitch` and `idx_matches_one_active_per_referee`). Verify `npm run db:migrate:local` succeeds cleanly on top of `0001` & `0002`.
- [x] Update `src/shared/types.ts`: add `username` and `assignedPitch` to `AuthUser`/`AdminUser`; add `PublicPitch`, `AdminPitch`; extend `MatchStatus` with `"in_progress" | "paused"`; add `pitchId`, `startedAt`, `pausedAt`, `startedByUserId`; add new `AuditAction` & `BracketErrorCode` values (`MATCH_NOT_STARTED`, `MATCH_ALREADY_STARTED`, `PITCH_REQUIRED`, `PITCH_BUSY`, `REFEREE_BUSY`, `NOT_ASSIGNED_TO_PITCH`, `REFEREE_ALREADY_ASSIGNED`, `PITCH_IN_USE`, `DUPLICATE_PITCH_NAME`, `DUPLICATE_USERNAME`); bump `TournamentBackup` to support `version: 2` (with `version: 1` compatibility).
- [x] Update `src/shared/schemas.ts`: add `usernameSchema`, update `loginRequestSchema` (accept `identifier` or `email`), add pitch schemas (`createPitchRequestSchema`, `renamePitchRequestSchema`, `assignPitchRefereeRequestSchema`, `assignMatchPitchRequestSchema`), add match lifecycle schemas (`startMatchRequestSchema`, `pauseMatchRequestSchema`, `resumeMatchRequestSchema`, `liveScoreRequestSchema` allowing ties, `endMatchRequestSchema` rejecting ties), and update `publicSnapshotSchema` + `tournamentBackupSchema`.
- [x] Update `src/shared/bracket.ts`:
  - Add pure planners: `planMatchStart`, `planMatchPause`, `planMatchResume`, `planLiveScoreUpdate`, `planMatchEnd`, `planMatchPitchAssign`.
  - Update `planScoreUpdate` (amend completed match only), `planScoreUndo`, `planCascadeReset` (preserves `pitchId`, clears `startedAt`/`pausedAt`), and `getSlotLockStatus` so `in_progress` and `paused` block destructive changes just like `completed`.
  - Add pure Player UI helpers: `getTeamNextMatch(matches, teamId)` (returns the team's next unconcluded match `in_progress` / `paused` / `ready` / `pending`, or `null` if eliminated/champion) and `getProjectedRouteToFinal(matches, teamId)` (returns `{ playedMatchIds, projectedMatchIds, isEliminated }`).
- [x] Expand unit tests in `tests/unit/bracket.test.ts` and `tests/unit/schemas.test.ts` covering every new transition, guard, error code, and helper.
- [x] **Done when:** `npm run db:migrate:local`, `tsc --noEmit`, and `vitest run --project unit` all pass with 100% coverage of the new lifecycle & pitch rules.

### Phase B — Username/Email Auth, Referee Assignment Cleanup & Bootstrap Script
- [x] Update `src/worker/db/users.ts`: add `username` column to all queries, add `findUserByIdentifier(db, identifier)` (matches email OR username case-insensitively), add `findUserByUsername`, attach `assignedPitch` (via `LEFT JOIN pitches`) to `findActiveSessionByTokenHash` and `toAuthUser`, and add `buildClearRefereePitchesStatement(db, userId)`.
- [x] Update `src/worker/routes/auth.ts`: support `identifier` (email or username) on `POST /api/auth/login`, return `username` & `assignedPitch` on `/login` and `/me`.
- [x] Update `src/worker/routes/admin.ts`: accept & enforce unique `username` on `POST /api/admin/users` and `PATCH /api/admin/users/:id`; when disabling a user or changing their role away from `score_admin`, automatically unassign their pitch in the same `DB.batch()`.
- [x] Update `scripts/seed-admin.ts` and `scripts/e2e-server.ts` to include required `username` (defaulting cleanly from email or `--username` flag) when seeding the initial Super Admin.
- [x] Update `tests/integration/auth-rbac.test.ts` and `tests/unit/crypto.test.ts` to verify login by username AND email, duplicate username `409`, and auto-unassigning a pitch when a Referee is disabled.
- [x] **Done when:** All unit and `auth-rbac` integration tests pass.

### Phase C — Pitches API, Match Lifecycle APIs, Public Snapshot & Sheets Mirror
- [x] Resolve Phase A shared-module review follow-ups before wiring Pitch/Lifecycle APIs:
  - **Fail-closed pitch ownership (`src/shared/bracket.ts`):** Update `checkActorPitchPermission` so when `actorRole === "score_admin"` and `!state.pitches`, it fails closed with `403 NOT_ASSIGNED_TO_PITCH` instead of skipping the ownership check.
  - **Clear `startedByUserId` on Undo & Cascade Reset (`src/shared/bracket.ts` & D1 batch):** Explicitly set `startedByUserId: null` in `planScoreUndo` and `planCascadeReset` (and `started_by_user_id = NULL` in D1 updates) alongside `startedAt: null` and `pausedAt: null`.
  - **Backup v2 active-match validation (`src/shared/schemas.ts`):** Extend `tournamentBackupSchema.superRefine` to also reject backups containing two `in_progress` matches on the same `pitchId` or same `startedByUserId` (returning `400` cleanly before hitting D1 partial unique indexes).
- [x] Implement `src/worker/routes/pitches.ts` and mount at `/api/pitches` in `src/worker/index.ts` (`GET /api/pitches`, `POST /api/pitches`, `PATCH /api/pitches/:id`, `DELETE /api/pitches/:id`, `PUT /api/pitches/:id/referee`, `PUT /api/pitches/matches/:matchId`), with strict RBAC, atomic `DB.batch()`, audit logging, and post-commit `publishAfterCommit`.
- [x] Update `src/worker/routes/scores.ts` to implement `/start`, `/pause`, `/resume`, `/live-score`, `/end`, completed-only `PUT /matches/:id` amend, and `DELETE /matches/:id/score` undo — enforcing 1-to-1 pitch ownership for `score_admin`, Super Admin override, `Idempotency-Key` replay, optimistic locking, and mapping SQLite partial unique index violations (`idx_matches_one_active_per_pitch`, `idx_matches_one_active_per_referee`) to clean `409 PITCH_BUSY` / `409 REFEREE_BUSY` responses.
- [x] Update `src/worker/db/tournament.ts`, `src/worker/routes/public.ts`, `src/worker/routes/admin.ts`, and `scripts/google-sheets-sync.gs`:
  - Include `pitches` and match `pitchId`/`startedAt`/`pausedAt` in `PublicSnapshot` (strict privacy invariant: never expose referee user IDs or emails publicly).
  - Add `Pitch` column to `GET /api/public/export/matches.csv` (CSV-injection sanitized) and `scripts/google-sheets-sync.gs`.
  - Update `GET /api/admin/backup/export` and `POST /api/admin/backup/restore` to export/restore `pitches` and match lifecycle fields (`version: 2`, keeping `version: 1` restore support).
- [x] Add & update Workers integration tests (`tests/integration/pitches-lifecycle.test.ts`, plus updates to `rbac.test.ts`, `scoring-concurrency.test.ts`, `resilience.test.ts`) verifying every `SA-003..005` and `RE-002..006` rule, including simultaneous Start Match race conditions on the same pitch/referee (`200` + `409`), pitch lock once started, privacy leak checks, and backup v2 round-trip.
- [x] **Done when:** All unit & Workers integration tests (`npm test`) pass cleanly.
- [x] **Phase C review follow-ups (non-blocking polish):**
  - **Backup restore referee eligibility (`src/worker/routes/admin.ts`):** In `POST /api/admin/backup/restore`, query `SELECT id, role, is_active FROM users` and only retain `pitch.refereeUserId` when the referenced user is an active `score_admin` (still keeping `startedByUserId`/`scoredByUserId` for any existing user ID for historical attribution). Add a regression test in `tests/integration/pitches-lifecycle.test.ts`.
  - **Google Sheets v1 → v2 upgrade guard (`scripts/google-sheets-sync.gs`):** In `setupTabs()` and `syncContinueOfflineValues_()`, also detect legacy v1 layouts where `D1 !== "Pitch"` so existing spreadsheets upgrade cleanly to the new `Pitch` column and shifted `Continue_Offline` formulas without requiring a manual tab wipe.

### Phase D — Frontend: Player Experience (`ST-002..005`), Referee Portal (`RE-001..006`) & SuperAdmin Pitch/Referee Setup (`SA-002..005`)
- [x] Update `src/client/lib/api.ts` and `src/client/lib/snapshot-store.ts` with typed Pitch & Match Lifecycle API methods, `identifier` login support, `SNAPSHOT_STORAGE_KEY = "hvb_snapshot_v2"`, and `diffUpdatedMatchIds` tracking `pitchId` / `startedAt` / `pausedAt` changes.
- [x] Update Public Player UI (`PublicRoundView.tsx`, `PublicBracketView.tsx`, `Header.tsx`):
  - Display **Pitch badge** (`Pitch 1` / `Pitch TBD`) on every match card and bracket node (`ST-004`).
  - Display distinct **`● LIVE`** (`in_progress`) and **`⏸ PAUSED`** (`paused`) badges with live current scores (without winner checkmark until `completed`) (`RE-004`, `RE-005`).
  - Display a highlighted **"Next Match"** card (with match ID, round, opponent, status, and **Pitch**) for searched/selected teams in both Round View and Bracket View (`ST-005`).
  - Highlight the **full projected route to the Final (`R6-M01`)** in `PublicBracketView` when a team is selected — solid emerald for played/active path, dashed emerald connectors + soft ring for remaining projected rounds (`ST-003`).
  - Show explicit `"No team matches …"` empty state in `PublicBracketView`'s search dropdown (`ST-002`).
- [x] Update Auth & Admin Shell (`LoginModal.tsx`, `AdminPortal.tsx`):
  - Change login field to **"Email or Username"**.
  - Display `@username` alongside display name and relabel `score_admin` role badge & tab from `"Score Admin"` to **"Referee"** (`RE-001`).
- [x] Upgrade Referee Portal (`ScoreAdminPanel.tsx`):
  - Show **"Your Assigned Pitch"** banner (`RE-003`) and default Referees to **`My Matches`** filter (`RE-002`), highlighting matches on their pitch and showing non-assigned matches read-only (Super Admin retains full access across all pitches).
  - Show a sticky **"Active Match"** banner when the Referee has an `in_progress` match.
  - Implement touch-friendly match lifecycle controls: **Start Match** (disabled with clear reason if pitch missing or another match is `in_progress`), **Live Score +/-** + **Save Live Score** (ties allowed), **Pause Match**, **Resume Match**, **End Match & Advance Winner** (disabled on ties, explicit confirmation), **Amend Final Score** on `completed` matches, and **Undo Score** (preserving `409` conflict dialog & network-drop `Idempotency-Key` retries).
- [x] Upgrade SuperAdmin Portal (`SuperAdminPanel.tsx`):
  - Add unique **Username** input to Create User form, display `@username` in users table, relabel `score_admin` as **"Referee"** (`SA-002`).
  - Add **Pitches & Referee Assignments** section: Add Pitch, Rename Pitch, Delete unassigned Pitch, and 1-to-1 Referee dropdown filtered to unassigned active Referees + current assignee (`SA-003`, `SA-005`).
  - Add **Match Pitch Assignments** section: round-filterable match list with Pitch selector per match (locked with lock badge once `in_progress`, `paused`, or `completed`) (`SA-004`).
  - Update `AUDIT_ACTIONS` dropdown with all new pitch & match lifecycle actions.
- [x] **Done when:** Typecheck (`tsc --noEmit`), unit tests, and production build (`npm run build`) pass with zero warnings/errors.
- [x] **Phase D review fixes:**
  - **Stale modal state after Start / Pause / Resume / 409 Reload (`src/client/components/ScoreAdminPanel.tsx`):** Store the latest returned `match: PublicMatch` inside `MatchModalDraft` (populated from `openMatchModal(match)` and updated from `res.match` on live-score/pause/resume and `conflict.latestMatch` on 409 reload), and derive `activeMatch` as whichever of `matchById.get(draft.matchId)` and `draft.match` has the higher `version`. Prevents the modal from briefly rendering the Completed (`FINAL` / Amend / Undo) branch while the async snapshot refresh is in flight.
  - **Referee Refresh / Sync Latest doesn't update `assignedPitch` (`src/client/components/AdminPortal.tsx`):** Pass `onDataChanged={() => { onDataChanged(); void refreshUser(); }}` to `ScoreAdminPanel` (matching `SuperAdminPanel`) so Referees tapping **Refresh** / **Sync Latest** pick up newly assigned, reassigned, or renamed pitches without a full page reload.
  - **`Start Match` network-drop `Idempotency-Key` reuse & 409 dialog labels (`src/client/components/ScoreAdminPanel.tsx`):** Cache the generated `Idempotency-Key` per `${match.id}:${match.version}` in a `useRef<Map<string, string>>` until `startMatchRequest` succeeds so retries after a dropped mobile signal safely replay `200` instead of hitting `409`; also render explicit `"Pause Match"` / `"Resume Match"` labels in the 409 conflict dialog's "Your Entry" card.

### Phase E — End-to-End Verification, Documentation & Release Readiness
- [ ] Update `tests/e2e/tournament-flow.spec.ts` to verify all 17 storymap stories end-to-end across Public, Referee, and Super Admin browser contexts (plus mobile `375×812`):
  - `SA-001..006`: Super Admin creates Referee with unique username, creates/renames Pitches, assigns 1-to-1 Referee to Pitch (verifies assigned Referee disappears from other pitches' dropdowns), assigns Pitch to Match, verifies Pitch locks once Referee starts the match, adds Teams.
  - `RE-001..006`: Referee logs in by **username**, sees `@username` + assigned pitch + "My Matches", starts Match 1 (verifies cannot start Match 2 while Match 1 is `in_progress`), updates live tied score `6–6` (visible live to Public tab without advancing winner), pauses Match 1 (visible live as `PAUSED` to Public tab), resumes, ends Match 1 with `13–7` (winner advances live), amends ended match score to `13–8` and re-ends, and tests `409` conflict + downstream undo guard.
  - `ST-001..005`: Unauthenticated Public mobile & desktop tabs verify bracket loads without login, team search highlights matches & shows empty state for unknown names, **"Next Match"** + **Pitch** are clearly highlighted, and selecting a team highlights its **full potential route to the Final** in Bracket View.
- [ ] Update `README.md` (Referee terminology, username/email login, Pitch & Referee setup workflow, updated `0003` migration note).
- [ ] **Done when:** `npm run check` (`tsc --noEmit && npm run test && npm run build && npm run test:e2e`) exits `0` with all suites green.

---

## 6. Cloudflare Free-Tier Impact Check

- **D1 Rows:** Adding `pitches` (~8–32 rows) and `username` adds `< 50` rows total; partial unique indexes keep active-match checks `O(1)` index lookups (zero full table scans).
- **Workers & DO Requests:** Live mid-game score updates (~5–10 updates per match × 63 matches ≈ ~500 writes across tournament day) stay **< 1%** of Workers/DO 100k/day caps.
- **KV Writes Guardrail (IMPORTANT — Watch the 1,000 Writes/Day Cap!):**
  - Previously, ~150–250 mutations/day used ~20% of KV's **1,000 writes/day** Free-Tier limit.
  - With live point-by-point scoring (Start + Pause + mid-game scores + End across 63 matches), total mutations could reach **400–800 writes/day**!
  - **Free-Tier Protection to include in Phase C (`src/worker/publish.ts`):** Throttle `SNAPSHOT_KV.put` on high-frequency `live-score` updates (e.g., always write KV on structural transitions `TEAM_*`, `PITCH_*`, `MATCH_START`, `MATCH_PAUSE`, `MATCH_RESUME`, `MATCH_END`, `SCORE_UNDO`, `CASCADE_RESET`, `TOURNAMENT_*`, and skip or throttle KV write during rapid `SCORE_LIVE_UPDATE`s—or keep `KV.put` wrapped error-safe in `waitUntil` so even if a heavy live-scoring day ever approaches 1,000 KV writes, DO + D1 + WebSockets remain 100% unaffected!). Skipping KV writes on `SCORE_LIVE_UPDATE` (while still writing KV on Start/Pause/End/Team/Pitch changes) caps KV writes to **~250–350/day (< 35% of Free Tier)** while keeping `DO` and `D1` 100% real-time!
