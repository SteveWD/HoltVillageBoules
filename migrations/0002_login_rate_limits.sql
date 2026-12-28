-- Login rate-limiting table (KV-safe on Cloudflare Free Tier)
-- Tracks failed login attempts per IP + normalized email in 15-minute windows.
CREATE TABLE login_attempts (
  rate_key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_login_attempts_window ON login_attempts(window_started_at);
