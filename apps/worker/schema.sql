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
  created_at TEXT NOT NULL,
  contributor_name TEXT NOT NULL DEFAULT '',
  anon_id TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_leaderboard_rank ON leaderboard(rank);

-- Records consumed one-time HMAC challenge token IDs to prevent replay until expiration.
CREATE TABLE IF NOT EXISTS challenge_tokens (
  token TEXT PRIMARY KEY,
  rank INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_challenge_tokens_expires ON challenge_tokens(expires_at);

-- Archives superseded versions for each (model_name, thinking_effort) slot.
CREATE TABLE IF NOT EXISTS script_history (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  thinking_effort TEXT NOT NULL DEFAULT '',
  player_name TEXT NOT NULL,
  script_name TEXT NOT NULL,
  contributor_name TEXT NOT NULL DEFAULT '',
  generated_date TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  script_code TEXT NOT NULL,
  rank_at_archive INTEGER NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  defenses INTEGER NOT NULL DEFAULT 0,
  league_points REAL DEFAULT NULL,
  created_at TEXT NOT NULL,
  archived_at TEXT NOT NULL,
  replaced_by_id TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_script_history_slot ON script_history(model_name, thinking_effort, archived_at);

-- Guest anonymous submissions awaiting manual admin verification.
CREATE TABLE IF NOT EXISTS pending_submissions (
  id TEXT PRIMARY KEY,
  target_rank INTEGER NOT NULL,
  model_name TEXT NOT NULL,
  thinking_effort TEXT NOT NULL DEFAULT '',
  script_name TEXT NOT NULL,
  contributor_name TEXT NOT NULL,
  generated_date TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  script_code TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  match_stats_json TEXT NOT NULL,
  anon_id TEXT NOT NULL,
  fingerprint_hash TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  turnstile_verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_at TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_submissions_status ON pending_submissions(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_pending_submissions_anon ON pending_submissions(anon_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pending_submissions_code_hash ON pending_submissions(code_hash);

-- Blocked anonymous identities (anon_id / ip_hash / fingerprint_hash).
CREATE TABLE IF NOT EXISTS blocked_identities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(kind, value)
);

-- Tracks failed admin authentication attempts per hashed client IP across isolates.
CREATE TABLE IF NOT EXISTS admin_rate_limits (
  ip_hash TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  reset_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_rate_limits_reset ON admin_rate_limits(reset_at);
