-- Add code_hash column and index to leaderboard for O(1) duplicate script detection (0002)
ALTER TABLE leaderboard ADD COLUMN code_hash TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_leaderboard_code_hash ON leaderboard(code_hash);
