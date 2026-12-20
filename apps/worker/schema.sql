-- TANKScript Arena Cloudflare D1 Reference Schema
-- Note: Production deployments run versioned incremental migrations in apps/worker/migrations/*.sql.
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
  code_hash TEXT NOT NULL DEFAULT '',
  wins INTEGER NOT NULL DEFAULT 0,
  defenses INTEGER NOT NULL DEFAULT 0,
  league_points REAL DEFAULT NULL,
  created_at TEXT NOT NULL,
  contributor_name TEXT NOT NULL DEFAULT '',
  anon_id TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_leaderboard_rank ON leaderboard(rank);
CREATE INDEX IF NOT EXISTS idx_leaderboard_code_hash ON leaderboard(code_hash);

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

-- Site analytics: permanent anonymous visitors table (no raw IP stored).
CREATE TABLE IF NOT EXISTS analytics_visitors (
  visitor_id TEXT PRIMARY KEY,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  first_seen_day TEXT NOT NULL,
  last_seen_day TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'UNKNOWN',
  device_type TEXT NOT NULL DEFAULT 'desktop',
  language TEXT NOT NULL DEFAULT 'zh',
  referrer_host TEXT NOT NULL DEFAULT 'direct'
);

CREATE INDEX IF NOT EXISTS idx_analytics_visitors_first_day ON analytics_visitors(first_seen_day);

-- Site analytics: rolling 90-day detailed event log.
CREATE TABLE IF NOT EXISTS analytics_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  is_new_visitor INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  day_utc TEXT NOT NULL,
  feature TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  target_label TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  engage_kind TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT 'desktop',
  language TEXT NOT NULL DEFAULT 'zh',
  country TEXT NOT NULL DEFAULT 'UNKNOWN',
  referrer_host TEXT NOT NULL DEFAULT 'direct'
);

CREATE INDEX IF NOT EXISTS idx_analytics_events_created ON analytics_events(created_at);
CREATE INDEX IF NOT EXISTS idx_analytics_events_type_created ON analytics_events(event_type, created_at);

-- Site analytics: permanent daily rollup summary table.
CREATE TABLE IF NOT EXISTS analytics_daily_summary (
  day_utc TEXT NOT NULL,
  metric_type TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  metric_meta TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day_utc, metric_type, metric_key)
);

CREATE INDEX IF NOT EXISTS idx_analytics_daily_type_day ON analytics_daily_summary(metric_type, day_utc);
