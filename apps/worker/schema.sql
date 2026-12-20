-- TANKScript Arena Cloudflare D1 Schema
CREATE TABLE IF NOT EXISTS leaderboard (
  rank INTEGER PRIMARY KEY CHECK (rank BETWEEN 1 AND 100),
  id TEXT NOT NULL UNIQUE,
  player_name TEXT NOT NULL,
  script_name TEXT NOT NULL,
  model_name TEXT NOT NULL DEFAULT '',
  thinking_effort TEXT NOT NULL DEFAULT '',
  generated_date TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  script_code TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  defenses INTEGER NOT NULL DEFAULT 0,
  league_points REAL DEFAULT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leaderboard_rank ON leaderboard(rank);

CREATE TABLE IF NOT EXISTS challenge_tokens (
  token TEXT PRIMARY KEY,
  rank INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_challenge_tokens_expires ON challenge_tokens(expires_at);
