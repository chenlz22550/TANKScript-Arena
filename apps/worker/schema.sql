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

CREATE TABLE IF NOT EXISTS analytics_daily_summary (
  day_utc TEXT NOT NULL,
  metric_type TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  metric_meta TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day_utc, metric_type, metric_key)
);

CREATE INDEX IF NOT EXISTS idx_analytics_daily_type_day ON analytics_daily_summary(metric_type, day_utc);
