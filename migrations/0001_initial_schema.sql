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

-- 3. Admin users (strict role separation)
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

-- 4. Deterministic 63-match knockout tree (pre-seeded for rounds 1..6)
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
