-- Phase A: Add unique username to users, 1-to-1 pitches table, and match lifecycle columns/constraints.

-- 1. Add unique username to users (backfill existing users safely)
ALTER TABLE users ADD COLUMN username TEXT;

UPDATE users
SET username =
  CASE
    WHEN INSTR(email, '@') > 1 THEN
      REPLACE(LOWER(SUBSTR(email, 1, INSTR(email, '@') - 1)), '+', '_') || '-' || SUBSTR(id, 1, 4)
    ELSE
      'user-' || SUBSTR(id, 1, 8)
  END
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

-- DB-enforced concurrency invariants:
-- 1) At most one in_progress match per pitch
CREATE UNIQUE INDEX idx_matches_one_active_per_pitch
  ON matches(tournament_id, pitch_id)
  WHERE status = 'in_progress' AND pitch_id IS NOT NULL;

-- 2) At most one in_progress match per Referee
CREATE UNIQUE INDEX idx_matches_one_active_per_referee
  ON matches(tournament_id, started_by_user_id)
  WHERE status = 'in_progress' AND started_by_user_id IS NOT NULL;
